#!/usr/bin/env node
// State check for an orca-sdlc story file. Reads the story (and, for a batch start, its sibling
// stories; for memcheck, the memory folder) and says whether a move or an action is allowed.
// A start also reads the local git refs of the story's checkout (refs/remotes/origin/<branch>), with no network call.
// It writes one file only: the --record log, when that flag is given.
//
// Exit 0: allowed. Exit 1: refused, one "refused: <reason>" line per broken rule. Exit 2: usage or parse error.

import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const USAGE = `usage: node story-check.mjs <story.md> [--to <status>] [--action merge-gate|gate-round|start] [--head <sha>] [--json]
       node story-check.mjs <story.md> --to running|qc-gate --reset-loops   (from needs-human, after the user's answer)
       node story-check.mjs <story.md> --action start [--stories-dir <dir>] [--limit <N>] [--among <KEY,KEY>]
       node story-check.mjs --action memcheck --memory-dir <dir>
       any call: [--record <file>] appends one JSON line with the result`;

const LINES = ['feature', 'small', 'bug'];
const STATUSES = ['ready', 'running', 'qc-gate', 'pr-open', 'stale', 'needs-human', 'merged', 'done'];
const ACTIONS = ['merge-gate', 'gate-round', 'start', 'memcheck'];
const MOVES = {
  ready: ['running'],
  running: ['qc-gate', 'needs-human'],
  'qc-gate': ['running', 'pr-open', 'needs-human'],
  'pr-open': ['merged', 'stale', 'running', 'needs-human'],
  stale: ['running', 'qc-gate', 'needs-human', 'merged'],
  'needs-human': ['ready', 'running', 'qc-gate'],
  merged: ['done'],
  done: [],
};
const RUNNING = ['running', 'qc-gate'];
const FINISHED = ['merged', 'done'];
const MAX_ROUNDS = 3;
// A split story has 2 to 5 criteria. A ticket run whole, with its own numbered criteria, may hold up to 30.
const MAX_CRITERIA = 30;
const WANTED = { reviewer: ['PASS'], security: ['PASS'], qa: ['PASS'], po: ['ACCEPT'], ci: ['PASS', 'NONE'] };
const VALUE_FLAGS = ['--to', '--action', '--head', '--stories-dir', '--limit', '--among', '--memory-dir', '--record'];

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { limit: 3 };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--reset-loops') opts.resetLoops = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (VALUE_FLAGS.includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    } else if (a.startsWith('--')) throw new UsageError(`unknown flag ${a}`);
    else positional.push(a);
  }
  if (opts.help) return opts;
  if (opts.to && !STATUSES.includes(opts.to)) throw new UsageError(`--to ${opts.to}: allowed are ${STATUSES.join(', ')}`);
  if (opts.action && !ACTIONS.includes(opts.action)) throw new UsageError(`--action ${opts.action}: allowed are ${ACTIONS.join(', ')}`);
  if (!/^[1-9]\d*$/.test(String(opts.limit))) throw new UsageError(`--limit ${opts.limit}: a whole number from 1`);
  opts.limit = Number(opts.limit);
  if (typeof opts.among === 'string') opts.among = opts.among.split(',').map((k) => k.trim()).filter(Boolean);
  if (opts.action === 'memcheck') {
    if (!opts.memoryDir) throw new UsageError('--action memcheck needs --memory-dir <dir>');
  } else if (positional.length !== 1) throw new UsageError('give one story file');
  opts.story = positional[0];
  return opts;
}

function parseValue(raw) {
  const v = raw.trim();
  if (v.startsWith('[') && v.endsWith(']')) return v.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
  return unquote(v);
}

