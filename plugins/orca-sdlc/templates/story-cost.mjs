#!/usr/bin/env node
// Cost view for orca-sdlc stories. It reads story files, the track log and, with --transcripts, the Claude Code
// session transcripts of each worker's worktree. It prints wall time per step, gate rounds and tokens per worker.
// It is read-only and prints no figure it did not read: a missing source shows as "-".
//
// Token source: Claude Code writes one transcript folder per working directory under <config dir>/projects/, named
// after the path with every character outside A-Z, a-z and 0-9 replaced by "-". Each assistant line carries
// message.usage. The same message id appears on several lines, so each id counts once.
// No source gives a price: Orca 1.4.268 has no usage command and the transcripts carry no cost field.
//
// Exit 0: the view was printed. Exit 2: usage or parse error.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const USAGE = `usage: node story-cost.mjs <story.md> [--track-log <csv>] [--transcripts <projects dir>] [--json]
       node story-cost.mjs --batch <stories-dir> [--among <KEY,KEY>] [--track-log <csv>] [--transcripts <projects dir>] [--json]`;

const VALUE_FLAGS = ['--batch', '--among', '--track-log', '--transcripts'];
const TOKENS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (VALUE_FLAGS.includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    } else if (a.startsWith('--')) throw new UsageError(`unknown flag ${a}`);
    else positional.push(a);
  }
  if (opts.help) return opts;
  if (opts.batch ? positional.length !== 0 : positional.length !== 1) throw new UsageError(opts.batch ? '--batch takes no story file' : 'give one story file');
  if (opts.among) opts.among = opts.among.split(',').map((s) => s.trim()).filter(Boolean);
  opts.story = positional[0];
  return opts;
}

function readStory(path) {
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  const sections = {};
  let name = null;
  for (const line of text.slice(m[0].length).split('\n')) {
    const h = line.match(/^## (.+?)\s*$/);
    if (h) { name = h[1]; sections[name] = []; } else if (name) sections[name].push(line);
  }
  return { fields, sections };
}

// The track log, one row per key. The header names the columns; a later row of the same key replaces an earlier one.
function readTrackLog(path) {
  const rows = {};
  if (!path || !existsSync(path)) return rows;
  const [header, ...lines] = readFileSync(path, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  const cols = header.split(',');
  for (const line of lines) {
    const cells = line.split(',');
    rows[cells[0]] = Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? '']));
  }
  return rows;
}

function walk(dir) {
  const files = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...walk(p));
    else if (e.name.endsWith('.jsonl')) files.push(p);
  }
  return files;
}

// Sums message.usage over every transcript of one working directory, sub-agent transcripts included.
function tokensOf(projects, worktree) {
  const dir = join(projects, worktree.replace(/[^A-Za-z0-9]/g, '-'));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return null;
  const seen = new Set();
  const sum = Object.fromEntries(TOKENS.map((t) => [t, 0]));
  for (const file of walk(dir)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('"usage"')) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      const u = j?.message?.usage;
      const id = j?.message?.id;
      if (j?.type !== 'assistant' || !u || !id || seen.has(id)) continue;
      seen.add(id);
      for (const t of TOKENS) sum[t] += Number(u[t]) || 0;
    }
  }
  return { ...sum, messages: seen.size };
}

function storyCost(path, track, projects) {
  const story = readStory(path);
  if (!story) throw new UsageError(`${path} has no frontmatter`);
  const f = story.fields;
  const events = [];
  for (const line of story.sections.Steps ?? []) {
    const m = line.match(/^- (\S+) (started|completed) (\S+)(?:\s+(.*?))?\s*$/);
    if (m && !Number.isNaN(Date.parse(m[3]))) events.push({ id: m[1], kind: m[2], at: Date.parse(m[3]), rest: m[4] ?? '' });
  }
  // One entry per run of a step: a started line and the next completed line of the same id.
  const steps = [];
  const open = {};
  const workers = {};
  for (const e of events) {
    if (e.kind === 'started') {
      open[e.id] = { id: e.id, started: e.at, seconds: null };
      steps.push(open[e.id]);
    } else {
      if (open[e.id]) { open[e.id].seconds = Math.round((e.at - open[e.id].started) / 1000); delete open[e.id]; }
      // A completed line of a worker step ends with the report path <worktree>/.agent-out/<KEY>/<worker name>.md.
      const report = e.rest.match(/^(\/.*)\/\.agent-out\/[^/]+\/([^/]+)\.md$/);
      if (report) workers[report[2]] = { worker: report[2], worktree: report[1], step: e.id };
    }
  }
  const rounds = (story.sections['Gate results'] ?? []).filter((l) => /^### Round \d+\s*$/.test(l)).length;
  const times = events.map((e) => e.at);
  const out = {
    key: f.key ?? '', line: f.line ?? '', status: f.status ?? '', pr: f.pr ?? '',
    wall_seconds: times.length > 1 ? Math.round((Math.max(...times) - Math.min(...times)) / 1000) : null,
    gate_rounds: rounds,
    failed_rounds: /^\d+$/.test(f.loop_count ?? '') ? Number(f.loop_count) : null,
    steps,
    workers: Object.values(workers).map((w) => ({ ...w, tokens: projects ? tokensOf(projects, w.worktree) : null })),
    track: track[f.key] ?? null,
  };
  const counted = out.workers.filter((w) => w.tokens);
  out.tokens = counted.length ? Object.fromEntries(TOKENS.map((t) => [t, counted.reduce((n, w) => n + w.tokens[t], 0)])) : null;
  return out;
}

const span = (s) => (s === null ? '-' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`);
const tok = (t) => (t ? `in ${t.input_tokens}, cache write ${t.cache_creation_input_tokens}, cache read ${t.cache_read_input_tokens}, out ${t.output_tokens}` : '-');

