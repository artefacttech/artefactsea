#!/bin/sh
# factory/run.sh from the factory plugin {{VERSION}}. /factory:init copies it from the plugin's templates/run.sh.
# Do not edit it in a project: /factory:init --upgrade replaces it. FACTORY_BUILD.md B8 is its specification.
#
# Usage: factory/run.sh sequential [--local] | parallel [--local] | watch [--local] | retro <id> | status | events | top | follow <id> | monitor | board | report | cleanup | memcheck | pr <verb>
#        factory/run.sh watch [--interval <seconds>] [--local] [--once] | watch --print-launchd
#        factory/run.sh retro <ticket id>
#        factory/run.sh events [--ticket <id>] [--since <ISO time>] [--json]
#        factory/run.sh pr create --base <branch> --head <branch> --title <title> --body-file <file>
#        factory/run.sh pr view <branch or PR URL> | pr checks <branch or PR URL> | pr comments <branch or PR URL> | pr repo
#        factory/run.sh inbox [--json] | review <id>
#        factory/run.sh resume <id> [--budget <usd>] [--add-budget <usd>] [--note <text>] [--reset-loops]
#        factory/run.sh split <id> --criteria AC2[,AC3] [--title <title>] [--line bug|small|feature] [--status ready|needs-human] [--reason <text>]
#        factory/run.sh approve <id> | digest [--since <ISO time>] | autonomy [--since <ISO time>] [--json]
#        factory/run.sh open <id> [--here] | console | doctor [options]
#        factory/run.sh env need <postgres|mysql|redis|mongo> (a ticket session) | env status [<id>]
#
# The pr verbs are the only way agents and skills reach the git host. No pr verb merges, closes, approves or deletes.
# Exit codes of the pr verbs: 0 done, 1 no pull request, 2 a usage, configuration or host error such as a network failure.
# approve is the person's one-command merge of an open PR, local or on the host. watch merges by the merge policy, the
# config's merge block (manual by default). A host PR merges with the host's own merge through the adapter of its git
# host. No pr verb exposes the host merge.
# watch, retro, resume, split, approve, open and console are for a person. They refuse to run inside a factory session.
# resume, split, review, approve and open exit 1 when the ticket's state refuses the request, and 2 on a usage error.
#
# Environment for plugin owners and tests: FACTORY_CLAUDE (claude binary), FACTORY_PLUGIN_DIR (load the plugin
# from a folder), FACTORY_BASE_BRANCH (branch tickets start from, default: config default_branch, or the local
# factory/init branch while the default branch has no factory/run.sh),
# FACTORY_WATCH_SECONDS (overlap and merge check interval, default 120), FACTORY_BITBUCKET_API (Bitbucket Cloud
# API base, default https://api.bitbucket.org/2.0), FACTORY_TMUX (tmux binary for open and console).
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
# top, follow and monitor show the agents at work. factory/monitor.mjs holds them: they need the terminal on stdin.
# doctor checks the repository and this machine. factory/doctor.mjs holds it.
case "$1" in
  top | follow | monitor) exec node "$(dirname "$0")/monitor.mjs" "$@" ;;
  doctor) exec node "$(dirname "$0")/doctor.mjs" "$@" ;;
esac
exec node --input-type=module - "$@" <<'FACTORY_JS'
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const HOME = process.env.FACTORY_HOME;
const F = join(HOME, 'factory');
const TICKETS = join(F, 'tickets');
const ARCHIVE = join(F, 'archive');
const LOGS = join(F, 'logs');
// One JSON file per running session (<ticket id>.json or retro-<id>.json) and the watcher's state. Sessions cannot write here.
const SESSIONS = join(F, '.sessions');
const STATE_FILE = join(SESSIONS, 'watch-state.json');
// factory/confine.mjs runs the code of a ticket branch in an OS sandbox. Without it no such code runs.
const confine = await import(pathToFileURL(join(F, 'confine.mjs')).href).catch(() => null);
// factory/services.mjs holds the service table and the ladder of `run.sh env need`. Without it no service starts.
const services = await import(pathToFileURL(join(F, 'services.mjs')).href).catch(() => null);
const EVENTS = join(LOGS, 'events.jsonl');
// One folder per project: projects that share a parent folder would otherwise collide on ticket ids.
const WORKTREES = resolve(HOME, '..', 'factory-worktrees', basename(HOME));
const CLAUDE = process.env.FACTORY_CLAUDE || 'claude';
const WATCH_MS = Number(process.env.FACTORY_WATCH_SECONDS || 120) * 1000;
const DONE = new Set(['merged', 'done']);
const LIVE = new Set(['running', 'qc-gate']);
// The QC gate stops a ticket after this many failed rounds (loop_count). The guard hook enforces it inside a session.
// A PR feedback round counts as a failed round too.
const GATE_ROUNDS = 3;
// Board columns. A pr-open ticket waits in "Awaiting CI" while its checks run, so "Awaiting Merge" holds only green PRs.
const COLUMNS = [
  ['To Do', (t) => t.status === 'ready'],
  ['In Progress', (t) => t.status === 'running'],
  ['In Review (QC)', (t) => t.status === 'qc-gate'],
  ['Awaiting CI', (t) => t.status === 'pr-open' && t.ci === 'pending'],
  ['Awaiting Merge', (t) => (t.status === 'pr-open' && t.ci !== 'pending') || t.status === 'stale'],
  ['Blocked', (t) => t.status === 'needs-human'],
  ['Done', (t) => DONE.has(t.status)],
];
const LINE_ORDER = { bug: 0, small: 1, feature: 2 };
// One watcher per checkout and one retro at a time. Each lock file holds the owner's pid and process start time,
// so a dead owner's lock is taken over even when the system gave its pid to another process.
const WATCH_LOCK = join(F, '.watch.lock');
const RETRO_LOCK = join(F, '.retro.lock');
// Tracked files that run.sh and the usage hook change during runs. The checkout sync handles them; any other change stops it.
const RUNTIME_FILES = ['factory/BOARD.md', 'factory/usage.csv'];
// After this many failed host checks in a row the watcher notifies once. Its host checks back off up to 30 minutes.
const HOST_DOWN_AFTER = 3;
const HOST_BACKOFF_CAP_MS = 30 * 60 * 1000;
const isUrl = (value) => /^https?:\/\//.test(value || '');

const readConfig = () => JSON.parse(readFileSync(join(F, 'config.json'), 'utf8'));
let config;
let SLOTS;
// The OS sandbox around Bash in ticket sessions. On unless config.json sets "sandbox": false.
let SANDBOX;
function applyConfig(next) {
  config = next;
  SLOTS = Number(config.slots?.count ?? 3);
  SANDBOX = config.sandbox !== false;
}
applyConfig(readConfig());
mkdirSync(LOGS, { recursive: true });

const stamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
// watch sets this, so every event also lands in factory/logs/watch.log. One line per event.
let eventLog = null;
// inbox --json sets this: log lines go to stderr, so stdout holds only the JSON.
let quiet = false;
function say(message) {
  const line = `[factory ${stamp()}] ${String(message).replace(/\s*\n\s*/g, ' | ')}`;
  (quiet ? console.error : console.log)(line);
  if (eventLog) appendFileSync(eventLog, `${line}\n`);
}
// Logs a message under a key only when it differs from the last one, so a waiting watcher does not repeat itself each tick.
const lastNote = new Map();
function note(key, message) {
  if (lastNote.get(key) === message) return;
  lastNote.set(key, message);
  if (message) say(message);
}
const tail = (r, n = 20) => `${r.out}\n${r.err}`.trim().split('\n').slice(-n).join('\n');

// The structured event log, factory/logs/events.jsonl: one JSON object per line with the keys time, event, ticket,
// status, cost_usd and detail. `run.sh events` reads it. message is the watch.log line, '' for none.
function event(name, { ticket = '', status = '', cost_usd = null, detail = '', message = null } = {}) {
  const cost = cost_usd === null || cost_usd === undefined || cost_usd === '' || !Number.isFinite(Number(cost_usd)) ? null : Number(Number(cost_usd).toFixed(4));
  const entry = { time: stamp(), event: name, ticket: ticket ?? '', status: status ?? '', cost_usd: cost, detail: String(detail ?? '') };
  try {
    appendFileSync(EVENTS, `${JSON.stringify(entry)}\n`);
  } catch (error) {
    console.error(`factory/run.sh: could not write ${EVENTS}: ${error.message}`);
  }
  if (message !== '') say(message ?? `${name}${ticket ? ` ${ticket}` : ''}: ${entry.detail}`);
}

function sh(command, args, options = {}) {
  const r = spawnSync(command, args, { cwd: HOME, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  return { ok: r.status === 0, code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? r.error?.message ?? '').trim() };
}
// No git hook runs in run.sh's own git commands. A relative core.hooksPath, such as husky's, takes the hooks from the
// worktree the command runs in, and a ticket's worktree holds what its session wrote.
const git = (args, cwd = HOME) => sh('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd });
const shell = (command, cwd, env = {}) => sh('/bin/sh', ['-c', command], { cwd, env: { ...process.env, ...env } });

function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

// A YAML scalar without its quotes. A session may write pr: "local: factory/logs/T-001-pr.md".
const unquote = (value) => (/^"[^]*"$|^'[^]*'$/.test(value) && value.length > 1 ? value.slice(1, -1) : value);

// Ticket files: YAML frontmatter with scalar values and flow lists, then markdown sections.
function parseTicket(file) {
  const text = readFileSync(file, 'utf8');
  const end = text.indexOf('\n---', 4);
  const fields = {};
  if (text.startsWith('---\n') && end > 0) {
    for (const line of text.slice(4, end).split('\n')) {
      const match = /^([a-z_]+):[ \t]*(.*)$/.exec(line);
      if (!match) continue;
      let value = unquote(match[2].trim());
      if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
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
  if (notes.feedback) text = setSection(text, 'PR feedback', notes.feedback, true);
  if (notes.workLog) text = setSection(text, 'Work log', notes.workLog, true);
  writeAtomic(ticket.file, text);
  if ('status' in fields) {
    const sync = join(F, 'integrations', 'board_sync.sh');
    if (existsSync(sync)) sh(sync, [ticket.id]);
  }
}

// Every needs-human reason has the form "Question: ... Recommended: ... Other options: ..." on one line, so a person
// sees what to decide and a notification carries all of it. details (command output) goes into the ticket only.
function attention({ question, recommended, options, details = '' }) {
  if (!question || !recommended || !options) throw new Error('a needs-human reason needs a question, a recommended action and other options');
  const line = `Question: ${question} Recommended: ${recommended} Other options: ${options}`.replace(/\s*\n\s*/g, ' ');
  return { line, text: details ? `${line}\n\n${details}` : line };
}

function needsHuman(ticket, reason, fields = {}) {
  const { line, text } = attention(reason);
  update(ticket, { status: 'needs-human', ...fields }, { needsHuman: `${text}\n(run.sh, ${stamp()})` });
  const now = parseTicket(ticket.file);
  event('needs-human', { ticket: ticket.id, status: 'needs-human', cost_usd: now.cost_usd, detail: line, message: `${ticket.id} needs a human: ${line}` });
  notify('needs-human', { id: ticket.id, status: 'needs-human', reason: line, url: isUrl(now.pr) ? now.pr : '' });
}

// The first line of a ticket section, without the template's <placeholder> text.
function sectionLine(text, name) {
  const match = new RegExp(`\\n## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(text);
  return (match?.[1] ?? '').split('\n').map((line) => line.trim()).find((line) => line && !/^<.*>$/.test(line)) ?? '';
}

// config.json notify_command runs through /bin/sh with the event in its environment. The values are never put into
// the command text, so a reason or a URL cannot inject a command. A failure is logged and never stops the factory.
function notify(kind, { id = '', status = '', reason = '', url = '' } = {}) {
  desktopNotify(kind, { id, reason, url });
  const command = String(config.notify_command ?? '').trim();
  if (!command) return;
  const r = spawnSync('/bin/sh', ['-c', command], {
    cwd: HOME,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, FACTORY_EVENT: kind, FACTORY_TICKET_ID: id, FACTORY_STATUS: status, FACTORY_REASON: String(reason).slice(0, 4000), FACTORY_URL: url },
  });
  if (r.status !== 0) {
    const why = r.error ? r.error.code ?? r.error.message : `exit ${r.status ?? r.signal}`;
    const detail = `notify_command failed for ${kind} ${id}: ${why} ${`${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' ')}`.trim();
    event('notify-failed', { ticket: id, status, detail, message: detail });
  }
}

// ---------- Desktop notifications: the engineer's own machine says when the factory needs a person ----------

// The events that wait for a person. desktop_notify "attention" (the default) shows only these, "all" every event.
const ATTENTION_EVENTS = new Set(['needs-human', 'merge-held', 'budget-cap', 'host-down', 'retro-failed']);
const DESKTOP_TITLES = {
  'needs-human': (id) => `${id} needs you`,
  'merge-held': (id) => `${id} waits for your approval`,
  'budget-cap': () => 'the daily budget is reached',
  'host-down': () => 'the git host does not answer',
  'host-up': () => 'the git host answers again',
  'retro-failed': (id) => `the retro of ${id} failed`,
  'pr-opened': (id) => `${id} opened its PR`,
  'pr-ready': (id) => `the PR of ${id} is ready`,
  'retro-pr-opened': (id) => `the retro of ${id} opened its PR`,
  merged: (id) => `${id} is merged`,
  'auto-merged': (id) => `${id} was merged by the factory`,
};

function desktopMode() {
  const value = process.env.FACTORY_DESKTOP_NOTIFY ?? config.desktop_notify ?? 'attention';
  if (value === false || value === 'off') return 'off';
  return value === 'all' ? 'all' : 'attention';
}

// wsl is Linux inside Windows: the toast goes through powershell.exe, as on Windows itself.
function desktopPlatform() {
  if (process.env.FACTORY_NOTIFY_PLATFORM) return process.env.FACTORY_NOTIFY_PLATFORM;
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  if (existsSync('/proc/version') && /microsoft/i.test(readFileSync('/proc/version', 'utf8'))) return 'wsl';
  return 'linux';
}

function onPath(name) {
  return (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, name)));
}

// The file a click on the notification opens: a terminal that shows the inbox. Sessions cannot write in factory/.sessions.
function inboxLauncher() {
  const file = join(SESSIONS, 'inbox.command');
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
  const text = `#!/bin/sh\ncd ${quote(HOME)} && exec factory/run.sh inbox\n`;
  mkdirSync(SESSIONS, { recursive: true });
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text, { mode: 0o755 });
  return file;
}

// The program and arguments that show one notification. The title and the body are arguments or quoted literals,
// never script text, so a reason cannot inject a command. Returns null when the machine has nothing to show it with.
function desktopCommand(platform, { title, body, group }) {
  if (platform === 'macos') {
    // terminal-notifier can open the inbox on a click. AppleScript's own notification cannot.
    if (onPath('terminal-notifier')) {
      const launcher = inboxLauncher();
      return ['terminal-notifier', ['-title', title, '-message', body, '-group', group, '-execute', `open '${launcher.replaceAll("'", "'\\''")}'`]];
    }
    return ['osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, body]];
  }
  if (platform === 'windows' || platform === 'wsl') {
    const ps = (text) => `'${String(text).replaceAll("'", "''")}'`;
    const script = [
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
      '$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
      "$t = $x.GetElementsByTagName('text')",
      `$t.Item(0).AppendChild($x.CreateTextNode(${ps(title)})) | Out-Null`,
      `$t.Item(1).AppendChild($x.CreateTextNode(${ps(body)})) | Out-Null`,
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('factory').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
    ].join('\n');
    return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]];
  }
  if (platform === 'linux' && onPath('notify-send')) return ['notify-send', ['--app-name=factory', title, body]];
  return null;
}

// Shows the event on this machine. FACTORY_NOTIFY_LOG (tests) records what would run and runs nothing.
function desktopNotify(kind, { id = '', reason = '', url = '' } = {}) {
  const mode = desktopMode();
  if (mode === 'off' || (mode === 'attention' && !ATTENTION_EVENTS.has(kind))) return;
  const repo = basename(HOME);
  const title = `factory ${repo}: ${(DESKTOP_TITLES[kind] ?? (() => kind))(id)}`;
  const text = String(reason || url).replace(/\s+/g, ' ').trim();
  const answer = ATTENTION_EVENTS.has(kind) ? 'Answer with: factory/run.sh inbox' : '';
  const body = [text.length > 220 ? `${text.slice(0, 219)}…` : text, answer].filter(Boolean).join(' ') || kind;
  const platform = desktopPlatform();
  if (process.env.FACTORY_NOTIFY_LOG) {
    const made = desktopCommand(platform, { title, body, group: `factory-${repo}-${id || kind}` });
    appendFileSync(process.env.FACTORY_NOTIFY_LOG, JSON.stringify({ kind, platform, title, body, command: made?.[0] ?? null, args: made?.[1] ?? [] }) + '\n');
    return;
  }
  const made = desktopCommand(platform, { title, body, group: `factory-${repo}-${id || kind}` });
  if (!made) return note('desktop-notify', `no desktop notification: this ${platform} machine has no notifier. Install one, or set desktop_notify to "off" in factory/config.json.`);
  const r = spawnSync(made[0], made[1], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status !== 0) note('desktop-notify', `the desktop notification failed (${made[0]}): ${r.error ? r.error.code ?? r.error.message : `${r.stderr ?? ''}`.trim().split('\n').at(-1) || `exit ${r.status}`}`);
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

// The branch the person merges into: FACTORY_BASE_BRANCH or default_branch. The checkout sync follows it.
function defaultBranch() {
  return process.env.FACTORY_BASE_BRANCH || config.default_branch;
}

const refOf = (branch) => (git(['rev-parse', '--verify', '--quiet', `origin/${branch}`]).ok ? `origin/${branch}` : branch);
const hasRunSh = (ref) => git(['cat-file', '-e', `${ref}:factory/run.sh`]).ok;
// The branch /factory:init commits the factory files to. Tickets start from it until its PR is merged.
const INIT_BRANCH = 'factory/init';

// The branch tickets start from, and its ref. While the default branch has no factory/run.sh but the local
// factory/init branch has it, the init is not merged yet: tickets start from factory/init, so their worktrees hold
// the factory files. FACTORY_BASE_BRANCH turns the fallback off.
function baseInfo() {
  const branch = defaultBranch();
  const ref = refOf(branch);
  const plain = { branch, ref, fallback: false, configured: branch };
  if (process.env.FACTORY_BASE_BRANCH || hasRunSh(ref) || !hasRunSh(`refs/heads/${INIT_BRANCH}`)) return plain;
  note('base-fallback', `${ref} has no factory/run.sh yet: tickets start from the local branch ${INIT_BRANCH} until the init is merged`);
  return { branch: INIT_BRANCH, ref: INIT_BRANCH, fallback: true, configured: branch };
}

const baseBranch = () => baseInfo().branch;
const baseRef = () => baseInfo().ref;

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

// ---------- Git host adapter: the pr verbs ----------
// One result shape for every host: a PR is { url, state, number, mergeable } with state OPEN, MERGED or CLOSED and
// mergeable true, false (a conflict) or null (unknown, or not open). Checks are rows { name, url, outcome } with
// outcome pass, fail, pending or skip; checkState() turns them into { state, failed }. A comment is
// { id, author, path, line, body, resolved }. A host failure throws HostError. No PR is null, never an error.
// github and gitlab go through gh and glab, azure through az with the azure-devops extension. bitbucket and gitea
// go through their REST APIs with the credential git push uses, from `git credential fill`.

const HOSTS = ['github', 'gitlab', 'bitbucket', 'azure', 'gitea'];
const STATE_ORDER = ['OPEN', 'MERGED', 'CLOSED'];
// Users that mark a Bitbucket access token, which the REST API takes as a Bearer token.
const BEARER_USERS = new Set(['x-token-auth', 'x-bitbucket-api-token-auth']);
// Azure DevOps rejects longer pull request descriptions.
const AZURE_DESCRIPTION_MAX = 4000;
const MAX_PAGES = 50;

class HostError extends Error {}

function originUrl() {
  // The configured value, before url.<base>.insteadOf rewrites it: ssh host aliases and rewrites hide the real host.
  const r = git(['config', '--get', 'remote.origin.url']);
  if (!r.ok || !r.out) throw new HostError('the repository has no remote "origin".');
  return r.out;
}

// Splits a remote URL into scheme, host and path segments. Takes https://, ssh:// and the scp form user@host:path.
function splitRemote(url) {
  let scheme;
  let host;
  let raw;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    let u;
    try {
      u = new URL(url);
    } catch {
      throw new HostError(`cannot read the origin URL ${url}.`);
    }
    scheme = u.protocol.slice(0, -1).toLowerCase();
    host = u.host;
    raw = u.pathname;
  } else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(url);
    if (!scp) throw new HostError(`cannot read a host and repository from the origin URL ${url}.`);
    scheme = 'ssh';
    host = scp[1];
    raw = scp[2];
  }
  const segments = raw
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  host = host.toLowerCase();
  return { scheme, host, hostname: host.replace(/:\d+$/, ''), segments };
}

// The web origin of the host, with a path for a host served below one, such as https://example.com/gitea.
function webBase(remote, base, prefix = []) {
  if (base) return base;
  if (remote.scheme === 'https' || remote.scheme === 'http') return [`${remote.scheme}://${remote.host}`, ...prefix].join('/');
  return `https://${remote.hostname}`;
}

// What the adapter reads from config.json and the origin remote. `run.sh pr repo` prints it.
function hostRepo() {
  const kind = config.git_host;
  if (!HOSTS.includes(kind)) throw new HostError(`git_host in factory/config.json is "${kind ?? ''}". Use one of: ${HOSTS.join(', ')}.`);
  const remote = splitRemote(originUrl());
  let base = null;
  if (config.git_host_url) {
    try {
      base = new URL(String(config.git_host_url)).href.replace(/\/+$/, '');
    } catch {
      throw new HostError(`git_host_url "${config.git_host_url}" in factory/config.json is not a URL.`);
    }
  }
  // A base URL with a path, such as https://example.com/gitea, prefixes the repository path of an https remote.
  const basePath = base ? new URL(base).pathname.split('/').filter(Boolean) : [];
  const segs = basePath.length && basePath.every((s, i) => remote.segments[i] === s) ? remote.segments.slice(basePath.length) : remote.segments;
  const need = (ok, form) => {
    if (!ok) throw new HostError(`the origin URL does not have the ${form} form that git_host ${kind} needs.`);
  };
  if (kind === 'github' || kind === 'gitea') {
    need(segs.length >= 2, 'owner/repository');
    const web = webBase(remote, base, segs.slice(0, -2));
    return { kind, web, host: new URL(web).host, owner: segs.at(-2), repo: segs.at(-1) };
  }
  if (kind === 'gitlab') {
    need(segs.length >= 2, 'group/project');
    const web = webBase(remote, base);
    return { kind, web, host: new URL(web).host, path: segs.join('/'), repo: segs.at(-1) };
  }
  if (kind === 'bitbucket') {
    if ((base ? new URL(base).hostname : remote.hostname) === 'bitbucket.org') {
      need(segs.length === 2, 'workspace/repository');
      const api = (process.env.FACTORY_BITBUCKET_API || 'https://api.bitbucket.org/2.0').replace(/\/+$/, '');
      return { kind, cloud: true, web: 'https://bitbucket.org', host: 'bitbucket.org', api, workspace: segs[0], repo: segs[1] };
    }
    // Data Center: https://host[/context]/scm/PROJECT/repo.git or ssh://git@host:7999/PROJECT/repo.git.
    const scm = segs.indexOf('scm');
    const http = remote.scheme.startsWith('http');
    need(http ? scm >= 0 && segs.length === scm + 3 : segs.length >= 2, 'PROJECT/repository');
    const web = webBase(remote, base, http ? segs.slice(0, scm) : []);
    const key = segs.at(-2);
    return { kind, cloud: false, web, host: new URL(web).host, project: key.startsWith('~') ? key : key.toUpperCase(), repo: segs.at(-1) };
  }
  // azure: https://dev.azure.com/{org}/{project}/_git/{repo}, https://{org}.visualstudio.com/{project}/_git/{repo},
  // git@ssh.dev.azure.com:v3/{org}/{project}/{repo}, and Azure DevOps Server https://host/tfs/{collection}/{project}/_git/{repo}.
  let org;
  let project;
  let repo;
  const at = remote.segments.indexOf('_git');
  if (at >= 0) {
    need(at + 1 < remote.segments.length, 'organization/project/_git/repository');
    repo = remote.segments[at + 1];
    if (remote.hostname === 'dev.azure.com') {
      org = `https://dev.azure.com/${encodeURIComponent(remote.segments[0])}`;
      project = at >= 2 ? remote.segments[at - 1] : repo;
    } else if (remote.hostname.endsWith('.visualstudio.com')) {
      org = `https://${remote.hostname}`;
      project = at >= 1 && remote.segments[at - 1] !== 'DefaultCollection' ? remote.segments[at - 1] : repo;
    } else {
      need(at >= 2, 'collection/project/_git/repository');
      project = remote.segments[at - 1];
      org = webBase(remote, null, remote.segments.slice(0, at - 1).map(encodeURIComponent));
    }
  } else {
    need(remote.segments[0] === 'v3' && remote.segments.length === 4, 'v3/organization/project/repository');
    const [, name, p, r] = remote.segments;
    org = remote.hostname === 'vs-ssh.visualstudio.com' ? `https://${name}.visualstudio.com` : `https://dev.azure.com/${encodeURIComponent(name)}`;
    project = p;
    repo = r;
  }
  if (base) org = base;
  return { kind, web: org, host: new URL(org).host, org, project, repo };
}

function pick(prs) {
  const rank = (p) => STATE_ORDER.indexOf(p.state);
  return [...prs].filter((p) => p && p.url).sort((a, b) => rank(a) - rank(b) || b.number - a.number)[0] ?? null;
}