function unquote(s) {
  return s.replace(/^(["'])(.*)\1$/, '$2');
}

// Returns { fields, body, bodyLine } or null when the text has no frontmatter.
function splitFrontmatter(text) {
  const m = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (kv) fields[kv[1]] = parseValue(kv[2]);
  }
  return { fields, body: text.replace(/\r\n/g, '\n').slice(m[0].length), bodyLine: m[0].split('\n').length };
}

function sections(body) {
  const out = {};
  let name = null;
  for (const line of body.split('\n')) {
    const h = line.match(/^## (.+?)\s*$/);
    if (h) { name = h[1]; out[name] = []; } else if (name) out[name].push(line);
  }
  for (const k of Object.keys(out)) out[k] = out[k].join('\n').trim();
  return out;
}

function list(v) {
  return Array.isArray(v) ? v : v ? [v] : [];
}

function readStory(path) {
  const parsed = splitFrontmatter(readFileSync(path, 'utf8'));
  if (!parsed) return null;
  return { path, fields: parsed.fields, sections: sections(parsed.body) };
}

function fieldReasons(f) {
  const reasons = [];
  const key = typeof f.key === 'string' ? f.key : '';
  if (!key) reasons.push('key is empty');
  if (!LINES.includes(f.line)) reasons.push(`line is "${f.line ?? ''}", allowed: ${LINES.join(', ')}`);
  if (!STATUSES.includes(f.status)) reasons.push(`status is "${f.status ?? ''}", allowed: ${STATUSES.join(', ')}`);
  if (!/^[0-3]$/.test(String(f.loop_count ?? ''))) reasons.push(`loop_count is "${f.loop_count ?? ''}", allowed: a whole number from 0 to ${MAX_ROUNDS}`);
  const branch = typeof f.branch === 'string' ? f.branch : '';
  const prefix = `agent/${key}-`;
  if (key && !(branch.startsWith(prefix) && branch.length > prefix.length)) reasons.push(`branch is "${branch}", expected ${prefix}<slug>`);
  return reasons;
}

function moveReasons(from, to) {
  if (!STATUSES.includes(from) || from === to || MOVES[from].includes(to)) return [];
  return [`status ${from} cannot move to ${to} (allowed from ${from}: ${MOVES[from].join(', ') || 'none'})`];
}

// --reset-loops belongs to one move: needs-human to running or qc-gate, after the user's own answer.
function resetApplies(story, opts) {
  return Boolean(opts.resetLoops) && story.fields.status === 'needs-human' && ['running', 'qc-gate'].includes(opts.to);
}

function resetReasons(story, opts) {
  if (!opts.resetLoops || resetApplies(story, opts)) return [];
  return ['--reset-loops applies only to the move from needs-human to running or qc-gate'];
}

function gateRoundReasons(story, opts) {
  const f = story.fields;
  const reasons = [];
  if (Number(f.loop_count) >= MAX_ROUNDS && !resetApplies(story, opts)) reasons.push(`loop_count is ${f.loop_count}: ${MAX_ROUNDS} rounds failed, a fourth round needs the user's answer and then --reset-loops on the move from needs-human`);
  if (!f.pr) reasons.push('pr is empty');
  if (!f.head) reasons.push('head is empty');
  const criteria = (story.sections['Acceptance criteria'] ?? '').split('\n').filter((l) => /^- \[[ xX]\] AC\d+:\s*\S/.test(l)).length;
  const least = f.line === 'bug' ? 1 : 2;
  if (criteria < least || criteria > MAX_CRITERIA) reasons.push(`the story has ${criteria} acceptance criteria, a gate round on the ${f.line} line needs ${least} to ${MAX_CRITERIA}`);
  const plan = story.sections.Plan ?? '';
  if (f.line === 'feature' && (plan === '' || /^<[^>]*>$/.test(plan))) reasons.push('the Plan section is still the template placeholder (feature line)');
  return reasons;
}

function lastRound(story) {
  const lines = (story.sections['Gate results'] ?? '').split('\n');
  let round = null;
  for (const line of lines) {
    const h = line.match(/^### Round (\d+)\s*$/);
    if (h) round = { n: h[1], lines: [] };
    else if (round) round.lines.push(line);
  }
  return round;
}

function sameCommit(a, b) {
  const [x, y] = [String(a).toLowerCase(), String(b).toLowerCase()];
  if (!/^[0-9a-f]{7,40}$/.test(x) || !/^[0-9a-f]{7,40}$/.test(y)) return false;
  return x.startsWith(y) || y.startsWith(x);
}

function mergeGateReasons(story, head) {
  const f = story.fields;
  const round = lastRound(story);
  if (!round) return ['Gate results has no "### Round N" block: run a gate round first'];
  const reasons = [];
  const where = `round ${round.n}`;
  const verdicts = {};
  for (const line of round.lines) {
    const v = line.match(/^- (reviewer|security|qa|po|ci):\s*(.*?)\s*$/);
    if (v) verdicts[v[1]] = v[2];
  }
  for (const [agent, wanted] of Object.entries(WANTED)) {
    if (verdicts[agent] === undefined) reasons.push(`${agent} has no verdict in ${where}, the merge gate needs ${wanted.join(' or ')}`);
    else if (!wanted.includes(verdicts[agent])) reasons.push(`${agent} is "${verdicts[agent]}" in ${where}, the merge gate needs ${wanted.join(' or ')}`);
  }
  const skipped = Object.keys(WANTED).filter((agent) => verdicts[agent] === 'SKIPPED');
  if (skipped.length && verdicts.ci !== 'FAIL') reasons.push(`${where} has SKIPPED for ${skipped.join(', ')}: SKIPPED is valid only with ci FAIL`);
  for (const line of round.lines) {
    const finding = line.match(/^\s*- \[[^\]]+\]\s+(blocker|major)\b/i);
    if (finding) reasons.push(`${where} has a ${finding[1].toLowerCase()} finding: ${line.trim()}`);
  }
  const checked = round.lines.map((l) => l.match(/^Head:\s*(\S+)\s*$/)).find(Boolean)?.[1];
  if (!f.head) reasons.push('head is empty');
  if (!checked) reasons.push(`${where} has no "Head: <sha>" line`);
  else if (f.head && !sameCommit(checked, f.head)) reasons.push(`${where} checked Head: ${checked}, the story head is ${f.head}: rerun the round on the current head`);
  if (head && f.head && !sameCommit(head, f.head)) reasons.push(`--head ${head} differs from the story head ${f.head}: record the new head and rerun the round`);
  return reasons;
}

function siblings(dir, self) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UsageError(`--stories-dir ${dir} is no folder`);
  const own = realpathSync(self.path);
  const found = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name, 'story.md');
    if (!e.isDirectory() || !existsSync(path) || realpathSync(path) === own) continue;
    found.push({ path, story: readStory(path) });
  }
  return found;
}

