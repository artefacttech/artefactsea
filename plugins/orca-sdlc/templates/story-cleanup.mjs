#!/usr/bin/env node
// Cleanup view for a done orca-sdlc story. It reads the story file, the output of `orca worktree list --json`
// and the git state of each worktree that carries one of the story's worker names. It prints one
// `orca worktree rm` command per worktree that is safe to remove and one "kept" line per worktree that holds work.
// It removes nothing and writes no file: the coordinator runs the printed commands.
//
// Exit 0: the view was printed. Exit 1: the story is not done. Exit 2: usage or parse error.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const USAGE = `usage: node story-cleanup.mjs <story.md> --worktrees <file|-> [--json]
       --worktrees takes the output of \`orca worktree list --json\`, as a file or on stdin (-).`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--worktrees') {
      opts.worktrees = argv[++i];
      if (opts.worktrees === undefined) throw new UsageError('--worktrees needs a value');
    } else if (a.startsWith('--')) throw new UsageError(`unknown flag ${a}`);
    else positional.push(a);
  }
  if (opts.help) return opts;
  if (positional.length !== 1) throw new UsageError('give one story file');
  if (!opts.worktrees) throw new UsageError('--worktrees is required');
  opts.story = positional[0];
  return opts;
}

function readFields(path) {
  const m = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) throw new UsageError(`${path} has no frontmatter`);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return fields;
}

function readWorktrees(source) {
  let j;
  try {
    j = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8'));
  } catch (e) {
    throw new UsageError(`--worktrees ${source}: ${e.message}`);
  }
  const rows = j?.result?.worktrees ?? j?.worktrees ?? (Array.isArray(j) ? j : null);
  if (!Array.isArray(rows)) throw new UsageError(`--worktrees ${source}: no worktrees list, expected the output of \`orca worktree list --json\``);
  return rows;
}

// The worker names of one story. Nothing else is ever listed.
function storyNames(key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^(design-${k}|qa-${k}-write|agent-${k}(-fix-\\d+)?|gate-${k}-\\d+|retro-${k}|story-${k})$`);
}

function git(path, args) {
  const r = spawnSync('git', ['-C', path, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

// The files of the story folder, as contents: a held-out test copy in a qa or gate worktree counts as saved when the folder holds the same bytes.
function savedContents(storyDir) {
  return readdirSync(storyDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(storyDir, e.name)));
}

function judge(name, path, key, saved) {
  if (!existsSync(path) || !statSync(path).isDirectory()) return { keep: 'the path is no folder on this machine' };
  const status = git(path, ['status', '--porcelain', '-uall']);
  const ahead = git(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  if (status === null || ahead === null) return { keep: 'git cannot read it' };
  const dirty = status.split('\n').filter(Boolean);
  const unpushed = Number(ahead.trim());
  const reasons = [];
  let copies = false;
  if (dirty.length) {
    const readOnly = /^(qa|gate)-/.test(name);
    copies = readOnly && dirty.every((l) => {
      const file = l.slice(3);
      return l.startsWith('?? ') && file.startsWith(`qa/${key}/`) && saved().some((b) => b.equals(readFileSync(join(path, file))));
    });
    if (!copies) reasons.push(`${dirty.length} uncommitted ${dirty.length === 1 ? 'file' : 'files'} (${dirty.slice(0, 3).map((l) => l.slice(3)).join(', ')}${dirty.length > 3 ? ', ...' : ''})`);
  }
  if (unpushed > 0) reasons.push(`${unpushed} unpushed ${unpushed === 1 ? 'commit' : 'commits'}`);
  if (reasons.length) return { keep: reasons.join(' and ') };
  return { force: copies };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  if (!existsSync(opts.story) || !statSync(opts.story).isFile()) throw new UsageError(`${opts.story} is no file`);
  const f = readFields(opts.story);
  if (!f.key) throw new UsageError(`${opts.story} has no key`);
  const rows = readWorktrees(opts.worktrees);
  if (f.status !== 'done') {
    const reason = `status is ${f.status || 'empty'}: cleanup runs after the story is done (merged, retro and record completed)`;
    console.log(opts.json ? JSON.stringify({ allowed: false, reasons: [reason] }) : `refused: ${reason}`);
    process.exit(1);
  }
  const names = storyNames(f.key);
  let cache;
  const saved = () => (cache ??= savedContents(dirname(opts.story)));
  const out = { key: f.key, remove: [], kept: [] };
  for (const w of rows) {
    const path = w.path ?? w.git?.path ?? '';
    const name = basename(path);
    if (!path || w.isMainWorktree || !names.test(name)) continue;
    const verdict = judge(name, path, f.key, saved);
    if (verdict.keep) out.kept.push({ name, path, reason: verdict.keep });
    else out.remove.push({ name, path, command: `orca worktree rm --worktree "path:${path}"${verdict.force ? ' --force' : ''} --json`, ...(verdict.force ? { note: `its only untracked files are copies of the held-out tests saved in .agent-out/${f.key}/` } : {}) });
  }
  if (opts.json) { console.log(JSON.stringify(out)); return; }
  const lines = [`cleanup ${f.key}: ${out.remove.length} to remove, ${out.kept.length} kept`];
  if (out.remove.length) lines.push('remove:', ...out.remove.map((r) => `- ${r.name}: ${r.command}${r.note ? ` (${r.note})` : ''}`));
  if (out.kept.length) lines.push('kept:', ...out.kept.map((k) => `- ${k.name} at ${k.path}: ${k.reason}. Commit and push it or discard it, then remove it yourself.`));
  if (!out.remove.length && !out.kept.length) lines.push('no worktree of this story is on disk');
  console.log(lines.join('\n'));
}

try {
  main();
} catch (e) {
  console.error(`story-cleanup: ${e.message}${e instanceof UsageError ? `\n${USAGE}` : ''}`);
  process.exit(e instanceof UsageError ? 2 : 3);
}
