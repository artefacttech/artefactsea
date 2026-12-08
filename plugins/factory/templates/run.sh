#!/bin/sh
# factory/run.sh from the factory plugin {{VERSION}}. /factory:init copies it from the plugin's templates/run.sh.
# Do not edit it in a project: /factory:init --upgrade replaces it. FACTORY_BUILD.md B8 is its specification.
#
# Usage: factory/run.sh sequential [--local] | parallel [--local] | status | board | report | cleanup | memcheck
#
# Environment for plugin owners and tests: FACTORY_CLAUDE (claude binary), FACTORY_PLUGIN_DIR (load the plugin
# from a folder), FACTORY_BASE_BRANCH (branch tickets start from, default: config default_branch),
# FACTORY_WATCH_SECONDS (overlap and merge check interval, default 120).
common=$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || {
  echo "factory/run.sh must live inside a git repository." >&2
  exit 1
}
FACTORY_HOME=$(cd "$(dirname "$common")" && pwd -P)
FACTORY_CHECKOUT=$(cd "$(dirname "$0")/.." && pwd -P)
export FACTORY_HOME FACTORY_CHECKOUT
command -v node >/dev/null 2>&1 || {
  echo "factory/run.sh needs Node.js 18 or later." >&2
  exit 1
}
exec node --input-type=module - "$@" <<'FACTORY_JS'
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const HOME = process.env.FACTORY_HOME;
const F = join(HOME, 'factory');
const TICKETS = join(F, 'tickets');
const ARCHIVE = join(F, 'archive');
const LOGS = join(F, 'logs');
// One folder per project: projects that share a parent folder would otherwise collide on ticket ids.
const WORKTREES = resolve(HOME, '..', 'factory-worktrees', basename(HOME));
const CLAUDE = process.env.FACTORY_CLAUDE || 'claude';
const WATCH_MS = Number(process.env.FACTORY_WATCH_SECONDS || 120) * 1000;
const DONE = new Set(['merged', 'done']);
const LIVE = new Set(['running', 'qc-gate']);
// The QC gate stops a ticket after this many failed rounds (loop_count). The guard hook enforces it inside a session.
const GATE_ROUNDS = 3;
const COLUMNS = [
  ['To Do', ['ready']],
  ['In Progress', ['running']],
  ['In Review (QC)', ['qc-gate']],
  ['Awaiting Merge', ['pr-open', 'stale']],
  ['Blocked', ['needs-human']],
  ['Done', ['merged', 'done']],
];
const LINE_ORDER = { bug: 0, small: 1, feature: 2 };

const config = JSON.parse(readFileSync(join(F, 'config.json'), 'utf8'));
const SLOTS = Number(config.slots?.count ?? 3);
// The OS sandbox around Bash in ticket sessions. On unless config.json sets "sandbox": false.
const SANDBOX = config.sandbox !== false;
mkdirSync(LOGS, { recursive: true });

const stamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const say = (message) => console.log(`[factory ${stamp()}] ${message}`);
const tail = (r, n = 20) => `${r.out}\n${r.err}`.trim().split('\n').slice(-n).join('\n');

function sh(command, args, options = {}) {
  const r = spawnSync(command, args, { cwd: HOME, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? r.error?.message ?? '').trim() };
}
const git = (args, cwd = HOME) => sh('git', args, { cwd });
const shell = (command, cwd) => sh('/bin/sh', ['-c', command], { cwd });

function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

// Ticket files: YAML frontmatter with scalar values and flow lists, then markdown sections.
function parseTicket(file) {
  const text = readFileSync(file, 'utf8');
  const end = text.indexOf('\n---', 4);
  const fields = {};
  if (text.startsWith('---\n') && end > 0) {
    for (const line of text.slice(4, end).split('\n')) {
      const match = /^([a-z_]+):[ \t]*(.*)$/.exec(line);
      if (!match) continue;
      let value = match[2].trim();
      if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
      fields[match[1]] = value;
    }
  }
  return { ...fields, id: fields.id || basename(file, '.md'), file, text };
}