// A PR URL on the configured host gives a number; anything else is a branch name.
function target(arg, repo) {
  if (!/^https?:\/\//i.test(arg)) return { branch: arg };
  let u;
  try {
    u = new URL(arg);
  } catch {
    throw new HostError(`${arg} is not a URL.`);
  }
  if (u.host.toLowerCase() !== repo.host.toLowerCase()) throw new HostError(`${arg} is not on the configured git host ${repo.host}.`);
  const path = decodeURIComponent(u.pathname).toLowerCase();
  if (!path.includes(`/${String(repo.repo).toLowerCase()}/`)) throw new HostError(`${arg} is not a pull request of the repository ${repo.repo}.`);
  const m = /\/(?:pull|pulls|pull-requests|merge_requests|pullrequest)\/(\d+)(?:\/|$)/.exec(u.pathname);
  if (!m) throw new HostError(`cannot read a pull request number from ${arg}.`);
  return { number: Number(m[1]) };
}

const NOT_FOUND = /\b404\b|not found|could not resolve|does not exist|no pull requests? found/i;

function cli(command, args, env = {}, { missingIsNull = false } = {}) {
  const r = spawnSync(command, args, { cwd: HOME, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error?.code === 'ENOENT') throw new HostError(`${command} is not installed. git_host ${config.git_host} needs it.`);
  if (r.status !== 0) {
    const why = `${r.stderr ?? ''}\n${r.stdout ?? ''}`.trim();
    if (missingIsNull && NOT_FOUND.test(why)) return null;
    throw new HostError(`${command} ${args.slice(0, 2).join(' ')} failed: ${why.split('\n').slice(-5).join('\n')}`);
  }
  return r.stdout ?? '';
}

function cliJson(command, args, env, options) {
  const out = cli(command, args, env, options);
  if (out === null) return null;
  try {
    return JSON.parse(out);
  } catch {
    throw new HostError(`${command} ${args.slice(0, 2).join(' ')} printed no JSON.`);
  }
}

const lastUrl = (text) => (String(text).match(/https?:\/\/\S+/g) ?? []).at(-1) ?? null;

// The CI state of a PR head from its check rows: FAILURE when one failed, PENDING when one still runs, SUCCESS when
// checks exist and none failed or runs (skipped ones included), NONE when the head has no checks.
function checkState(rows) {
  const failed = rows.filter((r) => r.outcome === 'fail').map((r) => ({ name: String(r.name || 'unnamed check'), url: String(r.url || '') }));
  const state = !rows.length ? 'NONE' : failed.length ? 'FAILURE' : rows.some((r) => r.outcome === 'pending') ? 'PENDING' : 'SUCCESS';
  return { state, failed };
}

// gh pr checks exits 8 while checks are pending and 1 when one failed, with the JSON on stdout either way.
function ghChecks(args, env) {
  const r = spawnSync('gh', args, { cwd: HOME, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error?.code === 'ENOENT') throw new HostError('gh is not installed. git_host github needs it.');
  try {
    const rows = JSON.parse(r.stdout ?? '');
    if (Array.isArray(rows)) return rows;
  } catch {}
  const why = `${r.stderr ?? ''}\n${r.stdout ?? ''}`.trim();
  if (/no checks reported/i.test(why)) return [];
  throw new HostError(`gh pr checks failed: ${why.split('\n').slice(-5).join('\n')}`);
}

const GH_BUCKETS = { pass: 'pass', fail: 'fail', cancel: 'fail', pending: 'pending', skipping: 'skip' };
const GH_REVIEW_THREADS =
  'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { isResolved comments(first: 100) { nodes { fullDatabaseId } } } } } } }';

function github(repo) {
  const env = { GH_HOST: repo.host, GH_PROMPT_DISABLED: '1' };
  const R = `--repo=${repo.host}/${repo.owner}/${repo.repo}`;
  const FIELDS = '--json=url,state,number,mergeable';
  const norm = (p) => {
    const state = String(p.state).toUpperCase();
    return { url: p.url, state, number: Number(p.number), mergeable: state === 'OPEN' ? { MERGEABLE: true, CONFLICTING: false }[p.mergeable] ?? null : null };
  };
  const get = (n) => {
    const p = cliJson('gh', ['pr', 'view', String(n), R, FIELDS], env, { missingIsNull: true });
    return p && norm(p);
  };
  return {
    create: ({ base, head, title, bodyFile }) => lastUrl(cli('gh', ['pr', 'create', R, `--base=${base}`, `--head=${head}`, `--title=${title}`, `--body-file=${bodyFile}`], env)),
    get,
    byBranch: (branch) => cliJson('gh', ['pr', 'list', R, `--head=${branch}`, '--state=all', FIELDS, '--limit=100'], env).map(norm),
    checks: (pr) => ghChecks(['pr', 'checks', String(pr.number), R, '--json=name,bucket,link'], env).map((c) => ({ name: c.name, url: c.link, outcome: GH_BUCKETS[c.bucket] ?? 'pending' })),
    // --match-head-commit makes GitHub refuse a branch that moved. gh deletes no branch without --delete-branch.
    merge: (pr, { method, sha }) => {
      cli('gh', ['pr', 'merge', String(pr.number), R, method === 'squash' ? '--squash' : '--merge', `--match-head-commit=${sha}`], env);
      const p = cliJson('gh', ['pr', 'view', String(pr.number), R, '--json=state,mergeCommit'], env);
      return { merged: String(p.state).toUpperCase() === 'MERGED', sha: p.mergeCommit?.oid ?? null };
    },
    comments: (n) => {
      const p = cliJson('gh', ['pr', 'view', String(n), R, '--json=comments,reviews'], env);
      const inline = cliJson('gh', ['api', `--hostname=${repo.host}`, `repos/${repo.owner}/${repo.repo}/pulls/${n}/comments?per_page=100`], env);
      // Review threads carry the resolved flag only in GraphQL. Inline comments match them by fullDatabaseId, a BigInt
      // that GraphQL sends as a string.
      const threads = cliJson('gh', ['api', 'graphql', `--hostname=${repo.host}`, '-F', `owner=${repo.owner}`, '-F', `name=${repo.repo}`, '-F', `number=${n}`, '-f', `query=${GH_REVIEW_THREADS}`], env);
      const resolved = new Set(
        (threads?.data?.repository?.pullRequest?.reviewThreads?.nodes ?? []).filter((t) => t.isResolved).flatMap((t) => (t.comments?.nodes ?? []).map((c) => String(c.fullDatabaseId))),
      );
      return [
        ...(p.reviews ?? []).map((r) => ({ id: r.id, author: r.author?.login, body: r.body, resolved: false })),
        ...inline.map((c) => ({ id: c.id, author: c.user?.login, path: c.path, line: c.line ?? c.original_line, body: c.body, resolved: resolved.has(String(c.id)) })),
        ...(p.comments ?? []).map((c) => ({ id: c.id, author: c.author?.login, body: c.body, resolved: false })),
      ];
    },
  };
}

// Pipeline states: https://docs.gitlab.com/api/pipelines/. canceled counts as failed: it never turns green on its own.
const GITLAB_PIPELINE = { success: 'pass', failed: 'fail', canceling: 'fail', canceled: 'fail', skipped: 'skip' };
// detailed_merge_status values that mean GitLab has not finished its mergeability check.
const GITLAB_CHECKING = new Set(['unchecked', 'checking', 'preparing', 'approvals_syncing']);

function gitlab(repo) {
  const env = { GITLAB_HOST: repo.host };
  const project = `projects/${encodeURIComponent(repo.path)}`;
  const api = (path, options) => cliJson('glab', ['api', `--hostname=${repo.host}`, path], env, options);
  const STATES = { opened: 'OPEN', locked: 'OPEN', merged: 'MERGED', closed: 'CLOSED' };
  const mergeable = (m) => {
    if (STATES[m.state] !== 'OPEN' || GITLAB_CHECKING.has(m.detailed_merge_status)) return null;
    if (m.has_conflicts === true || m.detailed_merge_status === 'conflict') return false;
    return m.has_conflicts === false ? true : null;
  };
  const norm = (m) => ({ url: m.web_url, state: STATES[m.state] ?? 'CLOSED', number: Number(m.iid), mergeable: mergeable(m) });
  return {
    create: ({ base, head, title, body }) => {
      cli('glab', ['mr', 'create', `--repo=${repo.path}`, `--source-branch=${head}`, `--target-branch=${base}`, `--title=${title}`, `--description=${body}`, '--yes', '--no-editor'], env);
      return null;
    },
    get: (n) => {
      const m = api(`${project}/merge_requests/${n}`, { missingIsNull: true });
      return m && norm(m);
    },
    byBranch: (branch) => api(`${project}/merge_requests?source_branch=${encodeURIComponent(branch)}&state=all&per_page=100`).map(norm),
    // sha makes GitLab refuse a source branch that moved (HTTP 409). The source branch stays.
    merge: (pr, { method, sha }) => {
      const q = new URLSearchParams({ sha, squash: String(method === 'squash'), should_remove_source_branch: 'false' });
      const m = cliJson('glab', ['api', `--hostname=${repo.host}`, '--method=PUT', `${project}/merge_requests/${pr.number}/merge?${q}`], env);
      return { merged: m.state === 'merged', sha: (method === 'squash' ? m.squash_commit_sha : null) ?? m.merge_commit_sha ?? null };
    },
    // The merge request's head pipeline. A failed pipeline names its failed jobs, except those allowed to fail.
    checks: (pr) => {
      const pipeline = api(`${project}/merge_requests/${pr.number}`).head_pipeline;
      if (!pipeline) return [];
      const outcome = GITLAB_PIPELINE[pipeline.status] ?? 'pending';
      if (outcome !== 'fail') return [{ name: `pipeline ${pipeline.id}`, url: pipeline.web_url, outcome }];
      const jobs = api(`${project}/pipelines/${pipeline.id}/jobs?scope[]=failed&scope[]=canceled&per_page=100`).filter((j) => !j.allow_failure);
      return jobs.length ? jobs.map((j) => ({ name: j.name, url: j.web_url, outcome: 'fail' })) : [{ name: `pipeline ${pipeline.id}`, url: pipeline.web_url, outcome: 'fail' }];
    },
    comments: (n) =>
      api(`${project}/merge_requests/${n}/discussions?per_page=100`)
        .flatMap((d) => d.notes ?? [])
        .filter((note) => !note.system)
        .map((note) => ({
          id: note.id,
          author: note.author?.username,
          path: note.position?.new_path ?? note.position?.old_path,
          line: note.position?.new_line ?? note.position?.old_line,
          body: note.body,
          resolved: Boolean(note.resolvable && note.resolved),
        })),
  };
}

// az takes the description as one argument per line. A line that starts with "-" and has no space reads as an
// option, so it gets a markdown escape.
function azureDescription(body) {
  let text = body;
  if (text.length > AZURE_DESCRIPTION_MAX) text = `${text.slice(0, AZURE_DESCRIPTION_MAX - 40)}\n\n(description shortened to fit Azure DevOps)`;
  return text.split('\n').map((line) => (/^-\S*$/.test(line) && line !== '-' ? `\\${line}` : line));
}

// The policy types that are CI: build validation and status checks from outside services. Reviewer, comment and
// work item policies are left out: they wait for people, not for CI. The Build id is in the policy configuration
// examples of the REST documentation. The Status id comes from Microsoft's terraform-provider-azuredevops, so the
// display name "Status" is matched too.
const AZURE_CI_POLICIES = new Map([
  ['0609b952-1397-4640-95ec-e00a01b2c241', 'Build'],
  ['cbdc66da-9728-4af8-aada-9a5a32e4a226', 'Status'],
]);
const AZURE_EVALUATION = { approved: 'pass', rejected: 'fail', broken: 'fail', running: 'pending', queued: 'pending', notApplicable: 'skip' };
const AZURE_RESOLVED = new Set(['fixed', 'wontFix', 'closed', 'byDesign']);

function azure(repo) {
  const common = [`--org=${repo.org}`, '--detect=false', '--only-show-errors', '--output=json'];
  const scope = [`--project=${repo.project}`, `--repository=${repo.repo}`];
  const STATES = { active: 'OPEN', completed: 'MERGED', abandoned: 'CLOSED' };
  const webOf = (p) => p.repository?.webUrl || `${repo.org}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repo)}`;
  const norm = (p) => ({
    url: `${webOf(p)}/pullrequest/${p.pullRequestId}`,
    state: STATES[p.status] ?? 'CLOSED',
    number: Number(p.pullRequestId),
    mergeable: p.status === 'active' ? { succeeded: true, conflicts: false }[p.mergeStatus] ?? null : null,
  });
  const isCi = (e) => AZURE_CI_POLICIES.has(e.configuration?.type?.id) || [...AZURE_CI_POLICIES.values()].includes(e.configuration?.type?.displayName);
  const nameOf = (e) => {
    const s = e.configuration?.settings ?? {};
    return s.displayName || s.defaultDisplayName || (s.statusName ? [s.statusGenre, s.statusName].filter(Boolean).join('/') : '') || e.configuration?.type?.displayName || 'policy';
  };
  return {
    checks: (pr) =>
      (cliJson('az', ['repos', 'pr', 'policy', 'list', `--id=${pr.number}`, ...common]) ?? []).filter(isCi).map((e) => ({
        name: nameOf(e),
        url: e.context?.buildId ? `${repo.org}/${encodeURIComponent(repo.project)}/_build/results?buildId=${e.context.buildId}` : pr.url,
        outcome: AZURE_EVALUATION[e.status] ?? 'pending',
      })),
    create: ({ base, head, title, body }) =>
      norm(cliJson('az', ['repos', 'pr', 'create', ...scope, `--source-branch=${head}`, `--target-branch=${base}`, `--title=${title}`, '--description', ...azureDescription(body), ...common])).url,
    get: (n) => {
      const p = cliJson('az', ['repos', 'pr', 'show', `--id=${n}`, ...common], {}, { missingIsNull: true });
      return p && norm(p);
    },
    // az repos pr update takes no expected head, so the REST update goes through az devops invoke and names the tested
    // head in lastMergeSourceCommit: Azure DevOps refuses a branch that moved. Completion can finish a moment later.
    merge: async (pr, { method, sha, message }) => {
      const file = join(tmpdir(), `factory-azure-merge-${process.pid}-${pr.number}.json`);
      const body = { status: 'completed', lastMergeSourceCommit: { commitId: sha }, completionOptions: { mergeStrategy: method === 'squash' ? 'squash' : 'noFastForward', deleteSourceBranch: false, mergeCommitMessage: message } };
      writeFileSync(file, JSON.stringify(body));
      try {
        cliJson('az', ['devops', 'invoke', '--area=git', '--resource=pullRequests', '--route-parameters', `project=${repo.project}`, `repositoryId=${repo.repo}`, `pullRequestId=${pr.number}`, '--http-method=PATCH', `--in-file=${file}`, ...common]);
      } finally {
        rmSync(file, { force: true });
      }
      for (let i = 0; i < 5; i++) {
        const p = cliJson('az', ['repos', 'pr', 'show', `--id=${pr.number}`, ...common]);
        if (p.status === 'completed') return { merged: true, sha: p.lastMergeCommit?.commitId ?? null };
        if (p.status !== 'active' || ['conflicts', 'failure', 'rejectedByPolicy'].includes(p.mergeStatus)) {
          throw new HostError(`Azure DevOps did not complete the pull request: status ${p.status}, merge status ${p.mergeStatus}${p.mergeFailureMessage ? `: ${p.mergeFailureMessage}` : ''}`);
        }
        await new Promise((done) => setTimeout(done, 2000));
      }
      return { merged: false, sha: null };
    },
    byBranch: (branch) =>
      cliJson('az', ['repos', 'pr', 'list', ...scope, `--source-branch=${branch}`, '--status=all', '--top=100', ...common])
        .filter((p) => !p.sourceRefName || p.sourceRefName === `refs/heads/${branch}`)
        .map(norm),
    comments: (n) =>
      (cliJson('az', ['devops', 'invoke', '--area=git', '--resource=pullRequestThreads', '--route-parameters', `project=${repo.project}`, `repositoryId=${repo.repo}`, `pullRequestId=${n}`, ...common]).value ?? [])
        .filter((t) => !t.isDeleted)
        .flatMap((t) =>
          (t.comments ?? [])
            .filter((c) => c.commentType === 'text' && !c.isDeleted)
            .map((c) => ({
              id: `${t.id}/${c.id}`,
              author: c.author?.displayName ?? c.author?.uniqueName,
              path: t.threadContext?.filePath?.replace(/^\//, ''),
              line: t.threadContext?.rightFileStart?.line ?? t.threadContext?.leftFileStart?.line,
              body: c.content,
              resolved: AZURE_RESOLVED.has(t.status),
            })),
        ),
  };
}

// The credential git uses for the host, from the person's credential helper. Never from the environment.
function credential(url) {
  const u = new URL(url);
  const r = spawnSync('git', ['credential', 'fill'], {
    cwd: HOME,
    encoding: 'utf8',
    input: `protocol=${u.protocol.slice(0, -1)}\nhost=${u.host}\n\n`,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' },
  });
  const values = {};
  for (const line of (r.stdout ?? '').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  if (r.status !== 0 || !values.password) {
    throw new HostError(`git has no stored credential for ${u.protocol}//${u.host}. Store one with a git credential helper, for example by one HTTPS push.`);
  }
  return { username: values.username ?? '', password: values.password };
}

// fetch with the git credential. Redirects are refused, so the credential never goes to another host.
// Returns the parsed JSON, or null on 404.
function restClient(credentialUrl, apiOrigin, { bearerRetry = false } = {}) {
  let cred = null;
  const basic = () => `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString('base64')}`;
  const bearer = () => `Bearer ${cred.password}`;
  return async function request(method, url, body) {
    if (new URL(url).origin !== apiOrigin) throw new HostError(`refused to send the credential to ${new URL(url).origin}.`);
    cred ??= credential(credentialUrl);
    const send = (authorization) =>
      fetch(url, {
        method,
        redirect: 'error',
        headers: { Accept: 'application/json', Authorization: authorization, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    let res;
    try {
      res = await send(BEARER_USERS.has(cred.username) ? bearer() : basic());
      if (res.status === 401 && bearerRetry && !BEARER_USERS.has(cred.username)) res = await send(bearer());
    } catch (error) {
      throw new HostError(`${method} ${url} failed: ${error.cause?.message ?? error.message}`);
    }
    if (res.status === 404 && method === 'GET') return null;
    const text = await res.text();
    if (!res.ok) throw new HostError(`${method} ${new URL(url).pathname} returned HTTP ${res.status}: ${text.slice(0, 300)}`);
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new HostError(`${method} ${new URL(url).pathname} returned no JSON.`);
    }
  };
}

const enc = encodeURIComponent;

// Commit build status states of Bitbucket Cloud and Data Center. STOPPED counts as failed: it never turns green on its own.
const BITBUCKET_BUILD = { SUCCESSFUL: 'pass', FAILED: 'fail', STOPPED: 'fail', CANCELLED: 'fail', INPROGRESS: 'pending', UNKNOWN: 'pending' };

function bitbucketCloud(repo) {
  const request = restClient(repo.web, new URL(repo.api).origin, { bearerRetry: true });
  const path = `${repo.api}/repositories/${enc(repo.workspace)}/${enc(repo.repo)}`;
  // The pull request resource has no mergeability field. The mergeability checks below give it for an open PR.
  const norm = (p) => ({ url: p.links?.html?.href, state: { OPEN: 'OPEN', MERGED: 'MERGED' }[p.state] ?? 'CLOSED', number: Number(p.id), mergeable: null });
  const pages = async (url) => {
    const out = [];
    for (let next = url, n = 0; next && n < MAX_PAGES; n++) {
      const page = await request('GET', next);
      if (!page) break;
      out.push(...(page.values ?? []));
      next = page.next;
    }
    return out;
  };
  return {
    create: async ({ base, head, title, body }) =>
      norm(await request('POST', `${path}/pullrequests`, { title, description: body, source: { branch: { name: head } }, destination: { branch: { name: base } } })).url,
    get: async (n) => {
      const p = await request('GET', `${path}/pullrequests/${n}`);
      return p && norm(p);
    },
    byBranch: async (branch) => {
      // The q filter narrows the list where the API takes it. The branch check below keeps the answer right without it.
      const list = `${path}/pullrequests?state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED&pagelen=50`;
      const q = enc(`source.branch.name="${branch.replaceAll('"', '\\"')}"`);
      let all;
      try {
        all = await pages(`${list}&q=${q}`);
      } catch (error) {
        if (!/HTTP 400/.test(error.message)) throw error;
        all = await pages(list);
      }
      return all.filter((p) => p.source?.branch?.name === branch).map(norm);
    },
    // The git_mergeability_check of the PR: reason clean or conflicts. A missing reason (status UNKNOWN) or a
    // workspace without the endpoint gives null.
    mergeable: async (pr) => {
      const checks = await request('GET', `${path}/pullrequests/${pr.number}/mergeability/checks`);
      const reason = (checks?.values ?? []).find((c) => c.type === 'git_mergeability_check')?.reason;
      return reason === 'conflicts' ? false : reason === 'clean' ? true : null;
    },
    // The merge endpoint takes no expected head, so the head is checked right before the call. Cloud gives short hashes.
    // A merge that runs past Bitbucket's time limit answers 202 and finishes later: the merge check records it.
    merge: async (pr, { method, sha, message }) => {
      const head = (await request('GET', `${path}/pullrequests/${pr.number}`))?.source?.commit?.hash ?? '';
      if (!head || !sha.startsWith(head)) throw new HostError(`the PR head on Bitbucket is ${head || 'unknown'}, not the tested ${sha}: the branch moved.`);
      const done = await request('POST', `${path}/pullrequests/${pr.number}/merge`, { type: 'pullrequest', merge_strategy: method === 'squash' ? 'squash' : 'merge_commit', close_source_branch: false, message });
      return { merged: done?.state === 'MERGED', sha: done?.merge_commit?.hash ?? null };
    },
    // The build statuses of the PR's head commit.
    checks: async (pr) => {
      const sha = (await request('GET', `${path}/pullrequests/${pr.number}`))?.source?.commit?.hash;
      if (!sha) return [];
      return (await pages(`${path}/commit/${enc(sha)}/statuses?pagelen=100`)).map((s) => ({ name: s.name || s.key, url: s.url, outcome: BITBUCKET_BUILD[s.state] ?? 'pending' }));
    },
    comments: async (n) =>
      (await pages(`${path}/pullrequests/${n}/comments?pagelen=50`))
        .filter((c) => !c.deleted)
        .map((c) => ({ id: c.id, author: c.user?.display_name ?? c.user?.nickname, path: c.inline?.path, line: c.inline?.to ?? c.inline?.from, body: c.content?.raw, resolved: Boolean(c.resolution) })),
  };
}

function bitbucketDataCenter(repo) {
  const request = restClient(repo.web, new URL(repo.web).origin, { bearerRetry: true });
  const path = `${repo.web}/rest/api/1.0/projects/${enc(repo.project)}/repos/${enc(repo.repo)}`;
  const ref = (branch) => ({ id: `refs/heads/${branch}`, repository: { slug: repo.repo, project: { key: repo.project } } });
  // The mergeability comes from a second call, the merge check of an open pull request. See mergeable below.
  const norm = (p) => ({ url: p.links?.self?.[0]?.href, state: { OPEN: 'OPEN', MERGED: 'MERGED' }[p.state] ?? 'CLOSED', number: Number(p.id), mergeable: null });
  const pages = async (url) => {
    const out = [];
    let start = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      const page = await request('GET', `${url}${url.includes('?') ? '&' : '?'}limit=100&start=${start}`);
      if (!page) break;
      out.push(...(page.values ?? []));
      if (page.isLastPage !== false || page.nextPageStart === undefined) break;
      start = page.nextPageStart;
    }
    return out;
  };
  return {
    create: async ({ base, head, title, body }) => norm(await request('POST', `${path}/pull-requests`, { title, description: body, fromRef: ref(head), toRef: ref(base) })).url,
    get: async (n) => {
      const p = await request('GET', `${path}/pull-requests/${n}`);
      return p && norm(p);
    },
    byBranch: async (branch) =>
      (await pages(`${path}/pull-requests?at=${enc(`refs/heads/${branch}`)}&direction=OUTGOING&state=ALL`)).filter((p) => p.fromRef?.id === `refs/heads/${branch}`).map(norm),
    mergeable: async (pr) => {
      const m = await request('GET', `${path}/pull-requests/${pr.number}/merge`);
      if (!m) return null;
      if (m.conflicted === true || m.outcome === 'CONFLICTED') return false;
      return m.outcome === 'CLEAN' ? true : null;
    },
    // version is the pull request's optimistic lock: a push after the head check raises it, and the merge answers 409.
    merge: async (pr, { method, sha, message }) => {
      const p = await request('GET', `${path}/pull-requests/${pr.number}`);
      if (p?.fromRef?.latestCommit !== sha) throw new HostError(`the PR head on Bitbucket is ${p?.fromRef?.latestCommit ?? 'unknown'}, not the tested ${sha}: the branch moved.`);
      const done = await request('POST', `${path}/pull-requests/${pr.number}/merge?version=${p.version ?? 0}`, { version: p.version ?? 0, message, strategyId: method === 'squash' ? 'squash' : 'no-ff' });
      return { merged: done?.state === 'MERGED', sha: done?.properties?.mergeCommit?.id ?? null };
    },
    // The build statuses of the PR's latest source commit. The build-status API is the one that lists every status of a
    // commit: the newer .../commits/{id}/builds returns one status for a given key.
    checks: async (pr) => {
      const sha = (await request('GET', `${path}/pull-requests/${pr.number}`))?.fromRef?.latestCommit;
      if (!sha) return [];
      return (await pages(`${repo.web}/rest/build-status/latest/commits/${enc(sha)}`)).map((s) => ({ name: s.name || s.key, url: s.url, outcome: BITBUCKET_BUILD[s.state] ?? 'pending' }));
    },
    comments: async (n) => {
      const seen = new Set();
      const out = [];
      const walk = (c, anchor, threadResolved) => {
        if (!c || seen.has(c.id)) return;
        seen.add(c.id);
        const resolved = threadResolved || c.threadResolved === true || c.state === 'RESOLVED';
        out.push({ id: c.id, author: c.author?.displayName ?? c.author?.name, path: anchor?.path, line: anchor?.line, body: c.text, resolved });
        for (const reply of c.comments ?? []) walk(reply, anchor, resolved);
      };
      for (const a of await pages(`${path}/pull-requests/${n}/activities`)) if (a.action === 'COMMENTED') walk(a.comment, a.commentAnchor, false);
      return out;
    },
  };
}

const GITEA_STATUS = { success: 'pass', warning: 'pass', skipped: 'skip', pending: 'pending', error: 'fail', failure: 'fail' };

function gitea(repo) {
  const request = restClient(repo.web, new URL(repo.web).origin);
  const path = `${repo.web}/api/v1/repos/${enc(repo.owner)}/${enc(repo.repo)}`;
  const norm = (p) => {
    const state = p.merged ? 'MERGED' : p.state === 'open' ? 'OPEN' : 'CLOSED';
    return { url: p.html_url, state, number: Number(p.number), mergeable: state === 'OPEN' && typeof p.mergeable === 'boolean' ? p.mergeable : null };
  };
  // The server caps the page size, so only an empty page ends the list.
  const pages = async (url) => {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const items = await request('GET', `${url}${url.includes('?') ? '&' : '?'}limit=50&page=${page}`);
      if (!items?.length) break;
      out.push(...items);
    }
    return out;
  };
  return {
    create: async ({ base, head, title, body }) => norm(await request('POST', `${path}/pulls`, { base, head, title, body })).url,
    get: async (n) => {
      const p = await request('GET', `${path}/pulls/${n}`);
      return p && norm(p);
    },
    byBranch: async (branch) => (await pages(`${path}/pulls?state=all`)).filter((p) => p.head?.ref === branch).map(norm),
    // head_commit_id makes Gitea refuse a branch that moved. The merge answers with no body, so a second call reads it.
    merge: async (pr, { method, sha, message }) => {
      await request('POST', `${path}/pulls/${pr.number}/merge`, { do: method === 'squash' ? 'squash' : 'merge', head_commit_id: sha, delete_branch_after_merge: false, merge_title_field: message });
      const p = await request('GET', `${path}/pulls/${pr.number}`);
      return { merged: Boolean(p?.merged), sha: p?.merge_commit_sha ?? null };
    },
    // The combined status of the PR's head commit: the latest status per context.
    checks: async (pr) => {
      const sha = (await request('GET', `${path}/pulls/${pr.number}`))?.head?.sha;
      if (!sha) return [];
      const combined = await request('GET', `${path}/commits/${enc(sha)}/status`);
      return (combined?.statuses ?? []).map((s) => ({ name: s.context, url: s.target_url, outcome: GITEA_STATUS[s.status ?? s.state] ?? 'pending' }));
    },
    comments: async (n) => {
      const out = [];
      for (const review of await pages(`${path}/pulls/${n}/reviews`)) {
        out.push({ id: `review-${review.id}`, author: review.user?.login, body: review.body, resolved: false });
        for (const c of (await request('GET', `${path}/pulls/${n}/reviews/${review.id}/comments`)) ?? []) {
          out.push({ id: c.id, author: c.user?.login, path: c.path, line: c.position || c.original_position, body: c.body, resolved: Boolean(c.resolver) });
        }
      }
      for (const c of (await request('GET', `${path}/issues/${n}/comments`)) ?? []) {
        out.push({ id: c.id, author: c.user?.login, body: c.body, resolved: false });
      }
      return out;
    },
  };
}

function adapter(repo) {
  if (repo.kind === 'bitbucket') return repo.cloud ? bitbucketCloud(repo) : bitbucketDataCenter(repo);
  return { github, gitlab, azure, gitea }[repo.kind](repo);
}

async function findPr(host, repo, arg) {
  const t = target(arg, repo);
  if (t.number) return host.get(t.number);
  return pick(await host.byBranch(t.branch));
}

// findPr plus the mergeability of an open PR on hosts that report it in a second call.
async function viewPr(host, repo, arg) {
  const found = await findPr(host, repo, arg);
  if (found?.state === 'OPEN' && host.mergeable) found.mergeable = await host.mergeable(found);
  return found;
}

function prOptions(args) {
  const known = ['base', 'head', 'title', 'body-file'];
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(args[i]);
    if (!m || !known.includes(m[1])) throw new HostError(`unknown argument "${args[i]}".`);
    out[m[1]] = m[2] ?? args[++i];
  }
  for (const key of known) if (!out[key]) throw new HostError(`--${key} is missing.`);
  return out;
}

async function prCreate(args) {
  const { base, head, title, 'body-file': file } = prOptions(args);
  const ticket = process.env.FACTORY_TICKET;
  if (process.env.FACTORY_LOCAL === '1') throw new HostError('local mode opens no PR. pr-writing writes factory/logs/<id>-pr.md instead.');
  if (ticket && head !== `factory/${ticket}`) throw new HostError(`the session for ${ticket} opens a PR only from factory/${ticket}, not from ${head}.`);
  if (head === base) throw new HostError('--head and --base name the same branch.');
  const bodyFile = resolve(process.cwd(), file);
  if (!existsSync(bodyFile)) throw new HostError(`the body file ${bodyFile} does not exist.`);
  const body = readFileSync(bodyFile, 'utf8');
  const repo = hostRepo();
  const host = adapter(repo);
  // One PR per branch: an open PR answers with its URL instead of a second PR.
  const open = pick((await host.byBranch(head)).filter((p) => p.state === 'OPEN'));
  if (open) return console.log(open.url);
  const url = (await host.create({ base, head, title, body, bodyFile })) ?? (await findPr(host, repo, head))?.url;
  if (!url) throw new HostError('the host took the pull request but returned no URL. Run pr view to find it.');
  console.log(url);
}

function printComments(comments) {
  const blocks = comments
    .filter((c) => String(c.body ?? '').trim())
    .map((c) => `[${c.author || 'unknown'}]${c.path ? ` ${c.path}${c.line ? `:${c.line}` : ''}` : ''}\n${String(c.body).trim()}`);
  if (blocks.length) console.log(blocks.join('\n\n'));
}

async function pr([verb, ...args]) {
  const usage =
    'usage: factory/run.sh pr create --base <branch> --head <branch> --title <title> --body-file <file> | pr view <branch or URL> | pr checks <branch or URL> | pr comments <branch or URL> | pr repo';
  try {
    if (verb === 'create') return await prCreate(args);
    if (verb === 'repo' && !args.length) return console.log(JSON.stringify(hostRepo(), null, 2));
    if (['view', 'checks', 'comments'].includes(verb) && args.length === 1 && args[0]) {
      const repo = hostRepo();
      const host = adapter(repo);
      const found = verb === 'view' ? await viewPr(host, repo, args[0]) : await findPr(host, repo, args[0]);
      if (!found) {
        if (verb !== 'view') console.error(`factory/run.sh pr: no pull request for ${args[0]}.`);
        process.exitCode = 1;
        return;
      }
      if (verb === 'view') return console.log(JSON.stringify({ url: found.url, state: found.state, number: found.number, mergeable: found.mergeable ?? null }));
      if (verb === 'checks') return console.log(JSON.stringify(checkState(await host.checks(found))));
      return printComments(await host.comments(found.number));
    }
    console.error(usage);
    process.exitCode = 2;
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    // exitCode instead of exit(): stderr to a pipe is asynchronous on macOS, and exit() can cut the message.
    console.error(`factory/run.sh pr: ${error.message}`);
    process.exitCode = 2;
  }
}

const isLocalPr = (value) => /^local:/.test(String(value ?? ''));
const hasPr = (t) => isUrl(t.pr) || isLocalPr(t.pr);

// A local-mode ticket is merged when a person merged its branch: factory/<id> is an ancestor of the base ref,
// origin/<base> after a fetch, or the local base branch when there is no origin. Only git, no host.
function localMerges(waiting) {
  const merged = [];
  if (!waiting.length) return merged;
  const { branch, ref } = baseInfo();
  if (ref.startsWith('origin/')) git(['fetch', 'origin', branch, '--quiet']);
  for (const t of waiting) {
    const head = `refs/heads/factory/${t.id}`;
    if (!git(['rev-parse', '--verify', '--quiet', head]).ok || !git(['merge-base', '--is-ancestor', head, ref]).ok) continue;
    update(t, { status: 'merged' });
    merged.push(t.id);
    event('merged', { ticket: t.id, status: 'merged', cost_usd: t.cost_usd, detail: `factory/${t.id} is in ${ref}`, message: `${t.id} is merged: factory/${t.id} is in ${ref}` });
  }
  return merged;
}

// B8 step 5: detect merged PRs, then mark every other open PR stale. A host failure throws HostError after the
// merges found so far have been recorded and their stale marks set: a failed lookup never counts as "not merged".
// Local-mode tickets need no host: localMerges reads git.
async function syncMerges() {
  const open = tickets().filter((t) => !t.archived && ['pr-open', 'stale'].includes(t.status));
  const merged = localMerges(open.filter((t) => isLocalPr(t.pr)));
  const waiting = open.filter((t) => isUrl(t.pr));
  let failure = null;
  if (waiting.length) {
    try {
      const repo = hostRepo();
      const host = adapter(repo);
      for (const t of waiting) {
        const found = await findPr(host, repo, t.pr);
        if (found?.state === 'MERGED') {
          update(t, { status: 'merged' });
          merged.push(t.id);
          event('merged', { ticket: t.id, status: 'merged', cost_usd: t.cost_usd, detail: t.pr, message: `${t.id} is merged` });
        }
      }
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      failure = error;
    }
  }
  if (merged.length) {
    staleAfter(merged);
    releaseServices((r) => merged.includes(r.ticket), merged.join(', '));
  }
  if (failure) throw failure;
  return merged;
}

// After a merge every other open PR lacks the new base. It goes stale, and run.sh rebases it before its next session.
// In merge mode auto it goes stale only when a file it changed also changed on the base since its branch left it, or
// git merge-tree finds a conflict. Otherwise it stays pr-open, and the merge-result test checks it against the new base
// before any merge. In mode manual a person may merge it by hand, untested, so every open PR goes stale.
function staleAfter(merged) {
  git(['fetch', 'origin', '--quiet']);
  const ref = baseRef();
  const selective = mergePolicy().mode === 'auto';
  for (const t of tickets()) {
    if (t.archived || t.status !== 'pr-open' || !hasPr(t)) continue;
    const shared = selective ? sharedWithBase(t, ref) : null;
    if (shared && !shared.length) {
      say(`${t.id} stays open after ${merged.join(', ')} merged: nothing it changed moved on ${ref}`);
      continue;
    }
    // The rebase and gate rerun are new work caused by another merge, so they get their own allowance.
    const extra = Number(config.stale_rework_usd ?? 1.5);
    const budget = ((Number(t.budget_usd) || 0) + extra).toFixed(2);
    const why = `after ${merged.join(', ')} merged${shared ? `: both change ${shared.join(', ')}` : ''}`;
    update(t, { status: 'stale', budget_usd: budget }, { workLog: `- run.sh ${stamp()}: stale ${why}. budget_usd raised by ${extra.toFixed(2)} to ${budget} for the rebase.` });
    event('stale', { ticket: t.id, status: 'stale', detail: why, message: `${t.id} is stale ${why}` });
  }
}

// The files factory/<id> changed that also changed on the base since the branch left it, else the files git merge-tree
// finds in conflict. null when git cannot tell, which counts as shared.
function sharedWithBase(t, ref) {
  const head = `refs/heads/factory/${t.id}`;
  const fork = git(['merge-base', ref, head]);
  if (!fork.ok) return null;
  const names = (to) => {
    const r = git(['diff', '--name-only', fork.out, to]);
    return r.ok ? r.out.split('\n').filter(Boolean) : null;
  };
  const mine = names(head);
  const moved = names(ref);
  if (!mine || !moved) return null;
  const shared = mine.filter((file) => moved.includes(file));
  if (shared.length) return shared;
  const m = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', ref, head]);
  if (m.code === 1) return [...new Set(m.out.split('\n').slice(1).filter(Boolean))];
  return m.ok ? [] : null;
}

// The merge check of sequential, parallel and status. A host failure skips it with the reason in the log.
async function mergeCheck() {
  try {
    return await syncMerges();
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    event('host-failure', { detail: error.message, message: `merge check skipped: ${error.message}` });
    return [];
  }
}

// ---------- PR feedback: failing checks, unresolved review comments and conflicts go back to the ticket ----------

const fingerprint = (key) => createHash('sha256').update(key).digest('hex').slice(0, 12);
// The ci field from a check state. NONE must hold for two ticks before it counts as "no CI", because a host can take a
// moment to register the checks of a new push. watch-state.json keeps the tickets whose checks were NONE last tick.
function ciOf(ticket, state) {
  const seen = new Set(loadState().no_checks ?? []);
  const keep = (next) => {
    if (next.has(ticket.id) !== seen.has(ticket.id)) saveState({ no_checks: [...next] });
  };
  if (state !== 'NONE') {
    const next = new Set(seen);
    next.delete(ticket.id);
    keep(next);
    return { PENDING: 'pending', SUCCESS: 'green', FAILURE: 'red' }[state] ?? 'pending';
  }
  if (ticket.ci === 'none' || seen.has(ticket.id)) return 'none';
  keep(new Set([...seen, ticket.id]));
  return 'pending';
}

// True when the ticket branch lacks commits of the base, so a conflict the host reports can be real. A branch that
// already contains the base has nothing to rebase, whatever the host says while it recomputes mergeability.
function behindBase(ticket) {
  const branch = `refs/heads/factory/${ticket.id}`;
  if (!git(['rev-parse', '--verify', '--quiet', branch]).ok) return false;
  return !git(['merge-base', '--is-ancestor', baseRef(), branch]).ok;
}

function commentLine(c) {
  const where = c.path ? ` ${c.path}${c.line ? `:${c.line}` : ''}` : '';
  const [first, ...rest] = String(c.body).trim().split('\n');
  return [`- Comment [${c.author || 'unknown'}]${where}: ${first}`, ...rest.map((line) => `  ${line}`)].join('\n');
}

const feedbackRounds = (text) => (text.match(/^### Feedback round \d+/gm) ?? []).length;

// One pr-open ticket: reads its checks, comments and mergeability, writes a new feedback round when something new
// arrived, and otherwise keeps the ci field current and sends pr-ready once the checks are green.
async function ticketFeedback(t, host, repo) {
  const pr = await viewPr(host, repo, t.pr);
  if (!pr || pr.state !== 'OPEN') return;
  const checks = checkState(await host.checks(pr));
  const comments = (await host.comments(pr.number)).filter((c) => !c.resolved && String(c.body ?? '').trim());
  const conflict = pr.mergeable === false && behindBase(t);
  const ci = ciOf(t, checks.state);
  const items = [];
  if (checks.state === 'FAILURE') {
    for (const f of checks.failed) items.push({ kind: 'check', key: `check ${f.name} ${f.url}`, line: `- CI: ${f.name} failed. Log: ${f.url || 'no link'}` });
  }
  for (const c of comments) items.push({ kind: 'comment', key: `comment ${c.id ?? ''} ${c.author ?? ''} ${c.path ?? ''} ${c.body}`, line: commentLine(c) });
  if (conflict) {
    const base = git(['rev-parse', baseRef()]).out;
    items.push({ kind: 'conflict', key: `conflict ${base}`, line: `- Conflict: the host reports a merge conflict with ${baseBranch()}. run.sh rebases factory/${t.id} onto ${baseRef()} before the session.` });
  }
  const seen = new Set(list(t.feedback_fp));
  const fresh = items.map((i) => ({ ...i, fp: fingerprint(i.key) })).filter((i) => !seen.has(i.fp));
  if (!fresh.length) {
    if (ci !== t.ci) update(t, { ci });
    if (['green', 'none'].includes(ci) && !['green', 'none'].includes(t.ci) && pr.mergeable !== false) {
      event('pr-ready', { ticket: t.id, status: 'pr-open', cost_usd: t.cost_usd, detail: `checks ${ci}: ${t.pr}` });
      notify('pr-ready', { id: t.id, status: 'pr-open', url: t.pr });
    }
    return;
  }
  if (capReached()) return;
  const round = feedbackRounds(t.text) + 1;
  const loops = (Number(t.loop_count) || 0) + 1;
  const count = (kind) => fresh.filter((i) => i.kind === kind).length;
  const summary = [`${count('check')} failed checks`, `${count('comment')} comments`, ...(count('conflict') ? ['a conflict'] : [])].join(', ');
  const next = conflict ? 'stale' : 'ready';
  const block = `### Feedback round ${round}, ${stamp()}\n${fresh.map((i) => i.line).join('\n')}`;
  const fields = { ci, loop_count: loops, feedback_fp: [...seen, ...fresh.map((i) => i.fp)] };
  update(t, loops < GATE_ROUNDS ? { ...fields, status: next } : fields, {
    feedback: block,
    workLog: `- run.sh ${stamp()}: PR feedback round ${round}: ${summary}. loop_count ${loops}.${loops < GATE_ROUNDS ? ` Status ${next}.` : ''}`,
  });
  event('pr-feedback', { ticket: t.id, status: loops < GATE_ROUNDS ? next : 'needs-human', cost_usd: t.cost_usd, detail: `round ${round}: ${summary}` });
  if (loops >= GATE_ROUNDS) {
    needsHuman(parseTicket(t.file), {
      question: `PR feedback round ${round} on ${t.pr} (${summary}) is failed round ${loops}, and the limit is ${GATE_ROUNDS}. Should the factory keep working on this PR?`,
      recommended: `Read the round under "PR feedback", answer the reviewers on the PR or decide the change, then run \`factory/run.sh resume ${t.id} --reset-loops --note "<what the coder should change>"\`.`,
      options: `Move the remaining criteria to a new ticket with \`factory/run.sh split ${t.id} --criteria <AC ids>\`, or close the PR.`,
    });
  }
}

// Every pr-open ticket with a PR on the host. A host failure throws HostError and ends the round for this tick.
async function prFeedback(host, repo) {
  for (const t of tickets()) {
    if (t.archived || t.status !== 'pr-open' || !isUrl(t.pr)) continue;
    await ticketFeedback(t, host, repo);
  }
}

const fillSlot = (text, slot, port) => String(text).replaceAll('{slot}', slot).replaceAll('{port}', port);

// This machine's fixes: factory/.machine.json, which the doctor writes and git ignores, such as a platform package the
// lockfile lacks. Its after_install commands run in each fresh worktree after the install command, before the tests.
function machineFixes() {
  const machine = readJsonFile(join(F, '.machine.json'));
  return Array.isArray(machine?.after_install) ? machine.after_install.map((c) => String(c ?? '').trim()).filter(Boolean) : [];
}

// Runs the machine fixes in dir with run(command, network). Returns null, or the command that failed with its result.
function afterInstall(run) {
  for (const command of machineFixes()) {
    const result = run(command, 'any');
    if (!result.ok) return { command, result };
  }
  return null;
}

let sandboxTool = null;
// How the code of a ticket branch runs now: confine.mjs's plan for confine_tests and this machine's sandbox tool,
// { mode: confined, unconfined, off or refused, why, tool }. A run without a sandbox is logged once.
function confinement() {
  if (!confine) return { mode: 'refused', why: 'factory/confine.mjs is missing: run /factory:init --upgrade', tool: null };
  sandboxTool ??= confine.confineTool();
  const plan = { ...confine.confinePlan(config.confine_tests, sandboxTool), tool: sandboxTool };
  note('confine', plan.mode === 'unconfined' ? `the install and tests of ticket branches run without a sandbox: ${plan.why}` : '');
  return plan;
}

// A command that runs the code of ticket t in dir: the install, a fix for this machine, the tests or the CodeGraph
// index of a ticket branch or a merge result. It runs confined per confine_tests, with the network "any" for an
// install or "local" for tests, and with env and ports, the variables and ports of the slot's services. It fails when
// it changed the ticket's gate evidence, factory/config.json or factory/run.sh, which tampered names, and when
// confine_tests "require" finds no sandbox.
function ticketCommand(t, command, dir, { network, timeout = 0, env = {}, ports = [] }) {
  const box = confinement();
  if (box.mode === 'refused') return { ok: false, code: null, out: '', err: box.why };
  const spawn =
    box.mode === 'confined'
      ? confine.confined(command, { cwd: dir, home: HOME, network, localBinding: config.sandbox_local_binding !== false, tool: box.tool, ports })
      : { file: '/bin/sh', args: ['-c', command], env: {} };
  const check = confine.watchEvidence(HOME, t.id);
  const r = sh(spawn.file, spawn.args, { cwd: dir, env: { ...process.env, ...spawn.env, ...env }, ...(timeout ? { timeout, killSignal: 'SIGKILL' } : {}) });
  const tampered = check(`run.sh's \`${command}\``);
  if (!tampered.length) return r;
  return { ...r, ok: false, tampered, err: `${r.err}\nIt changed ${tampered.join(', ')} in the main checkout, so the merge of ${t.id} waits for a person.`.trim() };
}

// ---------- Services the tests of a slot need: run.sh env need, the slot env and the needs it learned ----------
// A session whose tests need a service asks for it with `run.sh env need <kind>`, which runs outside its sandbox.
// run.sh climbs the ladder of services.mjs (envPlan): a service the slot or this machine has, the compose service of
// the main checkout, the table's image in Docker, a local instance, or a question for a person. It records what it
// started in factory/.sessions/services.json, gives it to the slot's tests, and stops it when the ticket merges, after
// a merge-result test and on cleanup.

const STARTABLE = services?.STARTABLE ?? [];
const SERVICE_DIR = join(SESSIONS, 'services');
const SERVICE_READY_MS = 120000;
const appPort = (slot) => Number(config.slots?.base_port ?? 3101) + Number(slot) - 1;
// Containers and compose projects take their name from the repository, the slot and the kind, local data folders from
// the slot and the kind: a run.sh that stopped between a start and its record leaves nothing it cannot find again.
const serviceName = (slot, kind) => `factory-${basename(HOME).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${fingerprint(HOME).slice(0, 6)}-${kind}-slot${slot}`;
const serviceState = () => services?.readServices(HOME) ?? { services: [], learned: [] };
const docker = (args, options = {}) => sh('docker', args, { timeout: 600000, ...options });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const HOW = { existing: 'already running', compose: 'from the compose file', docker: 'in Docker', local: 'as a local instance' };
// What the compose override takes away from the repository's service: anything a slot would share with another slot,
// with your own stack, or with the host.
const COMPOSE_RESETS = ['container_name', 'network_mode', 'privileged', 'pid', 'ipc', 'userns_mode'].map((key) => `    ${key}: !reset null`).concat(
  ['volumes', 'volumes_from', 'devices', 'cap_add', 'security_opt'].map((key) => `    ${key}: !reset []`),
);

// factory/doctor.mjs reads the compose files and env examples. run.sh loads it only for a service request.
let doctorLoad = null;
const doctorModule = () => (doctorLoad ??= import(pathToFileURL(join(F, 'doctor.mjs')).href).catch(() => null));

// Changes factory/.sessions/services.json under its lock: work changes the state it gets in place.
function withServices(work) {
  mkdirSync(SESSIONS, { recursive: true });
  const done = withDirLock(join(SESSIONS, '.services.lock'), () => {
    const state = serviceState();
    const result = work(state);
    writeAtomic(services.servicesFile(HOME), `${JSON.stringify(state, null, 2)}\n`);
    return { result };
  });
  if (!done) throw new Error('factory/.sessions/.services.lock stayed taken for 15 seconds');
  return done.result;
}

const sameService = (a, b) => a.slot === b.slot && a.kind === b.kind;
const putService = (record) => withServices((state) => void (state.services = [...state.services.filter((r) => !sameService(r, record)), record]));
const dropService = (record) => withServices((state) => void (state.services = state.services.filter((r) => !sameService(r, record))));

// The kinds each slot start provisions: "services" in factory/config.json and the kinds a request started.
function neededServices() {
  const wanted = [...new Set([...list(config.services), ...serviceState().learned])];
  const unknown = wanted.filter((kind) => !STARTABLE.includes(kind));
  note('services-unknown', unknown.length ? `"services" in factory/config.json names ${unknown.join(', ')}, which run.sh cannot start. It starts ${STARTABLE.join(', ')}` : '');
  return wanted.filter((kind) => STARTABLE.includes(kind));
}

// The slot env: the slot_env lines with the slot's values, then the variables of the slot's services, which replace a
// slot_env line of the same name. lines go into env_file. env and ports go to the slot's commands.
function slotEnv(slot) {
  const { env, ports } = services?.slotServiceEnv(HOME, slot) ?? { env: {}, ports: [] };
  const own = (config.slot_env ?? []).map((line) => fillSlot(line, slot, appPort(slot))).filter((line) => !Object.hasOwn(env, line.split('=')[0].trim()));
  return { lines: [...own, ...Object.entries(env).map(([name, value]) => `${name}=${value}`)], env, ports };
}

// The worktree is the session's, and run.sh writes outside the sandbox: a link a session put at the env file or above
// it must not carry the write out of the worktree. A new file of an unguessable name replaces the env file's name, so a
// symbolic or a hard link there is replaced, never written through.
function writeEnvFile(dir, lines) {
  if (!config.env_file || !lines.length || !existsSync(dir)) return;
  const file = join(dir, config.env_file);
  const folder = dirname(file);
  const root = realpathSync(dir);
  const real = existsSync(folder) ? realpathSync(folder) : '';
  if (real !== root && !real.startsWith(`${root}/`)) return say(`${config.env_file} in ${dir} was not written: its folder is missing or leads out of the worktree`);
  const temp = join(folder, `.${basename(file)}.${randomUUID()}`);
  writeFileSync(temp, `${lines.join('\n')}\n`, { flag: 'wx' });
  renameSync(temp, file);
}

function dockerState() {
  const r = docker(['info', '--format', '{{.ServerVersion}}'], { timeout: 30000 });
  return r.ok ? 'up' : /ENOENT/.test(r.err) ? 'missing' : 'down';
}

// The folder with the binaries of a local instance of kind: the PATH first, then where Homebrew and Debian keep
// postgres, which they leave off the PATH.
function localBinaries(kind) {
  const names = services.SERVICES[kind].start.binaries;
  if (!names) return null;
  const versions = (dir, re) => (existsSync(dir) ? readdirSync(dir).filter((n) => re.test(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((n) => join(dir, n, 'bin')) : []);
  const kept = kind === 'postgres' ? [...versions('/opt/homebrew/opt', /^postgresql(@\d+)?$/), ...versions('/usr/local/opt', /^postgresql(@\d+)?$/), ...versions('/usr/lib/postgresql', /^\d+$/)] : [];
  return [...String(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...kept].find((dir) => names.every((name) => existsSync(join(dir, name)))) ?? null;
}

// A compose value with ${NAME}, ${NAME:-default} or ${NAME-default} filled as compose fills it: from the environment,
// then from the .env file beside the compose file.
function composeValue(value, dotenv) {
  return String(value ?? '').replace(/\$\{(\w+)(?::?-([^}]*))?\}/g, (match, name, fallback) => process.env[name] || dotenv[name] || fallback || '');
}

function composeDotenv(file) {
  const path = join(dirname(join(HOME, file)), '.env');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  return Object.fromEntries([...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/gm)].map((m) => [m[1], m[2].trim().replace(/^(["'])(.*)\1$/, '$2')]));
}

// The facts of the ladder for kind in slot (services.envPlan). Compose files and env examples come from the main
// checkout, which a session cannot write, never from the ticket's worktree.
async function serviceFacts(slot, kind) {
  const doctor = await doctorModule();
  const tree = doctor?.openTree(HOME, null);
  const examples = tree ? doctor.envFacts(HOME, tree) : [];
  // An env example only names the variable. A server counts as existing only where slot_env points: an example
  // points at a person's own development database, which a ticket's tests must not write.
  const named = {};
  for (const line of (config.slot_env ?? []).map((l) => fillSlot(l, slot, appPort(slot)))) {
    const at = line.indexOf('=');
    if (at > 0) named[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const values = Object.assign({}, ...examples.map((e) => e.values), named);
  const configured = [];
  for (const [name, value] of Object.entries(named)) {
    const url = services.urlKind(value);
    if (url?.kind === kind && services.isLocalHost(url.host)) configured.push({ name, value, host: url.host, port: url.port, listening: await services.listening(url.port) });
  }
  // A link in the main checkout could hand the compose step a file a session wrote in its worktree.
  const own = (file) => {
    const real = realPath(join(HOME, file));
    return real.startsWith(`${realPath(HOME)}/`) && !real.startsWith(`${realPath(WORKTREES)}/`);
  };
  const compose = tree ? doctor.composeFacts(tree).find((s) => s.kind === kind && s.image && own(s.file)) ?? null : null;
  const local = localBinaries(kind);
  return { platform: process.platform, record: await liveService(slot, kind), configured, compose, docker: dockerState(), local: Boolean(local), localDir: local, name: services.envName(kind, values), failed: {} };
}

// The slot's record of kind while its service answers. A record whose service stopped, or whose start never finished,
// is stopped, so its container, project or folder goes, and dropped.
async function liveService(slot, kind) {
  const record = serviceState().services.find((r) => r.slot === slot && r.kind === kind);
  if (!record) return null;
  if (record.started_at && (await serviceAlive(record))) return record;
  stopService(record);
  dropService(record);
  return null;
}

async function serviceAlive(r) {
  if (r.stop?.container) return docker(['inspect', '--format', '{{.State.Running}}', r.stop.container]).out === 'true';
  if (r.stop?.project) return Boolean(docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${r.stop.project}`, '--filter', 'status=running']).out);
  if (r.stop?.dir) return Boolean(localPid(r.kind, r.stop.dir, r.port)) && (await services.listening(r.port));
  return services.listening(r.port);
}

async function waitFor(check, ms = SERVICE_READY_MS) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await sleep(1000);
  }
}

// The record is written before the start, so a run.sh that stops halfway leaves a record that says what to remove.
const serviceRecord = (slot, kind, owner, how, port, url, stop, name) => ({ ticket: owner, slot, kind, how, host: '127.0.0.1', port, env: { [name]: url }, started_at: null, stop });
function started(record) {
  const done = { ...record, started_at: stamp() };
  putService(done);
  return { record: done };
}
function notStarted(record, why, command) {
  stopService(record);
  dropService(record);
  return { why, command };
}

// The steps of the ladder that start something. Each returns { record } or { why, command }: what failed, and the
// command a person can run to see it.
const START = {
  // The compose service of the main checkout, as its own project per slot and kind, published on the slot's port on
  // 127.0.0.1. The override file run.sh writes sets the port, adds variables the URL needs, and drops what would share
  // state or the host with this machine: the container name, volumes and host-level options.
  async compose(slot, kind, owner, facts) {
    const s = services.SERVICES[kind].start;
    const c = facts.compose;
    const port = services.slotPort(kind, appPort(slot));
    if (!port) return { why: `the ${kind} port of slot ${slot} would be above 65535: lower slots.base_port`, command: null };
    const project = serviceName(slot, kind);
    const dotenv = composeDotenv(c.file);
    const variables = s.variables(Object.fromEntries(Object.entries(c.environment).map(([k, v]) => [k, composeValue(v, dotenv)])));
    const missing = Object.entries(variables).filter(([k]) => !Object.hasOwn(c.environment, k));
    const container = c.ports.find((p) => p.container)?.container ?? services.KNOWN_PORTS[kind];
    mkdirSync(SERVICE_DIR, { recursive: true });
    const override = join(SERVICE_DIR, `${project}.compose.yml`);
    const lines = ['services:', `  ${JSON.stringify(c.name)}:`, '    ports: !override', `      - "127.0.0.1:${port}:${container}"`, ...COMPOSE_RESETS];
    if (missing.length) lines.push('    environment:', ...missing.map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`));
    writeFileSync(override, `${lines.join('\n')}\n`);
    const files = ['-p', project, '-f', join(HOME, c.file), '-f', override];
    const record = serviceRecord(slot, kind, owner, 'compose', port, s.url(variables, '127.0.0.1', port), { project }, facts.name);
    putService(record);
    const command = `docker compose ${files.join(' ')} up -d --no-deps --no-build ${c.name}`;
    const up = docker(['compose', ...files, 'up', '-d', '--no-deps', '--no-build', c.name], { cwd: HOME });
    if (!up.ok) return notStarted(record, `\`docker compose up\` of the service ${c.name} in ${c.file} failed: ${tail(up, 1)}`, command);
    const ready = await waitFor(() => docker(['compose', ...files, 'exec', '-T', c.name, ...s.ready(variables)], { cwd: HOME }).ok);
    return ready ? started(record) : notStarted(record, `${kind} of the compose service ${c.name} did not answer within ${SERVICE_READY_MS / 1000} seconds`, command);
  },
  async docker(slot, kind, owner, facts) {
    const s = services.SERVICES[kind].start;
    const port = services.slotPort(kind, appPort(slot));
    if (!port) return { why: `the ${kind} port of slot ${slot} would be above 65535: lower slots.base_port`, command: null };
    const name = serviceName(slot, kind);
    const variables = s.variables({});
    const args = ['run', '-d', '--name', name, '-p', `127.0.0.1:${port}:${services.KNOWN_PORTS[kind]}`, ...Object.entries(variables).flatMap(([k, v]) => ['-e', `${k}=${v}`]), s.image];
    const record = serviceRecord(slot, kind, owner, 'docker', port, s.url(variables, '127.0.0.1', port), { container: name }, facts.name);
    putService(record);
    docker(['rm', '-f', '-v', name]);
    const r = docker(args);
    if (!r.ok) return notStarted(record, `\`docker run\` of ${s.image} failed: ${tail(r, 1)}`, `docker ${args.join(' ')}`);
    if (await waitFor(() => docker(['exec', name, ...s.ready(variables)]).ok)) return started(record);
    const logs = tail(docker(['logs', '--tail', '3', name]), 3);
    return notStarted(record, `${kind} in the container ${name} did not answer within ${SERVICE_READY_MS / 1000} seconds: ${logs}`, `docker ${args.join(' ')}`);
  },
  async local(slot, kind, owner, facts) {
    const port = services.slotPort(kind, appPort(slot));
    if (!port) return { why: `the ${kind} port of slot ${slot} would be above 65535: lower slots.base_port`, command: null };
    const dir = join(SERVICE_DIR, `${kind}-slot${slot}`);
    const record = serviceRecord(slot, kind, owner, 'local', port, LOCAL[kind].url(port), { dir }, facts.name);
    putService(record);
    stopLocal(kind, dir, port);
    mkdirSync(SERVICE_DIR, { recursive: true });
    const failure = LOCAL[kind].start(facts.localDir, dir, port);
    if (failure) return notStarted(record, failure, null);
    const ready = await waitFor(async () => Boolean(localPid(kind, dir, port)) && (await services.listening(port)), 30000);
    return ready ? started(record) : notStarted(record, `the local ${kind} did not answer on port ${port} within 30 seconds`, null);
  },
};

// Local instances, for a machine without Docker. Their data lives in factory/.sessions/services, which a session cannot
// write, and they listen on 127.0.0.1 only. A session reaches them from its sandbox and they run outside it, so they deny
// what would run code there: the tests get a postgres role that may create databases, and the superuser's password,
// which reaches initdb through stdin and never a file, is removed after the set-up. redis runs without CONFIG, MODULE,
// DEBUG and the commands that connect to another host.
const LOCAL = {
  postgres: {
    url: (port) => `postgresql://factory:factory@127.0.0.1:${port}/app`,
    start(bin, dir, port) {
      const password = randomUUID();
      const init = sh(join(bin, 'initdb'), ['-D', dir, '-U', 'postgres', '--pwfile=/dev/stdin', '-A', 'scram-sha-256', '-E', 'UTF8', '--no-locale'], { input: `${password}\n` });
      if (!init.ok) return `initdb failed: ${tail(init, 1)}`;
      const start = sh(join(bin, 'pg_ctl'), ['-D', dir, '-l', join(dir, 'server.log'), '-w', '-t', '60', '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, 'start']);
      if (!start.ok) return `pg_ctl start failed: ${tail(start, 1)}`;
      const sql = ['-c', "CREATE ROLE factory LOGIN CREATEDB PASSWORD 'factory'", '-c', 'CREATE DATABASE app OWNER factory', '-c', 'ALTER ROLE postgres PASSWORD NULL'];
      const role = sh(join(bin, 'psql'), ['-v', 'ON_ERROR_STOP=1', '-q', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', ...sql], { env: { ...process.env, PGPASSWORD: password } });
      return role.ok ? null : `psql could not create the role and the database: ${tail(role, 1)}`;
    },
  },
  redis: {
    url: (port) => `redis://127.0.0.1:${port}`,
    start(bin, dir, port) {
      mkdirSync(dir, { recursive: true });
      const off = ['CONFIG', 'MODULE', 'DEBUG', 'MIGRATE', 'REPLICAOF', 'SLAVEOF'].flatMap((command) => ['--rename-command', command, '']);
      const args = ['--port', String(port), '--bind', '127.0.0.1', '--dir', dir, '--daemonize', 'yes', '--pidfile', join(dir, 'redis.pid'), '--logfile', join(dir, 'redis.log'), '--save', '', '--appendonly', 'no', ...off];
      const r = sh(join(bin, 'redis-server'), args);
      return r.ok ? null : `redis-server failed: ${tail(r, 1)}`;
    },
  },
};

// The pid of the local instance in dir while it runs: the first line of postgres's postmaster.pid or of redis.pid,
// when that process still names its folder (postgres -D <dir>) or its port (redis-server 127.0.0.1:<port>), not a
// process that got the pid after a restart, such as your own postgres.
function localPid(kind, dir, port) {
  const file = join(dir, kind === 'postgres' ? 'postmaster.pid' : 'redis.pid');
  const pid = existsSync(file) ? Number(readFileSync(file, 'utf8').split('\n')[0]) : 0;
  if (!Number.isInteger(pid) || pid <= 0 || !processExists(pid)) return 0;
  const command = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? '';
  return command.includes(kind === 'postgres' ? dir : `:${port}`) ? pid : 0;
}

function stopLocal(kind, dir, port) {
  const pid = localPid(kind, dir, port);
  if (pid) {
    try {
      process.kill(pid, kind === 'postgres' ? 'SIGINT' : 'SIGTERM');
    } catch {}
    const deadline = Date.now() + 15000;
    while (processExists(pid) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
  const ok = !pid || !processExists(pid);
  if (ok) rmSync(dir, { recursive: true, force: true });
  return { ok, out: '', err: ok ? '' : `the local ${kind} (pid ${pid}) did not stop` };
}

// Stops a service run.sh started and removes what it left: the container with its volumes, the compose project with
// its volumes, or the local instance with its data. A service it did not start stays as it is.
function stopService(r) {
  if (r.stop?.container) {
    const out = docker(['rm', '-f', '-v', r.stop.container]);
    return /No such container/i.test(out.err) ? { ...out, ok: true } : out;
  }
  if (r.stop?.project) {
    mkdirSync(SERVICE_DIR, { recursive: true });
    const out = docker(['compose', '-p', r.stop.project, 'down', '-v'], { cwd: SERVICE_DIR });
    if (out.ok) rmSync(join(SERVICE_DIR, `${r.stop.project}.compose.yml`), { force: true });
    return out;
  }
  if (r.stop?.dir) return stopLocal(r.kind, r.stop.dir, r.port);
  return { ok: true, out: '', err: '' };
}

// Stops and forgets the services whose record matches: a merged ticket's, a slot's after its merge-result test, and on
// cleanup. A stop that fails, such as while Docker is down, keeps the record, so the next cleanup tries again.
function releaseServices(match, who) {
  for (const r of serviceState().services.filter(match)) {
    try {
      const out = stopService(r);
      if (!out.ok) {
        say(`${who}: could not stop ${r.kind} of slot ${r.slot}: ${tail(out, 1)}`);
        continue;
      }
      dropService(r);
      if (r.stop) event('env-stopped', { ticket: r.ticket, detail: `${r.kind} of slot ${r.slot}, ${HOW[r.how]}`, message: `${who}: stopped ${r.kind} of slot ${r.slot}, ${HOW[r.how]}` });
    } catch (error) {
      say(`${who}: could not stop ${r.kind} of slot ${r.slot}: ${error.message}`);
    }
  }
}

// A slot serves one ticket at a time. What another ticket left there goes, so this ticket's tests start from a clean
// service, not one with the other ticket's migrations.
function serveSlot(slot, owner) {
  releaseServices((r) => r.slot === slot && r.ticket !== owner, owner);
}

// The ladder for kind in slot on behalf of owner, a ticket id: each step of services.envPlan until one works. Returns
// { record, reused } or { propose: { why, command } }. It installs nothing.
async function provision(slot, kind, owner) {
  const facts = await serviceFacts(slot, kind);
  for (;;) {
    const plan = services.envPlan(kind, facts);
    if (plan.step === 'propose') return { propose: plan };
    if (plan.step === 'existing') {
      const c = plan.configured;
      const record = plan.record ? { ...plan.record, ticket: owner } : { ticket: owner, slot, kind, how: 'existing', host: c.host, port: c.port, env: { [c.name]: c.value }, started_at: stamp(), stop: null };
      putService(record);
      return { record, reused: true };
    }
    const result = await START[plan.step](slot, kind, owner, facts);
    if (result.record) return { record: result.record, reused: false };
    facts.failed = { ...facts.failed, [plan.step]: result };
  }
}

// The services of a slot start: what another ticket left in the slot goes, and each needed kind is provisioned. A kind
// that cannot start is logged, and the session can still ask for it, which asks a person. Returns the slot env.
async function serveServices(owner, slot) {
  if (!services) return slotEnv(slot);
  serveSlot(slot, owner);
  for (const kind of neededServices()) {
    const r = await provision(slot, kind, owner);
    if (r.propose) say(`${owner}: ${kind} for slot ${slot} did not start: ${r.propose.why}`);
  }
  return slotEnv(slot);
}

// True when this process runs below pid: the session's own Bash commands do, a command another session started does not.
function descendsFrom(pid) {
  let at = process.ppid;
  for (let i = 0; i < 32 && at > 1; i++) {
    if (at === pid) return true;
    at = Number((spawnSync('ps', ['-o', 'ppid=', '-p', String(at)], { encoding: 'utf8' }).stdout ?? '').trim()) || 0;
  }
  return false;
}

// run.sh env need <kind>: a ticket session asks for a service its tests need. It runs outside the session's sandbox,
// takes only a kind of the table, and acts only for the session that runs it and that session's slot. Exit 0 with the
// connection lines and one sentence, 1 when nothing safe worked and the ticket is needs-human, 2 when it refuses.
async function envNeed(args) {
  const usage = `usage: factory/run.sh env need <kind>, with kind one of ${STARTABLE.join(', ')}`;
  if (!services) throw new PersonError('factory/services.mjs is missing: a person runs /factory:init --upgrade.', 2);
  const id = process.env.FACTORY_TICKET ?? '';
  if (!/^T-\d+$/.test(id) || process.env.FACTORY_RETRO === '1') throw new PersonError('env need runs inside a ticket session, for that ticket.', 2);
  if (args.length !== 1) throw usageError(usage);
  const [kind] = args;
  if (!STARTABLE.includes(kind)) throw new PersonError(`"${kind}" is no service run.sh can start: it starts ${STARTABLE.join(', ')}. Do not try again: ask a person with needs-human what the tests need.`, 2);
  const session = readJsonFile(sessionFile(id));
  const t = tickets().find((x) => x.id === id && !x.archived);
  if (!t || session?.kind !== 'ticket' || !Number.isInteger(session.slot) || !isRunning(session) || !descendsFrom(session.pid)) {
    throw new PersonError(`no running session of ${id} started this command. env need acts only for the session that runs it.`, 2);
  }
  const result = await provision(session.slot, kind, id);
  if (result.propose) {
    const { why, command } = result.propose;
    const reason = attention({
      question: `The tests of ${id} need a ${kind} server, and none can start here: ${why}. How should they reach ${kind}?`,
      recommended: `Run \`${command}\`, then \`factory/run.sh resume ${id}\`. The next session asks for ${kind} again.`,
      options: `\`factory/run.sh resume ${id} --note "cannot test here"\`: the session goes on without ${kind}, names the criteria it could not test, and the merge waits for your approve.`,
    });
    // The session ends at needs-human, and its end notifies the person with this line.
    update(t, { status: 'needs-human' }, { needsHuman: `${reason.text}\n(run.sh env need, ${stamp()})` });
    event('env-need', { ticket: id, status: 'needs-human', detail: `${kind}: ${why}. Proposed: ${command}`, message: '' });
    console.error(`factory/run.sh env need: ${kind} cannot start here: ${why}. ${id} is needs-human now with that question. Stop the session.`);
    process.exitCode = 1;
    return;
  }
  const r = result.record;
  writeEnvFile(join(WORKTREES, id), slotEnv(session.slot).lines);
  event('env-need', { ticket: id, status: t.status, detail: `${kind}: ${r.how} on ${r.host}:${r.port}, slot ${session.slot}`, message: '' });
  const lines = Object.entries(r.env).map(([name, value]) => `${name}=${value}`);
  const test = String(config.commands?.test_fast || config.commands?.test || '<test command>');
  const runs = r.how === 'existing' ? 'already runs' : `runs ${HOW[r.how]}`;
  console.log([...lines, `${kind} ${runs} on ${r.host}:${r.port} for slot ${session.slot}: put ${lines.length === 1 ? 'that line' : 'those lines'} in front of the test command, as in \`${lines.join(' ')} ${test}\`.`].join('\n'));
  if (result.reused || r.how === 'existing') return;
  const learned = withServices((state) => !state.learned.includes(kind) && state.learned.push(kind));
  if (learned && !list(config.services).includes(kind)) {
    event('env-learned', { ticket: id, detail: `${kind}: each slot start provisions it now`, message: '' });
    console.log(`Each slot start of this project now provisions ${kind} on this machine. A person makes it permanent with "services": ["${kind}"] in factory/config.json.`);
  }
}

// run.sh env status [<id>]: for a person, what each slot has running, for which ticket, and what each slot start provisions.
async function envStatus(args) {
  const usage = 'usage: factory/run.sh env status [<id>]';
  if (args.length > 1 || (args[0] && !/^T-\d+$/.test(args[0]))) throw usageError(usage);
  const [id] = args;
  const state = serviceState();
  const slotName = (slot) => (slot === mergeSlot() ? `slot ${slot} (merge tests)` : slot === SLOTS + 1 ? `slot ${slot} (retro)` : `slot ${slot}`);
  const rows = state.services.filter((r) => !id || r.ticket === id).sort((a, b) => a.slot - b.slot || a.kind.localeCompare(b.kind));
  const out = rows.length ? [] : [id ? `${id} has no service from run.sh.` : 'No slot has a service from run.sh.'];
  for (const r of rows) {
    const alive = Boolean(r.started_at) && (await serviceAlive(r));
    const what = r.stop?.container ? `container ${r.stop.container}` : r.stop?.project ? `compose project ${r.stop.project}` : r.stop?.dir ? `data in ${r.stop.dir}` : 'run.sh did not start it and does not stop it';
    const since = r.started_at ? `since ${r.started_at}` : 'its start did not finish';
    out.push(`${slotName(r.slot)}: ${r.kind} ${HOW[r.how]} on ${r.host}:${r.port}, for ${r.ticket}, ${since}${alive ? '' : ', not answering'}. ${Object.keys(r.env).join(', ')}. ${what}.`);
  }
  const configured = list(config.services).filter((kind) => STARTABLE.includes(kind));
  const learned = state.learned.filter((kind) => !configured.includes(kind));
  if (configured.length || learned.length) {
    out.push('', `Each slot start provisions: ${[...configured.map((k) => `${k} (factory/config.json)`), ...learned.map((k) => `${k} (a session asked for it)`)].join(', ')}.`);
    if (learned.length) out.push(`Make it permanent with "services": ${JSON.stringify([...configured, ...learned])} in factory/config.json.`);
  }
  console.log(out.join('\n'));
}

async function envCommand([verb, ...args]) {
  if (verb === 'need') return envNeed(args);
  if (verb === 'status') return envStatus(args);
  throw usageError(`usage: factory/run.sh env need <kind> | env status [<id>]`);
}

// B8 steps 1 and 2: create the worktree, give it a slot and the slot's services, install, index, and check the baseline.
async function prepare(ticket, slot, local) {
  const dir = join(WORKTREES, ticket.id);
  const branch = `factory/${ticket.id}`;
  const fresh = !existsSync(dir);
  // The default branch first: whether the init is merged decides the base.
  git(['fetch', 'origin', defaultBranch(), '--quiet']);
  const resume = `\`factory/run.sh resume ${ticket.id}\``;
  // A branch that exists holds code a session wrote: its install, fixes, tests and index run confined. A new branch
  // holds the base, which a person or the merge policy merged.
  const exists = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
  const box = exists && (fresh || config.codegraph) ? confinement() : null;
  if (box?.mode === 'refused') {
    needsHuman(ticket, {
      question: `The code of ${branch} must run in a sandbox: ${box.why}. How should it run?`,
      recommended: `Install the sandbox tool (bubblewrap on Linux), then run ${resume}.`,
      options: 'Set "confine_tests": "prefer" in factory/config.json to run it without a sandbox, or delete the branch so the ticket starts from the base.',
    });
    return null;
  }
  if (fresh) {
    mkdirSync(WORKTREES, { recursive: true });
    const r = exists ? git(['worktree', 'add', dir, branch]) : git(['worktree', 'add', '-b', branch, dir, baseRef()]);
    if (!r.ok) {
      needsHuman(ticket, {
        question: `git could not create the worktree ${dir} for ${branch}. What blocks it?`,
        recommended: `Read the git error below, remove a leftover folder or branch lock, then run ${resume}.`,
        options: `Run factory/run.sh cleanup when an old ticket holds the folder, or delete the branch ${branch} when it should start fresh.`,
        details: tail(r, 5),
      });
      return null;
    }
  }
  if (!fresh && ticket.status === 'stale' && !rebaseStale(ticket, dir)) return null;
  const port = Number(config.slots?.base_port ?? 3101) + slot - 1;
  const { lines, env, ports } = await serveServices(ticket.id, slot);
  writeEnvFile(dir, lines);
  const run = (command, network) => (exists ? ticketCommand(ticket, command, dir, { network, env, ports }) : shell(command, dir, env));
  if (fresh && config.commands?.install) {
    const r = run(config.commands.install, 'any');
    if (!r.ok) {
      needsHuman(ticket, {
        question: `The install command failed in the fresh worktree ${dir}. Is the dependency setup broken on the base branch or on this machine?`,
        recommended: `Run \`${config.commands.install}\` in ${dir}, fix the cause, then run ${resume}.`,
        options: 'Fix commands.install in factory/config.json, or delete the worktree so the next start installs from scratch.',
        details: tail(r),
      });
      return null;
    }
  }
  const fix = fresh ? afterInstall(run) : null;
  if (fix) {
    needsHuman(ticket, {
      question: `The fix for this machine \`${fix.command}\` from factory/.machine.json failed in the fresh worktree ${dir}. Does this machine still need it?`,
      recommended: `Run \`factory/run.sh doctor --fix\`, which rewrites factory/.machine.json, then run ${resume}.`,
      options: 'Delete the line from factory/.machine.json when the lockfile now has the package, or run the command by hand in the worktree to see the error.',
      details: tail(fix.result),
    });
    return null;
  }
  if (fresh && config.slot_setup_command) {
    const r = shell(fillSlot(config.slot_setup_command, slot, port), dir, env);
    if (!r.ok) {
      needsHuman(ticket, {
        question: `slot_setup_command failed for slot ${slot}. Is the slot's database or service available?`,
        recommended: `Run the command by hand in the worktree, fix the cause, then run ${resume}.`,
        options: 'Fix slot_setup_command in factory/config.json, or lower slots.count when this machine cannot host that many slots.',
        details: tail(r),
      });
      return null;
    }
  }
  if (config.codegraph) {
    const command = fresh ? config.codegraph_index_command : config.codegraph_update_command;
    if (command) run(command, 'any');
  }
  if (fresh && config.commands?.test) {
    const r = run(config.commands.test, 'local');
    if (!r.ok) {
      needsHuman(ticket, {
        question: `red baseline: the test command fails on a fresh worktree of ${baseRef()}, before any ticket change. Who fixes the base branch?`,
        recommended: `Fix the failing tests on ${baseBranch()}, delete the worktree ${dir}, then run ${resume}.`,
        options: 'Write a bug ticket for the failure and make this ticket depend on it, or fix commands.test in factory/config.json when the command itself is wrong.',
        details: tail(r),
      });
      return null;
    }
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
  needsHuman(ticket, {
    question: `The rebase of the stale branch factory/${ticket.id} onto ${ref} failed without a conflict. What state is the worktree ${dir} in?`,
    recommended: `Read the git error below, rebase the branch by hand in ${dir}, then run \`factory/run.sh resume ${ticket.id}\`.`,
    options: 'Close the PR and delete the branch to rebuild the ticket from the base, or close the ticket when the change is no longer needed.',
    details: tail(r, 5),
  });
  return false;
}

const realPath = (path) => (existsSync(path) ? realpathSync(path) : path);

// Commands only a person runs, and the person's views. Project rules that allow them stay out of every session: a
// session never merges, opens a session, starts the watcher or runs the doctor, which installs and runs every suite.
const PERSON_ONLY = /run\.sh (watch|retro|resume|split|approve|open|console|inbox|review|status|digest|autonomy|doctor)\b|factory\/doctor\.mjs\b/;

// How a sandboxed session runs Bash. "sandbox", the default: any command the sandbox holds runs without an allow rule,
// bounded by the deny rules, the guard hook, the write list and the network allowlist. "allowlist": every command needs
// an allow rule, as in 1.4. Without the sandbox every command needs an allow rule whatever session_bash says.
const sessionBash = () => (config.session_bash === 'allowlist' ? 'allowlist' : 'sandbox');

// The git files a sandboxed session must not write. Claude Code opens the whole git folder to a session in a linked
// worktree, and run.sh later runs git there outside the sandbox: a session that wrote the hooks, the config or its
// worktree's .git file could run code outside the sandbox, and one that moved the base branch or another worktree's
// HEAD could merge its own work.
function gitDenyWrite(dir) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], dir);
  const own = git(['rev-parse', '--absolute-git-dir'], dir);
  if (!common.ok || !own.ok) return [];
  const c = common.out;
  const worktrees = join(c, 'worktrees');
  const others = existsSync(worktrees) ? readdirSync(worktrees).map((name) => join(worktrees, name)).filter((path) => realPath(path) !== realPath(own.out)) : [];
  return [join(c, 'hooks'), join(c, 'config'), join(c, 'HEAD'), join(c, 'index'), join(c, 'packed-refs'), join(c, 'refs/heads', baseBranch()), join(dir, '.git'), ...others];
}

const commandList = (value) => (Array.isArray(value) ? value : [value]).map((v) => String(v ?? '').trim()).filter(Boolean);

// The test and typecheck commands a session may run: commands.test (the gate), commands.test_fast (the coder and the
// commit guard), commands.typecheck (a string or a list), each alone or with arguments, and commands.test_targeted:
// permission patterns such as "npm run test:pure -w backend -- *" for one test file or one workspace.
function testRules() {
  const c = config.commands ?? {};
  const rules = [];
  for (const command of [...commandList(c.test), ...commandList(c.test_fast), ...commandList(c.typecheck)]) rules.push(`Bash(${command})`, `Bash(${command} *)`);
  for (const pattern of commandList(c.test_targeted)) rules.push(/^Bash\([^]*\)$/.test(pattern) ? pattern : `Bash(${pattern})`);
  return rules;
}

// Permission rules and the Bash sandbox that apply only to this session. B4 and plan item 1.
// A retro session (retroOf set) gets the same rules plus the "retro" block: its worktree may hold memory and archive writes.
// Returns the settings file and whether the session runs sandboxed.
function sessionSettings(ticket, dir, local, retroOf = null) {
  const template = JSON.parse(readFileSync(join(F, 'session-settings.json'), 'utf8'));
  const temp = realPath(tmpdir());
  const base = baseBranch();
  const fill = (rule) =>
    rule
      .replaceAll('{{WORKTREE}}', dir)
      .replaceAll('{{FACTORY_HOME}}', HOME)
      .replaceAll('{{TICKET}}', ticket.id)
      .replaceAll('{{RETRO_TICKET}}', retroOf ?? '')
      .replaceAll('{{TMPDIR}}', temp)
      .replaceAll('{{BASE}}', base);
  const fillAll = (value) => {
    if (typeof value === 'string') return fill(value);
    if (Array.isArray(value)) return value.map(fillAll);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, fillAll(v)]));
    return value;
  };
  const allow = [...template.permissions.allow.map(fill), ...testRules()];
  if (retroOf) allow.push(...(template.retro?.allow ?? []).map(fill));
  if (process.env.FACTORY_PLUGIN_DIR) allow.push(`Read(/${resolve(process.env.FACTORY_PLUGIN_DIR)}/**)`);
  const deny = [];
  const worktreeWrites = new Set(retroOf ? template.retro?.worktree_writes ?? [] : []);
  for (const rule of template.permissions.deny) {
    for (const root of new Set([dir, HOME])) {
      if (root === dir && worktreeWrites.has(rule)) continue;
      deny.push(fill(rule.replaceAll('{{ROOT}}', root)));
    }
  }
  if (local) deny.push(...(template.local_mode?.deny ?? []).map(fill));
  // Headless sessions ignore a project's allow rules until someone accepts the folder's trust prompt.
  // Settings passed with --settings apply regardless, so the project's rules travel with the session.
  const projectFile = join(dir, '.claude', 'settings.json');
  if (existsSync(projectFile)) {
    const project = JSON.parse(readFileSync(projectFile, 'utf8')).permissions ?? {};
    allow.push(...(project.allow ?? []).filter((rule) => !PERSON_ONLY.test(rule)));
    deny.push(...(project.deny ?? []));
  }
  // The sandbox limits what Bash commands and the scripts they start can write and reach, which permission
  // rules cannot see. The tickets folder is not added as a working directory then, because the sandbox lets
  // commands write in every working directory. A read rule keeps the other tickets readable.
  // sandbox_env moves package caches from the home folder, which sandboxed commands cannot write, to the temp folder.
  const sandbox = SANDBOX && template.sandbox ? fillAll(template.sandbox) : null;
  if (sandbox) {
    sandbox.autoAllowBashIfSandboxed = sessionBash() === 'sandbox';
    sandbox.filesystem = { ...sandbox.filesystem, denyWrite: [...(sandbox.filesystem?.denyWrite ?? []), ...gitDenyWrite(dir)] };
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
// watch starts sessions in their own process group, so a Ctrl-C in its terminal reaches only run.sh, which then waits for them.
let detachSessions = false;

// ---------- Process identity, session records, the watcher state and the daily spending cap ----------

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// The start time of a process as ps prints it, or null. Together with the pid it names one process: when the system
// gives a dead process's pid to another process, the start time differs.
function startTime(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  const out = (r.stdout ?? '').trim().replace(/\s+/g, ' ');
  return r.status === 0 && out ? out : null;
}

let myIdentity = null;
const me = () => (myIdentity ??= { pid: process.pid, start: startTime(process.pid) });

// True when the process { pid, start } runs. Without a start time, as in a lock an older run.sh wrote, the pid decides.
function isRunning(identity) {
  const pid = Number(identity?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || !processExists(pid)) return false;
  if (!identity.start) return true;
  const now = startTime(pid);
  return now === null || now === identity.start;
}

// factory/.sessions/<id>.json: one record per session that run.sh started, removed after run.sh handled its end.
// { id, kind, ticket, session_id, pid, start, log, offset, started_at, status_before, pr_before, slot, limit,
//   limited_by_day, owner }. owner is the run.sh that follows the session.
const SESSION_NAME = /^(retro-)?T-\d+\.json$/;
const sessionFile = (id) => join(SESSIONS, `${id}.json`);

function writeSession(record) {
  mkdirSync(SESSIONS, { recursive: true });
  writeAtomic(sessionFile(record.id), `${JSON.stringify(record, null, 2)}\n`);
}

function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function sessionRecords() {
  if (!existsSync(SESSIONS)) return [];
  return readdirSync(SESSIONS)
    .filter((name) => SESSION_NAME.test(name))
    .map((name) => readJsonFile(join(SESSIONS, name)))
    .filter((record) => record?.id);
}

const removeSession = (id) => rmSync(sessionFile(id), { force: true });

// The watcher's state for `run.sh status`: last tick, host failures, the day of the last cap notification.
const loadState = () => readJsonFile(STATE_FILE) ?? {};
function saveState(patch) {
  mkdirSync(SESSIONS, { recursive: true });
  writeAtomic(STATE_FILE, `${JSON.stringify({ ...loadState(), ...patch }, null, 2)}\n`);
}

const today = () => new Date().toISOString().slice(0, 10);

// daily_budget_usd in factory/config.json, default 25. 0 or less turns the cap off.
function dailyCap() {
  const cap = Number(config.daily_budget_usd ?? 25);
  return cap > 0 ? cap : Infinity;
}

// Today's spend, the UTC day, from factory/usage.csv: the cost of every run whose last activity is today.
function spentToday() {
  const day = today();
  return readCsv(join(F, 'usage.csv'))
    .filter((r) => String(r.finished || r.started || '').slice(0, 10) === day)
    .reduce((sum, r) => sum + (Number(r.cost_usd) || 0), 0);
}

// True when today's spend is at or over the cap. Nothing starts then: no ticket, retro or feedback round.
// It logs the stop and notifies once per UTC day.
function capReached() {
  const cap = dailyCap();
  if (!Number.isFinite(cap)) return false;
  const spent = spentToday();
  // A session that stopped at the day's limit ends the day too, so no run of ever smaller sessions follows it.
  if (spent < cap && loadState().cap_hit !== today()) {
    note('cap', '');
    return false;
  }
  const day = today();
  const why = spent >= cap ? `today's spend ${spent.toFixed(2)} USD is at or over daily_budget_usd ${cap.toFixed(2)} USD` : `a session stopped at the day's limit, with ${spent.toFixed(2)} of ${cap.toFixed(2)} USD counted in usage.csv`;
  const detail = `${why}. No ticket, retro or feedback round starts before 00:00 UTC`;
  note('cap', `daily spending cap reached: ${detail}`);
  if (loadState().cap_notified !== day) {
    saveState({ cap_notified: day });
    event('budget-cap', { cost_usd: spent, detail, message: '' });
    const reason = attention({
      question: `The factory spent ${spent.toFixed(2)} USD today (UTC), at or over daily_budget_usd ${cap.toFixed(2)} USD. Should it spend more today?`,
      recommended: 'Let it wait. Work starts again after 00:00 UTC.',
      options: 'Raise daily_budget_usd in factory/config.json. The watcher reads it on its next tick.',
    });
    notify('budget-cap', { reason: reason.line });
  }
  return true;
}

// A session's --max-budget-usd: the smaller of what the ticket or retro has left and what the day has left.
// byDay says the day's cap is the smaller one, so a stop at the limit is the daily cap and not the ticket budget.
function sessionLimit(left) {
  const day = dailyCap() - spentToday();
  const limit = Math.min(left, day);
  return { limit: Number.isFinite(limit) ? Math.max(limit, 0.01) : 0, byDay: day < left };
}

// The documented Claude Code OpenTelemetry variables for one session, from the telemetry block of config.json, or
// nothing when telemetry is off. Auth headers come only from the environment variable telemetry.headers_env names.
function telemetryEnv(id, kind, line) {
  const t = config.telemetry;
  if (!t || t.enabled !== true) return {};
  for (const key of Object.keys(t).filter((k) => /header/i.test(k) && k !== 'headers_env')) {
    note(`telemetry-${key}`, `telemetry.${key} in factory/config.json is ignored: config.json is committed. Put the headers in an environment variable and name it in telemetry.headers_env`);
  }
  if (!t.otlp_endpoint) {
    note('telemetry', 'telemetry.enabled is true but telemetry.otlp_endpoint is empty: sessions run without telemetry');
    return {};
  }
  // OTEL_RESOURCE_ATTRIBUTES takes key=value pairs separated by commas. Values are percent-encoded.
  const value = (v) => encodeURIComponent(String(v || 'unknown'));
  const attributes = `factory.project=${value(basename(HOME))},factory.ticket=${value(id)},factory.line=${value(line)},factory.kind=${kind}`;
  const env = {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_METRICS_EXPORTER: t.metrics === false ? 'none' : 'otlp',
    OTEL_LOGS_EXPORTER: t.logs === false ? 'none' : 'otlp',
    OTEL_EXPORTER_OTLP_PROTOCOL: String(t.protocol || 'grpc'),
    OTEL_EXPORTER_OTLP_ENDPOINT: String(t.otlp_endpoint),
    OTEL_RESOURCE_ATTRIBUTES: [process.env.OTEL_RESOURCE_ATTRIBUTES, attributes].filter(Boolean).join(','),
  };
  if (t.metrics !== false && t.metrics_temporality) env.OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE = String(t.metrics_temporality);
  if (t.traces === true) {
    env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA = '1';
    env.OTEL_TRACES_EXPORTER = 'otlp';
  }
  if (t.log_tool_details === true) env.OTEL_LOG_TOOL_DETAILS = '1';
  if (t.headers_env) {
    const headers = process.env[t.headers_env];
    if (headers) env.OTEL_EXPORTER_OTLP_HEADERS = headers;
    else note('telemetry-headers', `telemetry.headers_env names ${t.headers_env}, which is not set: sessions export without auth headers`);
  }
  return env;
}

// B8 step 3: one headless session per ticket. A retro session (retroOf set) runs /factory:retro for that ticket
// with FACTORY_TICKET=retro-<id>, FACTORY_RETRO=1 and the budget retro_budget_usd. It writes the session record.
function launch(ticket, dir, local, { retroOf = null, slot = null } = {}) {
  const sessionId = randomUUID();
  const budget = retroOf ? Number(config.retro_budget_usd ?? 1) || 0 : Number(ticket.budget_usd) || 0;
  const left = budget <= 0 ? Infinity : retroOf ? budget : Math.max(budget - (Number(ticket.cost_usd) || 0), 0.05);
  const { limit, byDay } = sessionLimit(left);
  const settings = sessionSettings(ticket, dir, local, retroOf);
  const args = [
    '-p', retroOf ? `/factory:retro ${retroOf}` : `/factory:ticket ${ticket.id}`,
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
  // The factory's .mcp.json holds the CodeGraph and Context7 servers that init turned on. Claude Code starts them outside
  // the sandbox, so the file comes from the main checkout: the worktree's copy is the session's to edit.
  if ((config.codegraph || config.context7?.enabled === true) && existsSync(join(HOME, '.mcp.json'))) args.push('--mcp-config', join(HOME, '.mcp.json'));
  if (limit > 0) args.push('--max-budget-usd', limit.toFixed(2));
  if (process.env.FACTORY_PLUGIN_DIR) args.push('--plugin-dir', process.env.FACTORY_PLUGIN_DIR);
  const kind = retroOf ? 'retro' : 'ticket';
  const line = retroOf ? tickets().find((t) => t.id === retroOf)?.line : ticket.line;
  const env = {
    ...process.env,
    ...telemetryEnv(retroOf ?? ticket.id, kind, line),
    FACTORY_TICKET: ticket.id,
    FACTORY_HOME: HOME,
    FACTORY_SESSION_ID: sessionId,
    FACTORY_WORKTREE: dir,
    FACTORY_BASE_BRANCH: baseBranch(),
    FACTORY_BASE_REF: baseRef(),
    FACTORY_LOCAL: local ? '1' : '0',
    FACTORY_RETRO: retroOf ? '1' : '0',
    FACTORY_ASSUMPTIONS: assumptionMode(),
    GIT_EDITOR: 'true',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS || '7200000',
  };
  const logFile = join(LOGS, `${ticket.id}.log`);
  const offset = existsSync(logFile) ? statSync(logFile).size : 0;
  const fd = openSync(logFile, 'a');
  const child = spawn(CLAUDE, args, { cwd: dir, env, stdio: ['ignore', fd, fd], detached: detachSessions });
  closeSync(fd);
  const record = {
    id: ticket.id,
    kind,
    ticket: retroOf ?? ticket.id,
    session_id: sessionId,
    pid: child.pid ?? 0,
    start: startTime(child.pid),
    log: logFile,
    offset,
    started_at: stamp(),
    status_before: ticket.status ?? '',
    pr_before: ticket.pr ?? '',
    slot,
    limit,
    limited_by_day: byDay,
    owner: me(),
  };
  writeSession(record);
  const cap = limit > 0 ? `, at most ${limit.toFixed(2)} USD${byDay ? ' (daily cap)' : ''}` : '';
  event(retroOf ? 'retro-start' : 'session-start', { ticket: ticket.id, status: ticket.status ?? '', detail: `pid ${record.pid}, session ${sessionId}${cap}`, message: '' });
  const run = { child, record, started: Date.now(), paused: false };
  run.done = new Promise((done) => {
    child.on('exit', (code) => done(code ?? 1));
    child.on('error', () => done(127));
  });
  return run;
}

// The session's part of its log, from the offset where it started.
function sessionLog(record) {
  try {
    return readFileSync(record.log).subarray(Number(record.offset) || 0).toString('utf8');
  } catch {
    return '';
  }
}

function jsonLines(text) {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    });
}

// True when the session's log ends with the result line that claude -p writes last.
const endsWithResult = (record) => jsonLines(sessionLog(record)).at(-1)?.type === 'result';

// Keeps the documented session totals next to usage.csv, for the report cross-check.
function saveResult(record) {
  const result = jsonLines(sessionLog(record))
    .reverse()
    .find((entry) => entry?.type === 'result');
  if (!result) return null;
  const summary = {
    ticket_id: record.id,
    session_id: result.session_id ?? record.session_id,
    subtype: result.subtype,
    is_error: result.is_error,
    total_cost_usd: result.total_cost_usd,
    duration_ms: result.duration_ms,
    num_turns: result.num_turns,
    model_usage: result.modelUsage,
  };
  writeFileSync(join(LOGS, `${record.id}.results.jsonl`), JSON.stringify(summary) + '\n', { flag: 'a' });
  return summary;
}

// The default budget of a production line, from budgets_usd in config.json.
const lineBudget = (line) => Number(config.budgets_usd?.[line] ?? { feature: 5, small: 2, bug: 2.5 }[line] ?? 2);
// The budget_usd a person would give a ticket that ran out: what it has, plus the default of its line, rounded up.
const suggestedBudget = (t) => Math.ceil(Math.max(Number(t.cost_usd) || 0, Number(t.budget_usd) || 0) + lineBudget(t.line));

const budgetReason = (t, detail) => ({
  question: `budget reached: ${detail}. Should the ticket get more budget?`,
  recommended: `Raise the budget: \`factory/run.sh resume ${t.id} --budget ${suggestedBudget(t)}\`. The next session resumes from the first unfinished step.`,
  options: `Move the remaining criteria to a new ticket with \`factory/run.sh split ${t.id} --criteria <AC ids>\`, or close the PR.`,
});

const gateReason = (t) => ({
  question: `the QC gate failed ${GATE_ROUNDS} rounds (loop_count ${t.loop_count}). Can the coder fix the open findings at all?`,
  recommended: `Read the last round under "Gate results" and "PR feedback", then run \`factory/run.sh resume ${t.id} --reset-loops --note "<what the coder should change>"\`.`,
  options: `Narrow the ticket: move criteria to a new ticket with \`factory/run.sh split ${t.id} --criteria <AC ids>\`, or close it.`,
});

async function runTicket(ticket, slot, local) {
  const budget = Number(ticket.budget_usd) || 0;
  if (budget > 0 && (Number(ticket.cost_usd) || 0) >= budget) {
    needsHuman(ticket, budgetReason(ticket, `cost_usd ${ticket.cost_usd} is at or over budget_usd ${ticket.budget_usd}`));
    return board();
  }
  if ((Number(ticket.loop_count) || 0) >= GATE_ROUNDS) {
    needsHuman(ticket, gateReason(ticket));
    return board();
  }
  if (capReached()) return board();
  const dir = await prepare(ticket, slot, local);
  if (!dir) return board();
  say(`${ticket.id} (${ticket.line}) starts in slot ${slot}: ${dir}`);
  const run = launch(parseTicket(ticket.file), dir, local, { slot });
  active.set(ticket.id, run);
  board();
  const code = await run.done;
  active.delete(ticket.id);
  endTicketSession(run.record, { code, paused: run.paused });
  board();
}

// The end of a ticket session, seen live or found later by reconcile. Removes the session record.
function endTicketSession(record, { code = null, paused = false } = {}) {
  try {
    finishTicket(record, { code, result: saveResult(record), paused });
  } finally {
    removeSession(record.id);
  }
}

// Notifications, the gate limit, the daily cap and a ticket left mid-line. The session or the usage hook may have set
// needs-human, or the session opened a PR. run.sh's own needsHuman notifies itself.
function finishTicket(record, { code, result, paused }) {
  const file = join(TICKETS, `${record.ticket}.md`);
  if (!existsSync(file)) return;
  const after = parseTicket(file);
  const cost = result?.total_cost_usd;
  const how = `exit ${code ?? 'unknown'}${result?.subtype && result.subtype !== 'success' ? ` (${result.subtype})` : ''}`;
  event('session-end', { ticket: after.id, status: after.status, cost_usd: cost, detail: how, message: `${after.id} session ended: ${how}, status ${after.status}, cost ${cost ?? '?'} USD` });
  if (after.status === 'needs-human' && record.status_before !== 'needs-human') {
    const reason = sectionLine(after.text, 'Needs human');
    event('needs-human', { ticket: after.id, status: after.status, cost_usd: after.cost_usd, detail: reason, message: '' });
    notify('needs-human', { id: after.id, status: after.status, reason, url: isUrl(after.pr) ? after.pr : '' });
  } else if (after.status === 'pr-open' && isUrl(after.pr) && after.pr !== record.pr_before) {
    event('pr-opened', { ticket: after.id, status: after.status, cost_usd: after.cost_usd, detail: after.pr, message: '' });
    notify('pr-opened', { id: after.id, status: after.status, url: after.pr });
  }
  if (paused) return;
  if ((Number(after.loop_count) || 0) >= GATE_ROUNDS && !['needs-human', 'pr-open', ...DONE].includes(after.status)) {
    needsHuman(after, gateReason(after));
    return;
  }
  const midLine = LIVE.has(after.status) || (after.status === record.status_before && ['ready', 'stale'].includes(after.status));
  if (!midLine) return;
  const spent = Number(cost) || 0;
  const limit = Number(record.limit) || 0;
  const atLimit = result?.subtype === 'error_max_budget_usd' || (limit > 0 && spent >= 0.9 * limit);
  if (atLimit && record.limited_by_day) {
    const back = record.status_before === 'stale' ? 'stale' : 'ready';
    saveState({ cap_hit: today() });
    update(after, { status: back }, { workLog: `- run.sh ${stamp()}: the session stopped at the daily spending cap after ${spent.toFixed(4)} USD. Status ${back}: the next session resumes after 00:00 UTC.` });
    event('budget-cap', { ticket: after.id, status: back, cost_usd: spent, detail: 'the session stopped at the daily spending cap', message: `${after.id} stopped at the daily spending cap, status ${back}` });
    return;
  }
  if (atLimit) {
    needsHuman(after, budgetReason(after, `the session spent ${spent.toFixed(4)} USD of the ${limit.toFixed(2)} USD left`));
    return;
  }
  needsHuman(after, {
    question: `the session ended with status ${after.status} and ${how} before the ticket reached a PR. What stopped it?`,
    recommended: `Read the log with \`factory/run.sh follow ${after.id} --from-start\`, fix the cause, then run \`factory/run.sh resume ${after.id}\`. The next session resumes from the first unfinished step.`,
    options: `Add budget with \`factory/run.sh resume ${after.id} --add-budget ${lineBudget(after.line)}\` when the log shows a budget stop, or close the ticket.`,
  });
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

// B8 step 4: pause the later of two running tickets that touch the same file. An adopted session has no child here.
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
      event('paused', { ticket: later, status: 'ready', detail: `overlaps ${earlier} on ${shared.join(', ')}`, message: `${later} paused: overlaps ${earlier} on ${shared.join(', ')}` });
    }
  }
}

async function sequential(local) {
  // A sandboxed session cannot write BOARD.md in the main checkout, so run.sh refreshes it while the session runs.
  const timer = setInterval(board, WATCH_MS);
  for (;;) {
    await mergeCheck();
    const all = tickets();
    const next = all.find((t) => startable(t, all, []));
    if (!next || capReached()) break;
    await runTicket(next, 1, local);
  }
  clearInterval(timer);
  board();
  say('no startable ticket left');
}

// The parallel scheduler, shared by parallel and watch. fill() starts every startable ticket that fits a free slot
// and returns at once: it never waits for a running session. ended() runs after each session. adopt() gives a slot to
// a session that a stopped run.sh started, until its process ends.
function scheduler(local, ended = () => {}) {
  const slots = new Map();
  const runs = new Set();
  const track = (id, slot, work) => {
    slots.set(slot, id);
    const run = work.finally(() => {
      slots.delete(slot);
      active.delete(id);
      runs.delete(run);
      ended();
    });
    runs.add(run);
  };
  const freeSlot = () => [...Array(SLOTS).keys()].map((n) => n + 1).find((n) => !slots.has(n));
  const fill = () => {
    const all = tickets();
    const waiting = all.some((t) => !active.has(t.id) && startable(t, all, [...active.keys()]));
    if (slots.size >= SLOTS || !waiting || capReached()) return;
    for (const t of all) {
      if (slots.size >= SLOTS) break;
      if (active.has(t.id) || !startable(t, all, [...active.keys()])) continue;
      const slot = freeSlot();
      if (!slot) break;
      active.set(t.id, { started: Date.now(), paused: false });
      const work = runTicket(t, slot, local).catch((error) => {
        // An error in run.sh itself stops this ticket, never the other running tickets.
        say(`${t.id}: run.sh error: ${error.message}`);
        try {
          needsHuman(parseTicket(t.file), {
            question: `run.sh failed while it ran ${t.id}: ${error.message}. Is a file broken, or is this a bug in run.sh?`,
            recommended: `Read factory/logs/watch.log and the ticket file, fix the cause, then run \`factory/run.sh resume ${t.id}\`.`,
            options: 'Report the error and the log lines to the plugin owners, or close the ticket.',
          });
        } catch {}
      });
      track(t.id, slot, work);
    }
  };
  const adopt = (id, slot, work) => track(id, slot && !slots.has(slot) ? slot : `adopted-${id}`, work);
  return { fill, runs, adopt };
}

async function parallel(local) {
  const { fill, runs } = scheduler(local);
  await mergeCheck();
  fill();
  // The merge check awaits the git host, so a slow host must not start a second round on top of the first.
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      checkOverlap();
      await mergeCheck();
      fill();
      board();
    } finally {
      checking = false;
    }
  }, WATCH_MS);
  while (runs.size) {
    await Promise.race(runs);
    fill();
  }
  clearInterval(timer);
  board();
  say('no startable ticket left');
}

// file and done serve the retro: it writes the board into the retro worktree with its ticket already done.
function board({ file = join(F, 'BOARD.md'), done = null } = {}) {
  const all = tickets().map((t) => (t.id === done ? { ...t, status: 'done' } : t));
  const count = (inColumn) => all.filter(inColumn).length;
  const lines = ['# Factory board', '', `Generated ${stamp()} by factory/run.sh. ${COLUMNS.map(([name, inColumn]) => `${name}: ${count(inColumn)}`).join('. ')}.`, ''];
  for (const [name, inColumn] of COLUMNS) {
    const column = all.filter(inColumn);
    if (name === 'Awaiting Merge') column.sort((a, b) => (LINE_ORDER[a.line] ?? 9) - (LINE_ORDER[b.line] ?? 9) || a.id.localeCompare(b.id));
    lines.push(`## ${name} (${column.length})`, '');
    if (!column.length) {
      lines.push('None.', '');
      continue;
    }
    lines.push('| id | line | title | step | loops | cost USD | CI | PR |', '|---|---|---|---|---|---|---|---|');
    for (const t of column) {
      const id = `[[${t.id}]]${t.status === 'stale' ? ' stale' : ''}`;
      lines.push(`| ${id} | ${cell(t.line)} | ${cell(t.title)} | ${cell(currentStep(t))} | ${t.loop_count || 0} | ${(Number(t.cost_usd) || 0).toFixed(2)} | ${cell(t.ci)} | ${prLink(t)} |`);
    }
    lines.push('');
  }
  writeAtomic(file, lines.join('\n'));
}

const ago = (time) => {
  const seconds = Math.round((Date.now() - Date.parse(time)) / 1000);
  if (!Number.isFinite(seconds)) return '';
  return seconds < 120 ? `${seconds} s ago` : seconds < 7200 ? `${Math.round(seconds / 60)} min ago` : `${Math.round(seconds / 3600)} h ago`;
};

// The factory's health: the watcher, its last tick, the git host, today's spend, the slots, the sessions run.sh
// follows and the base branch. `run.sh status` prints it, `run.sh inbox --json` returns it.
function healthInfo() {
  const lock = readLock(WATCH_LOCK);
  const state = loadState();
  const records = sessionRecords();
  const cap = dailyCap();
  const spent = spentToday();
  const host = state.host ?? {};
  const base = baseInfo();
  return {
    watcher: !lock ? 'not running' : isRunning(lock) ? 'running' : 'stale lock',
    watcher_pid: lock?.pid || null,
    last_tick: state.last_tick ?? null,
    host_failures: Number(host.failures) || 0,
    host_last_error: host.failures ? host.last_error ?? 'unknown' : '',
    host_next_try: host.next_at ?? null,
    spent_today_usd: Number(spent.toFixed(4)),
    daily_budget_usd: Number.isFinite(cap) ? cap : null,
    cap_reached: spent >= cap || state.cap_hit === today(),
    day: today(),
    slots_in_use: records.filter((r) => r.kind === 'ticket' && isRunning(r)).length,
    slots: SLOTS,
    sessions: records.map((r) => ({ id: r.id, pid: r.pid, running: isRunning(r) })),
    base: { branch: base.branch, ref: base.ref, fallback: base.fallback, default_branch: base.configured },
  };
}

const baseText = (base) =>
  base.fallback ? `${base.ref} (fallback: ${refOf(base.default_branch)} has no factory/run.sh until the init is merged)` : base.ref;

function health() {
  const h = healthInfo();
  const watcher = h.watcher === 'running' ? `running, pid ${h.watcher_pid}` : h.watcher === 'stale lock' ? `not running (factory/.watch.lock names pid ${h.watcher_pid}, which no longer runs)` : 'not running';
  const cap = h.daily_budget_usd ?? Infinity;
  const rows = [
    ['watcher', watcher],
    ['last tick', h.last_tick ? `${h.last_tick} (${ago(h.last_tick)})` : 'none yet'],
    ['host failures', `${h.host_failures} in a row${h.host_failures ? `, last: ${h.host_last_error}` : ''}${h.host_next_try ? `, next try ${h.host_next_try}` : ''}`],
    ['spend today', `${h.spent_today_usd.toFixed(2)} of ${Number.isFinite(cap) ? cap.toFixed(2) : 'no cap,'} USD (UTC ${h.day})${h.spent_today_usd >= cap ? ', cap reached' : ''}`],
    ['slots in use', `${h.slots_in_use} of ${h.slots}`],
    ['sessions', h.sessions.length ? `${h.sessions.length} tracked: ${h.sessions.map((r) => `${r.id} pid ${r.pid} ${r.running ? 'running' : 'ended'}`).join(', ')}` : '0 tracked'],
    ['base', baseText(h.base)],
  ];
  const width = Math.max(...rows.map(([key]) => key.length));
  console.log('Health');
  for (const [key, value] of rows) console.log(`  ${`${key}:`.padEnd(width + 2)}${value}`);
  console.log('');
}

async function status() {
  health();
  await mergeCheck();
  const rows = tickets()
    .filter((t) => !t.archived)
    .map((t) => [t.id, t.line, t.status, currentStep(t), t.loop_count || 0, elapsed(t), (Number(t.cost_usd) || 0).toFixed(2), t.ci || '', t.pr || '']);
  printTable(['id', 'line', 'status', 'step', 'loops', 'elapsed', 'cost USD', 'CI', 'PR'], rows);
}

// run.sh events: the event log, filtered by ticket and time. One line per event, or the JSON lines with --json.
function events(args) {
  const usage = 'usage: factory/run.sh events [--ticket <id>] [--since <ISO time>] [--json]';
  const options = { ticket: null, since: null, json: false };
  for (let i = 0; i < args.length; i++) {
    const m = /^--(ticket|since)(?:=(.*))?$/.exec(args[i]);
    if (args[i] === '--json') options.json = true;
    else if (m) options[m[1]] = m[2] ?? args[++i] ?? '';
    else return console.error(usage), (process.exitCode = 2);
  }
  const since = options.since === null ? null : Date.parse(options.since);
  if (options.ticket === '' || Number.isNaN(since)) return console.error(usage), (process.exitCode = 2);
  const entries = existsSync(EVENTS) ? jsonLines(readFileSync(EVENTS, 'utf8')).filter(Boolean) : [];
  const shown = entries.filter((e) => (!options.ticket || e.ticket === options.ticket) && (since === null || Date.parse(e.time) >= since));
  for (const e of shown) {
    if (options.json) console.log(JSON.stringify(e));
    else console.log([e.time, e.event, e.ticket || '-', e.status || '-', e.cost_usd === null || e.cost_usd === undefined ? '-' : `${Number(e.cost_usd).toFixed(4)} USD`, e.detail].join('  ').trimEnd());
  }
  if (!shown.length && !options.json) console.log('(no events)');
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
  show('Per line', group((r) => lineOf.get(r.ticket_id) ?? (String(r.ticket_id).startsWith('retro-') ? 'retro' : 'unknown')));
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
  const all = tickets();
  for (const t of all) {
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
    releaseServices((r) => r.ticket === t.id, t.id);
    if (existsSync(dir)) {
      const r = git(['worktree', 'remove', '--force', dir]);
      say(r.ok ? `${t.id}: removed ${dir}` : `${t.id}: could not remove ${dir}: ${r.err}`);
    }
    if (git(['rev-parse', '--verify', '--quiet', `refs/heads/factory/${t.id}`]).ok) {
      const r = git(['branch', '-D', `factory/${t.id}`]);
      say(r.ok ? `${t.id}: deleted branch factory/${t.id}` : `${t.id}: ${r.err}`);
    }
  }
  // A service whose ticket file is gone has no merge left to wait for.
  releaseServices((r) => !all.some((t) => t.id === r.ticket), 'cleanup');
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

// ---------- Unattended mode: locks, the checkout sync, the retro and the watch loop ----------

// A lock file holds JSON { owner, pid, start }: the owner's process id and process start time. A lock without a pid,
// such as the one /factory:retro writes, is never taken over. An older lock holds "[owner] <pid>" as text.
function readLock(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object') return { owner: String(value.owner ?? ''), pid: Number(value.pid) || 0, start: value.start ?? null };
  } catch {}
  const words = text.split(/\s+/);
  const pid = Number(words.at(-1));
  return { owner: words[0], pid: Number.isInteger(pid) && pid > 0 ? pid : 0, start: null };
}

const lockHeld = (held) => Boolean(held && (!held.pid || isRunning(held)));

function takeLock(file, owner, what) {
  const text = `${JSON.stringify({ owner, ...me() })}\n`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, text, { flag: 'wx' });
      return { ok: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const held = readLock(file);
    if (lockHeld(held)) return { ok: false, held };
    const detail = `took over the stale ${what} lock of pid ${held?.pid ?? 'unknown'}${held?.start ? ` started ${held.start}` : ''}: that run.sh no longer runs`;
    event('lock-takeover', { ticket: what === 'retro' ? held?.owner ?? '' : '', detail, message: detail });
    rmSync(file, { force: true });
  }
  return { ok: false, held: readLock(file) };
}

// Writes the lock for this process, over a lock whose owner no longer runs. reconcile uses it to adopt a retro.
function claimLock(file, owner) {
  writeAtomic(file, `${JSON.stringify({ owner, ...me() })}\n`);
}

function releaseLock(file) {
  if (readLock(file)?.pid === process.pid) rmSync(file, { force: true });
}

// The usage hook's lock (hooks/usage.mjs), so no hook writes usage.csv while the sync replaces it.
function withUsageLock(work) {
  return withDirLock(join(F, '.usage.lock'), work);
}

// A lock that is a folder, the usage hook's kind: work runs while this process holds it. A lock older than a minute is
// stale. Returns what work returns, or null when the lock stayed taken for 15 seconds.
function withDirLock(lock, work) {
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60000) rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (Date.now() > deadline) return null;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// Tracked files with staged or unstaged changes in the main checkout. Raw output: the status column starts with a space.
function changedTrackedFiles() {
  const r = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=no'], { cwd: HOME, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const entries = r.stdout.split('\0');
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].length < 4) continue;
    files.push(entries[i].slice(3));
    if (/^[RC]/.test(entries[i])) files.push(entries[++i]);
  }
  return [...new Set(files)];
}

// Adds the saved local rows back into the usage.csv the fast-forward brought, under that file's header.
// A run's identity is ticket, session, agent id and model. The usage hook rewrites a run's rows in place,
// so the local row is the newer one and replaces the incoming row with the same identity. Returns the rows added.
function mergeUsage(file, savedText) {
  const parse = (text) => {
    const lines = text.split('\n').filter((line) => line.trim());
    return { header: lines[0] ?? '', rows: lines.slice(1) };
  };
  const incoming = existsSync(file) ? parse(readFileSync(file, 'utf8')) : { header: '', rows: [] };
  const saved = parse(savedText);
  const header = incoming.header || saved.header;
  const keys = header.split(',');
  const savedKeys = saved.header.split(',');
  const reorder = (line) => {
    const values = line.split(',');
    const row = Object.fromEntries(savedKeys.map((key, i) => [key, values[i] ?? '']));
    return keys.map((key) => row[key] ?? '').join(',');
  };
  const idColumns = ['ticket_id', 'session_id', 'agent_id', 'model'].map((key) => keys.indexOf(key));
  const identity = (line) => (idColumns.every((i) => i >= 0) ? idColumns.map((i) => line.split(',')[i]).join('\t') : line);
  const rows = [...incoming.rows];
  const at = new Map(rows.map((line, i) => [identity(line), i]));
  let added = 0;
  for (const line of saved.rows.map(reorder)) {
    const i = at.get(identity(line));
    if (i !== undefined) {
      rows[i] = line;
      continue;
    }
    at.set(identity(line), rows.length);
    rows.push(line);
    added += 1;
  }
  writeAtomic(file, `${[header, ...rows].join('\n')}\n`);
  return added;
}

// Brings the main checkout to origin/<default> after a merge, so its memory, archive and run.sh stay current.
// Only a fast-forward of the default branch, and only when BOARD.md and usage.csv are the only changed tracked files.
// It never stashes, resets or forces: any other change skips the sync with the reason in the log.
function syncCheckout() {
  const branch = defaultBranch();
  const target = `origin/${branch}`;
  const skip = (why) => note('sync', `checkout sync skipped: ${why}`);
  const fetched = git(['fetch', 'origin', branch, '--quiet']);
  if (!fetched.ok) return skip(`git fetch origin ${branch} failed: ${tail(fetched, 1)}`);
  const current = git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!current.ok || current.out !== branch) return skip(`the main checkout is on ${current.ok ? current.out : 'a detached HEAD'}, not ${branch}`);
  const head = git(['rev-parse', 'HEAD']).out;
  const theirs = git(['rev-parse', '--verify', '--quiet', target]);
  if (!theirs.ok) return skip(`${target} does not exist`);
  if (theirs.out === head) return note('sync', '');
  if (!git(['merge-base', '--is-ancestor', 'HEAD', target]).ok) return skip(`${target} is not a fast-forward of the local ${branch}. Merge it by hand`);
  const changed = changedTrackedFiles();
  if (!changed) return skip('git status failed');
  const others = changed.filter((file) => !RUNTIME_FILES.includes(file));
  if (others.length) return skip(`local changes to the tracked files ${others.join(', ')}. Commit or discard them`);
  const usageFile = join(F, 'usage.csv');
  const result = withUsageLock(() => {
    const saved = existsSync(usageFile) ? readFileSync(usageFile, 'utf8') : null;
    const runtime = changed.filter((file) => RUNTIME_FILES.includes(file));
    const restored = runtime.length ? git(['checkout', 'HEAD', '--', ...runtime]) : { ok: true };
    const ff = restored.ok ? git(['merge', '--ff-only', '--quiet', target]) : restored;
    if (!ff.ok) {
      if (saved !== null) writeAtomic(usageFile, saved);
      return { ok: false, why: tail(ff, 2) };
    }
    return { ok: true, added: saved === null ? 0 : mergeUsage(usageFile, saved) };
  });
  board();
  if (!result) return skip('factory/.usage.lock stayed locked for 15 seconds');
  if (!result.ok) return note('sync', `checkout sync failed and kept the local files: ${result.why}`);
  note('sync', '');
  say(`checkout synced: ${branch} fast-forwarded to ${theirs.out.slice(0, 7)}, ${result.added} local usage rows added back`);
  const moved = git(['diff', '--name-only', head, theirs.out]).out.split('\n');
  const reload = ['factory/run.sh', 'factory/config.json'].filter((file) => moved.includes(file));
  if (reload.length) say(`${reload.join(' and ')} changed: restart the watcher to use the new version`);
}

let retroRun = null;

// The retro worktree R: branch factory/retro-<id> from the base, a slot env file, the install command, and the
// runtime files the retro commits: usage.csv and a board that shows the ticket done.
function prepareRetro(id) {
  const dir = join(WORKTREES, `retro-${id}`);
  const branch = `factory/retro-${id}`;
  git(['fetch', 'origin', baseBranch(), '--quiet']);
  // A folder left by a killed retro goes first. The branch stays, so its commits are kept.
  if (existsSync(dir)) git(['worktree', 'remove', '--force', dir]);
  git(['worktree', 'prune']);
  if (existsSync(dir)) return { error: `the leftover folder ${dir} could not be removed` };
  mkdirSync(WORKTREES, { recursive: true });
  const exists = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
  // A retro branch that exists holds commits of a killed retro session: its install and fixes run confined.
  const run = (command, network) => (exists ? ticketCommand({ id: `retro-${id}` }, command, dir, { network }) : shell(command, dir));
  if (exists && config.commands?.install && confinement().mode === 'refused') return { error: `the retro branch ${branch} must install in a sandbox: ${confinement().why}` };
  const r = exists ? git(['worktree', 'add', dir, branch]) : git(['worktree', 'add', '-b', branch, dir, baseRef()]);
  if (!r.ok) return { error: `worktree set-up failed: ${tail(r, 3)}` };
  // The retro runs tests next to running tickets, so it takes the slot after the last ticket slot.
  const slot = SLOTS + 1;
  const port = Number(config.slots?.base_port ?? 3101) + slot - 1;
  const lines = (config.slot_env ?? []).map((line) => fillSlot(line, slot, port));
  if (config.env_file && lines.length) writeFileSync(join(dir, config.env_file), lines.join('\n') + '\n');
  if (config.commands?.install) {
    const install = run(config.commands.install, 'any');
    if (!install.ok) return { dir, error: `install failed in ${dir}: ${tail(install, 3)}` };
  }
  const fix = afterInstall(run);
  if (fix) return { dir, error: `the fix for this machine \`${fix.command}\` from factory/.machine.json failed in ${dir}: ${tail(fix.result, 3)}` };
  if (config.slot_setup_command) {
    const setup = shell(fillSlot(config.slot_setup_command, slot, port), dir);
    if (!setup.ok) return { dir, error: `slot set-up failed for the retro slot ${slot}: ${tail(setup, 3)}` };
  }
  mkdirSync(join(dir, 'factory'), { recursive: true });
  if (existsSync(join(F, 'usage.csv'))) copyFileSync(join(F, 'usage.csv'), join(dir, 'factory/usage.csv'));
  board({ file: join(dir, 'factory/BOARD.md'), done: id });
  return { dir, slot, port };
}

// Removes the retro worktree R and tears down its slot. The branch stays, so its commits are kept.
function removeRetroTree(id, slot = null) {
  const dir = join(WORKTREES, `retro-${id}`);
  if (!existsSync(dir)) return;
  if (slot && config.slot_teardown_command) shell(fillSlot(config.slot_teardown_command, slot, Number(config.slots?.base_port ?? 3101) + Number(slot) - 1), dir);
  const r = git(['worktree', 'remove', '--force', dir]);
  say(r.ok ? `retro ${id}: removed ${dir}` : `retro ${id}: could not remove ${dir}: ${r.err}`);
}

// run.sh retro <id>: the mechanical half of /factory:retro. run.sh holds the lock, creates and removes R, installs,
// and sets the ticket done once the retro PR exists. The session (FACTORY_RETRO=1) learns, archives in R, commits,
// pushes and opens the PR. Returns done, failed, lost (no result line: the watcher starts it once more) or skipped.
async function runRetro(id) {
  const ticket = tickets().find((t) => t.id === id);
  const branch = `factory/retro-${id}`;
  if (!ticket) return say(`retro ${id}: factory/tickets/${id}.md does not exist`), 'skipped';
  if (ticket.archived) return say(`retro ${id}: the archive holds the ticket, so its retro is done`), 'done';
  if (ticket.status !== 'merged') return say(`retro ${id}: status is ${ticket.status}. A retro starts after the merge, at status merged`), 'skipped';
  if (!isUrl(ticket.pr)) return say(`retro ${id} needs a person: a local-mode ticket has no PR. Run /factory:retro ${id} in claude`), 'skipped';
  let existing;
  try {
    const repo = hostRepo();
    existing = await findPr(adapter(repo), repo, branch);
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    return say(`retro ${id} did not start: ${error.message}`), 'skipped';
  }
  if (existing?.state === 'CLOSED') {
    say(`retro ${id} needs a person: the retro PR ${existing.url} was closed without a merge. Set status done, or delete ${branch} and run factory/run.sh retro ${id} again`);
    return 'failed';
  }
  if (existing) {
    update(ticket, { status: 'done' });
    say(`${id} already has the retro PR ${existing.url}: status done`);
    return 'done';
  }
  if (capReached()) return say(`retro ${id} waits for the daily spending cap`), 'skipped';
  const lock = takeLock(RETRO_LOCK, id, 'retro');
  if (!lock.ok) return say(`retro ${id} waits: factory/.retro.lock is held by ${lock.held?.owner ?? 'another retro'}`), 'skipped';
  let prepared = {};
  let record = null;
  try {
    prepared = prepareRetro(id);
    if (prepared.error) {
      const reason = attention({
        question: `The retro of ${id} could not prepare its worktree: ${prepared.error}. What blocks it?`,
        recommended: `Fix the cause, then run factory/run.sh retro ${id}.`,
        options: `Run /factory:retro ${id} in claude, or set the ticket done to skip the retro.`,
      });
      event('retro-failed', { ticket: id, status: ticket.status, detail: reason.line, message: `retro ${id} stopped: ${prepared.error}` });
      notify('retro-failed', { id, status: ticket.status, reason: reason.line });
      return 'failed';
    }
    say(`retro ${id} starts: ${prepared.dir}`);
    retroRun = launch({ id: `retro-${id}` }, prepared.dir, false, { retroOf: id, slot: prepared.slot });
    record = retroRun.record;
    const code = await retroRun.done;
    retroRun = null;
    return await retroOutcome(record, code);
  } finally {
    retroRun = null;
    if (prepared.dir) removeRetroTree(id, prepared.slot);
    if (record) removeSession(record.id);
    releaseLock(RETRO_LOCK);
    board();
  }
}

// After a retro session, live or found by reconcile: done when the retro PR exists. A session that ended without its
// result line is lost: the first loss leaves the ticket merged for one more retro, the second needs a person.
async function retroOutcome(record, code) {
  const id = record.ticket;
  const ticket = tickets().find((t) => t.id === id && !t.archived);
  const result = saveResult(record);
  const how = `exit ${code ?? 'unknown'}`;
  event('retro-end', { ticket: id, status: ticket?.status ?? '', cost_usd: result?.total_cost_usd, detail: how, message: `retro ${id} session ended: ${how}, cost ${result?.total_cost_usd ?? '?'} USD` });
  let pr = null;
  let checkFailed = '';
  try {
    const repo = hostRepo();
    pr = await findPr(adapter(repo), repo, `factory/retro-${id}`);
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    checkFailed = ` The retro PR check failed: ${error.message}.`;
    say(`retro ${id}: the retro PR check failed: ${error.message}`);
  }
  if (pr && pr.state !== 'CLOSED' && ticket) {
    update(ticket, { status: 'done' });
    event('retro-pr-opened', { ticket: id, status: 'done', cost_usd: result?.total_cost_usd, detail: pr.url, message: `${id} retro PR ${pr.url}: status done` });
    notify('retro-pr-opened', { id, status: 'done', url: pr.url });
    return 'done';
  }
  let reason;
  if (!endsWithResult(record) && ticket) {
    const at = stamp();
    const losses = (Number(ticket.retro_lost) || 0) + 1;
    if (losses < 2) {
      update(ticket, { retro_lost: losses }, { workLog: `- run.sh ${at}: retro session lost at ${at}, restarted.` });
      event('retro-lost', { ticket: id, status: 'merged', detail: 'the retro session stopped without a result line. The next tick starts it once more', message: `retro ${id}: session lost at ${at}, restarted on the next tick` });
      return 'lost';
    }
    update(ticket, { retro_lost: losses });
    reason = attention({
      question: `The retro session of ${id} stopped without a result for the second time, last at ${at}. What ends it?`,
      recommended: `Read factory/logs/retro-${id}.log, fix the cause, set retro_lost to 0 in the ticket, then run factory/run.sh retro ${id}.`,
      options: `Run /factory:retro ${id} in claude, or set the ticket done to skip the retro.`,
    });
  } else {
    reason = attention({
      question: `the retro session ended without a PR (${how}). ${id} stays merged.${checkFailed} Why did it open no PR?`,
      recommended: `Read factory/logs/retro-${id}.log, fix the cause, then run factory/run.sh retro ${id}.`,
      options: `Run /factory:retro ${id} in claude, or set the ticket done to skip the retro.`,
    });
  }
  event('retro-failed', { ticket: id, status: 'merged', cost_usd: result?.total_cost_usd, detail: reason.line, message: `retro ${id}: ${reason.line}` });
  notify('retro-failed', { id, status: 'merged', reason: reason.line });
  return 'failed';
}

// A retro whose run.sh stopped: the outcome, then the worktree, the record and the lock go.
async function endOrphanRetro(record) {
  try {
    return await retroOutcome(record, null);
  } finally {
    removeRetroTree(record.ticket, record.slot);
    removeSession(record.id);
    const held = readLock(RETRO_LOCK);
    if (held && (held.pid === process.pid || !lockHeld(held))) rmSync(RETRO_LOCK, { force: true });
    board();
  }
}

// An open retro or seed PR changes factory/memory/, so the next retro waits for its merge. The branches come from the remote.
async function openMemoryPr(host, repo) {
  const r = git(['ls-remote', '--heads', 'origin']);
  if (!r.ok) throw new HostError(`git ls-remote origin failed: ${tail(r, 1)}`);
  const branches = r.out
    .split('\n')
    .map((line) => line.split('\t')[1]?.replace(/^refs\/heads\//, ''))
    .filter((branch) => branch && /^factory\/(retro|seed)-/.test(branch));
  for (const branch of branches) {
    const pr = await findPr(host, repo, branch);
    if (pr?.state === 'OPEN') return { ...pr, branch };
  }
  return null;
}

// The merged ticket the watcher retros next, or null. tried holds the tickets this watcher already started a retro for:
// a retro that ends without a PR is not repeated until a person looks at it. A host failure throws HostError.
async function nextRetro(tried) {
  const waiting = tickets().filter((t) => !t.archived && t.status === 'merged' && isUrl(t.pr) && !tried.has(t.id) && (Number(t.retro_lost) || 0) < 2);
  if (!waiting.length) return note('retro', ''), null;
  const held = existsSync(RETRO_LOCK) ? readLock(RETRO_LOCK) : null;
  if (lockHeld(held)) return note('retro', `auto retro waits: factory/.retro.lock is held by ${held.owner}`), null;
  const repo = hostRepo();
  const open = await openMemoryPr(adapter(repo), repo);
  if (open) return note('retro', `auto retro for ${waiting[0].id} waits: ${open.branch} has the open PR ${open.url}`), null;
  note('retro', '');
  return waiting[0].id;
}

// Waits until a process no longer runs.
function waitForExit(identity, ms = 1000) {
  return new Promise((done) => {
    const timer = setInterval(() => {
      if (isRunning(identity)) return;
      clearInterval(timer);
      done();
    }, ms);
  });
}

// A lost ticket session: no process and no result line. The first loss sends the ticket back with one automatic
// restart, the second needs a person. lost_sessions counts the losses.
function sessionLost(ticket, record) {
  const at = stamp();
  const losses = (Number(ticket.lost_sessions) || 0) + 1;
  event('session-lost', { ticket: ticket.id, status: ticket.status, cost_usd: ticket.cost_usd, detail: `no running process and no result line in factory/logs/${ticket.id}.log, loss ${losses}`, message: `${ticket.id} session lost at ${at}: no running process and no result line` });
  if (losses >= 2) {
    needsHuman(
      ticket,
      {
        question: `The session of ${ticket.id} stopped without a result for the second time, last at ${at}. What ends the sessions on this machine?`,
        recommended: `Read the end of factory/logs/${ticket.id}.log and factory/logs/watch.log for a crash, a kill or a full disk, fix the cause, then run \`factory/run.sh resume ${ticket.id}\`. It resets lost_sessions.`,
        options: 'Close the ticket when the machine cannot run it.',
      },
      { lost_sessions: losses },
    );
    return;
  }
  // A stale ticket goes back to stale, so run.sh rebases it again. A ticket without a record but with a PR goes to
  // stale too: that reruns the gate and pushes, which fits every ticket that already has a PR.
  const back = record ? (record.status_before === 'stale' ? 'stale' : 'ready') : isUrl(ticket.pr) ? 'stale' : 'ready';
  update(ticket, { status: back, lost_sessions: losses }, { workLog: `- run.sh ${at}: session lost at ${at}, restarted.` });
  event('session-restarted', { ticket: ticket.id, status: back, detail: `status ${back}, the one automatic restart`, message: `${ticket.id} goes back to ${back} for its one automatic restart` });
}

const isMine = (owner) => owner?.pid === process.pid && (!owner.start || owner.start === me().start);

// Crash recovery, at watcher start and every tick. It compares the tickets in running or qc-gate and the session
// records with the processes that run:
// - a record whose run.sh still runs is left to that run.sh;
// - a session whose run.sh stopped is adopted while its process runs, and finished when it ends;
// - a session that ended with its result line gets the normal end-of-session handling;
// - a lost session (no process, no result line) gets one automatic restart, then needs-human;
// - a retro lock whose owner no longer runs is released and its worktree removed.
async function reconcile(sched, { adoptRetro, retroEnded }) {
  const records = sessionRecords();
  const tracked = new Set(records.map((r) => r.ticket));
  for (const record of records) {
    if (isMine(record.owner) || isRunning(record.owner)) continue;
    if (record.kind === 'retro') {
      if (isRunning(record)) adoptRetro(record);
      else retroEnded(record.ticket, await endOrphanRetro(record));
      continue;
    }
    const ticket = tickets().find((t) => t.id === record.ticket);
    if (!ticket || ticket.archived) {
      removeSession(record.id);
      continue;
    }
    if (isRunning(record)) {
      adoptTicket(sched, record);
      continue;
    }
    if (endsWithResult(record) || !LIVE.has(ticket.status)) {
      endTicketSession(record);
    } else {
      removeSession(record.id);
      sessionLost(ticket, record);
    }
  }
  for (const t of tickets()) {
    if (t.archived || !LIVE.has(t.status) || active.has(t.id) || tracked.has(t.id)) continue;
    // No record: a run.sh older than the records, or a record lost with the disk. The log decides.
    const record = { id: t.id, kind: 'ticket', ticket: t.id, log: join(LOGS, `${t.id}.log`), offset: 0, status_before: '', pr_before: '' };
    if (endsWithResult(record)) finishTicket(record, { code: null, result: saveResult(record), paused: false });
    else sessionLost(t, null);
  }
  const held = readLock(RETRO_LOCK);
  if (held?.pid && !isRunning(held) && /^T-\d+$/.test(held.owner) && !tracked.has(held.owner)) {
    removeRetroTree(held.owner);
    rmSync(RETRO_LOCK, { force: true });
    event('retro-lock-released', { ticket: held.owner, detail: `factory/.retro.lock of pid ${held.pid} released: that run.sh no longer runs` });
  }
}

// A ticket session whose run.sh stopped while it still runs. The watcher follows it until its process ends, then
// handles its end as its own. It keeps its slot meanwhile.
function adoptTicket(sched, record) {
  record.owner = me();
  writeSession(record);
  event('session-adopted', { ticket: record.ticket, detail: `pid ${record.pid} of a stopped run.sh`, message: `${record.ticket}: adopted the running session pid ${record.pid} of a stopped run.sh` });
  active.set(record.ticket, { adopted: true, record, started: Date.parse(record.started_at) || Date.now(), paused: false });
  const work = waitForExit(record).then(() => {
    const ticket = tickets().find((t) => t.id === record.ticket);
    if (!ticket || endsWithResult(record) || !LIVE.has(ticket.status)) return endTicketSession(record);
    removeSession(record.id);
    sessionLost(ticket, record);
  });
  sched.adopt(record.ticket, record.slot, work);
}

// Ends every running session: tickets go to needs-human, a retro keeps its branch. Then run.sh exits.
function interrupt(what, code) {
  for (const [id, run] of active) {
    if (!run.record) continue;
    run.paused = true;
    if (run.child) run.child.kill('SIGTERM');
    else if (isRunning(run.record)) process.kill(run.record.pid, 'SIGTERM');
    removeSession(run.record.id);
    const ticket = tickets().find((t) => t.id === id);
    if (!ticket) continue;
    needsHuman(ticket, {
      question: `${what} while the session ran, so ${id} stopped mid-line. Should it run again?`,
      recommended: `Run \`factory/run.sh resume ${id}\`. The next session resumes from the first unfinished step.`,
      options: `Read factory/logs/${id}.log first, or close the ticket.`,
    });
  }
  if (retroRun?.child) {
    retroRun.child.kill('SIGTERM');
    removeSession(retroRun.record.id);
  }
  releaseLock(RETRO_LOCK);
  releaseLock(WATCH_LOCK);
  process.exit(code);
}

function watchOptions(args) {
  const options = { local: false, once: false, print: false, interval: null };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--local') options.local = true;
    else if (arg === '--once') options.once = true;
    else if (arg === '--print-launchd') options.print = true;
    else if (arg === '--interval' || arg.startsWith('--interval=')) {
      const value = Number(arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++i]);
      if (!(value > 0)) return null;
      options.interval = value;
    } else return null;
  }
  return options;
}

// Re-reads factory/config.json at each tick. An unreadable file keeps the last good copy, with the reason in the log.
function reloadConfig() {
  try {
    applyConfig(readConfig());
    note('config', '');
  } catch (error) {
    note('config', `factory/config.json could not be read, the watcher keeps the last good copy: ${error.message}`);
  }
}

// The unattended loop. Each tick: config re-read, reconcile, the host work (merge check, checkout sync, PR feedback,
// one retro), free slots filled, board. Then it sleeps. The host work backs off while the host fails.
async function watch({ local, once, interval }) {
  if (process.env.FACTORY_TICKET) {
    console.error('factory/run.sh watch is for a person. It does not run inside a factory session.');
    process.exit(2);
  }
  eventLog = join(LOGS, 'watch.log');
  const lock = takeLock(WATCH_LOCK, 'watch', 'watch');
  if (!lock.ok) {
    console.error(`factory/run.sh watch: another watcher runs in this checkout, pid ${lock.held?.pid || 'unknown'} in factory/.watch.lock.`);
    process.exit(1);
  }
  process.on('exit', () => releaseLock(WATCH_LOCK));
  detachSessions = true;
  const secondsNow = () => interval ?? (Number(config.watch_interval_seconds) > 0 ? Number(config.watch_interval_seconds) : 300);
  const autoRetroNow = () => config.auto_retro !== false && !local;
  event('watch-start', {
    detail: `pid ${process.pid}`,
    message: `watch started: pid ${process.pid}, every ${secondsNow()} s, ${SLOTS} slots${local ? ', local mode' : ''}${autoRetroNow() ? ', auto retro on' : ', auto retro off'}${once ? ', one tick' : ''}`,
  });

  let stopping = false;
  let pending = false;
  let wakeNap = null;
  const wake = () => {
    pending = true;
    wakeNap?.();
  };
  const nap = (ms) =>
    new Promise((done) => {
      const finish = () => {
        clearTimeout(timer);
        wakeNap = null;
        pending = false;
        done();
      };
      const timer = setTimeout(finish, ms);
      wakeNap = finish;
      if (pending) finish();
    });
  const sched = scheduler(local, wake);
  const { fill, runs } = sched;
  const tried = new Set();
  let retro = null;
  let signals = 0;
  const stop = (signal) => {
    signals += 1;
    if (signals > 1) {
      say(`${signal} again: ending the running sessions`);
      interrupt('run.sh watch was stopped', signal === 'SIGINT' ? 130 : 143);
    }
    stopping = true;
    say(`${signal}: no new work starts. Waiting for ${runs.size + (retro ? 1 : 0)} running sessions. Send ${signal} again to end them`);
    wake();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  // A retro outcome: lost means one more try on a later tick, anything else is not repeated by this watcher.
  const retroEnded = (id, outcome) => (outcome === 'lost' ? tried.delete(id) : tried.add(id));
  const startRetro = (id) => {
    tried.add(id);
    retro = runRetro(id)
      .then((outcome) => retroEnded(id, outcome))
      .catch((error) => say(`retro ${id}: run.sh error: ${error.message}`))
      .finally(() => {
        retro = null;
        wake();
      });
  };
  const adoptRetro = (record) => {
    if (retro) return;
    claimLock(RETRO_LOCK, record.ticket);
    record.owner = me();
    writeSession(record);
    event('session-adopted', { ticket: record.ticket, detail: `retro pid ${record.pid} of a stopped run.sh`, message: `retro ${record.ticket}: adopted the running session pid ${record.pid} of a stopped run.sh` });
    tried.add(record.ticket);
    retro = waitForExit(record)
      .then(() => endOrphanRetro(record))
      .then((outcome) => retroEnded(record.ticket, outcome))
      .catch((error) => say(`retro ${record.ticket}: run.sh error: ${error.message}`))
      .finally(() => {
        retro = null;
        wake();
      });
  };

  // The git host's health. A failed host check doubles the wait before the next one, up to 30 minutes, while local
  // work goes on. The third failure in a row notifies once, and so does the first success after it.
  const saved = loadState().host ?? {};
  const host = { failures: Number(saved.failures) || 0, down: saved.down === true, nextAt: 0, lastError: saved.last_error ?? '' };
  const saveHost = () =>
    saveState({ host: { failures: host.failures, down: host.down, last_error: host.lastError, next_at: host.nextAt > Date.now() ? new Date(host.nextAt).toISOString() : null } });
  const hostWork = async () => {
    if (Date.now() < host.nextAt) {
      note('host', `host checks wait until ${new Date(host.nextAt).toISOString()} after ${host.failures} failures in a row`);
      return;
    }
    note('host', '');
    try {
      await syncMerges();
      syncCheckout();
      // Only host PRs get feedback. Without one, no host is read, so local mode never backs off the merge check.
      if (!stopping && tickets().some((t) => !t.archived && t.status === 'pr-open' && isUrl(t.pr))) {
        const repo = hostRepo();
        await prFeedback(adapter(repo), repo);
      }
      // The merge policy, once the feedback brought the CI states up to date. Code decides, never an agent.
      if (!stopping && (await autoMerge()).length) {
        await syncMerges();
        syncCheckout();
      }
      if (autoRetroNow() && !retro && !stopping) {
        const id = await nextRetro(tried);
        if (id && !stopping) startRetro(id);
      }
      if (host.failures) {
        const detail = `the git host answers again after ${host.failures} failed checks in a row`;
        event(host.down ? 'host-up' : 'host-recovered', { detail, message: detail });
        if (host.down) notify('host-up', { reason: detail });
      }
      Object.assign(host, { failures: 0, down: false, nextAt: 0, lastError: '' });
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      host.failures += 1;
      host.lastError = error.message.split('\n')[0];
      const delay = Math.min(secondsNow() * 1000 * 2 ** host.failures, HOST_BACKOFF_CAP_MS);
      host.nextAt = Date.now() + delay;
      const pause = Number((delay / 1000).toFixed(1));
      event('host-failure', { detail: `${host.lastError} (${host.failures} in a row). Host checks pause for ${pause} s, local work goes on`, message: `host check failed ${host.failures} in a row: ${host.lastError}. Next try in ${pause} s` });
      if (host.failures >= HOST_DOWN_AFTER && !host.down) {
        host.down = true;
        const reason = attention({
          question: `The git host failed ${host.failures} checks in a row: ${host.lastError}. Is it down, or did a login expire?`,
          recommended: 'Run factory/run.sh pr view on an open PR to see the error, then fix the login or wait for the host.',
          options: 'Leave it: the watcher keeps trying, at most every 30 minutes, and notifies when the host answers again.',
        });
        event('host-down', { detail: reason.line, message: '' });
        notify('host-down', { reason: reason.line });
      }
    } finally {
      saveHost();
    }
  };

  const tick = async () => {
    reloadConfig();
    await reconcile(sched, { adoptRetro, retroEnded });
    if (!stopping) await hostWork();
    if (!stopping) fill();
    board();
    saveState({ last_tick: stamp() });
  };
  // A failed tick is logged and the loop goes on: the next tick reads the state again.
  const safeTick = async () => {
    try {
      await tick();
    } catch (error) {
      event('tick-failed', { detail: error.message, message: `tick failed: ${error.message}` });
    }
  };
  // A sandboxed session cannot write BOARD.md, and two running tickets may start to change the same file.
  const timer = setInterval(() => {
    checkOverlap();
    board();
  }, WATCH_MS);
  try {
    while (!stopping) {
      await safeTick();
      if (once) break;
      await nap(secondsNow() * 1000);
    }
    const busy = runs.size + (retro ? 1 : 0);
    if (busy) say(`waiting for ${busy} running session${busy === 1 ? '' : 's'}`);
    while (runs.size || retro) await Promise.allSettled([...runs, retro].filter(Boolean));
  } finally {
    clearInterval(timer);
    board();
    event('watch-stop', { detail: `pid ${process.pid}`, message: 'watch stopped' });
    releaseLock(WATCH_LOCK);
  }
}

const HOST_CLI = { github: 'gh', gitlab: 'glab', azure: 'az' };

function which(name) {
  if (name.includes('/')) return existsSync(name) ? resolve(name) : null;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    try {
      const info = statSync(join(dir, name));
      if (info.isFile() && info.mode & 0o111) return join(dir, name);
    } catch {}
  }
  return null;
}

const xml = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Prints the launchd agent for this checkout on stdout and the launchctl commands on stderr. It writes nothing:
// the person saves the plist in ~/Library/LaunchAgents and loads it.
function printLaunchd({ local, interval }) {
  const plugin = process.env.FACTORY_PLUGIN_DIR ? join(resolve(process.env.FACTORY_PLUGIN_DIR), 'templates/launchd/factory-watch.plist') : null;
  const template = [join(F, 'launchd/factory-watch.plist'), plugin].find((file) => file && existsSync(file));
  if (!template) {
    console.error('factory/launchd/factory-watch.plist is missing. Run /factory:init --upgrade.');
    process.exit(2);
  }
  const label = `com.factory.watch.${basename(HOME).toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`;
  const tools = [CLAUDE, 'git', 'node', HOST_CLI[config.git_host]].filter(Boolean);
  const found = tools.map((tool) => [tool, which(tool)]);
  const dirs = found.filter(([, path]) => path).map(([, path]) => dirname(path));
  const path = [...new Set([...dirs, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
  const flags = [...(local ? ['--local'] : []), ...(interval ? ['--interval', String(interval)] : [])];
  const program = [join(HOME, 'factory/run.sh'), 'watch', ...flags];
  const values = { LABEL: label, CHECKOUT: HOME, PATH: path, LOGS };
  const text = readFileSync(template, 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (key === 'PROGRAM_ARGUMENTS') return program.map((arg) => `<string>${xml(arg)}</string>`).join('\n\t\t');
    return key in values ? xml(values[key]) : match;
  });
  process.stdout.write(text);
  const saved = `~/Library/LaunchAgents/${label}.plist`;
  const missing = found.filter(([, p]) => !p).map(([tool]) => tool);
  console.error(
    [
      'Save the plist and load it:',
      `  ${join(HOME, 'factory/run.sh')} watch --print-launchd${flags.length ? ` ${flags.join(' ')}` : ''} > ${saved}`,
      `  launchctl bootstrap gui/$(id -u) ${saved}`,
      'Stop and unload it:',
      `  launchctl bootout gui/$(id -u)/${label}`,
      ...(missing.length ? [`Not found on PATH: ${missing.join(', ')}. Add their folders to PATH in the plist.`] : []),
    ].join('\n'),
  );
}

// ---------- The person's commands: inbox, resume, split and review ----------
// They change ticket files through update() and only read git. resume and split refuse to run inside a factory
// session: a session never raises its own budget or resets its own gate rounds. A PersonError exits 1 when the
// ticket's state refuses the request and 2 on a usage error.

class PersonError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
const usageError = (usage, why = '') => new PersonError(`${why ? `${why}\n` : ''}${usage}`, 2);
const money = (value) => (Number(value) || 0).toFixed(2);
const localPrFile = (value) => String(value).replace(/^local:\s*/, '').trim();

function personOnly(verb) {
  if (process.env.FACTORY_TICKET) throw new PersonError(`factory/run.sh ${verb} is for a person. It does not run inside a factory session.`, 2);
}

// --name value, --name=value and --flag. Any other word that starts with -- is a usage error.
function personOptions(args, { flags = [], valued = [] }, usage) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=([^]*))?$/.exec(args[i]);
    if (!m) out._.push(args[i]);
    else if (flags.includes(m[1]) && m[2] === undefined) out[m[1]] = true;
    else if (valued.includes(m[1])) {
      const value = m[2] ?? args[++i];
      if (value === undefined) throw usageError(usage, `--${m[1]} needs a value.`);
      out[m[1]] = value;
    } else throw usageError(usage, `unknown option ${args[i]}.`);
  }
  return out;
}

function openTicket(id) {
  if (!/^T-\d+$/.test(id ?? '')) throw new PersonError(`"${id ?? ''}" is no ticket id. Ticket ids look like T-001.`, 2);
  const t = tickets().find((x) => x.id === id);
  if (!t) throw new PersonError(`there is no ticket ${id} in factory/tickets.`);
  if (t.archived) throw new PersonError(`${id} is archived: its retro is done.`);
  return t;
}

// A section's text, or '' when it holds only the template's <placeholder>.
function sectionBody(text, name) {
  const body = (new RegExp(`\\n## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(text)?.[1] ?? '').trim();
  return /^<[^\n]*>$/.test(body) ? '' : body;
}

// The alternatives of "Other options": one per sentence or per ", or" clause. A command in backticks stays whole.
function splitOptions(text) {
  const spans = [];
  const masked = String(text).replace(/`[^`]*`/g, (span) => `\u0000${spans.push(span) - 1}\u0000`);
  const restore = (part) => part.replace(/\u0000(\d+)\u0000/g, (match, i) => spans[Number(i)]);
  const out = [];
  for (const sentence of masked.split(/(?<=[.!?])\s+(?=[A-Z\u0000])/)) {
    for (const piece of sentence.split(/,\s+or\s+/)) {
      let part = restore(piece.trim()).replace(/^or\s+/i, '');
      if (!part) continue;
      part = part[0].toUpperCase() + part.slice(1);
      out.push(/[.!?]$/.test(part) ? part : `${part}.`);
    }
  }
  return out;
}

// The first line of a needs-human reason, split into its parts. null for an older free-text reason.
function parseAttention(text) {
  const m = /^Question:\s*([^]*?)\s+Recommended:\s*([^]*?)\s+Other options:\s*([^]*?)\s*$/.exec(String(text ?? '').split('\n')[0].trim());
  return m ? { question: m[1], recommended: m[2], options: splitOptions(m[3]) } : null;
}

const ACTION_VERBS = new Set(['resume', 'split', 'review', 'retro', 'follow', 'status', 'cleanup']);

// The run.sh commands a reason names in backticks, written relative to the main checkout.
function commandsIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/`([^`]*\bfactory\/run\.sh\s+([a-z]+)\b[^`]*)`/g)) {
    if (ACTION_VERBS.has(m[2])) out.push(m[1].trim().replace(/^\S*factory\/run\.sh/, 'factory/run.sh'));
  }
  return out;
}

function actionLabel(command) {
  const words = command.split(/\s+/);
  const value = (flag) => words[words.indexOf(flag) + 1] ?? '';
  switch (words[1]) {
    case 'resume': {
      const parts = [];
      if (words.includes('--budget')) parts.push(`raise the budget to ${value('--budget')} USD`);
      if (words.includes('--add-budget')) parts.push(`add ${value('--add-budget')} USD to the budget`);
      if (words.includes('--reset-loops')) parts.push('reset the gate rounds');
      const label = parts.length ? `${parts.join(', ')} and resume` : 'resume';
      return `${label[0].toUpperCase()}${label.slice(1)}${words.includes('--note') ? ' with a note' : ''}`;
    }
    case 'split':
      return `Move ${value('--criteria')} to a new ticket`;
    case 'review':
      return `Review ${words[2]}`;
    case 'follow':
      return `Read the session log of ${words[2]}`;
    case 'retro':
      return `Run the retro of ${words[2]}`;
    default:
      return command;
  }
}

const GATE_AGENTS = ['reviewer', 'security', 'qa', 'po'];

// The gate rounds of a ticket: { round, verdicts, findings }. The template's placeholders make no round.
function gateRounds(text) {
  const section = /\n## Gate results\n([\s\S]*?)(?=\n## |$)/.exec(text)?.[1] ?? '';
  const parts = section.split(/^### Round (\d+)[ \t]*$/m);
  const rounds = [];
  for (let i = 1; i < parts.length; i += 2) {
    const verdicts = {};
    const findings = [];
    for (const raw of (parts[i + 1] ?? '').split('\n')) {
      const line = raw.trim();
      const verdict = /^-\s*(reviewer|security|qa|po)\s*:\s*(PASS|FAIL|ACCEPT|REJECT)\b(?!\s*\|)/i.exec(line);
      if (verdict) verdicts[verdict[1].toLowerCase()] ??= verdict[2].toUpperCase();
      else if (/^-\s*\[[a-z]+\]/i.test(line) && !/\(blocker \| major \| minor\)/.test(line)) findings.push(line.replace(/^-\s*/, ''));
    }
    if (Object.keys(verdicts).length) rounds.push({ round: Number(parts[i]), verdicts, findings });
  }
  return rounds;
}

const gateLine = (round) => (round ? `R${round.round} ${GATE_AGENTS.map((a) => round.verdicts[a] ?? '-').join('/')}` : '-');

// A choice the main session made on its own and flagged for a person, one line under "## Assumptions":
// - A<n> <UTC time>: <question>. Assumed: <choice>. Why: <reason>. If wrong: <what must change>. State: <state>
// The state is open, confirmed <who> <time> (approve), unreviewed <time> (the merge policy merged it) or
// rejected <time>: <the person's answer> (the session, after a person's note).
const ASSUMPTION = /^-\s*(A\d+)\s+(\S+):\s+([^]*?)\.?\s+Assumed:\s+([^]*?)\.?\s+Why:\s+([^]*?)\.?\s+If wrong:\s+([^]*?)\.?\s+State:\s+(open|confirmed|unreviewed|rejected)\b\s*([^]*)$/d;

// [{ id, at, question, assumed, why, ifWrong, state, detail, malformed }]. A line that does not parse is open and
// malformed, so the merge policy holds it for a person instead of losing it. The template's <placeholder> line, which
// a session may leave above its first line, is no assumption.
function parseAssumptions(text) {
  return sectionBody(text, 'Assumptions')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^<.*>$/.test(line))
    .map((line) => {
      const m = ASSUMPTION.exec(line);
      if (m) return { id: m[1], at: m[2], question: m[3], assumed: m[4], why: m[5], ifWrong: m[6], state: m[7], detail: m[8], malformed: false };
      return { id: /^-\s*(A\d+)\b/.exec(line)?.[1] ?? 'A?', at: '', question: line.replace(/^-\s*(A\d+\s+)?/, ''), assumed: '', why: '', ifWrong: '', state: 'open', detail: '', malformed: true };
    });
}

// The ticket text with the open assumptions among ids set to state. A malformed line stays as the session wrote it.
function setAssumptionStates(text, ids, state) {
  const lines = sectionBody(text, 'Assumptions')
    .split('\n')
    .map((line) => {
      const m = ASSUMPTION.exec(line.trim());
      return m && m[7] === 'open' && ids.includes(m[1]) ? `${line.trim().slice(0, m.indices[7][0])}${state}` : line;
    });
  return setSection(text, 'Assumptions', lines.join('\n'));
}

// Every open assumption that parses, set to state, with one Work log line that ends with how. Returns them.
function settleAssumptions(t, state, how) {
  const text = readFileSync(t.file, 'utf8');
  const open = parseAssumptions(text).filter((a) => a.state === 'open' && !a.malformed);
  if (!open.length) return [];
  const ids = open.map((a) => a.id);
  writeAtomic(t.file, setSection(setAssumptionStates(text, ids, state), 'Work log', `- run.sh ${stamp()}: ${ids.join(', ')} ${how}.`, true));
  return open;
}

const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);
const cut = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const assumptionSummary = (a) => (a.malformed ? `${a.id} does not follow the assumption format: ${cut(a.question, 80)}` : `${a.id} ${cut(a.question, 80)}`);
const correctCommand = (id) => `factory/run.sh resume ${id} --note "A<n>: <the right choice>"`;
const hasOpenAssumption = (t) => parseAssumptions(t.text).some((a) => a.state === 'open');

// A criterion the session could not test because a service could not run here, after a person's "cannot test here".
// One Work log line per criterion: - main <UTC time>: untested AC<n>: no <kind>. <why>
const UNTESTED = /^-\s*\S+\s+\S+:\s+untested\s+(AC\d+(?:\s*,\s*AC\d+)*)\s*:\s*no\s+([\w.-]+?)\.?(?:\s|$)/i;

// [{ kind, criteria }]: the untested criteria of a ticket by the service they lacked.
function untestedCriteria(text) {
  const byKind = new Map();
  for (const line of sectionBody(text, 'Work log').split('\n')) {
    const m = UNTESTED.exec(line.trim());
    if (m) byKind.set(m[2], [...new Set([...(byKind.get(m[2]) ?? []), ...m[1].split(/\s*,\s*/)])]);
  }
  return [...byKind].map(([kind, criteria]) => ({ kind, criteria }));
}
const untestedSummary = (groups) => groups.map((g) => `${g.criteria.join(', ')} ${g.criteria.length === 1 ? 'was' : 'were'} not tested here: no ${g.kind}`).join('; ');

// The assumptions of a ticket for a person: id, state, question and choice, and with full the reason and the change.
function assumptionLines(t, { full = false } = {}) {
  return parseAssumptions(t.text).map((a) => {
    if (a.malformed) return `${a.id} open, not in the assumption format: ${a.question}`;
    const more = full ? ` Why: ${sentence(a.why)} If wrong: ${sentence(a.ifWrong)}` : '';
    return `${a.id} ${[a.state, a.detail].filter(Boolean).join(' ')}: ${sentence(a.question)} Assumed: ${sentence(a.assumed)}${more}`;
  });
}

// One inbox item. The keys and their order are the contract of /factory:inbox.
function inboxItem(kind, t, fields = {}) {
  return {
    kind,
    ticket: t?.id ?? '',
    title: t?.title ?? '',
    status: t?.status ?? '',
    line: t?.line ?? '',
    question: '',
    recommended: '',
    options: [],
    reason: '',
    pr: t?.pr ?? '',
    cost_usd: Number((Number(t?.cost_usd) || 0).toFixed(4)),
    budget_usd: Number((Number(t?.budget_usd) || 0).toFixed(2)),
    loop_count: Number(t?.loop_count) || 0,
    gate: t ? gateLine(gateRounds(t.text).at(-1)) : '-',
    actions: [],
    ...fields,
  };
}

// A needs-human ticket. The commands its reason names come first, then the resume a person needs: a budget above
// the cost when the budget ran out, --reset-loops after 3 failed gate rounds, otherwise a note.
function needsHumanItem(t) {
  const reason = sectionBody(t.text, 'Needs human');
  const parsed = parseAttention(reason);
  const actions = [];
  const add = (command) => {
    if (!actions.some((a) => a.command === command)) actions.push({ label: actionLabel(command), command });
  };
  for (const command of commandsIn(reason)) add(command);
  const has = (pattern) => actions.some((a) => pattern.test(a.command));
  const budget = Number(t.budget_usd) || 0;
  const broke = (budget > 0 && (Number(t.cost_usd) || 0) >= budget) || /^budget reached/i.test(parsed?.question ?? '');
  const loops = (Number(t.loop_count) || 0) >= GATE_ROUNDS;
  if (broke && !has(/ resume \S+ .*--(add-)?budget /)) add(`factory/run.sh resume ${t.id} --budget ${suggestedBudget(t)}`);
  if (loops && !has(/ --reset-loops/)) add(`factory/run.sh resume ${t.id} --reset-loops --note "<what the coder should change>"`);
  if (!broke && !loops && !has(/ resume /)) add(`factory/run.sh resume ${t.id} --note "<your answer>"`);
  return inboxItem('needs-human', t, { question: parsed?.question ?? '', recommended: parsed?.recommended ?? '', options: parsed?.options ?? [], reason, actions });
}

// An open PR. With the merge policy on, the reason says why the policy left it to a person. Every PR gets the approve
// command, which the person runs in a terminal: no session merges.
function reviewItem(t) {
  const where = isUrl(t.pr) ? `the PR ${t.pr}${t.ci ? `, CI ${t.ci}` : ''}` : `the local PR ${localPrFile(t.pr)}`;
  const held = policyNote(t);
  const assumed = assumptionLines(t);
  const actions = [
    { label: `Review ${t.id}`, command: `factory/run.sh review ${t.id}` },
    { label: `Merge ${t.id}: you run it in a terminal`, command: `factory/run.sh approve ${t.id}` },
    ...(hasOpenAssumption(t) ? [{ label: 'Correct an assumption', command: correctCommand(t.id) }] : []),
  ];
  const untested = untestedCriteria(t.text);
  const reason = [
    `${t.id} waits for your review and merge: ${where}.${held ? ` ${held}` : ''}`,
    ...(untested.length ? [`Not tested here: ${untestedSummary(untested)}.`] : []),
    ...(assumed.length ? ['Assumptions:', ...assumed.map((line) => `- ${line}`)] : []),
  ];
  return inboxItem('review', t, { reason: reason.join('\n'), actions });
}

// A ready or stale ticket whose dependencies are not merged yet.
function blockedItem(t, byId) {
  const waits = list(t.depends_on).filter((id) => !DONE.has(byId.get(id)?.status));
  if (!waits.length) return null;
  const names = waits.map((id) => `${id} (${byId.get(id)?.status ?? 'no such ticket'})`).join(', ');
  const actions = waits.filter((id) => byId.get(id)?.status === 'pr-open').map((id) => ({ label: `Review ${id}`, command: `factory/run.sh review ${id}` }));
  return inboxItem('blocked', t, { reason: `${t.id} waits for ${names} to merge.`, actions });
}

function capItem(h) {
  if (!h.cap_reached || h.daily_budget_usd === null) return null;
  const spent = h.spent_today_usd.toFixed(2);
  const cap = h.daily_budget_usd.toFixed(2);
  const question =
    h.spent_today_usd >= h.daily_budget_usd
      ? `The factory spent ${spent} USD today (UTC ${h.day}), at or over daily_budget_usd ${cap} USD. Should it spend more today?`
      : `A session stopped at the day's limit with ${spent} of ${cap} USD counted today (UTC ${h.day}). Should the factory spend more today?`;
  const reason = attention({ question, recommended: 'Let it wait. Work starts again after 00:00 UTC.', options: 'Raise daily_budget_usd in factory/config.json. The watcher reads it on its next tick.' });
  return inboxItem('cap', null, { title: 'Daily spending cap', ...parseAttention(reason.line), reason: reason.line, cost_usd: h.spent_today_usd, budget_usd: h.daily_budget_usd });
}

function printInbox(items, h) {
  const heads = { 'needs-human': 'needs you', review: 'waits for your review', blocked: 'waits for a merge' };
  const out = [items.length ? `Inbox: ${items.length} item${items.length === 1 ? '' : 's'}` : 'Inbox: nothing needs you.'];
  items.forEach((item, i) => {
    out.push('');
    if (item.kind === 'cap') out.push(`${i + 1}. The daily spending cap is reached: ${item.cost_usd.toFixed(2)} of ${item.budget_usd.toFixed(2)} USD today`);
    else {
      out.push(`${i + 1}. ${item.ticket} ${heads[item.kind]}: ${item.title}`);
      const facts = [item.line, item.status, `${item.cost_usd.toFixed(2)} of ${item.budget_usd.toFixed(2)} USD`, `loop ${item.loop_count}`, `gate ${item.gate}`, item.pr ? `PR ${item.pr}` : ''];
      out.push(`   ${facts.filter(Boolean).join(', ')}`);
    }
    if (item.question) {
      out.push(`   Question: ${item.question}`, `   Recommended: ${item.recommended}`);
      if (item.options.length) out.push('   Other options:', ...item.options.map((o) => `   - ${o}`));
    } else if (item.reason) {
      out.push(...item.reason.split('\n').filter((l) => l.trim()).slice(0, 8).map((l) => `   ${l}`));
    }
    if (item.actions.length) out.push('   Commands:', ...item.actions.map((a) => `   - ${a.label}: ${a.command}`));
  });
  const cap = h.daily_budget_usd === null ? 'no cap' : `${h.daily_budget_usd.toFixed(2)} USD`;
  out.push('', `Health: watcher ${h.watcher}. Spend today ${h.spent_today_usd.toFixed(2)} of ${cap}. Slots ${h.slots_in_use} of ${h.slots}. Host failures ${h.host_failures}. Base ${baseText(h.base)}.`);
  console.log(out.join('\n'));
}

// run.sh inbox: what waits for a person. needs-human tickets, PRs to review, tickets that wait on a merge, and the
// daily cap. With --json: { items, health }, the contract the /factory:inbox skill reads.
async function inbox(args) {
  const usage = 'usage: factory/run.sh inbox [--json]';
  const o = personOptions(args, { flags: ['json'] }, usage);
  if (o._.length) throw usageError(usage);
  quiet = Boolean(o.json);
  await mergeCheck();
  const all = tickets().filter((t) => !t.archived);
  const byId = new Map(tickets().map((t) => [t.id, t]));
  const h = healthInfo();
  const items = [
    capItem(h),
    ...all.filter((t) => t.status === 'needs-human').map(needsHumanItem),
    ...all.filter((t) => t.status === 'pr-open' && hasPr(t)).map(reviewItem),
    ...all.filter((t) => ['ready', 'stale'].includes(t.status)).map((t) => blockedItem(t, byId)),
  ].filter(Boolean);
  if (o.json) console.log(JSON.stringify({ items, health: h }, null, 2));
  else printInbox(items, h);
}

// run.sh resume <id>: a person's answer to a needs-human ticket, or changes asked for on an open PR. It sets ready, or
// stale when the ticket has a PR and its base moved, applies the budget, and writes the note to the Work log for the
// next session. The same call twice changes nothing the second time.
function resume(args) {
  personOnly('resume');
  const usage = 'usage: factory/run.sh resume <id> [--budget <usd>] [--add-budget <usd>] [--note <text>] [--reset-loops]';
  const o = personOptions(args, { flags: ['reset-loops'], valued: ['budget', 'add-budget', 'note'] }, usage);
  if (o._.length !== 1) throw usageError(usage);
  if (o.budget !== undefined && o['add-budget'] !== undefined) throw usageError(usage, 'Give --budget or --add-budget, not both.');
  const usd = (flag) => {
    const n = Number(o[flag]);
    if (!(n > 0)) throw usageError(usage, `--${flag} needs an amount in USD above 0, not "${o[flag]}".`);
    return n;
  };
  const note = o.note === undefined ? '' : String(o.note).replace(/\s*\n\s*/g, ' ').trim();
  if (o.note !== undefined && !note) throw usageError(usage, '--note needs a text.');
  const t = openTicket(o._[0]);
  if (!['needs-human', 'ready', 'stale', 'pr-open'].includes(t.status)) {
    throw new PersonError(`${t.id} is ${t.status}${LIVE.has(t.status) ? ': a session works on it now' : ''}. resume takes a ticket that is needs-human, ready, stale or pr-open.`);
  }
  const key = fingerprint(JSON.stringify([o.budget ?? null, o['add-budget'] ?? null, note, Boolean(o['reset-loops'])]));
  const lastLine = sectionBody(t.text, 'Work log').split('\n').filter((line) => line.trim()).at(-1) ?? '';
  if (['ready', 'stale'].includes(t.status) && lastLine.includes(`resumed by a person [${key}]`)) {
    console.log(`${t.id} is already resumed that way: status ${t.status}, budget_usd ${money(t.budget_usd)}. Nothing changed.`);
    return;
  }
  if (t.status === 'pr-open' && !note) throw new PersonError(`${t.id} is pr-open. To send its PR back for changes, say what to change: factory/run.sh resume ${t.id} --note "<what to change>".`);
  const cost = Number(t.cost_usd) || 0;
  const before = Number(t.budget_usd) || 0;
  const budget = o.budget !== undefined ? usd('budget') : o['add-budget'] !== undefined ? before + usd('add-budget') : before;
  if (budget > 0 && cost >= budget) {
    throw new PersonError(`${t.id} has spent ${cost.toFixed(2)} USD of budget_usd ${budget.toFixed(2)}, so a session would stop at once. Give it more: factory/run.sh resume ${t.id} --budget ${suggestedBudget({ ...t, budget_usd: budget })}.`);
  }
  const loops = Number(t.loop_count) || 0;
  if (loops >= GATE_ROUNDS && !o['reset-loops']) {
    throw new PersonError(`${t.id} has loop_count ${loops}: the QC gate failed ${GATE_ROUNDS} rounds, so a session would stop at once. Say what the coder should change: factory/run.sh resume ${t.id} --reset-loops --note "<what to change>".`);
  }
  const branch = `refs/heads/factory/${t.id}`;
  const moved = hasPr(t) && git(['rev-parse', '--verify', '--quiet', branch]).ok && !git(['merge-base', '--is-ancestor', baseRef(), branch]).ok;
  const next = moved ? 'stale' : 'ready';
  const fields = { status: next };
  const changes = [t.status === next ? `status ${next}` : `status ${t.status} -> ${next}`];
  if (budget !== before) {
    fields.budget_usd = budget.toFixed(2);
    changes.push(`budget_usd ${before.toFixed(2)} -> ${budget.toFixed(2)}`);
  }
  if (o['reset-loops'] && loops) {
    fields.loop_count = 0;
    changes.push(`loop_count ${loops} -> 0`);
  }
  if ((Number(t.lost_sessions) || 0) > 0) {
    fields.lost_sessions = 0;
    changes.push(`lost_sessions ${t.lost_sessions} -> 0`);
  }
  const at = stamp();
  const workLog = [...(note ? [`- person ${at}: ${note}`] : []), `- run.sh ${at}: resumed by a person [${key}]: ${changes.join(', ')}.`].join('\n');
  const open = sectionBody(t.text, 'Needs human');
  update(t, fields, { workLog, ...(open && !open.startsWith('Resolved ') ? { needsHuman: `Resolved ${at}: see the Work log.` } : {}) });
  event('resumed', { ticket: t.id, status: next, cost_usd: t.cost_usd, detail: `by a person: ${changes.join(', ')}${note ? `. Note: ${note}` : ''}`, message: '' });
  board();
  console.log(`${t.id} resumed: ${changes.join(', ')}.${note ? ' The next session reads your note first.' : ''} A running watcher starts it on its next tick. Without one, run factory/run.sh sequential.`);
}

// The acceptance criteria of a ticket: the lines of the section and each criterion's line range. A criterion is a
// "- [ ] AC<n>" line plus the indented lines below it.
function criteriaOf(text) {
  const heading = '\n## Acceptance criteria\n';
  const at = text.indexOf(heading);
  if (at < 0) return { criteria: [], from: -1, end: -1, lines: [] };
  const from = at + heading.length;
  const next = text.indexOf('\n## ', from);
  const end = next < 0 ? text.length : next;
  const lines = text.slice(from, end).split('\n');
  const criteria = [];
  lines.forEach((line, i) => {
    const m = /^\s*-\s*(?:\[[ xX]\]\s*)?(AC\d+)\b/i.exec(line);
    if (m) criteria.push({ id: m[1].toUpperCase(), from: i, to: i + 1 });
    else if (criteria.length && criteria.at(-1).to === i && line.trim() && /^\s/.test(line)) criteria.at(-1).to = i + 1;
  });
  return { criteria, from, end, lines };
}

function nextTicketId() {
  let max = 0;
  let width = 3;
  for (const dir of [TICKETS, ARCHIVE]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const m = /^T-(\d+)\.md$/.exec(name);
      if (!m) continue;
      max = Math.max(max, Number(m[1]));
      width = Math.max(width, m[1].length);
    }
  }
  return `T-${String(max + 1).padStart(width, '0')}`;
}

const MIN_TICKET = '---\nid:\ntitle:\nline:\nstatus:\ndepends_on: []\nexclusive: false\nfiles_expected: []\nfiles_changed: []\nbranch:\nloop_count: 0\nlost_sessions: 0\nbudget_usd:\ntokens_total: 0\ncost_usd: 0\npr:\ncreated:\n---\n\n## Request\n\n## Acceptance criteria\n\n## Knowledge used\n\n## Work log\n\n## Needs human\n';

// run.sh split <id> --criteria AC2[,AC3]: moves acceptance criteria into a new follow-up ticket that depends on the
// source, and prints the new id. The same call twice prints the same id and changes nothing.
function split(args) {
  personOnly('split');
  const usage =
    'usage: factory/run.sh split <id> --criteria AC2[,AC3] [--title <title>] [--line bug|small|feature] [--status ready|needs-human] [--reason "Question: ... Recommended: ... Other options: ..."]';
  const o = personOptions(args, { valued: ['criteria', 'title', 'line', 'status', 'reason'] }, usage);
  if (o._.length !== 1 || !o.criteria) throw usageError(usage);
  const ids = [...new Set(String(o.criteria).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (!ids.length || ids.some((id) => !/^AC\d+$/.test(id))) throw usageError(usage, `--criteria takes criterion ids such as AC2 or AC2,AC3, not "${o.criteria}".`);
  const line = o.line ?? 'small';
  if (!(line in LINE_ORDER)) throw usageError(usage, `--line is bug, small or feature, not "${line}".`);
  const status = o.status ?? 'ready';
  if (!['ready', 'needs-human'].includes(status)) throw usageError(usage, `--status is ready or needs-human, not "${status}".`);
  const reason = String(o.reason ?? '').replace(/\s*\n\s*/g, ' ').trim();
  if (status === 'needs-human' && !reason) throw usageError(usage, '--status needs-human needs --reason "Question: ... Recommended: ... Other options: ...".');
  if (reason && !parseAttention(reason)) throw usageError(usage, '--reason must read "Question: ... Recommended: ... Other options: ...".');
  const t = openTicket(o._[0]);
  for (const m of sectionBody(t.text, 'Work log').matchAll(/split by a person: (AC\d+(?:, AC\d+)*) moved to (T-\d+)\./g)) {
    if (m[1].split(', ').sort().join() === [...ids].sort().join()) {
      console.error(`${t.id} already moved ${m[1]} to ${m[2]}. Nothing changed.`);
      console.log(m[2]);
      return;
    }
  }
  if (LIVE.has(t.status) || DONE.has(t.status)) throw new PersonError(`${t.id} is ${t.status}. split takes a ticket that no session works on and that is not merged.`);
  const { criteria, from, end, lines } = criteriaOf(t.text);
  const missing = ids.filter((id) => !criteria.some((c) => c.id === id));
  if (missing.length) throw new PersonError(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not in the acceptance criteria of ${t.id}. It has ${criteria.map((c) => c.id).join(', ') || 'none'}.`);
  if (criteria.every((c) => ids.includes(c.id))) throw new PersonError(`${t.id} would keep no criterion. Leave at least one, or close ${t.id}.`);
  const moved = criteria.filter((c) => ids.includes(c.id));
  const id = nextTicketId();
  const at = stamp();
  const newCriteria = moved.flatMap((c, n) => {
    const [first, ...more] = lines.slice(c.from, c.to);
    return [`${first.replace(/^(\s*-\s*)(?:\[[ xX]\]\s*)?AC\d+/i, `$1[ ] AC${n + 1}`)} (was ${t.id} ${c.id})`, ...more];
  });
  const template = join(TICKETS, '_TEMPLATE.md');
  let text = existsSync(template) ? readFileSync(template, 'utf8') : MIN_TICKET;
  const title = String(o.title ?? `${t.title} (follow-up: ${ids.join(', ')})`).replace(/\s*\n\s*/g, ' ').trim();
  const fields = {
    id,
    title,
    line,
    status,
    depends_on: [t.id],
    exclusive: 'false',
    files_expected: [],
    files_changed: [],
    branch: `factory/${id}`,
    local_mode: 'false',
    loop_count: 0,
    lost_sessions: 0,
    budget_usd: lineBudget(line).toFixed(2),
    tokens_total: 0,
    cost_usd: 0,
    created: at,
  };
  for (const [key, value] of Object.entries(fields)) text = setField(text, key, value);
  const request = sectionBody(t.text, 'Request');
  text = setSection(text, 'Request', `Split from ${t.id} (${t.title}) by a person on ${at}.${request ? `\n\nThe request of ${t.id}:\n${request}` : ''}`);
  text = setSection(text, 'Acceptance criteria', newCriteria.join('\n'));
  const knowledge = sectionBody(t.text, 'Knowledge used');
  if (knowledge) text = setSection(text, 'Knowledge used', knowledge);
  if (reason) text = setSection(text, 'Needs human', `${reason}\n(run.sh split, ${at})`);
  writeFileSync(join(TICKETS, `${id}.md`), text, { flag: 'wx' });
  const movedLines = new Set(moved.flatMap((c) => Array.from({ length: c.to - c.from }, (_, k) => c.from + k)));
  const kept = lines.filter((_, i) => !movedLines.has(i));
  writeAtomic(t.file, t.text.slice(0, from) + kept.join('\n') + t.text.slice(end));
  update(parseTicket(t.file), {}, { workLog: `- run.sh ${at}: split by a person: ${ids.join(', ')} moved to ${id}.` });
  event('split', { ticket: t.id, status: t.status, detail: `${ids.join(', ')} moved to ${id}, status ${status}`, message: '' });
  board();
  console.error(`${id} holds ${ids.join(', ')} of ${t.id}: line ${line}, status ${status}, budget_usd ${fields.budget_usd}, depends on ${t.id}.`);
  console.log(id);
}

function gateSummary(t) {
  const rounds = gateRounds(t.text);
  const out = ['Gate:'];
  if (!rounds.length) out.push('  no gate round recorded.');
  rounds.forEach((r, i) => {
    out.push(`  Round ${r.round}: ${GATE_AGENTS.map((a) => `${a} ${r.verdicts[a] ?? '-'}`).join(', ')}`);
    const label = i === rounds.length - 1 ? 'open findings' : 'findings';
    if (r.findings.length) out.push(`    ${label}:`, ...r.findings.map((f) => `    - ${f}`));
    else out.push(`    ${label}: none`);
  });
  // The rounds above are what the session wrote. The merge policy and approve go by the hooks' records.
  if (mergePolicy().gateEvidence === 'recorded') {
    const head = headOf(t.id);
    const gate = gateEvidence(gateRecords(t.id), head);
    out.push(`  Recorded verdicts: ${gate.passed ? `commit ${shortSha(head)} passed` : gate.why}.`);
  }
  return out;
}

// run.sh review <id>: what a person needs to review and merge a PR. In local mode: the PR description, the gate, the
// diffstat, the commands for the full diff and the worktree. With a host PR: the URL and the gate. Both end with the
// approve command, the person's one-command merge. review itself never merges.
function review(args) {
  const usage = 'usage: factory/run.sh review <id>';
  if (args.length !== 1) throw usageError(usage);
  const t = openTicket(args[0]);
  if (!hasPr(t)) throw new PersonError(`${t.id} has no PR yet: its status is ${t.status}.`);
  const out = [`${t.id}: ${t.title}`, `status ${t.status}, line ${t.line}, ${money(t.cost_usd)} of ${money(t.budget_usd)} USD, loop_count ${Number(t.loop_count) || 0}${t.ci ? `, CI ${t.ci}` : ''}`, ''];
  const held = policyNote(t);
  if (held) out.push(held, '');
  const assumed = assumptionLines(t, { full: true });
  if (assumed.length) out.push('Assumptions the session made:', ...assumed.map((line) => `  ${line}`), ...(hasOpenAssumption(t) ? ['Correct one:', `  ${correctCommand(t.id)}`] : []), '');
  const untested = untestedCriteria(t.text);
  if (untested.length) out.push(`Not tested here: ${untestedSummary(untested)}. The Work log says why.`, '');
  const sendBack = ['Send it back with changes instead:', `  factory/run.sh resume ${t.id} --note "<what to change>"`];
  if (isUrl(t.pr)) {
    out.push(
      `PR: ${t.pr}`,
      '',
      ...gateSummary(t),
      '',
      'Merge it with one command:',
      `  factory/run.sh approve ${t.id}`,
      `It checks the gate and CI, runs the full test command on the merge result in a temporary worktree, and merges on the host with the head it tested.`,
      'A merge on the git host counts too: the next watcher tick or factory/run.sh status sees it.',
      '',
      ...sendBack,
    );
    console.log(out.join('\n'));
    return;
  }
  const file = resolve(HOME, localPrFile(t.pr));
  out.push(`PR description (${localPrFile(t.pr)}):`, existsSync(file) ? readFileSync(file, 'utf8').trimEnd() : `  missing: ${file}`, '', ...gateSummary(t), '');
  const { branch, ref } = baseInfo();
  const head = `factory/${t.id}`;
  const exists = git(['rev-parse', '--verify', '--quiet', `refs/heads/${head}`]).ok;
  const stat = exists ? git(['diff', '--stat', `${ref}...refs/heads/${head}`]) : null;
  const statLines = !exists ? [`the branch ${head} does not exist.`] : stat.ok ? (stat.out || 'no changes').split('\n') : [`git diff failed: ${stat.err}`];
  out.push(`Changes against ${ref}:`, ...statLines.map((l) => `  ${l.trim()}`), '');
  const worktree = t.worktree || join(WORKTREES, t.id);
  out.push('See the full diff:', `  git -C ${HOME} diff ${ref}...${head}`, 'Open the worktree:', `  cd ${worktree}`, '');
  out.push(
    'Merge it with one command:',
    `  factory/run.sh approve ${t.id}`,
    `It rebases ${head} when ${branch} moved, runs the full test command on the merge result in a temporary worktree, merges with --no-ff${ref.startsWith('origin/') ? ` and pushes ${branch}` : ''}.`,
    'Or merge it by hand:',
    `  git -C ${HOME} switch ${branch}`,
    `  git -C ${HOME} merge --no-ff ${head}`,
  );
  if (ref.startsWith('origin/')) out.push(`  git -C ${HOME} push origin ${branch}`);
  out.push(`The next watcher tick, factory/run.sh status or factory/run.sh inbox then sets ${t.id} merged and starts the tickets that wait for it.`, '', ...sendBack);
  console.log(out.join('\n'));
}

// ---------- Merging: run.sh approve, the merge policy and the digest ----------
// Code merges, never an agent. approve is the person's one command. The merge policy, the config's merge block, lets the
// watcher merge what passes every rule. A session can do neither: run.sh refuses inside a session, the session rules
// deny approve, the guard denies it, and the host merge is no verb of run.sh pr.

const MERGE_LOCK = join(SESSIONS, 'merge.lock');
// The merge test runs next to ticket sessions and a retro, so it takes the slot after the retro's.
const mergeSlot = () => SLOTS + 2;
const mergeMessage = (id, base) => `Merge branch 'factory/${id}' into '${base}'`;
// A squash merge has one parent, so its revert takes no -m.
const revertCommand = (sha, squash = false) => (squash ? `git revert ${sha}` : `git revert -m 1 ${sha}`);
// A host error with one of these is the host being unreachable, which the watcher's back-off retries. Any other host
// error on a merge is the host refusing it.
const HOST_DOWN = /error connecting|dial tcp|i\/o timeout|could not resolve|connection refused|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|HTTP 5\d\d/i;
const testTimeout = () => Math.max(60, Number(config.test_timeout_seconds) || 600) * 1000;
const headOf = (id) => git(['rev-parse', '--verify', '--quiet', `refs/heads/factory/${id}`]).out;

// Why a merge stopped. kind: conflict (the rebase or the merge-result build found conflicts), tests (a command failed
// on the merge result), git, refused (the ticket or the host does not allow it now), or moved (the base moved after the
// merge-result test). pair is the head:base pair it tried.
class MergeStop extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

// config.assumptions: what a ticket session does with an open question. ask stops for a person at each one. hold
// assumes small reversible choices, flags them, and leaves the merge to a person. merge does the same and lets the
// merge policy merge them unreviewed. A missing or unknown value asks, as sessions did before the key existed.
const assumptionMode = () => (['hold', 'merge'].includes(config.assumptions) ? config.assumptions : 'ask');

function mergePolicy() {
  const m = config.merge ?? {};
  return {
    mode: m.mode === 'auto' ? 'auto' : 'manual',
    // How the host merges a host PR. A local PR always gets a merge commit.
    method: m.method === 'squash' ? 'squash' : 'merge',
    protected: list(m.protected_paths).map((p) => String(p).trim()).filter(Boolean),
    requireCi: m.require_ci !== false,
    gateEvidence: m.gate_evidence === 'ticket' ? 'ticket' : 'recorded',
    assumptions: assumptionMode(),
  };
}

// A protected path pattern as a regex. ** crosses folders, * and ? do not, and the pattern starts at the repository
// root. It also matches every file below the folder it names: db/migrations matches db/migrations/001.sql, and
// **/auth/** matches an auth folder at any depth.
function pathPattern(pattern) {
  const p = pattern.replace(/^\.?\//, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    if (p.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 2;
    } else if (p.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (p[i] === '*') re += '[^/]*';
    else if (p[i] === '?') re += '[^/]';
    else re += p[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}(?:/.*)?$`);
}

// The files factory/<id> changes against the base, or null when git cannot tell.
function branchFiles(id) {
  const r = git(['diff', '--name-only', `${baseRef()}...refs/heads/factory/${id}`]);
  return r.ok ? r.out.split('\n').filter(Boolean) : null;
}

// factory/.sessions/gate-<id>.jsonl, the gate evidence. No session can write it. Its lines, by kind: verdict, a gate
// agent's own verdict line or NONE and the worktree's head when the agent stopped, from the usage hook; launch, the hash
// and start of a gate agent's prompt, from the guard; rebase, a head run.sh moved onto a new base without a conflict;
// tamper, the ticket's code changed the evidence or the factory's config while it ran, from confine.mjs.
const gateFile = (id) => join(SESSIONS, `gate-${id}.jsonl`);
function gateRecords(id) {
  let s;
  try {
    s = lstatSync(gateFile(id));
  } catch {
    return [];
  }
  // A test that ran without a sandbox could put a link, a second name or another user's file in its place.
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid()) return [{ kind: 'tamper', why: `factory/.sessions/gate-${id}.jsonl is not a plain file of yours` }];
  return jsonLines(readFileSync(gateFile(id), 'utf8')).filter(Boolean);
}

// The last tamper line of the gate evidence as a reason, or null. confine.mjs writes one when the ticket's code changed
// the evidence, factory/config.json or factory/run.sh while the commit guard or run.sh ran it.
function tamperOf(records) {
  const r = records.findLast((record) => record.kind === 'tamper');
  if (!r) return null;
  return r.why ?? `the tests wrote ${list(r.files).join(', ')} during ${r.by} at ${r.time}`;
}
const GATE_PASS = { reviewer: 'PASS', security: 'PASS', qa: 'PASS', po: 'ACCEPT' };
const shortSha = (sha) => (sha ? sha.slice(0, 7) : 'none');
const orList = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]);