// A story that has not started its coder owns no commit. When origin already has its branch with commits ahead of
// the base, another story run pushed them (a second person using the same key in the same repository).
// The check reads the remote-tracking ref, so the caller runs \`git fetch origin\` first. Outside a git checkout it passes.
function branchReasons(story) {
  const f = story.fields;
  const branch = typeof f.branch === 'string' ? f.branch : '';
  const started = Boolean(f.pr || f.head) || new RegExp(`(^|[{,\\s])agent-${f.key}\\s*:`).test(String(f.dispatches ?? '')) || /^- code started /m.test(story.sections.Steps ?? '');
  if (!branch || started) return [];
  const git = (...args) => spawnSync('git', ['-C', dirname(story.path), ...args], { encoding: 'utf8' });
  if (git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`).status !== 0) return [];
  const base = f.base;
  const ahead = git('rev-list', '--count', `${base}..refs/remotes/origin/${branch}`);
  const n = ahead.status === 0 ? Number(ahead.stdout.trim()) : null;
  if (n === 0) return [];
  return [`branch origin/${branch} already exists with ${n === null ? `commits that cannot be compared with the base ${base}` : `${n} ${n === 1 ? 'commit' : 'commits'} ahead of ${base}`} from another story run: pick another key prefix for this story, so its branch gets a new name`];
}

// Every step that touches git reads the base from the story. An empty base would send a worker to a branch nobody chose.
function baseReasons(f) {
  const base = typeof f.base === 'string' ? f.base : '';
  if (base && !/[<>\s]/.test(base)) return [];
  return [`base is "${base}": set it to the base branch the user named, else to the upstream of the main checkout's branch (\`git rev-parse --abbrev-ref @{upstream}\`), else to the integration branch the doctor reports`];
}

function startReasons(story, opts) {
  const f = story.fields;
  const reasons = baseReasons(f);
  if (f.status !== 'ready') reasons.push(`status is ${f.status}, a start needs ready`);
  else if (!reasons.length) reasons.push(...branchReasons(story));
  if (!opts.storiesDir) return reasons;
  const others = [];
  for (const { path, story: other } of siblings(opts.storiesDir, story)) {
    if (!other) continue; // no frontmatter: an older note, no story file
    if (!STATUSES.includes(other.fields.status)) reasons.push(`${path} has no readable status: fix that story file first`);
    else if (other.fields.key !== f.key) others.push(other.fields);
  }
  for (const dep of list(f.depends_on)) {
    const other = others.find((o) => o.key === dep);
    if (!other) reasons.push(`depends on ${dep}, and ${join(opts.storiesDir, dep, 'story.md')} does not exist`);
    else if (!FINISHED.includes(other.status)) reasons.push(`depends on ${dep}, which is ${other.status} (needs merged or done)`);
  }
  const running = others.filter((o) => RUNNING.includes(o.status));
  const mine = new Set([...list(f.files_expected), ...list(f.files_changed)]);
  for (const o of running) {
    const shared = [...new Set([...list(o.files_expected), ...list(o.files_changed)])].filter((p) => mine.has(p));
    if (shared.length) reasons.push(`${o.key} (${o.status}) shares ${shared.join(', ')}`);
    if (f.exclusive === 'true' && o.exclusive === 'true') reasons.push(`this story is exclusive and ${o.key} (${o.status}) is exclusive too`);
  }
  const counted = opts.among ? running.filter((o) => opts.among.includes(o.key)) : running;
  if (counted.length >= opts.limit) reasons.push(`${counted.length} stories run already (${counted.map((o) => o.key).join(', ')}), the limit is ${opts.limit}`);
  return reasons;
}

function memcheckReasons(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UsageError(`--memory-dir ${dir} is no folder`);
  const reasons = [];
  const notes = readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'INDEX.md').sort();
  const indexPath = join(dir, 'INDEX.md');
  if (!existsSync(indexPath)) reasons.push(`INDEX.md is missing in ${dir}`);
  else {
    const listed = new Set([...readFileSync(indexPath, 'utf8').matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim()));
    for (const n of notes) if (!listed.has(n.replace(/\.md$/, ''))) reasons.push(`note ${n} is missing from INDEX.md`);
    for (const name of listed) if (!notes.includes(`${name}.md`)) reasons.push(`INDEX.md lists [[${name}]], and ${name}.md does not exist`);
  }
  for (const n of notes) {
    const text = readFileSync(join(dir, n), 'utf8').replace(/\r\n/g, '\n');
    const parsed = splitFrontmatter(text);
    const sources = parsed ? list(parsed.fields.sources) : [];
    if (!parsed) reasons.push(`${n} has no frontmatter (type: memory, topic, updated, sources)`);
    else {
      const f = parsed.fields;
      const lacking = [f.type === 'memory' ? null : 'type: memory', f.topic ? null : 'topic', f.updated ? null : 'updated', sources.length ? null : 'sources'].filter(Boolean);
      if (lacking.length) reasons.push(`${n} frontmatter lacks ${lacking.join(', ')}`);
    }
    const offset = parsed ? parsed.bodyLine : 1;
    (parsed ? parsed.body : text).split('\n').forEach((line, i) => {
      if (!/^- \S/.test(line)) return;
      const last = line.trim().replace(/\.$/, '').split(/\s+/).pop();
      if (!/^[A-Z][A-Z0-9]*-\d+$/.test(last) && !sources.includes(last)) reasons.push(`${n}:${offset + i}: the rule line does not end with its source story key`);
    });
  }
  return reasons;
}

