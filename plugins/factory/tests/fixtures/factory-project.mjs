// A factory project for the runner tests of 1.4: a git repository with a bare origin, factory/run.sh, the config,
// and fake claude, tmux and host CLIs. No network: the origin URL of the host is rewritten to the bare repository,
// and the host CLIs are tests/fixtures/fake-host.mjs with one JSON state file.
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
export const plugin = join(import.meta.dirname, '..', '..');
const fakeHost = join(import.meta.dirname, 'fake-host.mjs');
// Every spawned process has a hard timeout, so no test can hang.
export const CALL_MS = 90000;

// Records its arguments, folder and FACTORY_ variables. As a headless ticket session (-p) it opens a host PR.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('FACTORY_')));
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), env }) + '\\n');
const id = process.env.FACTORY_TICKET;
if (args.includes('-p') && id) {
  const file = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
  const text = fs.readFileSync(file, 'utf8').replace(/^status:.*$/m, 'status: pr-open').replace(/^pr:.*$/m, 'pr: https://github.com/acme/pilot/pull/' + Number(id.slice(2)));
  fs.writeFileSync(file, text);
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: args[args.indexOf('--session-id') + 1], total_cost_usd: 0.1 }));
}
`;

// A tmux that keeps its sessions and windows in a JSON file and records every call.
const FAKE_TMUX = `#!/usr/bin/env node
const fs = require('fs');
const file = process.env.FAKE_TMUX_STATE;
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { sessions: {}, calls: [] };
const args = process.argv.slice(2);
state.calls.push(args);
const opt = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const session = (target) => String(target ?? '').replace(/^=/, '').replace(/:.*$/, '');
let code = 0;
if (args[0] === 'has-session') code = state.sessions[session(opt('-t'))] ? 0 : 1;
else if (args[0] === 'new-session') state.sessions[opt('-s')] = [opt('-n')];
else if (args[0] === 'new-window') (state.sessions[opt('-t') ? session(opt('-t')) : 'current'] ??= []).push(opt('-n'));
else if (args[0] === 'list-windows') console.log((state.sessions[session(opt('-t'))] ?? []).join('\\n'));
fs.writeFileSync(file, JSON.stringify(state));
process.exit(code);
`;

export function run(cmd, args, cwd, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env, timeout: CALL_MS, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const HOSTS = {
  github: { remote: 'https://github.com/acme/pilot.git', web: 'https://github.com/acme/pilot', url: '', pr: (n) => `https://github.com/acme/pilot/pull/${n}` },
  gitlab: { remote: 'https://gitlab.acme.io/group/sub/pilot.git', web: 'https://gitlab.acme.io/group/sub/pilot', url: 'https://gitlab.acme.io', pr: (n) => `https://gitlab.acme.io/group/sub/pilot/-/merge_requests/${n}` },
  azure: {
    remote: 'https://acme@dev.azure.com/acme/Pilot%20Team/_git/pilot',
    web: 'https://dev.azure.com/acme/Pilot%20Team/_git/pilot',
    url: '',
    pr: (n) => `https://dev.azure.com/acme/Pilot%20Team/_git/pilot/pullrequest/${n}`,
  },
};