// The gate of commit head from the records alone: { passed, failed, missing, why }. Only verdicts on head, or on a head
// that a clean rebase by run.sh turned into head, given with a clean tree, count, and the latest of each agent decides. It passed when that is
// PASS for reviewer, security and qa and ACCEPT for po. failed names the agents at FAIL or REJECT, missing the others
// without a pass.
function gateEvidence(records, head) {
  const heads = new Set([head]);
  for (const r of [...records].reverse()) if (r.kind === 'rebase' && heads.has(r.to)) heads.add(r.from);
  const latest = {};
  const counted = {};
  for (const r of records) {
    if (r.kind !== 'verdict' || !(r.agent in GATE_PASS)) continue;
    latest[r.agent] = r;
    if (heads.has(r.head) && !r.dirty) counted[r.agent] = r;
  }
  const agents = Object.keys(GATE_PASS);
  const failed = agents.filter((a) => ['FAIL', 'REJECT'].includes(counted[a]?.verdict));
  const missing = agents.filter((a) => !failed.includes(a) && counted[a]?.verdict !== GATE_PASS[a]);
  if (failed.length) return { passed: false, failed, missing, why: `the recorded gate of commit ${shortSha(head)} reads ${failed.map((a) => `${a} ${counted[a].verdict}`).join(', ')}` };
  const reasons = new Map();
  for (const a of missing) {
    const r = latest[a];
    const reason = !r ? 'no gate of this ticket was recorded' : !heads.has(r.head) ? `the last gate ran on ${shortSha(r.head)}` : r.dirty ? 'it ran with uncommitted changes in the worktree' : 'its last run gave no verdict line';
    reasons.set(reason, [...(reasons.get(reason) ?? []), a]);
  }
  const why = [...reasons].map(([reason, names]) => `no recorded ${orList(names)} verdict for commit ${shortSha(head)}: ${reason}`).join('; ');
  return { passed: !missing.length, failed, missing, why };
}