// An archived ticket wins over a leftover runtime copy with the same id. /factory:retro archives on its own branch.
function tickets() {
  const byId = new Map();
  for (const dir of [TICKETS, ARCHIVE]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (/^T-\d+\.md$/.test(name)) {
        const t = { ...parseTicket(join(dir, name)), archived: dir === ARCHIVE };
        byId.set(t.id, t);
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

function setField(text, key, value) {
  const end = text.indexOf('\n---', 4);
  if (!text.startsWith('---\n') || end < 0) return text;
  const head = text.slice(0, end);
  const pattern = new RegExp(`^${key}:.*$`, 'm');
  const line = `${key}: ${Array.isArray(value) ? `[${value.join(', ')}]` : value}`;
  return (pattern.test(head) ? head.replace(pattern, line) : `${head}\n${line}`) + text.slice(end);
}

function setSection(text, name, body, append = false) {
  const heading = `\n## ${name}\n`;
  const start = text.indexOf(heading);
  if (start < 0) return `${text.trimEnd()}\n${heading}${body}\n`;
  const after = start + heading.length;
  const next = text.indexOf('\n## ', after);
  const old = text.slice(after, next < 0 ? text.length : next).replace(/\s+$/, '');
  const keep = append && old && !/^<.*>$/.test(old) ? `${old}\n` : '';
  return text.slice(0, after) + keep + body + '\n' + (next < 0 ? '' : text.slice(next));
}

function update(ticket, fields, notes = {}) {
  let text = readFileSync(ticket.file, 'utf8');
  for (const [key, value] of Object.entries(fields)) text = setField(text, key, value);
  if (notes.needsHuman) text = setSection(text, 'Needs human', notes.needsHuman);
  if (notes.workLog) text = setSection(text, 'Work log', notes.workLog, true);
  writeAtomic(ticket.file, text);
  if ('status' in fields) {
    const sync = join(F, 'integrations', 'board_sync.sh');
    if (existsSync(sync)) sh(sync, [ticket.id]);
  }
}

function needsHuman(ticket, reason) {
  update(ticket, { status: 'needs-human' }, { needsHuman: `${reason} (run.sh, ${stamp()})` });
  say(`${ticket.id} needs a human: ${reason.split('\n')[0]}`);
}

function timestamps(ticket) {
  const match = /\n## Timestamps\n([\s\S]*?)(?=\n## |$)/.exec(ticket.text);
  if (!match) return [];
  return match[1]
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|\s*(step|-)/.test(line))
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .map((cells) => ({ step: cells[1], start: cells[2], end: cells[3] }))
    .filter((row) => row.step);
}

function currentStep(ticket) {
  const rows = timestamps(ticket);
  const open = rows.filter((row) => row.start && !row.end);
  if (open.length) return open.at(-1).step;
  return rows.length ? `${rows.at(-1).step} (ended)` : '';
}

function elapsed(ticket) {
  const rows = timestamps(ticket).filter((row) => row.start);
  if (!rows.length) return '';
  const first = Date.parse(rows[0].start);
  const ends = rows.map((row) => Date.parse(row.end || '')).filter(Number.isFinite);
  const last = rows.some((row) => !row.end) ? Date.now() : Math.max(...ends);
  const minutes = Math.round((last - first) / 60000);
  return Number.isFinite(minutes) ? `${minutes} min` : '';
}

const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const cell = (value) => String(value ?? '').replaceAll('|', '/');
const prLink = (t) => (t.pr ? cell(t.pr) : '');

function baseBranch() {
  return process.env.FACTORY_BASE_BRANCH || config.default_branch;
}

function baseRef() {
  const branch = baseBranch();
  return git(['rev-parse', '--verify', '--quiet', `origin/${branch}`]).ok ? `origin/${branch}` : branch;
}

// B8 selection rules.
function startable(ticket, all, runningIds) {
  if (ticket.archived || !['ready', 'stale'].includes(ticket.status)) return false;
  const byId = new Map(all.map((t) => [t.id, t]));
  if (list(ticket.depends_on).some((id) => !DONE.has(byId.get(id)?.status))) return false;
  const running = runningIds.map((id) => byId.get(id)).filter(Boolean);
  const files = new Set(list(ticket.files_expected));
  if (running.some((r) => list(r.files_expected).some((file) => files.has(file)))) return false;
  if (ticket.exclusive === 'true' && running.some((r) => r.exclusive === 'true')) return false;
  return true;
}

function prState(url) {
  const r = config.git_host === 'gitlab' ? sh('glab', ['mr', 'view', url, '--output', 'json']) : sh('gh', ['pr', 'view', url, '--json', 'state']);
  if (!r.ok) return '';
  try {
    return String(JSON.parse(r.out).state).toLowerCase();
  } catch {
    return '';
  }
}

// B8 step 5: detect merged PRs, then mark every other open PR stale.
function syncMerges() {
  const merged = [];
  for (const t of tickets()) {
    if (t.archived || !['pr-open', 'stale'].includes(t.status) || !/^https?:\/\//.test(t.pr || '')) continue;
    if (prState(t.pr) === 'merged') {
      update(t, { status: 'merged' });
      merged.push(t.id);
      say(`${t.id} is merged`);
    }
  }
  if (!merged.length) return merged;
  git(['fetch', 'origin', '--quiet']);
  for (const t of tickets()) {
    if (!t.archived && t.status === 'pr-open' && /^https?:\/\//.test(t.pr || '')) {
      // The rebase and gate rerun are new work caused by another merge, so they get their own allowance.
      const extra = Number(config.stale_rework_usd ?? 1.5);
      const budget = ((Number(t.budget_usd) || 0) + extra).toFixed(2);
      update(t, { status: 'stale', budget_usd: budget }, { workLog: `- run.sh ${stamp()}: stale after ${merged.join(', ')} merged. budget_usd raised by ${extra.toFixed(2)} to ${budget} for the rebase.` });
      say(`${t.id} is stale after ${merged.join(', ')} merged`);
    }
  }
  return merged;
}

const fillSlot = (text, slot, port) => String(text).replaceAll('{slot}', slot).replaceAll('{port}', port);

// B8 steps 1 and 2: create the worktree, give it a slot, install, index, and check the baseline.
function prepare(ticket, slot, local) {
  const dir = join(WORKTREES, ticket.id);
  const branch = `factory/${ticket.id}`;
  const fresh = !existsSync(dir);
  git(['fetch', 'origin', baseBranch(), '--quiet']);
  if (fresh) {
    mkdirSync(WORKTREES, { recursive: true });
    const exists = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
    const r = exists ? git(['worktree', 'add', dir, branch]) : git(['worktree', 'add', '-b', branch, dir, baseRef()]);
    if (!r.ok) return needsHuman(ticket, `worktree set-up failed: ${tail(r, 5)}`), null;
  }
  if (!fresh && ticket.status === 'stale' && !rebaseStale(ticket, dir)) return null;
  const port = Number(config.slots?.base_port ?? 3101) + slot - 1;
  const lines = (config.slot_env ?? []).map((line) => fillSlot(line, slot, port));
  if (config.env_file && lines.length) writeFileSync(join(dir, config.env_file), lines.join('\n') + '\n');
  if (fresh && config.commands?.install) {
    const r = shell(config.commands.install, dir);
    if (!r.ok) return needsHuman(ticket, `install failed in ${dir}:\n${tail(r)}`), null;
  }
  if (fresh && config.slot_setup_command) {
    const r = shell(fillSlot(config.slot_setup_command, slot, port), dir);
    if (!r.ok) return needsHuman(ticket, `slot set-up failed for slot ${slot}:\n${tail(r)}`), null;
  }
  if (config.codegraph) {
    const command = fresh ? config.codegraph_index_command : config.codegraph_update_command;
    if (command) shell(command, dir);
  }
  if (fresh && config.commands?.test) {
    const r = shell(config.commands.test, dir);
    if (!r.ok) return needsHuman(ticket, `red baseline: the test command fails on a fresh worktree of ${baseRef()}.\n${tail(r)}`), null;
  }
  update(ticket, { branch, worktree: dir, port, database: `slot-${slot}`, local_mode: local });
  return dir;
}

// A stale branch must move onto the new base. The rebase writes every file the base changed, .claude/ included,
// which the session's sandbox may not write, so run.sh rebases before the session and leaves only conflicts to it.
function rebaseStale(ticket, dir) {
  const ref = baseRef();
  if (git(['merge-base', '--is-ancestor', ref, 'HEAD'], dir).ok) return true;
  const r = git(['rebase', ref], dir);
  if (r.ok) {
    update(ticket, {}, { workLog: `- run.sh ${stamp()}: rebased onto ${ref}.` });
    return true;
  }
  const conflicts = git(['diff', '--name-only', '--diff-filter=U'], dir).out.split('\n').filter(Boolean);
  if (conflicts.length) {
    update(ticket, {}, { workLog: `- run.sh ${stamp()}: the rebase onto ${ref} stopped on conflicts in ${conflicts.join(', ')}.` });
    return true;
  }
  git(['rebase', '--abort'], dir);
  needsHuman(ticket, `the rebase of a stale ticket onto ${ref} failed in ${dir}:\n${tail(r, 5)}`);
  return false;
}

const realPath = (path) => (existsSync(path) ? realpathSync(path) : path);

// Permission rules and the Bash sandbox that apply only to this ticket session. B4 and plan item 1.
// Returns the settings file and whether the session runs sandboxed.
function sessionSettings(ticket, dir, local) {
  const template = JSON.parse(readFileSync(join(F, 'session-settings.json'), 'utf8'));
  const temp = realPath(tmpdir());
  const fill = (rule) => rule.replaceAll('{{WORKTREE}}', dir).replaceAll('{{FACTORY_HOME}}', HOME).replaceAll('{{TICKET}}', ticket.id).replaceAll('{{TMPDIR}}', temp);
  const fillAll = (value) => {
    if (typeof value === 'string') return fill(value);
    if (Array.isArray(value)) return value.map(fillAll);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, fillAll(v)]));
    return value;
  };
  const allow = template.permissions.allow.map(fill);
  if (process.env.FACTORY_PLUGIN_DIR) allow.push(`Read(/${resolve(process.env.FACTORY_PLUGIN_DIR)}/**)`);
  const deny = [];
  for (const rule of template.permissions.deny) {
    for (const root of new Set([dir, HOME])) deny.push(fill(rule.replaceAll('{{ROOT}}', root)));
  }
  if (local) deny.push(...(template.local_mode?.deny ?? []));
  // Headless sessions ignore a project's allow rules until someone accepts the folder's trust prompt.
  // Settings passed with --settings apply regardless, so the project's rules travel with the session.
  const projectFile = join(dir, '.claude', 'settings.json');
  if (existsSync(projectFile)) {
    const project = JSON.parse(readFileSync(projectFile, 'utf8')).permissions ?? {};
    allow.push(...(project.allow ?? []));
    deny.push(...(project.deny ?? []));
  }
  // The sandbox limits what Bash commands and the scripts they start can write and reach, which permission
  // rules cannot see. The tickets folder is not added as a working directory then, because the sandbox lets
  // commands write in every working directory. A read rule keeps the other tickets readable.
  // sandbox_env moves package caches from the home folder, which sandboxed commands cannot write, to the temp folder.
  const sandbox = SANDBOX && template.sandbox ? fillAll(template.sandbox) : null;
  if (sandbox) {
    for (const key of ['allowWrite', 'denyWrite']) {
      if (sandbox.filesystem?.[key]) sandbox.filesystem[key] = [...new Set(sandbox.filesystem[key].map(realPath))];
    }
    allow.push(`Read(/${TICKETS}/**)`);
    // Tests that start a server need to listen on localhost, which the macOS sandbox blocks by default.
    if (config.sandbox_local_binding !== false) sandbox.network = { ...sandbox.network, allowLocalBinding: true };
  }
  const file = join(LOGS, `${ticket.id}.settings.json`);
  const session = { permissions: { allow: [...new Set(allow)], deny: [...new Set(deny)] } };
  if (template.attribution) session.attribution = template.attribution;
  if (sandbox) session.sandbox = sandbox;
  if (sandbox && template.sandbox_env) session.env = fillAll(template.sandbox_env);
  writeFileSync(file, JSON.stringify(session, null, 2) + '\n');
  return { file, sandboxed: Boolean(sandbox) };
}

