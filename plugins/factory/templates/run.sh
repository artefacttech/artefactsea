#!/bin/sh
# factory/run.sh from the factory plugin {{VERSION}}. /factory:init copies it from the plugin's templates/run.sh.
# Do not edit it in a project: /factory:init --upgrade replaces it. FACTORY_BUILD.md B8 is its specification.
#
# Usage: factory/run.sh sequential [--local] | parallel [--local] | status | board | report | cleanup | memcheck
#        factory/run.sh watch [--interval <seconds>] [--local] [--once] | watch --print-launchd
#        factory/run.sh retro <ticket id>
#        factory/run.sh pr create --base <branch> --head <branch> --title <title> --body-file <file>
#        factory/run.sh pr view <branch or PR URL> | pr comments <branch or PR URL> | pr repo
#
# The pr verbs are the only way agents and skills reach the git host. No verb merges, closes, approves or deletes.
# watch and retro are for a person. They refuse to run inside a factory session.
#
# Environment for plugin owners and tests: FACTORY_CLAUDE (claude binary), FACTORY_PLUGIN_DIR (load the plugin
# from a folder), FACTORY_BASE_BRANCH (branch tickets start from, default: config default_branch),
# FACTORY_WATCH_SECONDS (overlap and merge check interval, default 120), FACTORY_BITBUCKET_API (Bitbucket Cloud
# API base, default https://api.bitbucket.org/2.0).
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
case "$1" in
  top | follow | monitor) exec node "$(dirname "$0")/monitor.mjs" "$@" ;;
esac
exec node --input-type=module - "$@" <<'FACTORY_JS'
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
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
// One watcher per checkout and one retro at a time. Each lock file holds the owner's pid, so a dead owner's lock is taken over.
const WATCH_LOCK = join(F, '.watch.lock');
const RETRO_LOCK = join(F, '.retro.lock');
// Tracked files that run.sh and the usage hook change during runs. The checkout sync handles them; any other change stops it.
const RUNTIME_FILES = ['factory/BOARD.md', 'factory/usage.csv'];
const isUrl = (value) => /^https?:\/\//.test(value || '');

const config = JSON.parse(readFileSync(join(F, 'config.json'), 'utf8'));
const SLOTS = Number(config.slots?.count ?? 3);
// The OS sandbox around Bash in ticket sessions. On unless config.json sets "sandbox": false.
const SANDBOX = config.sandbox !== false;
mkdirSync(LOGS, { recursive: true });

const stamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
// watch sets this, so every event also lands in factory/logs/watch.log. One line per event.
let eventLog = null;
function say(message) {
  const line = `[factory ${stamp()}] ${String(message).replace(/\s*\n\s*/g, ' | ')}`;
  console.log(line);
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
  notify('needs-human', { id: ticket.id, status: 'needs-human', reason: reason.split('\n')[0], url: isUrl(ticket.pr) ? ticket.pr : '' });
}