// The holds on an open PR, in the order the merge policy checks them: { why, waivable, next }. The policy merges a PR
// with none. A person's approve sets aside the waivable ones: tests that wrote the gate evidence or the config, missing
// gate evidence, the gate round limit, the budget, open assumptions, criteria not tested here, the protected paths and
// a merge-result test without a sandbox. A failed gate, CI, a branch git cannot read and confine_tests "require" without
// a sandbox always hold. An open assumption holds unless assumptions is merge; a malformed one holds in every mode.
// merge.gate_evidence "recorded" takes the gate from the records of head, the commit that would merge. "ticket" takes
// the last round under "Gate results", which the ticket's own session writes. A host PR's CI must be green or none: red
// never merges, and require_ci false lets pending through. ci is the ticket's field, which the tick's PR feedback just
// brought up to date, or the host's state now for approve. head is the PR head the merge would take.
function mergeHolds(t, policy, { ci = t.ci, head }) {
  const holds = [];
  const hold = (why, waivable = false, next = '') => holds.push({ why, waivable, next });
  const tamper = tamperOf(gateRecords(t.id));
  if (tamper) hold(tamper, true, `Check what the tests of factory/${t.id} changed in factory/, then approve it with \`factory/run.sh approve ${t.id}\` or close the PR`);
  if (policy.gateEvidence === 'ticket') {
    const round = gateRounds(t.text).at(-1);
    if (!round) hold('no gate round is recorded');
    else if (!(['reviewer', 'security', 'qa'].every((a) => round.verdicts[a] === 'PASS') && round.verdicts.po === 'ACCEPT')) {
      hold(`the last gate round reads ${gateLine(round)}, not PASS/PASS/PASS/ACCEPT`);
    }
  } else {
    const gate = gateEvidence(gateRecords(t.id), head);
    const next = `Rerun the gate with \`factory/run.sh resume ${t.id} --note "rerun the gate"\`, or review the PR and approve it with \`factory/run.sh approve ${t.id}\``;
    if (!gate.passed) hold(gate.why, !gate.failed.length, gate.failed.length ? '' : next);
  }
  const loops = Number(t.loop_count) || 0;
  if (loops >= GATE_ROUNDS) hold(`loop_count ${loops} reached the limit of ${GATE_ROUNDS} gate rounds`, true);
  const budget = Number(t.budget_usd) || 0;
  const cost = Number(t.cost_usd) || 0;
  if (budget > 0 && cost > budget) hold(`the cost ${money(cost)} USD is over budget_usd ${money(budget)}`, true);
  const waiting = parseAssumptions(t.text).filter((a) => a.state === 'open' && (a.malformed || policy.assumptions !== 'merge'));
  if (waiting.length) {
    hold(
      `${waiting.length} assumption${waiting.length === 1 ? ' waits' : 's wait'} for your confirmation: ${waiting.map(assumptionSummary).join('; ')}`,
      true,
      `Read them with \`factory/run.sh review ${t.id}\`, then approve with \`factory/run.sh approve ${t.id}\`, or correct one with \`${correctCommand(t.id)}\``,
    );
  }
  const untested = untestedCriteria(t.text);
  if (untested.length) {
    hold(untestedSummary(untested), true, `Check them where ${orList(untested.map((g) => g.kind))} runs, then approve with \`factory/run.sh approve ${t.id}\``);
  }
  if (isUrl(t.pr)) {
    const state = ci || 'pending';
    if (state === 'red') hold('CI is red');
    else if (policy.requireCi && !['green', 'none'].includes(state)) hold(`CI is ${state}, and require_ci needs green or none`);
  }
  const files = branchFiles(t.id);
  if (!files) hold(`git cannot list the files factory/${t.id} changes`);
  for (const pattern of files ? policy.protected : []) {
    const re = pathPattern(pattern);
    const hits = files.filter((file) => re.test(file));
    if (hits.length) {
      hold(`it changes the protected path ${pattern}: ${hits.slice(0, 3).join(', ')}${hits.length > 3 ? ', ...' : ''}`, true);
      break;
    }
  }
  const box = confinement();
  if (box.mode === 'refused') hold(`the merge-result test cannot run in a sandbox: ${box.why}`);
  if (box.mode === 'unconfined') hold(`the merge-result test would run without a sandbox: ${box.why}`, true);
  return holds;
}

