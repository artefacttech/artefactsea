#!/usr/bin/env node
// Wave preview for a set of tickets or story files: which of them can run at the same time.
// Reads the frontmatter only (key, depends_on, files_expected, files_changed, exclusive), so it works on
// plain ticket files as well as on .agent-out/<KEY>/story.md. It decides only: it writes nothing.
// Two tickets share a wave when neither waits for the other and they name no common file
// (and not both are exclusive). A file named by 3 or more tickets is a hot file: it chains them.
//
// Exit 0: the waves were printed. Exit 1: a dependency cycle. Exit 2: usage or parse error.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const USAGE = `usage: node waves.mjs <file|folder> [<file|folder> ...] [--limit <N>] [--hot <N>] [--json]
       A folder is read for *.md files and for <dir>/story.md one level down.
       --limit caps the tickets per wave (default: none). --hot sets how many tickets make a hot file (default 3).`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { paths: [], limit: Infinity, hot: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--limit' || a === '--hot') {
      const v = argv[++i];
      if (!/^[1-9]\d*$/.test(String(v))) throw new UsageError(`${a} needs a whole number from 1`);
      opts[a.slice(2)] = Number(v);
    } else if (a.startsWith('--')) throw new UsageError(`unknown flag ${a}`);
    else opts.paths.push(a);
  }
  if (!opts.help && !opts.paths.length) throw new UsageError('give at least one ticket file or folder');
  return opts;
}

function unquote(s) {
  return s.replace(/^(["'])(.*)\1$/, '$2');
}

function listValue(raw) {
  const v = String(raw ?? '').trim();
  if (!v) return [];
  if (v.startsWith('[') && v.endsWith(']')) return v.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
  return [unquote(v)];
}

function readTicket(path) {
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return null;
  const f = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (kv) f[kv[1]] = kv[2].trim();
  }
  const key = unquote(f.key ?? '') || basename(path).replace(/\.md$/, '');
  return {
    key, path,
    deps: listValue(f.depends_on),
    files: [...new Set([...listValue(f.files_expected), ...listValue(f.files_changed)])],
    exclusive: unquote(f.exclusive ?? '') === 'true',
    status: unquote(f.status ?? ''),
  };
}

function collect(paths) {
  const files = [];
  for (const p of paths) {
    if (!existsSync(p)) throw new UsageError(`${p} does not exist`);
    if (statSync(p).isDirectory()) {
      for (const e of readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        if (e.isFile() && e.name.endsWith('.md')) files.push(join(p, e.name));
        else if (e.isDirectory() && existsSync(join(p, e.name, 'story.md'))) files.push(join(p, e.name, 'story.md'));
      }
    } else files.push(p);
  }
  const tickets = files.map(readTicket).filter(Boolean);
  if (!tickets.length) throw new UsageError('no file with frontmatter found');
  return tickets;
}

export function waves(tickets, { limit = Infinity, hot = 3 } = {}) {
  const known = new Set(tickets.map((t) => t.key));
  const finished = new Set(tickets.filter((t) => ['merged', 'done'].includes(t.status)).map((t) => t.key));
  const outside = [];
  for (const t of tickets) for (const d of t.deps) if (!known.has(d)) outside.push(`${t.key} depends on ${d}, which is not in this set: counted as finished`);
  const done = new Set(finished);
  let remaining = tickets.filter((t) => !finished.has(t.key));
  const result = [];
  const held = [];
  while (remaining.length) {
    const ready = remaining.filter((t) => t.deps.every((d) => done.has(d) || !known.has(d)));
    if (!ready.length) return { cycle: remaining.map((t) => t.key), waves: result, held, hot: [], outside };
    const wave = [];
    const used = new Map();
    let exclusive = null;
    for (const t of ready) {
      const shared = t.files.filter((f) => used.has(f));
      if (shared.length) held.push({ key: t.key, wave: result.length + 1, reason: `shares ${shared.join(', ')} with ${[...new Set(shared.map((f) => used.get(f)))].join(', ')}` });
      else if (t.exclusive && exclusive) held.push({ key: t.key, wave: result.length + 1, reason: `exclusive, like ${exclusive}` });
      else if (wave.length >= limit) held.push({ key: t.key, wave: result.length + 1, reason: `the limit is ${limit}` });
      else {
        wave.push(t.key);
        for (const f of t.files) used.set(f, t.key);
        if (t.exclusive) exclusive = t.key;
      }
    }
    result.push(wave);
    for (const k of wave) done.add(k);
    remaining = remaining.filter((t) => !wave.includes(t.key));
  }
  const counts = new Map();
  for (const t of tickets) for (const f of t.files) counts.set(f, [...(counts.get(f) ?? []), t.key]);
  const hotFiles = [...counts.entries()].filter(([, keys]) => keys.length >= hot).map(([file, keys]) => ({ file, tickets: keys }));
  return { waves: result, held, hot: hotFiles, outside };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  const tickets = collect(opts.paths);
  const r = waves(tickets, opts);
  if (opts.json) { console.log(JSON.stringify(r)); process.exit(r.cycle ? 1 : 0); }
  const lines = [];
  if (r.cycle) lines.push(`cycle: ${r.cycle.join(', ')} wait for each other; fix depends_on`);
  lines.push(`waves${Number.isFinite(opts.limit) ? ` (limit ${opts.limit})` : ''}: ${r.waves.length} for ${r.waves.flat().length} tickets`);
  r.waves.forEach((w, i) => lines.push(`  ${i + 1}: ${w.join(', ')}`));
  if (r.held.length) lines.push('held back from an earlier wave:', ...r.held.map((h) => `  ${h.key} from wave ${h.wave}: ${h.reason}`));
  if (r.hot.length) lines.push(`hot files (named by ${opts.hot} or more tickets):`, ...r.hot.map((h) => `  ${h.file}: ${h.tickets.join(', ')}`));
  if (r.outside.length) lines.push('outside this set:', ...r.outside.map((o) => `  ${o}`));
  console.log(lines.join('\n'));
  process.exit(r.cycle ? 1 : 0);
}

const invoked = process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]));
if (invoked) {
  try {
    main();
  } catch (e) {
    console.error(`waves: ${e.message}${e instanceof UsageError ? `\n${USAGE}` : ''}`);
    process.exit(2);
  }
}