// host: github, gitlab or azure. origin: false leaves the repository without a remote.
export function project({ testCommand = 'true', host = 'github', origin = true, config: extra = {}, prs = [] } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-auto-')));
  const home = join(base, 'pilot');
  const bin = join(base, 'bin');
  const h = HOSTS[host];
  run('git', ['init', '-q', '--bare', '-b', 'main', join(base, 'origin.git')], base);
  run('git', ['clone', '-q', join(base, 'origin.git'), home], base);
  run('git', ['remote', 'set-url', 'origin', h.remote], home);
  run('git', ['config', `url.${join(base, 'origin.git')}.insteadOf`, h.remote], home);
  run('git', ['config', 'user.email', 'factory@example.com'], home);
  run('git', ['config', 'user.name', 'factory test'], home);
  writeFileSync(join(home, 'README.md'), 'pilot\n');
  writeFileSync(join(home, '.gitignore'), 'factory/tickets/T-*.md\nfactory/logs/\nfactory/.sessions/\nfactory/.machine.json\n.env\n');
  for (const dir of ['factory/tickets', 'factory/memory', 'factory/archive', 'factory/logs']) mkdirSync(join(home, dir), { recursive: true });
  const config = JSON.parse(readFileSync(join(plugin, 'templates/config.json'), 'utf8'));
  Object.assign(config, { git_host: host, git_host_url: h.url, default_branch: 'main', auto_retro: false, slot_env: ['PORT={port}'] });
  config.commands = { ...config.commands, install: '', test: testCommand, test_fast: '', lint: '', build: '' };
  Object.assign(config, extra);
  writeFileSync(join(home, 'factory/config.json'), JSON.stringify(config, null, 2));
  copyFileSync(join(plugin, 'templates/session-settings.json'), join(home, 'factory/session-settings.json'));
  copyFileSync(join(plugin, 'templates/ticket.md'), join(home, 'factory/tickets/_TEMPLATE.md'));
  writeFileSync(join(home, 'factory/memory/INDEX.md'), '');
  writeFileSync(join(home, 'factory/run.sh'), readFileSync(join(plugin, 'templates/run.sh'), 'utf8').replace('{{VERSION}}', 'test'));
  for (const name of ['confine.mjs', 'services.mjs', 'doctor.mjs']) copyFileSync(join(plugin, 'templates', name), join(home, 'factory', name));
  chmodSync(join(home, 'factory/run.sh'), 0o755);
  run('git', ['add', '-A'], home);
  run('git', ['commit', '-q', '-m', 'baseline'], home);
  run('git', ['push', '-q', 'origin', 'main'], home);
  if (!origin) run('git', ['remote', 'remove', 'origin'], home);
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE);
  writeFileSync(join(bin, 'tmux'), FAKE_TMUX);
  for (const cli of ['gh', 'glab', 'az']) writeFileSync(join(bin, cli), `#!/bin/sh\nexec "${process.execPath}" "${fakeHost}" ${cli} "$@"\n`);
  for (const name of ['claude', 'tmux', 'gh', 'glab', 'az']) chmodSync(join(bin, name), 0o755);
  const state = join(base, 'host-state.json');
  writeFileSync(state, JSON.stringify({ web: h.web, prs, comments: [], calls: [] }));
  return {
    base,
    home,
    bin,
    origin: join(base, 'origin.git'),
    worktrees: join(base, 'factory-worktrees', 'pilot'),
    log: join(base, 'claude-calls.jsonl'),
    tmux: join(base, 'tmux-state.json'),
    notify: join(base, 'notify.log'),
    state,
    pr: h.pr,
  };
}

export const factoryEnv = (p, env = {}) => {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FACTORY_|TMUX$|OTEL_)/.test(key)));
  // The one FACTORY_ variable that passes: it keeps run.sh's desktop notifications off during the suite.
  const quiet = { FACTORY_DESKTOP_NOTIFY: process.env.FACTORY_DESKTOP_NOTIFY ?? 'off' };
  return { ...clean, ...quiet, PATH: `${p.bin}:${process.env.PATH}`, FAKE_LOG: p.log, FAKE_TMUX_STATE: p.tmux, FAKE_HOST_STATE: p.state, NOTIFY_LOG: p.notify, FACTORY_WATCH_SECONDS: '1', ...env };
};

export function factory(p, args, env = {}) {
  return spawnSync(join(p.home, 'factory/run.sh'), args, { cwd: p.home, encoding: 'utf8', env: factoryEnv(p, env), timeout: CALL_MS, killSignal: 'SIGKILL' });
}

export function ticket(p, id, fields = {}) {
  const values = { title: `ticket ${id}`, line: 'small', status: 'ready', depends_on: '[]', files_expected: '[]', budget_usd: '2.00', ...fields };
  let text = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').replace('id: T-000', `id: ${id}`);
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}: ${value}`;
    text = new RegExp(`^${key}:.*$`, 'm').test(text) ? text.replace(new RegExp(`^${key}:.*$`, 'm'), line) : text.replace(/\n---\n/, `\n${line}\n---\n`);
  }
  writeFileSync(join(p.home, 'factory/tickets', `${id}.md`), text);
}

export const ticketFile = (p, id) => join(p.home, 'factory/tickets', `${id}.md`);
export const ticketText = (p, id) => readFileSync(ticketFile(p, id), 'utf8');
export const field = (p, id, key) => ticketText(p, id).match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1];

export function setSection(p, id, name, body) {
  const text = ticketText(p, id);
  writeFileSync(ticketFile(p, id), text.replace(new RegExp(`(\\n## ${name}\\n)[^]*?(?=\\n## |$)`), (match, heading) => `${heading}${body}\n`));
}

// A gate round with the four verdicts, for example gate(p, 'T-001', 1, 'PASS', 'PASS', 'PASS', 'ACCEPT').
export function gate(p, id, round, reviewer, security, qa, po) {
  setSection(p, id, 'Gate results', `### Round ${round}\n- reviewer: ${reviewer}\n- security: ${security}\n- qa: ${qa}\n- po: ${po}\nFindings: none`);
}