// The merge policy's verdict on a pr-open ticket at the head it would merge: null when it may merge, else the first
// hold and what answers it.
function policyRefusal(t, policy, head) {
  const first = mergeHolds(t, policy, { head })[0];
  return first ? [first.why, first.next].filter(Boolean).join('. ') : null;
}

// A host PR's CI state now, for approve, which may run while no watcher keeps the ci field current. A head without
// checks counts as none at once: a person asked for the merge, and the merge-result test still runs.
async function hostCi(t) {
  const repo = hostRepo();
  const host = adapter(repo);
  const pr = await viewPr(host, repo, t.pr);
  if (!pr || pr.state !== 'OPEN') return t.ci;
  return { SUCCESS: 'green', FAILURE: 'red', PENDING: 'pending', NONE: 'none' }[checkState(await host.checks(pr)).state];
}

// The policy's last word per ticket, in watch-state.json: { why, at, tried }. tried names the branch and base heads of
// a merge that failed, so the same merge is not tried again until one of them moves.
const policyState = () => loadState().merge_policy ?? {};
function setPolicyState(id, value) {
  const all = { ...policyState() };
  if (value) all[id] = value;
  else delete all[id];
  saveState({ merge_policy: all });
}

// The line review and the inbox show for a ticket the policy left to a person.
function policyNote(t) {
  if (mergePolicy().mode !== 'auto' || t.status !== 'pr-open') return '';
  const why = policyState()[t.id]?.why;
  return why ? `Not merged automatically: ${why}.` : '';
}