const active = new Map();

// B8 step 3: one headless session per ticket.
function launch(ticket, dir, local) {
  const sessionId = randomUUID();
  const budget = Number(ticket.budget_usd) || 0;
  const remaining = Math.max(budget - (Number(ticket.cost_usd) || 0), 0.05);
  const settings = sessionSettings(ticket, dir, local);
  const args = [
    '-p', `/factory:ticket ${ticket.id}`,
    '--output-format', 'stream-json', '--verbose',
    '--setting-sources', 'project,local',
    '--settings', settings.file,
    '--permission-mode', 'dontAsk',
    '--session-id', sessionId,
    ...(settings.sandboxed ? [] : ['--add-dir', TICKETS]),
    '--add-dir', LOGS,
    '--strict-mcp-config',
    '--model', config.main_model || 'claude-sonnet-5-5',
  ];
  if (config.codegraph && existsSync(join(dir, '.mcp.json'))) args.push('--mcp-config', join(dir, '.mcp.json'));
  if (budget > 0) args.push('--max-budget-usd', remaining.toFixed(2));
  if (process.env.FACTORY_PLUGIN_DIR) args.push('--plugin-dir', process.env.FACTORY_PLUGIN_DIR);
  const env = {
    ...process.env,
    FACTORY_TICKET: ticket.id,
    FACTORY_HOME: HOME,
    FACTORY_SESSION_ID: sessionId,
    FACTORY_WORKTREE: dir,
    FACTORY_BASE_BRANCH: baseBranch(),
    FACTORY_BASE_REF: baseRef(),
    FACTORY_LOCAL: local ? '1' : '0',
    GIT_EDITOR: 'true',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS || '7200000',
  };
  const logFile = join(LOGS, `${ticket.id}.log`);
  const offset = existsSync(logFile) ? statSync(logFile).size : 0;
  const fd = openSync(logFile, 'a');
  const child = spawn(CLAUDE, args, { cwd: dir, env, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  const run = { child, sessionId, logFile, offset, started: Date.now(), paused: false, budget: budget > 0 ? remaining : 0 };
  run.done = new Promise((done) => child.on('exit', (code) => done(code ?? 1)));
  return run;
}

// Keeps the documented session totals next to usage.csv, for the report cross-check.
function saveResult(ticket, run) {
  const text = readFileSync(run.logFile, 'utf8').slice(run.offset);
  const result = text
    .split('\n')
    .reverse()
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .find((event) => event?.type === 'result');
  if (!result) return null;
  const summary = {
    ticket_id: ticket.id,
    session_id: result.session_id ?? run.sessionId,
    subtype: result.subtype,
    is_error: result.is_error,
    total_cost_usd: result.total_cost_usd,
    duration_ms: result.duration_ms,
    num_turns: result.num_turns,
    model_usage: result.modelUsage,
  };
  writeFileSync(join(LOGS, `${ticket.id}.results.jsonl`), JSON.stringify(summary) + '\n', { flag: 'a' });
  return summary;
}

async function runTicket(ticket, slot, local) {
  const before = ticket.status;
  const budget = Number(ticket.budget_usd) || 0;
  if (budget > 0 && (Number(ticket.cost_usd) || 0) >= budget) {
    needsHuman(ticket, `budget reached: cost_usd ${ticket.cost_usd} is at or over budget_usd ${ticket.budget_usd}. Raise budget_usd and set status to ready to continue.`);
    return board();
  }
  if ((Number(ticket.loop_count) || 0) >= GATE_ROUNDS) {
    needsHuman(ticket, `the QC gate failed ${GATE_ROUNDS} rounds (loop_count ${ticket.loop_count}). Fix the cause, then set loop_count to 0 and status to ready to try again.`);
    return board();
  }
  const dir = prepare(ticket, slot, local);
  if (!dir) return board();
  say(`${ticket.id} (${ticket.line}) starts in slot ${slot}: ${dir}`);
  const run = launch(parseTicket(ticket.file), dir, local);
  active.set(ticket.id, run);
  board();
  const code = await run.done;
  active.delete(ticket.id);
  const result = saveResult(ticket, run);
  const after = parseTicket(ticket.file);
  say(`${ticket.id} session ended: exit ${code}, status ${after.status}, cost ${result?.total_cost_usd ?? '?'} USD`);
  if (!run.paused && (Number(after.loop_count) || 0) >= GATE_ROUNDS && !['needs-human', 'pr-open', ...DONE].includes(after.status)) {
    needsHuman(after, `the QC gate failed ${GATE_ROUNDS} rounds (loop_count ${after.loop_count}).`);
    return board();
  }
  if (!run.paused && (LIVE.has(after.status) || (after.status === before && ['ready', 'stale'].includes(after.status)))) {
    const spent = Number(result?.total_cost_usd) || 0;
    if (result?.subtype === 'error_max_budget_usd' || (run.budget && spent >= 0.9 * run.budget)) {
      needsHuman(after, `budget reached: the session spent ${spent.toFixed(4)} USD of the ${run.budget.toFixed(2)} USD left. Raise budget_usd and set status to ready to continue.`);
    } else {
      const why = result?.subtype && result.subtype !== 'success' ? ` (${result.subtype})` : '';
      needsHuman(after, `the session ended with status ${after.status} and exit code ${code}${why}. Read factory/logs/${ticket.id}.log.`);
    }
  }
  board();
}

function changedFiles(id) {
  const t = tickets().find((x) => x.id === id);
  const dir = join(WORKTREES, id);
  const files = new Set(list(t?.files_changed));
  if (existsSync(dir)) {
    const r = git(['diff', '--name-only', `${baseRef()}...HEAD`], dir);
    if (r.ok) for (const file of r.out.split('\n').filter(Boolean)) files.add(file);
  }
  return files;
}

// B8 step 4: pause the later of two running tickets that touch the same file.
function checkOverlap() {
  const running = [...active.entries()].filter(([, run]) => run.child).sort((a, b) => a[1].started - b[1].started);
  for (let i = 0; i < running.length; i++) {
    for (let j = i + 1; j < running.length; j++) {
      const [earlier] = running[i];
      const [later, run] = running[j];
      if (run.paused) continue;
      const mine = changedFiles(later);
      const shared = [...changedFiles(earlier)].filter((file) => mine.has(file));
      if (!shared.length) continue;
      run.paused = true;
      run.child.kill('SIGTERM');
      const t = tickets().find((x) => x.id === later);
      update(t, { status: 'ready', depends_on: [...new Set([...list(t.depends_on), earlier])] }, {
        workLog: `- run.sh ${stamp()}: paused, overlaps ${earlier} on ${shared.join(', ')}. Resumes after ${earlier} merges.`,
      });
      say(`${later} paused: overlaps ${earlier} on ${shared.join(', ')}`);
    }
  }
}

async function sequential(local) {
  // A sandboxed session cannot write BOARD.md in the main checkout, so run.sh refreshes it while the session runs.
  const timer = setInterval(board, WATCH_MS);
  for (;;) {
    syncMerges();
    const all = tickets();
    const next = all.find((t) => startable(t, all, []));
    if (!next) break;
    await runTicket(next, 1, local);
  }
  clearInterval(timer);
  board();
  say('no startable ticket left');
}

async function parallel(local) {
  const slots = new Set();
  const runs = new Set();
  const fill = () => {
    const all = tickets();
    for (const t of all) {
      if (slots.size >= SLOTS) break;
      if (active.has(t.id) || !startable(t, all, [...active.keys()])) continue;
      const slot = [...Array(SLOTS).keys()].map((n) => n + 1).find((n) => !slots.has(n));
      slots.add(slot);
      active.set(t.id, { started: Date.now(), paused: false });
      const run = runTicket(t, slot, local).finally(() => {
        slots.delete(slot);
        active.delete(t.id);
        runs.delete(run);
      });
      runs.add(run);
    }
  };
  syncMerges();
  fill();
  const timer = setInterval(() => {
    checkOverlap();
    syncMerges();
    fill();
    board();
  }, WATCH_MS);
  while (runs.size) {
    await Promise.race(runs);
    fill();
  }
  clearInterval(timer);
  board();
  say('no startable ticket left');
}

function board() {
  const all = tickets();
  const count = (statuses) => all.filter((t) => statuses.includes(t.status)).length;
  const lines = ['# Factory board', '', `Generated ${stamp()} by factory/run.sh. ${COLUMNS.map(([name, s]) => `${name}: ${count(s)}`).join('. ')}.`, ''];
  for (const [name, statuses] of COLUMNS) {
    const column = all.filter((t) => statuses.includes(t.status));
    if (name === 'Awaiting Merge') column.sort((a, b) => (LINE_ORDER[a.line] ?? 9) - (LINE_ORDER[b.line] ?? 9) || a.id.localeCompare(b.id));
    lines.push(`## ${name} (${column.length})`, '');
    if (!column.length) {
      lines.push('None.', '');
      continue;
    }
    lines.push('| id | line | title | step | loops | cost USD | PR |', '|---|---|---|---|---|---|---|');
    for (const t of column) {
      const id = `[[${t.id}]]${t.status === 'stale' ? ' stale' : ''}`;
      lines.push(`| ${id} | ${cell(t.line)} | ${cell(t.title)} | ${cell(currentStep(t))} | ${t.loop_count || 0} | ${(Number(t.cost_usd) || 0).toFixed(2)} | ${prLink(t)} |`);
    }
    lines.push('');
  }
  writeAtomic(join(F, 'BOARD.md'), lines.join('\n'));
}

function status() {
  syncMerges();
  const rows = tickets()
    .filter((t) => !t.archived)
    .map((t) => [t.id, t.line, t.status, currentStep(t), t.loop_count || 0, elapsed(t), (Number(t.cost_usd) || 0).toFixed(2), t.pr || '']);
  printTable(['id', 'line', 'status', 'step', 'loops', 'elapsed', 'cost USD', 'PR'], rows);
}

function printTable(header, rows) {
  const widths = header.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((v, i) => String(v).padEnd(widths[i])).join('  ').trimEnd();
  console.log(line(header));
  for (const r of rows) console.log(line(r));
  if (!rows.length) console.log('(none)');
}

function readCsv(file) {
  if (!existsSync(file)) return [];
  const [header, ...rows] = readFileSync(file, 'utf8').trim().split('\n');
  const keys = header.split(',');
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((v, i) => [keys[i], v])));
}