function finish(opts, story, reasons) {
  const allowed = reasons.length === 0;
  const f = story?.fields;
  const summary = f ? { key: f.key ?? '', status: f.status ?? '', line: f.line ?? '', loop_count: /^\d+$/.test(String(f.loop_count)) ? Number(f.loop_count) : f.loop_count ?? '', head: f.head ?? '' } : null;
  if (opts.record) {
    const entry = { time: new Date().toISOString(), key: summary?.key ?? null, status: summary?.status ?? null, to: opts.to ?? null, action: opts.action ?? null, head: opts.head ?? summary?.head ?? null, allowed, reasons };
    appendFileSync(opts.record, `${JSON.stringify(entry)}\n`);
  }
  if (opts.json) console.log(JSON.stringify({ allowed, reasons, story: summary }));
  else if (allowed) console.log(`allowed${f ? `: ${f.key} ${f.status}${opts.to ? ` to ${opts.to}` : ''}${opts.action ? ` (${opts.action})` : ''}` : ''}`);
  else for (const r of reasons) console.log(`refused: ${r}`);
  process.exit(allowed ? 0 : 1);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  if (opts.action === 'memcheck') finish(opts, null, memcheckReasons(opts.memoryDir));
  if (!existsSync(opts.story) || !statSync(opts.story).isFile()) throw new UsageError(`${opts.story} is no file`);
  const story = readStory(opts.story);
  if (!story) throw new UsageError(`${opts.story} has no frontmatter`);
  const reasons = fieldReasons(story.fields);
  if (opts.to) reasons.push(...moveReasons(story.fields.status, opts.to));
  reasons.push(...resetReasons(story, opts));
  if (opts.action === 'gate-round') reasons.push(...baseReasons(story.fields), ...gateRoundReasons(story, opts));
  if (opts.action === 'merge-gate' || opts.to === 'pr-open') reasons.push(...mergeGateReasons(story, opts.head));
  if (opts.action === 'start') reasons.push(...startReasons(story, opts));
  finish(opts, story, [...new Set(reasons)]);
}

try {
  main();
} catch (e) {
  console.error(`story-check: ${e.message}${e instanceof UsageError ? `\n${USAGE}` : ''}`);
  process.exit(2);
}