function takeMergeLock(owner) {
  mkdirSync(SESSIONS, { recursive: true });
  return takeLock(MERGE_LOCK, owner, 'merging');
}

// The worktree that has the branch checked out, or null.
function worktreeOf(branch) {
  const r = git(['worktree', 'list', '--porcelain']);
  let path = null;
  for (const line of r.ok ? r.out.split('\n') : []) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
    else if (line === `branch refs/heads/${branch}`) return path;
  }
  return null;
}

function dropTree(dir) {
  if (existsSync(dir)) git(['worktree', 'remove', '--force', dir]);
  rmSync(dir, { recursive: true, force: true });
  git(['worktree', 'prune']);
}

// A temporary worktree in the project's worktree folder. A leftover of a killed run goes first.
function tempTree(name, options, commitish) {
  const dir = join(WORKTREES, name);
  dropTree(dir);
  mkdirSync(WORKTREES, { recursive: true });
  const r = git(['worktree', 'add', ...options, dir, commitish]);
  if (!r.ok) throw new MergeStop(`git could not create the worktree ${dir}: ${tail(r, 3)}`, 'git');
  return dir;
}

// Moves factory/<id> onto the base before the merge: in the ticket's worktree, which has the branch checked out, or in
// a temporary worktree when none does. A conflict stops the merge. A clean rebase links the new head to the reviewed one
// in the gate evidence: no session follows it, and a merge that stops after it may be tried again with that head.
function rebaseForMerge(t, ref) {
  const head = `factory/${t.id}`;
  const at = worktreeOf(head);
  if (at) {
    const dirty = git(['status', '--porcelain', '--untracked-files=no'], at);
    if (!dirty.ok || dirty.out) throw new MergeStop(`the worktree ${at} has uncommitted changes to tracked files, so run.sh cannot rebase ${head} onto ${ref}`, 'refused');
  }
  const from = headOf(t.id);
  const dir = at ?? tempTree(`rebase-${t.id}`, [], head);
  try {
    const r = git(['rebase', ref], dir);
    if (r.ok) {
      appendFileSync(gateFile(t.id), `${JSON.stringify({ time: stamp(), kind: 'rebase', from, to: headOf(t.id) })}\n`);
      update(t, {}, { workLog: `- run.sh ${stamp()}: rebased onto ${ref} for the merge.` });
      return;
    }
    const conflicts = git(['diff', '--name-only', '--diff-filter=U'], dir).out.split('\n').filter(Boolean);
    git(['rebase', '--abort'], dir);
    if (conflicts.length) throw new MergeStop(`the rebase of ${head} onto ${ref} stopped on conflicts in ${conflicts.join(', ')}`, 'conflict');
    throw new MergeStop(`the rebase of ${head} onto ${ref} failed: ${tail(r, 3)}`, 'git');
  } finally {
    if (!at) dropTree(dir);
  }
}