function report() {
  const rows = readCsv(join(F, 'usage.csv'));
  const lineOf = new Map(tickets().map((t) => [t.id, t.line]));
  const tokens = (r) => ['input', 'output', 'cache_read', 'cache_create'].reduce((sum, k) => sum + (Number(r[k]) || 0), 0);
  const group = (keyOf) => {
    const groups = new Map();
    for (const r of rows) {
      const key = keyOf(r);
      const g = groups.get(key) ?? { key, input: 0, output: 0, cache_read: 0, cache_create: 0, tokens: 0, cost: 0 };
      for (const k of ['input', 'output', 'cache_read', 'cache_create']) g[k] += Number(r[k]) || 0;
      g.tokens += tokens(r);
      g.cost += Number(r.cost_usd) || 0;
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => b.cost - a.cost);
  };
  const show = (title, groups) => {
    console.log(`\n${title}`);
    printTable(['key', 'input', 'output', 'cache read', 'cache create', 'tokens', 'cost USD'], groups.map((g) => [g.key, g.input, g.output, g.cache_read, g.cache_create, g.tokens, g.cost.toFixed(4)]));
  };
  show('Per ticket', group((r) => r.ticket_id));
  show('Per agent', group((r) => r.agent));
  show('Per line', group((r) => lineOf.get(r.ticket_id) ?? 'unknown'));
  show('Top 3 most expensive agent runs', group((r) => `${r.ticket_id} ${r.agent} ${r.agent_id}`).slice(0, 3));

  const sessions = [];
  for (const name of existsSync(LOGS) ? readdirSync(LOGS) : []) {
    if (!name.endsWith('.results.jsonl')) continue;
    for (const line of readFileSync(join(LOGS, name), 'utf8').split('\n').filter(Boolean)) sessions.push(JSON.parse(line));
  }
  console.log('\nCross-check against the totals Claude Code reported (claude -p total_cost_usd)');
  printTable(
    ['ticket', 'session', 'reported USD', 'usage.csv USD', 'difference'],
    sessions.map((s) => {
      const counted = rows.filter((r) => r.session_id === s.session_id).reduce((sum, r) => sum + (Number(r.cost_usd) || 0), 0);
      const reported = Number(s.total_cost_usd) || 0;
      const diff = reported ? `${(((counted - reported) / reported) * 100).toFixed(1)}%` : 'n/a';
      return [s.ticket_id, s.session_id, reported.toFixed(4), counted.toFixed(4), diff];
    }),
  );
  console.log('\nViewers: npx ccusage session | npx ccost --per session --per subagent | npx cc-token-usage --format html');
}