// The first line of a ticket section, without the template's <placeholder> text.
function sectionLine(text, name) {
  const match = new RegExp(`\\n## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(text);
  return (match?.[1] ?? '').split('\n').map((line) => line.trim()).find((line) => line && !/^<.*>$/.test(line)) ?? '';
}

// config.json notify_command runs through /bin/sh with the event in its environment. The values are never put into
// the command text, so a reason or a URL cannot inject a command. A failure is logged and never stops the factory.
function notify(event, { id = '', status = '', reason = '', url = '' } = {}) {
  const command = String(config.notify_command ?? '').trim();
  if (!command) return;
  const r = spawnSync('/bin/sh', ['-c', command], {
    cwd: HOME,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, FACTORY_EVENT: event, FACTORY_TICKET_ID: id, FACTORY_STATUS: status, FACTORY_REASON: String(reason).slice(0, 500), FACTORY_URL: url },
  });
  if (r.status !== 0) {
    const why = r.error ? r.error.code ?? r.error.message : `exit ${r.status ?? r.signal}`;
    say(`notify_command failed for ${event} ${id}: ${why} ${`${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' ')}`.trim());
  }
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

// ---------- Git host adapter: the pr verbs ----------
// One result shape for every host: a PR is { url, state, number } with state OPEN, MERGED or CLOSED.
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

function github(repo) {
  const env = { GH_HOST: repo.host, GH_PROMPT_DISABLED: '1' };
  const R = `--repo=${repo.host}/${repo.owner}/${repo.repo}`;
  const norm = (p) => ({ url: p.url, state: String(p.state).toUpperCase(), number: Number(p.number) });
  const get = (n) => {
    const p = cliJson('gh', ['pr', 'view', String(n), R, '--json=url,state,number'], env, { missingIsNull: true });
    return p && norm(p);
  };
  return {
    create: ({ base, head, title, bodyFile }) => lastUrl(cli('gh', ['pr', 'create', R, `--base=${base}`, `--head=${head}`, `--title=${title}`, `--body-file=${bodyFile}`], env)),
    get,
    byBranch: (branch) => cliJson('gh', ['pr', 'list', R, `--head=${branch}`, '--state=all', '--json=url,state,number', '--limit=100'], env).map(norm),
    comments: (n) => {
      const p = cliJson('gh', ['pr', 'view', String(n), R, '--json=comments,reviews'], env);
      const inline = cliJson('gh', ['api', `--hostname=${repo.host}`, `repos/${repo.owner}/${repo.repo}/pulls/${n}/comments?per_page=100`], env);
      return [
        ...(p.reviews ?? []).map((r) => ({ author: r.author?.login, body: r.body })),
        ...inline.map((c) => ({ author: c.user?.login, path: c.path, line: c.line ?? c.original_line, body: c.body })),
        ...(p.comments ?? []).map((c) => ({ author: c.author?.login, body: c.body })),
      ];
    },
  };
}

function gitlab(repo) {
  const env = { GITLAB_HOST: repo.host };
  const project = `projects/${encodeURIComponent(repo.path)}`;
  const api = (path, options) => cliJson('glab', ['api', `--hostname=${repo.host}`, path], env, options);
  const STATES = { opened: 'OPEN', locked: 'OPEN', merged: 'MERGED', closed: 'CLOSED' };
  const norm = (m) => ({ url: m.web_url, state: STATES[m.state] ?? 'CLOSED', number: Number(m.iid) });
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
    comments: (n) =>
      api(`${project}/merge_requests/${n}/discussions?per_page=100`)
        .flatMap((d) => d.notes ?? [])
        .filter((note) => !note.system)
        .map((note) => ({ author: note.author?.username, path: note.position?.new_path ?? note.position?.old_path, line: note.position?.new_line ?? note.position?.old_line, body: note.body })),
  };
}

// az takes the description as one argument per line. A line that starts with "-" and has no space reads as an
// option, so it gets a markdown escape.
function azureDescription(body) {
  let text = body;
  if (text.length > AZURE_DESCRIPTION_MAX) text = `${text.slice(0, AZURE_DESCRIPTION_MAX - 40)}\n\n(description shortened to fit Azure DevOps)`;
  return text.split('\n').map((line) => (/^-\S*$/.test(line) && line !== '-' ? `\\${line}` : line));
}