// What runs on a merge result, in the merge slot: its env lines, the services the project and ticket t need, then the
// install command, this machine's fixes, the slot setup and the full test command. test is empty when commands.test
// is. Each step names the network of its sandbox. The slot setup has none: factory/config.json on the base gives it,
// and it may need Docker.
function mergePlan(t) {
  const slot = mergeSlot();
  const port = Number(config.slots?.base_port ?? 3101) + slot - 1;
  const test = String(config.commands?.test ?? '').trim();
  const setup = config.slot_setup_command ? fillSlot(config.slot_setup_command, slot, port) : '';
  const steps = [
    ['install command', config.commands?.install, 'any'],
    ...machineFixes().map((c) => ['fix for this machine', c, 'any']),
    ['slot_setup_command', setup, null],
    ['test command', test, 'local'],
  ];
  const needed = [...new Set([...neededServices(), ...serviceState().services.filter((r) => r.ticket === t.id).map((r) => r.kind)])];
  return { slot, port, test, env: (config.slot_env ?? []).map((line) => fillSlot(line, slot, port)), services: needed, steps: steps.filter(([, command]) => String(command ?? '').trim()) };
}

// The plan's steps for ticket t in a worktree of the merge result. Returns null, or what failed with the tail of its
// output. A service that cannot start throws, so no result is kept for an environment that may come back.
async function mergeTests(t, dir, plan) {
  try {
    // A merge-result test that was interrupted left its services: the next one starts clean.
    releaseServices((r) => r.slot === plan.slot, `the merge-result test of ${t.id}`);
    for (const kind of plan.services) {
      const r = await provision(plan.slot, kind, t.id);
      if (r.propose) throw new MergeStop(`the ${kind} the tests need could not start for the merge-result test: ${r.propose.why}. A person can run \`${r.propose.command}\``, 'tests');
    }
    const { lines, env, ports } = slotEnv(plan.slot);
    writeEnvFile(dir, lines);
    for (const [what, command, network] of plan.steps) {
      const r = network ? ticketCommand(t, command, dir, { network, timeout: what === 'test command' ? testTimeout() : 0, env, ports }) : shell(command, dir, env);
      if (r.tampered) return `the ${what} \`${command}\` wrote ${r.tampered.join(', ')} in the main checkout while it ran on the merge result`;
      // The first line is what the log, the inbox and a notification show, so it names the last line of the output.
      if (!r.ok) return `the ${what} \`${command}\` failed on the merge result (${tail(r, 1).trim().slice(0, 160) || 'no output'}):\n${tail(r, 12)}`;
    }
    return null;
  } finally {
    if (config.slot_setup_command && config.slot_teardown_command) shell(fillSlot(config.slot_teardown_command, plan.slot, plan.port), dir);
    releaseServices((r) => r.slot === plan.slot, `the merge-result test of ${t.id}`);
  }
}

// The merge commit of a head and base pair, built by git merge-tree and commit-tree without a checkout: the same
// commit for a local PR and a host PR, and the conflict check the stale rule uses. A conflict throws MergeStop conflict.
function buildMerge(t, pair) {
  const r = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', pair.baseSha, pair.headSha]);
  const [tree, ...files] = r.out.split('\n');
  if (r.code === 1) throw new MergeStop(`factory/${t.id} conflicts with ${pair.base} in ${[...new Set(files.filter(Boolean))].join(', ')}`, 'conflict');
  if (!r.ok || !/^[0-9a-f]{40,64}$/.test(tree)) throw new MergeStop(`git merge-tree failed, and the merge-result test needs git 2.38 or later: ${tail(r, 2)}`, 'git');
  const c = git(['commit-tree', tree, '-p', pair.baseSha, '-p', pair.headSha, '-m', mergeMessage(t.id, pair.base)]);
  if (!c.ok) throw new MergeStop(`git commit-tree failed: ${tail(c, 2)}`, 'git');
  return c.out;
}

// The kept merge-result tests, newest last, at most MERGE_TESTS_KEPT. Only testedMerge writes the file, and only under
// the merge lock, so approve and the watcher never overwrite each other's results.
const MERGE_TESTS = join(SESSIONS, 'merge-tests.json');
const MERGE_TESTS_KEPT = 50;

// The merge-result test of a pair: its merge commit, and the plan on it in a temporary worktree, never in a person's
// checkout. MERGE_TESTS keeps each result under the pair and the fingerprint of the plan, so a watcher tick never tests
// the same pair twice. A person's approve tests a failed pair again. Returns the merge commit. A failure throws
// MergeStop tests with the tail of the output.
async function testedMerge(t, pair, { retest = false } = {}) {
  const plan = mergePlan(t);
  if (!plan.test) throw new MergeStop('commands.test in factory/config.json is empty, so nothing can test the merge result', 'tests');
  const key = `${pair.baseSha}:${pair.headSha}`;
  // A result counts only for the same commands under the same sandbox: a pass without one never stands for a confined run.
  const commands = fingerprint(JSON.stringify([plan.env, plan.steps, confinement().mode, ...(plan.services.length ? [plan.services] : [])]));
  const kept = readJsonFile(MERGE_TESTS) ?? {};
  const cached = kept[key];
  if (cached?.commands === commands && revParse(cached.merge) && !(retest && cached.state === 'fail')) {
    if (cached.state === 'fail') throw new MergeStop(cached.detail, 'tests');
    return cached.merge;
  }
  const merge = buildMerge(t, pair);
  const dir = tempTree(`merge-${t.id}`, ['--detach'], merge);
  let failed;
  try {
    failed = await mergeTests(t, dir, plan);
  } finally {
    dropTree(dir);
  }
  delete kept[key];
  kept[key] = { state: failed ? 'fail' : 'pass', merge, commands, at: stamp(), detail: failed ?? '' };
  writeAtomic(MERGE_TESTS, `${JSON.stringify(Object.fromEntries(Object.entries(kept).slice(-MERGE_TESTS_KEPT)), null, 2)}\n`);
  if (failed) throw new MergeStop(failed, 'tests');
  return merge;
}

// Moves the local base branch to the merge. Without an origin it must move: the local branch is the base. With an
// origin, origin has the merge: the local branch follows when no worktree has it checked out, and the checkout sync
// fast-forwards the main checkout. git refuses a fast-forward that would overwrite a local change.
function advanceBase(base, sha, required) {
  const local = `refs/heads/${base}`;
  const old = git(['rev-parse', '--verify', '--quiet', local]);
  if (!old.ok || !git(['merge-base', '--is-ancestor', old.out, sha]).ok) {
    if (required) throw new MergeStop(`the local branch ${base} moved during the merge`, 'git');
    return;
  }
  const at = worktreeOf(base);
  if (!at) {
    const r = git(['update-ref', local, sha, old.out]);
    if (!r.ok && required) throw new MergeStop(`git could not move ${base} to the merge: ${tail(r, 2)}`, 'git');
    return;
  }
  if (!required) return;
  const ff = git(['merge', '--ff-only', '--quiet', sha], at);
  if (!ff.ok) throw new MergeStop(`the merge passed its tests, but git could not fast-forward ${base} in ${at}: ${tail(ff, 3)}. Commit or discard the local changes there, then run git -C ${at} merge --ff-only ${sha}`, 'git');
}

// The merge of a local-mode PR, for approve and the merge policy. It rebases factory/<id> when the base moved, tests the
// merge result, and moves the base to that merge commit only when the test passes: a push to origin, or without an
// origin the local base branch. Returns { sha, base }. Throws MergeStop with the pair it tested.
async function mergeLocal(t, pair, { retest = false } = {}) {
  if (!pair.headSha) throw new MergeStop(`the branch factory/${t.id} does not exist`, 'refused');
  try {
    if (!git(['merge-base', '--is-ancestor', pair.ref, `refs/heads/factory/${t.id}`]).ok) {
      rebaseForMerge(t, pair.ref);
      pair = { ...pair, headSha: headOf(t.id) };
    }
    const sha = await testedMerge(t, pair, { retest });
    const origin = pair.ref.startsWith('origin/');
    if (origin) {
      const push = git(['push', '--quiet', 'origin', `${sha}:refs/heads/${pair.base}`]);
      if (!push.ok) throw new MergeStop(`git push origin ${pair.base} failed: ${tail(push, 3)}`, 'git');
      git(['fetch', 'origin', pair.base, '--quiet']);
    }
    advanceBase(pair.base, sha, !origin);
    return { sha, base: pair.base };
  } catch (error) {
    if (error instanceof MergeStop) error.pair ??= pairKey(pair);
    throw error;
  }
}

// A merge run.sh made, locally or on the host: the ticket is merged, the event and the notification name the merge
// commit and its revert, and the other open PRs go stale. A merged ticket's dependents start at the next tick. sha is
// empty when a host merged and git cannot find the commit yet. unreviewed holds the assumptions the policy merged
// without a person: the event names them, and digest reads them there.
function recordMerge(t, { sha, base, squash = false, waived = [], unreviewed = [] }, auto) {
  const host = isUrl(t.pr) ? ` on the host, ${t.pr}` : '';
  const as = sha ? ` as ${sha.slice(0, 7)}` : '';
  const revert = sha ? revertCommand(sha, squash) : `git log --first-parent ${base} shows the merge of factory/${t.id}; revert it with git revert${squash ? '' : ' -m 1'} <commit>`;
  const who = auto ? 'merged by the merge policy' : 'merged by a person with factory/run.sh approve';
  const aside = waived.length ? ` It set aside: ${waived.join('; ')}.` : '';
  update(t, { status: 'merged' }, { workLog: `- run.sh ${stamp()}: ${who}${host ? ' on the host' : ''} into ${base}${as}. Revert: \`${revert}\`.${aside}` });
  event(auto ? 'auto-merged' : 'merged', {
    ticket: t.id,
    status: 'merged',
    cost_usd: t.cost_usd,
    detail: `merge ${sha || 'unknown'} into ${base}${auto ? '' : ' by a person'}${host}. Revert: ${revert}${unreviewed.length ? `. Unreviewed assumptions: ${unreviewed.map(assumptionSummary).join('; ')}` : ''}`,
    message: `${t.id} is merged into ${base}${host ? ' on the host' : ''}${as}${auto ? ' by the merge policy' : ''}`,
  });
  notify(auto ? 'auto-merged' : 'merged', { id: t.id, status: 'merged', reason: `merged into ${base}${host ? ' on the host' : ''}${as}. Revert: ${revert}`, url: isUrl(t.pr) ? t.pr : '' });
  setPolicyState(t.id, null);
  staleAfter([t.id]);
  releaseServices((r) => r.ticket === t.id, t.id);
}

// What a stopped merge leaves. A conflict sends an open PR back: stale, so run.sh rebases it before the next session,
// which resolves the conflicts. Like a conflict the host reports, it counts as a failed gate round, so a conflict no
// session resolves stops at the round limit and waits for a person. Any other stop leaves the ticket as it was.
function mergeStopped(t, error, auto) {
  const who = auto ? 'the merge policy' : 'approve';
  const now = parseTicket(t.file);
  const back = error.kind === 'conflict' && now.status === 'pr-open';
  if (back) conflictRound(now, `${who} did not merge: ${error.message}`);
  // A failed merge-result test leaves its output in the Work log, where review and the next session read it.
  if (error.kind === 'tests') update(now, {}, { workLog: `- run.sh ${stamp()}: ${who} did not merge: ${error.message.split('\n').map((line, i) => (i ? `  ${line}` : line)).join('\n')}` });
  event('merge-stopped', { ticket: t.id, status: parseTicket(t.file).status, cost_usd: t.cost_usd, detail: `${who}: ${error.message.split('\n')[0]}`, message: `${t.id} is not merged: ${error.message.split('\n')[0]}` });
  // The policy stopped and no session takes it from here, so a person must hear of it. After approve the person is
  // at the terminal and reads the stop there. A conflict goes back to a session, or to needsHuman, which notifies.
  if (auto && !back) notify('merge-held', { id: t.id, status: now.status, reason: `not merged: ${error.message.split('\n')[0]}`, url: isUrl(t.pr) ? t.pr : '' });
}