function cleanup() {
  for (const t of tickets()) {
    if (!DONE.has(t.status)) continue;
    const runtimeCopy = join(TICKETS, `${t.id}.md`);
    if (t.archived && existsSync(runtimeCopy)) {
      rmSync(runtimeCopy);
      say(`${t.id}: removed the runtime copy, the archive holds the ticket`);
    }
    const dir = join(WORKTREES, t.id);
    const slot = /slot-(\d+)/.exec(t.database ?? '')?.[1];
    if (existsSync(dir) && config.slot_teardown_command && slot) {
      const r = shell(fillSlot(config.slot_teardown_command, slot, t.port ?? ''), dir);
      say(r.ok ? `${t.id}: slot ${slot} torn down` : `${t.id}: slot ${slot} teardown failed: ${tail(r, 3)}`);
    }
    if (existsSync(dir)) {
      const r = git(['worktree', 'remove', '--force', dir]);
      say(r.ok ? `${t.id}: removed ${dir}` : `${t.id}: could not remove ${dir}: ${r.err}`);
    }
    if (git(['rev-parse', '--verify', '--quiet', `refs/heads/factory/${t.id}`]).ok) {
      const r = git(['branch', '-D', `factory/${t.id}`]);
      say(r.ok ? `${t.id}: deleted branch factory/${t.id}` : `${t.id}: ${r.err}`);
    }
  }
  git(['worktree', 'prune']);
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['.obsidian', 'logs', 'seeds'].includes(entry.name)) out.push(...walk(path));
    } else out.push(path);
  }
  return out;
}