// The gate evidence the hooks record in factory/.sessions/gate-<id>.jsonl: one verdict line per agent for commit head,
// in the order reviewer, security, qa, po. An agent with verdict '-' gets no line. extra goes into every line.
export function recordGate(home, id, head, verdicts = ['PASS', 'PASS', 'PASS', 'ACCEPT'], extra = {}) {
  mkdirSync(join(home, 'factory/.sessions'), { recursive: true });
  const lines = ['reviewer', 'security', 'qa', 'po']
    .map((agent, i) => ({ time: '2026-12-09T10:00:00Z', kind: 'verdict', agent, verdict: verdicts[i], head, dirty: false, agent_id: `${agent}-1`, session_id: 'session-1', ...extra }))
    .filter((record) => record.verdict !== '-');
  appendFileSync(join(home, 'factory/.sessions', `gate-${id}.jsonl`), lines.map((record) => `${JSON.stringify(record)}\n`).join(''));
}

// The branch factory/<id> with one commit per file, from the base. With worktree, checked out in the ticket's worktree
// the way run.sh creates it. Returns the branch head.
export function branch(p, id, files, { worktree = true, from = 'main' } = {}) {
  const dir = worktree ? join(p.worktrees, id) : join(p.base, `scratch-${id}`);
  mkdirSync(p.worktrees, { recursive: true });
  run('git', ['worktree', 'add', '-q', '-b', `factory/${id}`, dir, from], p.home);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
    run('git', ['add', path], dir);
    run('git', ['commit', '-q', '-m', `feat: ${id} ${path}`], dir);
  }
  const head = run('git', ['rev-parse', 'HEAD'], dir);
  if (!worktree) run('git', ['worktree', 'remove', '--force', dir], p.home);
  return head;
}

// A ticket with an open local PR on factory/<id>, its gate round passed unless told otherwise: in the ticket text, and
// in the records of the hooks for the branch head unless evidence is false.
export function localPr(p, id, files, { verdicts = ['PASS', 'PASS', 'PASS', 'ACCEPT'], fields = {}, worktree = true, evidence = true } = {}) {
  ticket(p, id, { status: 'pr-open', pr: `"local: factory/logs/${id}-pr.md"`, local_mode: 'true', cost_usd: '0.50', ...(worktree ? { worktree: join(p.worktrees, id) } : {}), ...fields });
  writeFileSync(join(p.home, 'factory/logs', `${id}-pr.md`), `## ${id}\nWhat changed and why.\n`);
  gate(p, id, 1, ...verdicts);
  const head = branch(p, id, files, { worktree });
  if (evidence) recordGate(p.home, id, head, verdicts);
  return head;
}

// A ticket with an open PR on the host: the branch exists locally and on origin, as a session pushed it, and the fake
// host knows the PR with its checks and that head. The gate as for localPr. Returns the head.
export function hostPr(p, id, files, { checks = [{ name: 'unit', outcome: 'pass', url: 'https://ci.example/unit' }], verdicts = ['PASS', 'PASS', 'PASS', 'ACCEPT'], fields = {}, evidence = true } = {}) {
  const n = Number(id.slice(2));
  ticket(p, id, { status: 'pr-open', pr: p.pr(n), cost_usd: '0.50', ...fields });
  gate(p, id, 1, ...verdicts);
  const head = branch(p, id, files);
  if (evidence) recordGate(p.home, id, head, verdicts);
  if (existsSync(p.origin)) run('git', ['push', '-q', 'origin', `factory/${id}`], p.home);
  const state = JSON.parse(readFileSync(p.state, 'utf8'));
  state.prs.push({ number: n, branch: `factory/${id}`, base: 'main', state: 'OPEN', title: `${id}: ticket`, mergeable: true, checks, head });
  writeFileSync(p.state, JSON.stringify(state));
  return head;
}

// A commit on the base, pushed to origin: the base moves under the open PRs.
export function moveBase(p, path, content) {
  writeFileSync(join(p.home, path), content);
  run('git', ['add', path], p.home);
  run('git', ['commit', '-q', '-m', `chore: ${path}`], p.home);
  if (existsSync(p.origin)) spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: p.home, timeout: CALL_MS });
  return run('git', ['rev-parse', 'HEAD'], p.home);
}

export const originLog = (p, format, ref = 'main') => run('git', ['--git-dir', p.origin, 'log', '-1', `--format=${format}`, ref], p.base);

export function eventsOf(p) {
  const file = join(p.home, 'factory/logs/events.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}

export const notified = (p) => (existsSync(p.notify) ? readFileSync(p.notify, 'utf8').trim().split('\n').filter(Boolean) : []);
export const NOTIFY = 'printf "%s|%s|%s\\n" "$FACTORY_EVENT" "$FACTORY_TICKET_ID" "$FACTORY_REASON" >> "$NOTIFY_LOG"';
export const claudeCalls = (p) => (existsSync(p.log) ? readFileSync(p.log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
export const tmuxCalls = (p) => (existsSync(p.tmux) ? JSON.parse(readFileSync(p.tmux, 'utf8')).calls : []);
export const hostCalls = (p) => JSON.parse(readFileSync(p.state, 'utf8')).calls;
export const worktreeList = (p) => run('git', ['worktree', 'list', '--porcelain'], p.home);