function conflictRound(t, why) {
  const loops = (Number(t.loop_count) || 0) + 1;
  if (loops >= GATE_ROUNDS) {
    needsHuman(
      t,
      {
        question: `${why}. This conflict is failed round ${loops}, and the limit is ${GATE_ROUNDS}. How should the conflict be resolved?`,
        recommended: `Say how: \`factory/run.sh resume ${t.id} --reset-loops --note "<how to resolve the conflict>"\`. The next session rebases and resolves it.`,
        options: `Move the remaining criteria to a new ticket with \`factory/run.sh split ${t.id} --criteria <AC ids>\`, or close the PR.`,
      },
      { loop_count: loops },
    );
    return;
  }
  const extra = Number(config.stale_rework_usd ?? 1.5);
  const budget = ((Number(t.budget_usd) || 0) + extra).toFixed(2);
  update(t, { status: 'stale', loop_count: loops, budget_usd: budget }, {
    workLog: `- run.sh ${stamp()}: ${why}. Status stale: the next session rebases and resolves the conflicts. Failed round ${loops} of ${GATE_ROUNDS}. budget_usd raised by ${extra.toFixed(2)} to ${budget}.`,
  });
}

// run.sh approve <id>: a person's merge of an open PR, local or on the host, in any merge mode, through the pipeline of
// the merge policy. The gate, a host PR's CI and the merge-result test decide as for the policy. It sets aside the
// holds a person may waive: the gate round limit, the budget, open assumptions, the protected paths and a refusal the
// policy remembered. A merge confirms every open assumption in the person's name. The host's own rules, such as
// branch protection, still decide a host merge.
async function approve(args) {
  personOnly('approve');
  const usage = 'usage: factory/run.sh approve <id>';
  const o = personOptions(args, {}, usage);
  if (o._.length !== 1) throw usageError(usage);
  const t = openTicket(o._[0]);
  if (DONE.has(t.status)) throw new PersonError(`${t.id} is already ${t.status}.`);
  if (!hasPr(t)) throw new PersonError(`${t.id} has no PR yet: its status is ${t.status}.`);
  if (!['pr-open', 'stale'].includes(t.status)) throw new PersonError(`${t.id} is ${t.status}. approve takes a ticket whose PR is open: pr-open or stale.`);
  const record = readJsonFile(sessionFile(t.id));
  if (record && isRunning(record)) throw new PersonError(`a session works on ${t.id} now (pid ${record.pid}). Approve it when the session ends.`);
  const lock = takeMergeLock(`approve ${t.id}`);
  if (!lock.ok) throw new PersonError(`another merge runs now: ${lock.held?.owner || 'unknown'}, pid ${lock.held?.pid || 'unknown'}. Try again when it ends.`);
  try {
    const pair = mergePair(t);
    const holds = mergeHolds(t, mergePolicy(), { ci: isUrl(t.pr) ? await hostCi(t) : t.ci, head: pair.headSha });
    const held = holds.find((h) => !h.waivable);
    if (held) throw new PersonError(`${t.id} is not merged: ${held.why}. approve sets aside tests that wrote factory files, missing gate evidence, the gate round limit, the budget, open assumptions, criteria not tested here, the protected paths and a merge-result test without a sandbox, never a failed gate, CI, confine_tests "require" or the merge-result test.`);
    const waived = holds.map((h) => h.why);
    for (const why of waived) console.log(`Set aside by your approve: ${why}.`);
    console.log(`${t.id}: testing the merge of factory/${t.id} into ${baseBranch()} in a temporary worktree. The full test command runs first.`);
    const done = await mergeTicket(t, pair, { person: true });
    if (!done) throw new PersonError(`${t.id}'s PR is not open on the host: ${t.pr}. The next watcher tick or factory/run.sh status records a merge or a close.`);
    const who = git(['config', 'user.name']).out || 'person';
    for (const a of settleAssumptions(t, `confirmed ${who} ${stamp()}`, `confirmed by ${who} with factory/run.sh approve`)) {
      console.log(`Confirmed by your approve: ${a.id} ${sentence(a.question)} Assumed: ${sentence(a.assumed)}`);
    }
    if (done.pending) {
      console.log(`${t.id}: the host accepted the merge and completes it later. The next watcher tick or factory/run.sh status marks the ticket merged.`);
      return;
    }
    recordMerge(t, { ...done, waived }, false);
    if (done.base === defaultBranch()) syncCheckout();
    board();
    const where = isUrl(t.pr) ? ` on the host, ${t.pr}` : baseRef().startsWith('origin/') ? ` and pushed to origin/${done.base}` : '';
    console.log(
      [
        `${t.id} is merged into ${done.base}${done.sha ? ` as ${done.sha.slice(0, 7)}` : ''}${where}${isUrl(t.pr) ? '' : `: ${mergeMessage(t.id, done.base)}`}.`,
        'The full test command passed on the merge result.',
        `Revert it with: ${done.sha ? revertCommand(done.sha, done.squash) : `git revert${done.squash ? '' : ' -m 1'} <the merge commit on ${done.base}>`}`,
        `The tickets that wait for ${t.id} start at the next watcher tick.`,
      ].join('\n'),
    );
  } catch (error) {
    if (error instanceof HostError) throw new PersonError(`the git host failed: ${error.message.split('\n')[0]} Try again when it answers.`);
    if (!(error instanceof MergeStop)) throw error;
    mergeStopped(t, error, false);
    board();
    const next = {
      tests: `The base is unchanged. Send ${t.id} back with what to fix: factory/run.sh resume ${t.id} --note "<what to fix>"`,
      conflict:
        parseTicket(t.file).status === 'needs-human'
          ? `${t.id} needs you now: this conflict was its last failed gate round. factory/run.sh inbox says what to decide.`
          : `${t.id} is stale now: the next session rebases it onto ${baseBranch()} and resolves the conflicts. Approve it again after its gate.`,
      refused: isUrl(t.pr) ? `The host's own rules decide a host merge. Meet them on the host, for example with an approving review, then approve again.` : '',
      moved: `Approve again: it tests the new pair.`,
    }[error.kind];
    throw new PersonError(`${t.id} is not merged: ${error.message}${next ? `\n${next}` : ''}`);
  } finally {
    releaseLock(MERGE_LOCK);
  }
}

const revParse = (ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).out || null;

// The two commits a merge joins: the base branch's head, fetched when it lives on origin, and the ticket branch's head.
// A host PR merges the branch the host has, so its head comes from origin when the fetch works.
function mergePair(t) {
  const { branch: base, ref } = baseInfo();
  if (ref.startsWith('origin/')) git(['fetch', 'origin', base, '--quiet']);
  const remote = `refs/remotes/origin/factory/${t.id}`;
  const fetched = isUrl(t.pr) && git(['fetch', 'origin', `+refs/heads/factory/${t.id}:${remote}`, '--quiet']).ok;
  return { base, ref, baseSha: revParse(ref), headSha: revParse(fetched ? remote : `refs/heads/factory/${t.id}`) };
}
const pairKey = (pair) => `${pair.headSha}:${pair.baseSha}`;

// The merge commit on the first-parent line of ref whose second parent holds head, among the last 200 merges.
function mergeCommitOf(head, ref) {
  if (!head) return null;
  const r = git(['rev-list', '--first-parent', '--merges', '--max-count=200', ref]);
  for (const sha of r.ok ? r.out.split('\n').filter(Boolean) : []) {
    if (git(['merge-base', '--is-ancestor', head, `${sha}^2`]).ok && !git(['merge-base', '--is-ancestor', head, `${sha}^1`]).ok) return sha;
  }
  return null;
}

// A host PR the merge accepted: the merge-result test of its head on origin and the base, then the host's own merge
// through the adapter of its git host, with that head, so a host refuses a branch that moved since. A base that moved
// after the test waits for the next round, which tests the new pair. An unreachable host throws HostError, so the
// watcher backs off. A host that refuses throws MergeStop. No pr verb reaches it. Returns { sha, base, squash },
// { pending: true } when the host completes the merge later, or null when the PR is no longer open: the merge check
// records either then.
async function mergeOnHost(t, repo, pair, { retest = false } = {}) {
  if (!pair.headSha) throw new MergeStop(`git cannot read factory/${t.id} on origin or here`, 'refused');
  const host = adapter(repo);
  const pr = await viewPr(host, repo, t.pr);
  if (!pr || pr.state !== 'OPEN') return null;
  if (pr.mergeable === false) throw new MergeStop(`the host reports a conflict with ${pair.base}`, 'refused');
  await testedMerge(t, pair, { retest });
  git(['fetch', 'origin', pair.base, '--quiet']);
  if (revParse(pair.ref) !== pair.baseSha) throw new MergeStop(`${pair.base} moved after the merge-result test, so the next round tests the new base`, 'moved');
  const { method } = mergePolicy();
  let done;
  try {
    done = await host.merge(pr, { method, sha: pair.headSha, message: mergeMessage(t.id, pair.base) });
  } catch (error) {
    if (!(error instanceof HostError) || HOST_DOWN.test(error.message)) throw error;
    throw new MergeStop(`the host refused the merge: ${error.message.split('\n').filter(Boolean).at(-1)}`, 'refused');
  }
  if (!done.merged) {
    update(t, {}, { workLog: `- run.sh ${stamp()}: the host accepted the merge of ${t.pr} and completes it later. The merge check marks the ticket merged then.` });
    return { pending: true };
  }
  git(['fetch', 'origin', pair.base, '--quiet']);
  // A host that names no merge commit, or a short hash, is completed from the fetched base.
  const sha = (done.sha && revParse(done.sha)) || done.sha || (method === 'merge' ? mergeCommitOf(pair.headSha, pair.ref) : null) || '';
  return { sha, base: pair.base, squash: method === 'squash' };
}

// The merge of one open PR after its holds, for approve (person) and the merge policy: the merge-result test of the
// pair, then the merge, locally or on the host. Returns what recordMerge takes, { pending: true } when the host
// completes the merge later, or null when the host has the PR no longer open. Throws MergeStop, with the pair it tried,
// or HostError.
async function mergeTicket(t, pair, { person = false } = {}) {
  if (isLocalPr(t.pr)) return await mergeLocal(t, pair, { retest: person });
  try {
    return await mergeOnHost(t, hostRepo(), pair, { retest: person });
  } catch (error) {
    if (error instanceof MergeStop) error.pair ??= pairKey(pair);
    throw error;
  }
}

// The merge policy in the watcher, after the PR feedback of a tick brought the CI states up to date. mode manual does
// nothing. mode auto merges each pr-open ticket the rules accept: a local PR with the routine of approve, a host PR
// with the host's own merge. A refused ticket waits in the inbox with the reason, logged once per change, and the same
// head and base pair is not tried again. An unreachable host throws HostError, so the host back-off applies. Returns
// the ids it merged.
async function autoMerge() {
  const policy = mergePolicy();
  if (policy.mode !== 'auto') return [];
  const merged = [];
  for (const listed of tickets()) {
    // A merge earlier in this loop makes the other open PRs stale, so each ticket is read again.
    if (listed.archived || !existsSync(listed.file)) continue;
    const t = parseTicket(listed.file);
    if (t.status !== 'pr-open' || !hasPr(t)) continue;
    const state = policyState()[t.id];
    const pair = mergePair(t);
    const why = policyRefusal(t, policy, pair.headSha);
    if (why) {
      if (state?.why !== why) {
        setPolicyState(t.id, { why, at: stamp() });
        event('merge-held', { ticket: t.id, status: t.status, cost_usd: t.cost_usd, detail: why, message: `${t.id} waits for a person: ${why}` });
        notify('merge-held', { id: t.id, status: t.status, reason: why, url: isUrl(t.pr) ? t.pr : '' });
      }
      continue;
    }
    const attempt = pairKey(pair);
    if (state?.tried === attempt) continue;
    const lock = takeMergeLock(`merge policy ${t.id}`);
    if (!lock.ok) continue;
    try {
      const done = await mergeTicket(t, pair);
      if (done && !done.pending) {
        // An open assumption reaches this point only in assumptions mode merge: in the others it held the merge. A merge
        // the host completes later leaves them open, and the retro counts an open one on a merged ticket as unreviewed.
        const unreviewed = settleAssumptions(t, `unreviewed ${stamp()}`, 'merged unreviewed by the merge policy');
        recordMerge(t, { ...done, unreviewed }, true);
        merged.push(t.id);
      } else setPolicyState(t.id, { at: stamp(), tried: attempt });
    } catch (error) {
      if (!(error instanceof MergeStop)) throw error;
      mergeStopped(t, error, true);
      setPolicyState(t.id, { why: error.message.split('\n')[0], at: stamp(), tried: error.pair ?? attempt });
    } finally {
      releaseLock(MERGE_LOCK);
    }
  }
  return merged;
}

// run.sh digest [--since <ISO time>]: the merges the policy made, oldest first, each with the command that reverts it.
// Without --since it covers the last 24 hours.
function digest(args) {
  const usage = 'usage: factory/run.sh digest [--since <ISO time>]';
  const o = personOptions(args, { valued: ['since'] }, usage);
  if (o._.length) throw usageError(usage);
  const since = o.since === undefined ? Date.now() - 24 * 3600 * 1000 : Date.parse(o.since);
  if (!Number.isFinite(since)) throw usageError(usage, `--since takes an ISO time such as 2026-12-09T00:00:00Z, not "${o.since}".`);
  const from = new Date(since).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const entries = existsSync(EVENTS) ? jsonLines(readFileSync(EVENTS, 'utf8')).filter(Boolean) : [];
  const merges = entries.filter((e) => e.event === 'auto-merged' && Date.parse(e.time) >= since);
  const titles = new Map(tickets().map((t) => [t.id, t.title]));
  const out = [merges.length ? `Automatic merges since ${from}: ${merges.length}` : `No automatic merges since ${from}.`];
  let unreviewedAny = false;
  for (const e of merges) {
    // The detail reads "merge <sha> into <base>[ on the host, <PR URL>]. Revert: <command>[. Unreviewed assumptions:
    // <A1 question>; ...]". A branch name may hold dots.
    const [, sha = 'unknown', base = '?'] = /^merge (\S+) into (.+?)(?: by a person| on the host, \S+)?\. Revert: /.exec(e.detail) ?? [];
    const [, revert = 'unknown', unreviewed] = /Revert: (.+?)(?:\. Unreviewed assumptions: (.+))?$/.exec(e.detail) ?? [];
    out.push('', `${e.ticket} ${titles.get(e.ticket) ?? ''}`.trimEnd(), `  merged ${e.time} into ${base}${sha === 'unknown' ? '' : ` as ${sha.slice(0, 7)}`}, ${money(e.cost_usd)} USD`, `  revert: ${revert}`);
    if (unreviewed) out.push(`  unreviewed assumptions: ${unreviewed}`);
    unreviewedAny ||= Boolean(unreviewed);
  }
  if (merges.length) out.push('', 'Run a revert in a checkout of the base branch, then push it. A revert is a new commit: nothing is rewritten.');
  if (unreviewedAny) out.push('Unreviewed assumptions merged without your check. The "Assumptions" section of each ticket says what must change when one is wrong. Ask for that change with /factory:new.');
  const held = tickets().filter((t) => !t.archived && t.status === 'pr-open' && policyNote(t));
  if (held.length) out.push('', `Waiting for you: ${held.map((t) => t.id).join(', ')}. factory/run.sh inbox says why.`);
  console.log(out.join('\n'));
}

// ---------- Autonomy numbers: run.sh autonomy ----------

// Why a ticket stopped for a person, from the words run.sh and the skills put into the reason. The first match names it.
const STOP_REASONS = [
  ['assumptions to confirm', /assumptions? waits? for your confirmation/],
  ['criteria not tested here', /not tested here/],
  ['protected path', /protected path/],
  ['budget', /budget/i],
  ['gate round limit', /gate failed \d|failed round|loop_count \d+ reached|limit of \d+ gate rounds/],
  ['conflict', /conflict/i],
  ['missing service', /Docker|server is installed|did not start|no service run\.sh can start/],
  ['gate evidence', /no recorded|no gate round is recorded|last gate round reads|verdict/],
  ['CI', /\bCI is\b/],
  ['merge-result test', /merge result|merge-result/],
  ['coder blocked', /coder is blocked/],
  ['PR feedback', /PR came back|feedback/],
];
const stopReason = (detail) => STOP_REASONS.find(([, re]) => re.test(detail))?.[0] ?? 'other question';

// The autonomy numbers of the event log from since on, a pure function of its entries. A stop is one wait of a ticket
// for a person: it opens at needs-human or merge-held and closes at the next resumed or merge, so the two needs-human
// events of one stop count once. A hold that cleared by itself before the policy merged (CI turned green) is no stop.
// A ticket is hands-off when the policy merged it and no person answered or approved before.
// Returns { merged: [{ id, by: 'policy' | 'person', handsOff, stops, cost }], open: [{ id, waiting }],
// stops: [{ ticket, at, kind, reason, answered_at, by_person }], reasons: [[reason, count]], medianWaitMs }.
function autonomyNumbers(entries, since) {
  const at = (e) => Date.parse(e.time);
  const byTicket = new Map();
  for (const e of entries) {
    if (!/^T-\d+$/.test(e.ticket ?? '')) continue;
    byTicket.set(e.ticket, [...(byTicket.get(e.ticket) ?? []), e]);
  }
  const merged = [];
  const open = [];
  const stops = [];
  for (const [id, all] of byTicket) {
    if (!all.some((e) => at(e) >= since)) continue;
    const own = [];
    let waiting = null;
    let persons = 0;
    let merge = null;
    for (const e of all) {
      if (merge) break;
      if ((e.event === 'needs-human' || e.event === 'merge-held') && !waiting) {
        waiting = { ticket: id, at: e.time, kind: e.event, reason: stopReason(e.detail), answered_at: null, by_person: false };
        own.push(waiting);
      } else if (e.event === 'resumed' || e.event === 'merged' || e.event === 'auto-merged') {
        const person = e.event !== 'auto-merged';
        if (person) persons += 1;
        if (waiting) Object.assign(waiting, { answered_at: e.time, by_person: person });
        waiting = null;
        if (e.event !== 'resumed') merge = e;
      }
    }
    // A hold that cleared by itself, such as CI turning green before the policy merged, was no stop for a person.
    const forPerson = own.filter((s) => s.by_person || !s.answered_at);
    stops.push(...forPerson.filter((s) => Date.parse(s.at) >= since));
    if (merge && at(merge) >= since) merged.push({ id, by: merge.event === 'auto-merged' ? 'policy' : 'person', handsOff: merge.event === 'auto-merged' && persons === 0, stops: forPerson.length, cost: Number(merge.cost_usd) || 0 });
    else if (!merge) open.push({ id, waiting: Boolean(waiting) });
  }
  const counts = new Map();
  for (const s of stops) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  const waits = stops.filter((s) => s.by_person).map((s) => Date.parse(s.answered_at) - Date.parse(s.at)).sort((a, b) => a - b);
  const medianWaitMs = waits.length ? (waits[Math.floor((waits.length - 1) / 2)] + waits[Math.ceil((waits.length - 1) / 2)]) / 2 : null;
  return { merged, open, stops, reasons: [...counts].sort((a, b) => b[1] - a[1]), medianWaitMs };
}

function autonomy(args) {
  const usage = 'usage: factory/run.sh autonomy [--since <ISO time>] [--json]';
  const o = personOptions(args, { flags: ['json'], valued: ['since'] }, usage);
  if (o._.length) throw usageError(usage);
  const since = o.since === undefined ? Date.now() - 7 * 24 * 3600 * 1000 : Date.parse(o.since);
  if (!Number.isFinite(since)) throw usageError(usage, `--since takes an ISO time such as 2026-12-09T00:00:00Z, not "${o.since}".`);
  const from = new Date(since).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const n = autonomyNumbers(existsSync(EVENTS) ? jsonLines(readFileSync(EVENTS, 'utf8')).filter(Boolean) : [], since);
  if (o.json) return console.log(JSON.stringify({ since: from, ...n }, null, 2));
  const handsOff = n.merged.filter((m) => m.handsOff);
  const helped = n.merged.filter((m) => m.by === 'policy' && !m.handsOff);
  const byPerson = n.merged.filter((m) => m.by === 'person');
  const share = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : 'n/a');
  const average = (list) => (list.length ? money(list.reduce((sum, m) => sum + m.cost, 0) / list.length) : 'n/a');
  const span = (ms) => (ms < 3600e3 ? `${Math.max(1, Math.round(ms / 60e3))} min` : ms < 48 * 3600e3 ? `${(ms / 3600e3).toFixed(1)} h` : `${(ms / 86400e3).toFixed(1)} days`);
  const out = [`Autonomy since ${from}`, ''];
  if (!n.merged.length) out.push('No ticket merged in this time.');
  else {
    out.push(
      `Merged tickets: ${n.merged.length}, of them ${handsOff.length} without a person (${share(handsOff.length, n.merged.length)}).`,
      `  merged by the merge policy, no person involved:      ${handsOff.length}, average cost ${average(handsOff)} USD`,
      `  merged by the merge policy after a person answered:  ${helped.length}, average cost ${average(helped)} USD`,
      `  merged by a person, with approve or on the host:     ${byPerson.length}, average cost ${average(byPerson)} USD`,
    );
  }
  const waiting = n.open.filter((t) => t.waiting);
  out.push(`Open tickets: ${n.open.length}${waiting.length ? `, of them ${waiting.length} wait for a person now: ${waiting.map((t) => t.id).join(', ')}` : ''}.`, '');
  if (!n.stops.length) out.push('No ticket stopped for a person.');
  else {
    const width = Math.max(...n.reasons.map(([reason]) => reason.length));
    out.push(
      `Stops for a person: ${n.stops.length}${n.merged.length ? `, ${(n.merged.reduce((sum, m) => sum + m.stops, 0) / n.merged.length).toFixed(1)} per merged ticket` : ''}.`,
      ...n.reasons.map(([reason, count]) => `  ${reason.padEnd(width)}  ${count}`),
    );
    const answered = n.stops.filter((s) => s.by_person).length;
    if (n.medianWaitMs !== null) out.push(`A person answered ${answered} of them, after ${span(n.medianWaitMs)} in the median.`);
  }
  console.log(out.join('\n'));
}

// ---------- Sessions for a person: run.sh open and run.sh console ----------

const TMUX = process.env.FACTORY_TMUX || 'tmux';
const shq = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// The person's terminal for an interactive child. run.sh's own stdin is its script, so the child gets /dev/tty.
function terminal() {
  try {
    return openSync('/dev/tty', 'r+');
  } catch {
    return 'ignore';
  }
}

// The ticket's last session id, from its start event, or from the result line of a finished session.
function savedSession(id) {
  const start = existsSync(EVENTS)
    ? jsonLines(readFileSync(EVENTS, 'utf8'))
        .filter((e) => e?.event === 'session-start' && e.ticket === id)
        .at(-1)
    : null;
  const fromStart = /\bsession ([0-9a-f-]{36})\b/.exec(start?.detail ?? '')?.[1];
  if (fromStart) return fromStart;
  const results = join(LOGS, `${id}.results.jsonl`);
  return existsSync(results) ? jsonLines(readFileSync(results, 'utf8')).filter(Boolean).at(-1)?.session_id ?? null : null;
}

// run.sh open <id> [--here]: resumes the ticket's saved session for the person, in its worktree, with its session
// settings. Inside tmux it opens a new window named after the ticket, unless --here.
function openSession(args) {
  personOnly('open');
  const usage = 'usage: factory/run.sh open <id> [--here]';
  const o = personOptions(args, { flags: ['here'] }, usage);
  if (o._.length !== 1) throw usageError(usage);
  const t = openTicket(o._[0]);
  const record = readJsonFile(sessionFile(t.id));
  if ((record && isRunning(record)) || LIVE.has(t.status)) {
    throw new PersonError(`a session works on ${t.id} now${record?.pid ? ` (pid ${record.pid})` : ''}: its status is ${t.status}. Watch it with factory/run.sh follow ${t.id}, and open it when it ends.`);
  }
  const watcher = readLock(WATCH_LOCK);
  if (['ready', 'stale'].includes(t.status) && watcher?.pid && isRunning(watcher)) {
    throw new PersonError(`${t.id} is ${t.status}, so the watcher (pid ${watcher.pid}) may start a session on it next to yours. Open it when it stops for you, or stop the watcher first.`);
  }
  const sid = savedSession(t.id);
  if (!sid) throw new PersonError(`${t.id} has no saved session: no session has run for it yet.`);
  const dir = t.worktree || join(WORKTREES, t.id);
  if (!existsSync(dir)) throw new PersonError(`the worktree ${dir} of ${t.id} is gone, so its session cannot resume there.`);
  const settings = join(LOGS, `${t.id}.settings.json`);
  if (!existsSync(settings)) throw new PersonError(`${settings} is missing. run.sh writes it when a session of ${t.id} starts.`);
  const claudeArgs = ['--resume', sid, '--settings', settings, '--setting-sources', 'project,local', ...(process.env.FACTORY_PLUGIN_DIR ? ['--plugin-dir', process.env.FACTORY_PLUGIN_DIR] : [])];
  // The variables of the headless session, so the guard keeps its rules and the usage hook counts the cost.
  const env = {
    FACTORY_TICKET: t.id,
    FACTORY_HOME: HOME,
    FACTORY_SESSION_ID: sid,
    FACTORY_WORKTREE: dir,
    FACTORY_BASE_BRANCH: baseBranch(),
    FACTORY_BASE_REF: baseRef(),
    FACTORY_LOCAL: t.local_mode === 'true' ? '1' : '0',
    FACTORY_RETRO: '0',
    FACTORY_ASSUMPTIONS: assumptionMode(),
  };
  const opened = () => {
    update(t, {}, { workLog: `- run.sh ${stamp()}: a person opened session ${sid} with factory/run.sh open.` });
    event('session-opened', { ticket: t.id, status: t.status, detail: `session ${sid} by a person`, message: '' });
  };
  if (process.env.TMUX && !o.here) {
    const command = `exec env ${Object.entries(env).map(([key, value]) => `${key}=${shq(value)}`).join(' ')} ${[CLAUDE, ...claudeArgs].map(shq).join(' ')}`;
    const r = spawnSync(TMUX, ['new-window', '-n', t.id, '-c', dir, command], { encoding: 'utf8' });
    if (r.status !== 0) throw new PersonError(`tmux could not open a window for ${t.id}: ${(r.stderr || r.error?.message || '').trim()}`);
    opened();
    console.log(`${t.id}: session ${sid} opened in the tmux window ${t.id}.`);
    return;
  }
  opened();
  console.log(`${t.id}: resuming session ${sid} in ${dir}. Quit claude to come back.`);
  // Ctrl-C belongs to claude now. run.sh waits for it and changes nothing.
  process.removeAllListeners('SIGINT');
  process.on('SIGINT', () => {});
  const r = spawnSync(CLAUDE, claudeArgs, { cwd: dir, env: { ...process.env, ...env }, stdio: [terminal(), 'inherit', 'inherit'] });
  process.exitCode = r.status ?? 1;
}

// run.sh console: the tmux session factory-<project folder> with the board, the inbox and one window per ticket that
// waits for a person. It attaches when the session exists, and adds a window for each new waiting ticket. Without
// tmux it prints the commands for separate terminals.
function consoleCmd(args) {
  personOnly('console');
  const usage = 'usage: factory/run.sh console';
  if (args.length) throw usageError(usage);
  const name = `factory-${basename(HOME).replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const runSh = join(process.env.FACTORY_CHECKOUT || HOME, 'factory', 'run.sh');
  const waiting = tickets()
    .filter((t) => !t.archived && t.status === 'needs-human')
    .map((t) => t.id);
  const pluginDir = process.env.FACTORY_PLUGIN_DIR ? ['--plugin-dir', process.env.FACTORY_PLUGIN_DIR] : [];
  const tmux = which(TMUX);
  if (!tmux) {
    const install = process.platform === 'darwin' ? 'brew install tmux' : 'sudo apt install tmux on Debian and Ubuntu, or sudo dnf install tmux on Fedora';
    console.log(
      [
        `tmux is not installed. Open three terminals in ${HOME} and run:`,
        '  1. factory/run.sh top            the board',
        `  2. claude "/factory:inbox"${pluginDir.length ? ` ${pluginDir.map(shq).join(' ')}` : ''}       the inbox`,
        waiting.length ? `  3. factory/run.sh open ${waiting[0]}    one terminal per ticket that waits for you: ${waiting.join(', ')}` : '  3. factory/run.sh open <id>      for a ticket that waits for you. None waits now.',
        `Install tmux to get them in one window: ${install}.`,
      ].join('\n'),
    );
    return;
  }
  // The windows run in tmux's environment, so the factory variables of this terminal travel in the command.
  const carry = ['FACTORY_PLUGIN_DIR', 'FACTORY_CLAUDE', 'FACTORY_TMUX'].filter((key) => process.env[key]).map((key) => `${key}=${shq(process.env[key])}`);
  const prefix = carry.length ? `env ${carry.join(' ')} ` : '';
  const board = `${prefix}${shq(runSh)} top`;
  const inboxWindow = [CLAUDE, '/factory:inbox', ...pluginDir].map(shq).join(' ');
  const openWindow = (id) => `${prefix}${shq(runSh)} open ${id} --here || { echo; echo 'Press Enter to close this window.'; read _; }`;
  const run = (...a) => spawnSync(tmux, a, { encoding: 'utf8' });
  const target = `=${name}`;
  let windows;
  if (run('has-session', '-t', target).status !== 0) {
    const r = run('new-session', '-d', '-s', name, '-n', 'board', '-c', HOME, board);
    if (r.status !== 0) throw new PersonError(`tmux could not start the session ${name}: ${(r.stderr || r.error?.message || '').trim()}`);
    run('new-window', '-d', '-t', `${target}:`, '-n', 'inbox', '-c', HOME, inboxWindow);
    windows = ['board', 'inbox'];
  } else {
    windows = (run('list-windows', '-t', target, '-F', '#{window_name}').stdout ?? '').split('\n').map((w) => w.trim());
  }
  for (const id of waiting.filter((w) => !windows.includes(w))) run('new-window', '-d', '-t', `${target}:`, '-n', id, '-c', HOME, openWindow(id));
  console.log(`${name}: board, inbox${waiting.length ? `, ${waiting.join(', ')}` : ''}. Detach with Ctrl-b d, and run factory/run.sh console again to come back.`);
  const attach = process.env.TMUX ? ['switch-client', '-t', target] : ['attach-session', '-t', target];
  const r = spawnSync(tmux, attach, { stdio: [terminal(), 'inherit', 'inherit'] });
  process.exitCode = r.status ?? 1;
}

const PERSON_VERBS = { inbox, resume, split, review, approve, digest, autonomy, open: openSession, console: consoleCmd };

const [command, ...rest] = process.argv.slice(2).filter((arg) => arg !== '-');
const local = rest.includes('--local');
if (command !== 'watch') process.on('SIGINT', () => interrupt('run.sh was interrupted', 130));

// A watcher starts tickets on its own. A second scheduler next to it would start the same ready ticket twice.
if (command === 'sequential' || command === 'parallel') {
  const watcher = readLock(WATCH_LOCK);
  if (watcher?.pid && isRunning(watcher)) {
    console.error(`factory/run.sh ${command}: a watcher (pid ${watcher.pid}) runs tickets in this checkout. Let it work, or stop it first.`);
    process.exit(1);
  }
}

switch (command) {
  case 'sequential':
    await sequential(local);
    break;
  case 'parallel':
    await parallel(local);
    break;
  case 'watch': {
    const options = watchOptions(rest);
    if (!options) {
      console.error('usage: factory/run.sh watch [--interval <seconds>] [--local] [--once] | watch --print-launchd [--interval <seconds>] [--local]');
      process.exit(2);
    }
    if (options.print) printLaunchd(options);
    else await watch(options);
    break;
  }
  case 'retro': {
    if (process.env.FACTORY_TICKET) {
      console.error('factory/run.sh retro is for a person. It does not run inside a factory session.');
      process.exit(2);
    }
    const id = rest.find((arg) => !arg.startsWith('--'));
    if (!/^T-\d+$/.test(id ?? '') || rest.length !== 1) {
      console.error('usage: factory/run.sh retro <ticket id, for example T-001>');
      process.exit(2);
    }
    await mergeCheck();
    process.exitCode = (await runRetro(id)) === 'done' ? 0 : 1;
    break;
  }
  case 'events':
    events(process.argv.slice(3));
    break;
  case 'status':
    await status();
    break;
  case 'pr':
    // Unfiltered arguments: a title may be "-".
    await pr(process.argv.slice(3));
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
  case 'env':
    // Exit 1 tells a session that the ticket is needs-human now, so any other failure exits 2.
    try {
      await envCommand(process.argv.slice(3));
    } catch (error) {
      console.error(`factory/run.sh env: ${error instanceof PersonError ? error.message : error.stack}`);
      process.exitCode = error instanceof PersonError ? error.code : 2;
    }
    break;
  case 'inbox':
  case 'resume':
  case 'split':
  case 'review':
  case 'approve':
  case 'digest':
  case 'autonomy':
  case 'open':
  case 'console':
    try {
      // Unfiltered arguments: a note may be "-".
      await PERSON_VERBS[command](process.argv.slice(3));
    } catch (error) {
      if (!(error instanceof PersonError)) throw error;
      console.error(`factory/run.sh ${command}: ${error.message}`);
      process.exitCode = error.code;
    }
    break;
  default:
    console.error(
      'usage: factory/run.sh sequential [--local] | parallel [--local] | watch | retro <id> | status | events | inbox | resume <id> | split <id> | review <id> | approve <id> | digest | autonomy | open <id> | console | doctor | top | follow <id> | monitor | board | report | cleanup | memcheck | pr | env',
    );
    process.exit(2);
}
FACTORY_JS