// B6.6 link check. It checks the checkout this copy of run.sh lives in, so a retro worktree can check its own branch.
function memcheck() {
  const root = process.env.FACTORY_CHECKOUT || HOME;
  const factoryDir = join(root, 'factory');
  const errors = [];
  const files = walk(factoryDir).filter((p) => p.endsWith('.md'));
  const byName = new Map();
  for (const path of files) {
    const name = basename(path, '.md');
    byName.set(name, [...(byName.get(name) ?? []), path]);
  }
  const leftover = (paths) => paths.length === 2 && paths.some((p) => p.startsWith(join(factoryDir, 'tickets') + '/')) && paths.some((p) => p.startsWith(join(factoryDir, 'archive') + '/'));
  for (const [name, paths] of byName) {
    if (paths.length > 1 && !leftover(paths)) errors.push(`two files share the name ${name}.md: ${paths.map((p) => p.slice(root.length + 1)).join(', ')}`);
  }
  const linksIn = (path) => {
    const text = readFileSync(path, 'utf8')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\n]*`/g, '')
      .replace(/<[^<>\n]*>/g, '');
    return [...text.matchAll(/\[\[([^\]|#\n]+)(?:[#|][^\]\n]*)?\]\]/g)].map((m) => m[1].trim());
  };
  // The board lists runtime tickets, which git ignores, so a fresh checkout such as a retro worktree has no file for them.
  const runtimeTicket = (path, link) => path === join(factoryDir, 'BOARD.md') && /^T-\d+$/.test(link);
  for (const path of files) {
    if (path === join(factoryDir, 'tickets', '_TEMPLATE.md')) continue;
    for (const link of linksIn(path)) {
      if (!byName.has(link) && !runtimeTicket(path, link)) errors.push(`${path.slice(root.length + 1)} links [[${link}]], which has no file under factory/`);
    }
  }
  const memory = join(factoryDir, 'memory');
  const index = join(memory, 'INDEX.md');
  const notes = existsSync(memory) ? readdirSync(memory).filter((n) => n.endsWith('.md') && n !== 'INDEX.md').map((n) => basename(n, '.md')) : [];
  const listed = existsSync(index) ? linksIn(index) : [];
  if (notes.length && !existsSync(index)) errors.push('factory/memory/INDEX.md is missing');
  for (const note of notes) if (!listed.includes(note)) errors.push(`factory/memory/${note}.md is missing from INDEX.md`);
  for (const link of listed) if (!notes.includes(link)) errors.push(`INDEX.md lists [[${link}]], which is not in factory/memory/`);
  if (errors.length) {
    for (const error of errors) console.error(`memcheck: ${error}`);
    process.exit(1);
  }
  console.log(`memcheck: ${notes.length} notes, ${files.length} files, all links resolve`);
}

const [command, ...rest] = process.argv.slice(2).filter((arg) => arg !== '-');
const local = rest.includes('--local');
process.on('SIGINT', () => {
  for (const [id, run] of active) {
    if (!run.child) continue;
    run.paused = true;
    run.child.kill('SIGTERM');
    needsHuman(tickets().find((t) => t.id === id), 'run.sh was interrupted while the session ran');
  }
  process.exit(130);
});

switch (command) {
  case 'sequential':
    await sequential(local);
    break;
  case 'parallel':
    await parallel(local);
    break;
  case 'status':
    status();
    break;
  case 'board':
    board();
    break;
  case 'report':
    report();
    break;
  case 'cleanup':
    cleanup();
    break;
  case 'memcheck':
    memcheck();
    break;
  default:
    console.error('usage: factory/run.sh sequential [--local] | parallel [--local] | status | board | report | cleanup | memcheck');
    process.exit(2);
}
FACTORY_JS