function azure(repo) {
  const common = [`--org=${repo.org}`, '--detect=false', '--only-show-errors', '--output=json'];
  const scope = [`--project=${repo.project}`, `--repository=${repo.repo}`];
  const STATES = { active: 'OPEN', completed: 'MERGED', abandoned: 'CLOSED' };
  const webOf = (p) => p.repository?.webUrl || `${repo.org}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repo)}`;
  const norm = (p) => ({ url: `${webOf(p)}/pullrequest/${p.pullRequestId}`, state: STATES[p.status] ?? 'CLOSED', number: Number(p.pullRequestId) });
  return {
    create: ({ base, head, title, body }) =>
      norm(cliJson('az', ['repos', 'pr', 'create', ...scope, `--source-branch=${head}`, `--target-branch=${base}`, `--title=${title}`, '--description', ...azureDescription(body), ...common])).url,
    get: (n) => {
      const p = cliJson('az', ['repos', 'pr', 'show', `--id=${n}`, ...common], {}, { missingIsNull: true });
      return p && norm(p);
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
            .map((c) => ({ author: c.author?.displayName ?? c.author?.uniqueName, path: t.threadContext?.filePath?.replace(/^\//, ''), line: t.threadContext?.rightFileStart?.line ?? t.threadContext?.leftFileStart?.line, body: c.content })),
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

function bitbucketCloud(repo) {
  const request = restClient(repo.web, new URL(repo.api).origin, { bearerRetry: true });
  const path = `${repo.api}/repositories/${enc(repo.workspace)}/${enc(repo.repo)}`;
  const norm = (p) => ({ url: p.links?.html?.href, state: { OPEN: 'OPEN', MERGED: 'MERGED' }[p.state] ?? 'CLOSED', number: Number(p.id) });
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
    comments: async (n) =>
      (await pages(`${path}/pullrequests/${n}/comments?pagelen=50`))
        .filter((c) => !c.deleted)
        .map((c) => ({ author: c.user?.display_name ?? c.user?.nickname, path: c.inline?.path, line: c.inline?.to ?? c.inline?.from, body: c.content?.raw })),
  };
}

function bitbucketDataCenter(repo) {
  const request = restClient(repo.web, new URL(repo.web).origin, { bearerRetry: true });
  const path = `${repo.web}/rest/api/1.0/projects/${enc(repo.project)}/repos/${enc(repo.repo)}`;
  const ref = (branch) => ({ id: `refs/heads/${branch}`, repository: { slug: repo.repo, project: { key: repo.project } } });
  const norm = (p) => ({ url: p.links?.self?.[0]?.href, state: { OPEN: 'OPEN', MERGED: 'MERGED' }[p.state] ?? 'CLOSED', number: Number(p.id) });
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
    comments: async (n) => {
      const seen = new Set();
      const out = [];
      const walk = (c, anchor) => {
        if (!c || seen.has(c.id)) return;
        seen.add(c.id);
        out.push({ author: c.author?.displayName ?? c.author?.name, path: anchor?.path, line: anchor?.line, body: c.text });
        for (const reply of c.comments ?? []) walk(reply, anchor);
      };
      for (const a of await pages(`${path}/pull-requests/${n}/activities`)) if (a.action === 'COMMENTED') walk(a.comment, a.commentAnchor);
      return out;
    },
  };
}

function gitea(repo) {
  const request = restClient(repo.web, new URL(repo.web).origin);
  const path = `${repo.web}/api/v1/repos/${enc(repo.owner)}/${enc(repo.repo)}`;
  const norm = (p) => ({ url: p.html_url, state: p.merged ? 'MERGED' : p.state === 'open' ? 'OPEN' : 'CLOSED', number: Number(p.number) });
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
    comments: async (n) => {
      const out = [];
      for (const review of await pages(`${path}/pulls/${n}/reviews`)) {
        out.push({ author: review.user?.login, body: review.body });
        for (const c of (await request('GET', `${path}/pulls/${n}/reviews/${review.id}/comments`)) ?? []) {
          out.push({ author: c.user?.login, path: c.path, line: c.position || c.original_position, body: c.body });
        }
      }
      for (const c of (await request('GET', `${path}/issues/${n}/comments`)) ?? []) {
        out.push({ author: c.user?.login, body: c.body });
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
  const usage = 'usage: factory/run.sh pr create --base <branch> --head <branch> --title <title> --body-file <file> | pr view <branch or URL> | pr comments <branch or URL> | pr repo';
  try {
    if (verb === 'create') return await prCreate(args);
    if (verb === 'repo' && !args.length) return console.log(JSON.stringify(hostRepo(), null, 2));
    if ((verb === 'view' || verb === 'comments') && args.length === 1 && args[0]) {
      const repo = hostRepo();
      const host = adapter(repo);
      const found = await findPr(host, repo, args[0]);
      if (!found) {
        if (verb === 'comments') console.error(`factory/run.sh pr: no pull request for ${args[0]}.`);
        process.exitCode = 1;
        return;
      }
      if (verb === 'view') return console.log(JSON.stringify(found));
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

// The merge check reads the state through the same adapter. A failed check counts as not merged.
async function prState(url, host, repo) {
  try {
    return (await findPr(host, repo, url))?.state.toLowerCase() ?? '';
  } catch {
    return '';
  }
}

// B8 step 5: detect merged PRs, then mark every other open PR stale.
async function syncMerges() {
  const merged = [];
  const waiting = tickets().filter((t) => !t.archived && ['pr-open', 'stale'].includes(t.status) && isUrl(t.pr));
  if (!waiting.length) return merged;
  let repo;
  let host;
  try {
    repo = hostRepo();
    host = adapter(repo);
  } catch (error) {
    say(`merge check skipped: ${error.message}`);
    return merged;
  }
  for (const t of waiting) {
    if ((await prState(t.pr, host, repo)) === 'merged') {
      update(t, { status: 'merged' });
      merged.push(t.id);
      say(`${t.id} is merged`);
    }
  }
  if (!merged.length) return merged;
  git(['fetch', 'origin', '--quiet']);
  for (const t of tickets()) {
    if (!t.archived && t.status === 'pr-open' && isUrl(t.pr)) {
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

// Commands only a person runs. Project rules that allow them stay out of every session.
const PERSON_ONLY = /run\.sh (watch|retro)\b/;

// Permission rules and the Bash sandbox that apply only to this session. B4 and plan item 1.
// A retro session (retroOf set) gets the same rules plus the "retro" block: its worktree may hold memory and archive writes.
// Returns the settings file and whether the session runs sandboxed.
function sessionSettings(ticket, dir, local, retroOf = null) {
  const template = JSON.parse(readFileSync(join(F, 'session-settings.json'), 'utf8'));
  const temp = realPath(tmpdir());
  const fill = (rule) =>
    rule.replaceAll('{{WORKTREE}}', dir).replaceAll('{{FACTORY_HOME}}', HOME).replaceAll('{{TICKET}}', ticket.id).replaceAll('{{RETRO_TICKET}}', retroOf ?? '').replaceAll('{{TMPDIR}}', temp);
  const fillAll = (value) => {
    if (typeof value === 'string') return fill(value);
    if (Array.isArray(value)) return value.map(fillAll);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, fillAll(v)]));
    return value;
  };
  const allow = template.permissions.allow.map(fill);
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

// B8 step 3: one headless session per ticket. A retro session (retroOf set) runs /factory:retro for that ticket
// with FACTORY_TICKET=retro-<id>, FACTORY_RETRO=1 and the budget retro_budget_usd.
function launch(ticket, dir, local, retroOf = null) {
  const sessionId = randomUUID();
  const budget = retroOf ? Number(config.retro_budget_usd ?? 1) || 0 : Number(ticket.budget_usd) || 0;
  const remaining = retroOf ? budget : Math.max(budget - (Number(ticket.cost_usd) || 0), 0.05);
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
    FACTORY_RETRO: retroOf ? '1' : '0',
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
  // The session or the usage hook set needs-human, or the session opened a PR. run.sh's own needsHuman notifies itself.
  if (after.status === 'needs-human' && before !== 'needs-human') {
    notify('needs-human', { id: after.id, status: after.status, reason: sectionLine(after.text, 'Needs human'), url: isUrl(after.pr) ? after.pr : '' });
  } else if (after.status === 'pr-open' && isUrl(after.pr) && after.pr !== ticket.pr) {
    notify('pr-opened', { id: after.id, status: after.status, url: after.pr });
  }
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
    await syncMerges();
    const all = tickets();
    const next = all.find((t) => startable(t, all, []));
    if (!next) break;
    await runTicket(next, 1, local);
  }
  clearInterval(timer);
  board();
  say('no startable ticket left');
}

// The parallel scheduler, shared by parallel and watch. fill() starts every startable ticket that fits a free slot
// and returns at once: it never waits for a running session. ended() runs after each session.
function scheduler(local, ended = () => {}) {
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
      const run = runTicket(t, slot, local)
        .catch((error) => {
          // An error in run.sh itself stops this ticket, never the other running tickets.
          say(`${t.id}: run.sh error: ${error.message}`);
          try {
            needsHuman(t, `run.sh failed while it ran the ticket: ${error.message}`);
          } catch {}
        })
        .finally(() => {
          slots.delete(slot);
          active.delete(t.id);
          runs.delete(run);
          ended();
        });
      runs.add(run);
    }
  };
  return { fill, runs };
}

async function parallel(local) {
  const { fill, runs } = scheduler(local);
  await syncMerges();
  fill();
  // The merge check awaits the git host, so a slow host must not start a second round on top of the first.
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      checkOverlap();
      await syncMerges();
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
  writeAtomic(file, lines.join('\n'));
}

async function status() {
  await syncMerges();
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

// ---------- Unattended mode: locks, the checkout sync, the retro and the watch loop ----------

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// A lock file holds "[owner] <pid>". A lock without a pid, such as the one /factory:retro writes, is never taken over.
function readLock(file) {
  let words;
  try {
    words = readFileSync(file, 'utf8').trim().split(/\s+/);
  } catch {
    return null;
  }
  const pid = Number(words.at(-1));
  return { owner: words[0], pid: Number.isInteger(pid) && pid > 0 ? pid : 0 };
}

function takeLock(file, text, what) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, text, { flag: 'wx' });
      return { ok: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const held = readLock(file);
    if (held && (!held.pid || alive(held.pid))) return { ok: false, held };
    say(`took over the stale ${what} lock of pid ${held?.pid ?? 'unknown'}: that run.sh no longer runs`);
    rmSync(file, { force: true });
  }
  return { ok: false, held: readLock(file) };
}

function releaseLock(file) {
  if (readLock(file)?.pid === process.pid) rmSync(file, { force: true });
}

// The usage hook's lock (hooks/usage.mjs), so no hook writes usage.csv while the sync replaces it.
function withUsageLock(work) {
  const lock = join(F, '.usage.lock');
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
  const branch = baseBranch();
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
  const r = exists ? git(['worktree', 'add', dir, branch]) : git(['worktree', 'add', '-b', branch, dir, baseRef()]);
  if (!r.ok) return { error: `worktree set-up failed: ${tail(r, 3)}` };
  // The retro runs tests next to running tickets, so it takes the slot after the last ticket slot.
  const slot = SLOTS + 1;
  const port = Number(config.slots?.base_port ?? 3101) + slot - 1;
  const lines = (config.slot_env ?? []).map((line) => fillSlot(line, slot, port));
  if (config.env_file && lines.length) writeFileSync(join(dir, config.env_file), lines.join('\n') + '\n');
  if (config.commands?.install) {
    const install = shell(config.commands.install, dir);
    if (!install.ok) return { dir, error: `install failed in ${dir}: ${tail(install, 3)}` };
  }
  if (config.slot_setup_command) {
    const setup = shell(fillSlot(config.slot_setup_command, slot, port), dir);
    if (!setup.ok) return { dir, error: `slot set-up failed for the retro slot ${slot}: ${tail(setup, 3)}` };
  }
  mkdirSync(join(dir, 'factory'), { recursive: true });
  if (existsSync(join(F, 'usage.csv'))) copyFileSync(join(F, 'usage.csv'), join(dir, 'factory/usage.csv'));
  board({ file: join(dir, 'factory/BOARD.md'), done: id });
  return { dir, slot, port };
}

// run.sh retro <id>: the mechanical half of /factory:retro. run.sh holds the lock, creates and removes R, installs,
// and sets the ticket done once the retro PR exists. The session (FACTORY_RETRO=1) learns, archives in R, commits,
// pushes and opens the PR. Returns true when the ticket is done.
async function runRetro(id) {
  const ticket = tickets().find((t) => t.id === id);
  const branch = `factory/retro-${id}`;
  if (!ticket) return say(`retro ${id}: factory/tickets/${id}.md does not exist`), false;
  if (ticket.archived) return say(`retro ${id}: the archive holds the ticket, so its retro is done`), true;
  if (ticket.status !== 'merged') return say(`retro ${id}: status is ${ticket.status}. A retro starts after the merge, at status merged`), false;
  if (!isUrl(ticket.pr)) return say(`retro ${id} needs a person: a local-mode ticket has no PR. Run /factory:retro ${id} in claude`), false;
  let repo;
  let host;
  let existing;
  try {
    repo = hostRepo();
    host = adapter(repo);
    existing = await findPr(host, repo, branch);
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    return say(`retro ${id} did not start: ${error.message}`), false;
  }
  if (existing?.state === 'CLOSED') {
    say(`retro ${id} needs a person: the retro PR ${existing.url} was closed without a merge. Set status done, or delete ${branch} and run factory/run.sh retro ${id} again`);
    return false;
  }
  if (existing) {
    update(ticket, { status: 'done' });
    say(`${id} already has the retro PR ${existing.url}: status done`);
    return true;
  }
  const lock = takeLock(RETRO_LOCK, `${id} ${process.pid}\n`, 'retro');
  if (!lock.ok) return say(`retro ${id} waits: factory/.retro.lock is held by ${lock.held?.owner ?? 'another retro'}`), false;
  let prepared = {};
  try {
    prepared = prepareRetro(id);
    if (prepared.error) {
      say(`retro ${id} stopped: ${prepared.error}`);
      notify('retro-failed', { id, status: ticket.status, reason: prepared.error.split('\n')[0] });
      return false;
    }
    say(`retro ${id} starts: ${prepared.dir}`);
    const session = { id: `retro-${id}` };
    retroRun = launch(session, prepared.dir, false, id);
    const code = await retroRun.done;
    const result = saveResult(session, retroRun);
    retroRun = null;
    say(`retro ${id} session ended: exit ${code}, cost ${result?.total_cost_usd ?? '?'} USD`);
    let pr = null;
    try {
      pr = await findPr(host, repo, branch);
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      say(`retro ${id}: the retro PR check failed: ${error.message}`);
    }
    if (pr && pr.state !== 'CLOSED') {
      update(ticket, { status: 'done' });
      say(`${id} retro PR ${pr.url}: status done`);
      notify('retro-pr-opened', { id, status: 'done', url: pr.url });
      return true;
    }
    const why = `the retro session ended without a PR (exit ${code}). ${id} stays merged. Read factory/logs/retro-${id}.log`;
    say(`retro ${id}: ${why}`);
    notify('retro-failed', { id, status: 'merged', reason: why });
    return false;
  } finally {
    retroRun = null;
    if (prepared.slot && config.slot_teardown_command) shell(fillSlot(config.slot_teardown_command, prepared.slot, prepared.port), prepared.dir);
    if (prepared.dir && existsSync(prepared.dir)) {
      const r = git(['worktree', 'remove', '--force', prepared.dir]);
      say(r.ok ? `retro ${id}: removed ${prepared.dir}` : `retro ${id}: could not remove ${prepared.dir}: ${r.err}`);
    }
    releaseLock(RETRO_LOCK);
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
// a retro that ends without a PR is not repeated until a person looks at it.
async function nextRetro(tried) {
  const waiting = tickets().filter((t) => !t.archived && t.status === 'merged' && isUrl(t.pr) && !tried.has(t.id));
  if (!waiting.length) return note('retro', ''), null;
  const held = existsSync(RETRO_LOCK) ? readLock(RETRO_LOCK) : null;
  if (held && (!held.pid || alive(held.pid))) return note('retro', `auto retro waits: factory/.retro.lock is held by ${held.owner}`), null;
  try {
    const repo = hostRepo();
    const open = await openMemoryPr(adapter(repo), repo);
    if (open) return note('retro', `auto retro for ${waiting[0].id} waits: ${open.branch} has the open PR ${open.url}`), null;
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    return note('retro', `auto retro skipped: ${error.message}`), null;
  }
  note('retro', '');
  return waiting[0].id;
}

// Ends every running session: tickets go to needs-human, a retro keeps its branch. Then run.sh exits.
function interrupt(reason, code) {
  for (const [id, run] of active) {
    if (!run.child) continue;
    run.paused = true;
    run.child.kill('SIGTERM');
    needsHuman(tickets().find((t) => t.id === id), reason);
  }
  if (retroRun?.child) retroRun.child.kill('SIGTERM');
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

// The unattended loop. Each tick: merge check, checkout sync, one retro, free slots filled, board. Then it sleeps.
async function watch({ local, once, interval }) {
  if (process.env.FACTORY_TICKET) {
    console.error('factory/run.sh watch is for a person. It does not run inside a factory session.');
    process.exit(2);
  }
  eventLog = join(LOGS, 'watch.log');
  const lock = takeLock(WATCH_LOCK, `${process.pid}\n`, 'watch');
  if (!lock.ok) {
    console.error(`factory/run.sh watch: another watcher runs in this checkout, pid ${lock.held?.pid || 'unknown'} in factory/.watch.lock.`);
    process.exit(1);
  }
  process.on('exit', () => releaseLock(WATCH_LOCK));
  detachSessions = true;
  const seconds = interval ?? (Number(config.watch_interval_seconds) > 0 ? Number(config.watch_interval_seconds) : 300);
  const autoRetro = config.auto_retro !== false && !local;
  say(`watch started: pid ${process.pid}, every ${seconds} s, ${SLOTS} slots${local ? ', local mode' : ''}${autoRetro ? ', auto retro on' : ', auto retro off'}${once ? ', one tick' : ''}`);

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
  const { fill, runs } = scheduler(local, wake);
  const tried = new Set();
  let retro = null;
  let signals = 0;
  const stop = (signal) => {
    signals += 1;
    if (signals > 1) {
      say(`${signal} again: ending the running sessions`);
      interrupt('run.sh watch was stopped while the session ran', signal === 'SIGINT' ? 130 : 143);
    }
    stopping = true;
    say(`${signal}: no new work starts. Waiting for ${runs.size + (retro ? 1 : 0)} running sessions. Send ${signal} again to end them`);
    wake();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  const tick = async () => {
    await syncMerges();
    syncCheckout();
    if (autoRetro && !retro && !stopping) {
      const id = await nextRetro(tried);
      if (id && !stopping) {
        tried.add(id);
        retro = runRetro(id)
          .catch((error) => say(`retro ${id}: run.sh error: ${error.message}`))
          .finally(() => {
            retro = null;
            wake();
          });
      }
    }
    if (!stopping) fill();
    board();
  };
  // A failed tick is logged and the loop goes on: the next tick reads the state again.
  const safeTick = async () => {
    try {
      await tick();
    } catch (error) {
      say(`tick failed: ${error.message}`);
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
      await nap(seconds * 1000);
    }
    const busy = runs.size + (retro ? 1 : 0);
    if (busy) say(`waiting for ${busy} running session${busy === 1 ? '' : 's'}`);
    while (runs.size || retro) await Promise.allSettled([...runs, retro].filter(Boolean));
  } finally {
    clearInterval(timer);
    board();
    say('watch stopped');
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

const [command, ...rest] = process.argv.slice(2).filter((arg) => arg !== '-');
const local = rest.includes('--local');
if (command !== 'watch') process.on('SIGINT', () => interrupt('run.sh was interrupted while the session ran', 130));

// A watcher starts tickets on its own. A second scheduler next to it would start the same ready ticket twice.
if (command === 'sequential' || command === 'parallel') {
  const watcher = readLock(WATCH_LOCK);
  if (watcher?.pid && alive(watcher.pid)) {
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
    await syncMerges();
    process.exitCode = (await runRetro(id)) ? 0 : 1;
    break;
  }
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
  default:
    console.error('usage: factory/run.sh sequential [--local] | parallel [--local] | watch | retro <id> | status | board | report | cleanup | memcheck | pr');
    process.exit(2);
}
FACTORY_JS