function storyLines(c, projects) {
  const lines = [`cost ${c.key} (${c.line}, ${c.status}): wall ${span(c.wall_seconds)}, gate rounds ${c.gate_rounds}, failed rounds ${c.failed_rounds ?? '-'}, tokens ${tok(c.tokens)}`];
  if (c.track) lines.push(`track log: ${Object.entries(c.track).map(([k, v]) => `${k} ${v || '-'}`).join(', ')}`);
  if (c.steps.length) lines.push('steps:', ...c.steps.map((s) => `- ${s.id}: ${s.seconds === null ? 'running' : span(s.seconds)}`));
  if (c.workers.length) lines.push('workers:', ...c.workers.map((w) => `- ${w.worker} (${w.step}): ${projects ? (w.tokens ? `${tok(w.tokens)}, ${w.tokens.messages} messages` : 'no transcript found') : 'tokens not read'}`));
  return lines;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  if (opts.transcripts && (!existsSync(opts.transcripts) || !statSync(opts.transcripts).isDirectory())) throw new UsageError(`--transcripts ${opts.transcripts} is no folder`);
  const track = readTrackLog(opts.trackLog);
  const notes = [
    opts.transcripts ? 'tokens: read from the Claude Code transcripts of each worker worktree named in a completed Steps line. The coordinator chat and workers of other agents are not counted.' : 'tokens: not read. Pass --transcripts <Claude Code projects dir>.',
    'cost: no source. Orca has no usage command and the transcripts carry no price.',
  ];
  if (!opts.batch) {
    if (!existsSync(opts.story) || !statSync(opts.story).isFile()) throw new UsageError(`${opts.story} is no file`);
    const c = storyCost(opts.story, track, opts.transcripts);
    console.log(opts.json ? JSON.stringify({ ...c, notes }) : [...storyLines(c, opts.transcripts), ...notes].join('\n'));
    return;
  }
  if (!existsSync(opts.batch) || !statSync(opts.batch).isDirectory()) throw new UsageError(`--batch ${opts.batch} is no folder`);
  const found = readdirSync(opts.batch, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(opts.batch, e.name, 'story.md'))).map((e) => e.name).sort();
  const stories = (opts.among ?? found).filter((k) => existsSync(join(opts.batch, k, 'story.md'))).map((k) => storyCost(join(opts.batch, k, 'story.md'), track, opts.transcripts));
  const timed = stories.filter((c) => c.wall_seconds !== null);
  const counted = stories.filter((c) => c.tokens);
  const total = {
    stories: stories.length,
    wall_seconds: timed.length ? timed.reduce((n, c) => n + c.wall_seconds, 0) : null,
    gate_rounds: stories.reduce((n, c) => n + c.gate_rounds, 0),
    failed_rounds: stories.reduce((n, c) => n + (c.failed_rounds ?? 0), 0),
    tokens: counted.length ? Object.fromEntries(TOKENS.map((t) => [t, counted.reduce((n, c) => n + c.tokens[t], 0)])) : null,
  };
  if (opts.json) { console.log(JSON.stringify({ total, stories, notes })); return; }
  const lines = [`batch cost: ${total.stories} stories, story wall time summed ${span(total.wall_seconds)}, gate rounds ${total.gate_rounds}, failed rounds ${total.failed_rounds}, tokens ${tok(total.tokens)}`];
  for (const c of stories) lines.push(`- ${c.key} | ${c.line} | ${c.status} | wall ${span(c.wall_seconds)} | rounds ${c.gate_rounds} | failed ${c.failed_rounds ?? '-'} | tokens ${c.tokens ? c.tokens.input_tokens + c.tokens.cache_creation_input_tokens + c.tokens.cache_read_input_tokens + c.tokens.output_tokens : '-'}`);
  console.log([...lines, ...notes].join('\n'));
}

try {
  main();
} catch (e) {
  console.error(`story-cost: ${e.message}${e instanceof UsageError ? `\n${USAGE}` : ''}`);
  process.exit(e instanceof UsageError ? 2 : 3);
}
