import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const plugin = join(import.meta.dirname, '..');

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const id = process.env.FACTORY_TICKET;
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + '\\n');
// A retro session records what run.sh gave it, and opens the retro PR when FAKE_RETRO_PR names one.
if (process.env.FACTORY_RETRO === '1') {
  const git = (...a) => require('child_process').execFileSync('git', a, { encoding: 'utf8' }).trim();
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('FACTORY_')));
  log({ id, retro: true, start: Date.now(), args, cwd: process.cwd(), env, branch: git('branch', '--show-current'), usage: read('factory/usage.csv'), board: read('factory/BOARD.md'), envFile: read('.env'), lock: read(process.env.FACTORY_HOME + '/factory/.retro.lock') });
  if (process.env.FAKE_RETRO_PR) fs.appendFileSync(process.env.FAKE_PRS, JSON.stringify({ branch: 'factory/' + id, url: process.env.FAKE_RETRO_PR, number: 101, state: 'OPEN' }) + '\\n');
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: args[args.indexOf('--session-id') + 1], total_cost_usd: 0.1 }));
  process.exit(0);
}
log({ id, start: Date.now(), args, cwd: process.cwd(), base: process.env.FACTORY_BASE_REF, local: process.env.FACTORY_LOCAL, session: process.env.FACTORY_SESSION_ID });
const file0 = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
const files = process.env['FAKE_FILES_' + id.replace('-', '_')];
if (files) fs.writeFileSync(file0, fs.readFileSync(file0, 'utf8').replace(/^files_changed:.*$/m, 'files_changed: ' + files));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_SLEEP || 0) * 1000);
const file = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
const outcome = process.env['FAKE_OUTCOME_' + id.replace('-', '_')] || 'pr-open';
const loops = process.env['FAKE_LOOPS_' + id.replace('-', '_')];
const reason = process.env['FAKE_REASON_' + id.replace('-', '_')];
let text = fs.readFileSync(file, 'utf8').replace(/^status:.*$/m, 'status: ' + outcome);
if (loops) text = text.replace(/^loop_count:.*$/m, 'loop_count: ' + loops);
if (reason) text = text.replace(/\\n## Needs human\\n[^]*$/, () => '\\n## Needs human\\n' + reason + '\\n');
if (outcome === 'pr-open') text = text.replace(/^pr:.*$/m, 'pr: https://github.com/acme/pilot/pull/' + Number(id.slice(2)));
fs.writeFileSync(file, text);
log({ id, end: Date.now() });
console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: args[args.indexOf('--session-id') + 1], total_cost_usd: 0.25 }));
`;

// run.sh pr view <PR URL> calls gh pr view <number> --repo=github.com/acme/pilot --json=url,state,number.
// A lookup by branch calls gh pr list --head=<branch>. FAKE_PRS holds one JSON line per PR: { branch, url, number, state }.
// A PR URL that is not in FAKE_PRS is OPEN, or MERGED when FAKE_MERGED lists it.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] !== 'pr' || !args.includes('--repo=github.com/acme/pilot')) process.exit(1);
const prs = fs.existsSync(process.env.FAKE_PRS || '') ? fs.readFileSync(process.env.FAKE_PRS, 'utf8').split('\\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
const shape = ({ url, state, number }) => ({ url, state, number });
if (args[1] === 'list') {
  const head = (args.find((a) => a.startsWith('--head=')) || '').slice(7);
  console.log(JSON.stringify(prs.filter((p) => p.branch === head).map(shape)));
  process.exit(0);
}
if (args[1] !== 'view') process.exit(1);
const number = Number(args[2]);
const known = prs.find((p) => p.number === number);
if (known) {
  console.log(JSON.stringify(shape(known)));
  process.exit(0);
}
const url = 'https://github.com/acme/pilot/pull/' + number;
const merged = fs.existsSync(process.env.FAKE_MERGED) ? fs.readFileSync(process.env.FAKE_MERGED, 'utf8').split('\\n') : [];
console.log(JSON.stringify({ url, number, state: merged.includes(url) ? 'MERGED' : 'OPEN' }));
`;

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function project({ testCommand = 'true', extraConfig = {} } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-run-')));
  const home = join(base, 'pilot');
  const bin = join(base, 'bin');
  run('git', ['init', '-q', '--bare', '-b', 'main', join(base, 'origin.git')], base);
  run('git', ['clone', '-q', join(base, 'origin.git'), home], base);
  // The adapter reads the host from the configured origin URL. insteadOf sends git's own traffic to the local bare repository.
  run('git', ['remote', 'set-url', 'origin', 'https://github.com/acme/pilot.git'], home);
  run('git', ['config', `url.${join(base, 'origin.git')}.insteadOf`, 'https://github.com/acme/pilot.git'], home);
  run('git', ['config', 'user.email', 'factory@example.com'], home);
  run('git', ['config', 'user.name', 'factory test'], home);
  writeFileSync(join(home, 'README.md'), 'pilot\n');
  writeFileSync(join(home, '.gitignore'), 'factory/tickets/T-*.md\nfactory/logs/\n.env\n');
  mkdirSync(join(home, 'factory/tickets'), { recursive: true });
  mkdirSync(join(home, 'factory/memory'), { recursive: true });
  mkdirSync(join(home, 'factory/archive'), { recursive: true });
  const config = JSON.parse(readFileSync(join(plugin, 'templates/config.json'), 'utf8'));
  Object.assign(config, { git_host: 'github', git_host_url: '', default_branch: 'main', slot_env: ['PORT={port}', 'DB_PATH=./data/slot-{slot}.db'] });
  config.commands = { install: '', test: testCommand, lint: '', build: '' };
  Object.assign(config, extraConfig);
  writeFileSync(join(home, 'factory/config.json'), JSON.stringify(config, null, 2));
  copyFileSync(join(plugin, 'templates/session-settings.json'), join(home, 'factory/session-settings.json'));
  copyFileSync(join(plugin, 'templates/ticket.md'), join(home, 'factory/tickets/_TEMPLATE.md'));
  writeFileSync(join(home, 'factory/memory/INDEX.md'), '');
  writeFileSync(join(home, 'factory/run.sh'), readFileSync(join(plugin, 'templates/run.sh'), 'utf8').replace('{{VERSION}}', 'test'));
  chmodSync(join(home, 'factory/run.sh'), 0o755);
  run('git', ['add', '-A'], home);
  run('git', ['commit', '-q', '-m', 'baseline'], home);
  run('git', ['push', '-q', 'origin', 'main'], home);
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE);
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  chmodSync(join(bin, 'claude'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);
  return { base, home, bin, log: join(base, 'calls.jsonl'), merged: join(base, 'merged.txt'), prs: join(base, 'prs.jsonl') };
}

function ticket(p, id, fields = {}) {
  const values = { title: `ticket ${id}`, line: 'small', status: 'ready', depends_on: '[]', files_expected: '[]', budget_usd: '1.00', ...fields };
  let text = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').replace('id: T-000', `id: ${id}`);
  for (const [key, value] of Object.entries(values)) text = text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
  writeFileSync(join(p.home, 'factory/tickets', `${id}.md`), text);
}

const factoryEnv = (p, env) => ({ ...process.env, PATH: `${p.bin}:${process.env.PATH}`, FAKE_LOG: p.log, FAKE_MERGED: p.merged, FAKE_PRS: p.prs, FACTORY_WATCH_SECONDS: '1', ...env });

function factory(p, args, env = {}) {
  return spawnSync(join(p.home, 'factory/run.sh'), args, { cwd: p.home, encoding: 'utf8', env: factoryEnv(p, env) });
}

// Starts run.sh without waiting. exited resolves with the status and the output once it ends.
function startFactory(p, args, env = {}) {
  const child = spawn(join(p.home, 'factory/run.sh'), args, { cwd: p.home, env: factoryEnv(p, env) });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((done) => child.on('close', (status, signal) => done({ status, signal, stdout, stderr })));
  return { child, exited };
}

async function until(check, what, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

const field = (p, id, key) => readFileSync(join(p.home, 'factory/tickets', `${id}.md`), 'utf8').match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1];
const calls = (p) => (existsSync(p.log) ? readFileSync(p.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

test('sequential runs a ready ticket in its own worktree with the factory flags, and holds back its dependent', () => {
  const p = project();
  ticket(p, 'T-001');
  ticket(p, 'T-002', { depends_on: '[T-001]' });
  const r = factory(p, ['sequential']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.equal(field(p, 'T-002', 'status'), 'ready', 'the dependent waits for the merge of T-001');
  const [first] = calls(p).filter((c) => c.start);
  assert.equal(first.cwd, join(p.base, 'factory-worktrees', 'pilot', 'T-001'), 'worktrees are grouped per project');
  assert.equal(first.base, 'origin/main');
  for (const flag of ['--setting-sources', 'project,local', '--permission-mode', 'dontAsk', '--strict-mcp-config', '--max-budget-usd', '1.00']) assert.ok(first.args.includes(flag), flag);
  assert.equal(first.args[first.args.indexOf('-p') + 1], '/factory:ticket T-001');
  assert.equal(run('git', ['branch', '--show-current'], first.cwd), 'factory/T-001');
  assert.equal(readFileSync(join(first.cwd, '.env'), 'utf8'), 'PORT=3101\nDB_PATH=./data/slot-1.db\n');
  assert.equal(field(p, 'T-001', 'worktree'), first.cwd);
  const settings = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.settings.json'), 'utf8'));
  assert.ok(settings.permissions.allow.includes(`Edit(/${p.home}/factory/tickets/T-001.md)`));
  assert.ok(settings.permissions.deny.includes(`Edit(/${first.cwd}/.claude/**)`));
  assert.ok(settings.permissions.deny.includes(`Edit(/${p.home}/factory/memory/**)`));
  assert.ok(!settings.permissions.deny.includes('Bash(git push *)'), 'push is allowed outside local mode');
  assert.deepEqual(settings.attribution, { commit: '', pr: '' }, 'sessions add no Co-Authored-By trailer and no PR attribution line');
  const result = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.results.jsonl'), 'utf8'));
  assert.equal(result.session_id, first.session);
  const board = readFileSync(join(p.home, 'factory/BOARD.md'), 'utf8');
  assert.match(board, /## Awaiting Merge \(1\)\n\n[^]*\[\[T-001\]\]/);
  assert.match(board, /## To Do \(1\)\n\n[^]*\[\[T-002\]\]/);
});

test('ticket sessions get the Bash sandbox with this ticket\'s paths filled in', () => {
  const p = project();
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const [first] = calls(p).filter((c) => c.start);
  const file = join(p.home, 'factory/logs/T-001.settings.json');
  const text = readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /\{\{/, 'every placeholder is filled');
  const { sandbox, permissions, env } = JSON.parse(text);
  assert.equal(sandbox.enabled, true);
  assert.equal(env.npm_config_cache, join(realpathSync(tmpdir()), 'factory-cache/npm'), 'package caches move out of the home folder');
  assert.equal(sandbox.failIfUnavailable, true, 'no silent fallback to unsandboxed commands');
  assert.equal(sandbox.allowUnsandboxedCommands, false, 'dangerouslyDisableSandbox is ignored');
  assert.equal(sandbox.autoAllowBashIfSandboxed, false, 'the permission rules still decide which commands run');
  assert.deepEqual(sandbox.filesystem.allowWrite, [first.cwd, join(p.home, 'factory/tickets/T-001.md'), join(p.home, 'factory/logs'), ...new Set([realpathSync(tmpdir()), realpathSync('/tmp')])]);
  assert.deepEqual(sandbox.filesystem.denyWrite, [file], 'the session cannot rewrite its own settings');
  for (const host of ['registry.npmjs.org', 'pypi.org', 'proxy.golang.org']) assert.ok(sandbox.network.allowedDomains.includes(host), host);
  for (const host of ['github.com', 'api.github.com']) assert.ok(!sandbox.network.allowedDomains.includes(host), `${host}: pushes and PR calls run outside the sandbox`);
  assert.equal(sandbox.network.strictAllowlist, true);
  assert.equal(sandbox.network.allowLocalBinding, true, 'tests that start a server can listen on localhost');
  assert.deepEqual(sandbox.excludedCommands.slice(0, 2), [`${p.home}/factory/run.sh board`, `${p.home}/factory/integrations/board_sync.sh T-001`]);
  assert.ok(sandbox.excludedCommands.includes(`${p.home}/factory/run.sh pr *`), 'the git host adapter runs outside the sandbox');
  assert.ok(sandbox.excludedCommands.includes('git push -u origin factory/*'));
  assert.ok(!sandbox.excludedCommands.some((c) => c.startsWith('gh ')), 'sessions never run gh');
  assert.ok(permissions.allow.includes(`Bash(${p.home}/factory/run.sh pr *)`));
  assert.ok(permissions.deny.includes('Bash(git credential *)'), 'a session never reads git credentials');
  const addDirs = first.args.flatMap((arg, i) => (arg === '--add-dir' ? [first.args[i + 1]] : []));
  assert.deepEqual(addDirs, [join(p.home, 'factory/logs')], 'the tickets folder is not a working directory, so commands cannot write other tickets');
  assert.ok(permissions.allow.includes(`Read(/${join(p.home, 'factory/tickets')}/**)`), 'the other tickets stay readable');
});

test('"sandbox": false in config.json leaves the sandbox out of the session settings', () => {
  const p = project({ extraConfig: { sandbox: false } });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const settings = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.settings.json'), 'utf8'));
  assert.equal(settings.sandbox, undefined);
  assert.equal(settings.env, undefined);
  const [first] = calls(p).filter((c) => c.start);
  const addDirs = first.args.flatMap((arg, i) => (arg === '--add-dir' ? [first.args[i + 1]] : []));
  assert.deepEqual(addDirs, [join(p.home, 'factory/tickets'), join(p.home, 'factory/logs')]);
});

test('local mode denies push and PR creation in the session settings', () => {
  const p = project();
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential', '--local']).status, 0);
  const settings = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.settings.json'), 'utf8'));
  assert.ok(settings.permissions.deny.includes('Bash(git push *)'));
  assert.ok(settings.permissions.deny.includes(`Bash(${p.home}/factory/run.sh pr create *)`));
  assert.equal(field(p, 'T-001', 'local_mode'), 'true');
  assert.equal(calls(p)[0].local, '1');
});

test('a merge marks the ticket merged, makes open PRs stale, and releases the dependent', () => {
  const p = project();
  ticket(p, 'T-001', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/1' });
  ticket(p, 'T-002', { depends_on: '[T-001]' });
  ticket(p, 'T-003', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/3' });
  writeFileSync(p.merged, 'https://github.com/acme/pilot/pull/1\n');
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.deepEqual(calls(p).filter((c) => c.start).map((c) => c.id).sort(), ['T-002', 'T-003'], 'the dependent and the stale ticket both run');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-003.md'), 'utf8'), /stale after T-001 merged/);
  assert.equal(field(p, 'T-003', 'budget_usd'), '2.50', 'the stale ticket gets the 1.50 USD rework allowance on top of its 1.00');
  assert.equal(field(p, 'T-002', 'budget_usd'), '1.00', 'a ticket that was not stale keeps its budget');
});

function staleTicket({ conflict }) {
  const p = project();
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const tree = join(p.base, 'factory-worktrees/pilot/T-001');
  writeFileSync(join(tree, conflict ? 'README.md' : 'ticket.txt'), 'ticket change\n');
  run('git', ['add', '-A'], tree);
  run('git', ['commit', '-q', '-m', 'fix: ticket change'], tree);
  mkdirSync(join(p.home, '.claude/rules'), { recursive: true });
  writeFileSync(join(p.home, '.claude/rules/standard.md'), 'rule\n');
  writeFileSync(join(p.home, 'README.md'), 'main change\n');
  run('git', ['add', '.claude', 'README.md'], p.home);
  run('git', ['commit', '-q', '-m', 'chore: change main'], p.home);
  run('git', ['push', '-q', 'origin', 'main'], p.home);
  const file = join(p.home, 'factory/tickets/T-001.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^status:.*$/m, 'status: stale'));
  assert.equal(factory(p, ['sequential']).status, 0);
  return { p, tree, ticketText: readFileSync(file, 'utf8') };
}

test('run.sh rebases a stale ticket onto the new base before its session, .claude files included', () => {
  const { p, tree, ticketText } = staleTicket({ conflict: false });
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD'], { cwd: tree }).status, 0, 'the branch sits on the new base');
  assert.equal(readFileSync(join(tree, '.claude/rules/standard.md'), 'utf8'), 'rule\n');
  assert.equal(run('git', ['log', '-1', '--format=%s'], tree), 'fix: ticket change', 'the ticket commit is replayed on top');
  assert.match(ticketText, /rebased onto origin\/main\./);
  assert.equal(calls(p).filter((c) => c.start).length, 2, 'the session still runs to rerun the gate and push');
});

test('run.sh leaves a conflicted rebase for the session and names the files', () => {
  const { p, tree, ticketText } = staleTicket({ conflict: true });
  assert.match(ticketText, /the rebase onto origin\/main stopped on conflicts in README\.md\./);
  assert.ok(existsSync(run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'rebase-merge'], tree)), 'the rebase is still in progress');
  assert.equal(calls(p).filter((c) => c.start).length, 2);
});

test('run.sh stops a ticket whose session ends after the third failed gate round', () => {
  const p = project();
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential'], { FAKE_OUTCOME_T_001: 'qc-gate', FAKE_LOOPS_T_001: '3' }).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /the QC gate failed 3 rounds \(loop_count 3\)/);
});

test('run.sh refuses to restart a ticket at loop_count 3', () => {
  const p = project();
  ticket(p, 'T-001', { loop_count: '3' });
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.equal(calls(p).filter((c) => c.start).length, 0, 'no session starts');
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /set loop_count to 0 and status to ready/);
});

test('parallel runs three tickets at once and starts the fourth when a slot frees', () => {
  const p = project();
  for (const id of ['T-001', 'T-002', 'T-003', 'T-004']) ticket(p, id);
  const r = factory(p, ['parallel'], { FAKE_SLEEP: '2' });
  assert.equal(r.status, 0, r.stderr);
  const events = calls(p);
  const starts = Object.fromEntries(events.filter((e) => e.start).map((e) => [e.id, e.start]));
  const ends = Object.fromEntries(events.filter((e) => e.end).map((e) => [e.id, e.end]));
  const firstThree = ['T-001', 'T-002', 'T-003'];
  assert.ok(Math.max(...firstThree.map((id) => starts[id])) < Math.min(...firstThree.map((id) => ends[id])), 'three sessions overlap in time');
  assert.ok(starts['T-004'] >= Math.min(...firstThree.map((id) => ends[id])), 'the fourth waits for a free slot');
  const ports = new Set(firstThree.map((id) => field(p, id, 'port')));
  assert.deepEqual([...ports].sort(), ['3101', '3102', '3103']);
  for (const id of [...firstThree, 'T-004']) assert.equal(field(p, id, 'status'), 'pr-open');
});

test('parallel keeps tickets that share an expected file apart', () => {
  const p = project();
  ticket(p, 'T-001', { files_expected: '[src/routes.js]' });
  ticket(p, 'T-002', { files_expected: '[src/routes.js, src/app.js]' });
  assert.equal(factory(p, ['parallel'], { FAKE_SLEEP: '1' }).status, 0);
  const events = calls(p);
  const start2 = events.find((e) => e.id === 'T-002' && e.start).start;
  const end1 = events.find((e) => e.id === 'T-001' && e.end).end;
  assert.ok(start2 >= end1, 'T-002 starts only after T-001 finished');
});

test('parallel pauses the later of two running tickets that change the same file', () => {
  const p = project();
  ticket(p, 'T-001');
  ticket(p, 'T-002');
  const r = factory(p, ['parallel'], { FAKE_SLEEP: '4', FAKE_FILES_T_001: '[src/shared.js]', FAKE_FILES_T_002: '[src/shared.js, src/other.js]' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.equal(field(p, 'T-002', 'status'), 'ready', 'the paused ticket goes back to ready');
  assert.equal(field(p, 'T-002', 'depends_on'), '[T-001]', 'and waits for the earlier ticket to merge');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-002.md'), 'utf8'), /paused, overlaps T-001 on src\/shared\.js/);
  assert.ok(!calls(p).some((c) => c.id === 'T-002' && c.end), 'the paused session was stopped before it finished');
});

test('cleanup tears down the slot and removes worktrees, branches and runtime copies of finished tickets', () => {
  const p = project({
    extraConfig: {
      slot_setup_command: 'echo "setup {slot} {port}" > slot-setup.txt',
      slot_teardown_command: `echo "teardown {slot} {port}" > "${'$'}TEARDOWN_LOG"`,
    },
  });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const worktree = join(p.base, 'factory-worktrees', 'pilot', 'T-001');
  assert.equal(readFileSync(join(worktree, 'slot-setup.txt'), 'utf8'), 'setup 1 3101\n', 'slot set-up ran with the slot and port');
  writeFileSync(p.merged, 'https://github.com/acme/pilot/pull/1\n');
  assert.equal(factory(p, ['status']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  ticket(p, 'T-002', { status: 'done' });
  copyFileSync(join(p.home, 'factory/tickets/T-002.md'), join(p.home, 'factory/archive/T-002.md'));
  const teardownLog = join(p.base, 'teardown.txt');
  const r = factory(p, ['cleanup'], { TEARDOWN_LOG: teardownLog });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(teardownLog, 'utf8'), 'teardown 1 3101\n');
  assert.equal(existsSync(worktree), false, 'the worktree is removed');
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/factory/T-001'], { cwd: p.home }).status, 1, 'the branch is deleted');
  assert.equal(existsSync(join(p.home, 'factory/tickets/T-002.md')), false, 'the runtime copy of an archived ticket is removed');
  assert.equal(existsSync(join(p.home, 'factory/archive/T-002.md')), true);
});

test('a red baseline stops the ticket before any session starts', () => {
  const p = project({ testCommand: 'echo "2 failing"; exit 1' });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /## Needs human\nred baseline[^]*2 failing/);
  assert.equal(calls(p).length, 0);
});

test('a session that ends mid-line leaves the ticket with needs-human', () => {
  const p = project();
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential'], { FAKE_OUTCOME_T_001: 'qc-gate' }).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /the session ended with status qc-gate/);
});

test('a session stopped by its budget leaves the reason "budget reached"', () => {
  const p = project();
  ticket(p, 'T-001', { budget_usd: '0.26' });
  assert.equal(factory(p, ['sequential'], { FAKE_OUTCOME_T_001: 'running' }).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /## Needs human\nbudget reached: the session spent 0\.2500 USD of the 0\.26 USD left/);
});

test('memcheck passes on linked notes and fails on a broken link or a missing index line', () => {
  const p = project();
  ticket(p, 'T-001', { status: 'done' });
  writeFileSync(join(p.home, 'factory/memory/currency.md'), '---\ntype: memory\n---\n# Currency\n\n- Round IDR half up. Learned in [[T-001]].\n');
  writeFileSync(join(p.home, 'factory/memory/INDEX.md'), '- [[currency]]: rounding rules\n');
  assert.equal(factory(p, ['memcheck']).status, 0);
  writeFileSync(join(p.home, 'factory/memory/testing.md'), '# Testing\n\n- See [[missing-note]].\n');
  const r = factory(p, ['memcheck']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /links \[\[missing-note\]\]/);
  assert.match(r.stderr, /testing\.md is missing from INDEX\.md/);
});

test('memcheck accepts board links to runtime tickets that a fresh checkout lacks, and nothing else', () => {
  const p = project();
  writeFileSync(join(p.home, 'factory/BOARD.md'), '# Board\n\n- [[T-099]] waiting\n');
  assert.equal(factory(p, ['memcheck']).status, 0, 'a retro worktree has no T-099.md');
  writeFileSync(join(p.home, 'factory/BOARD.md'), '# Board\n\n- [[T-099]] waiting, see [[missing-note]]\n');
  assert.match(factory(p, ['memcheck']).stderr, /BOARD\.md links \[\[missing-note\]\]/);
  writeFileSync(join(p.home, 'factory/memory/INDEX.md'), '- [[currency]]: rounding\n');
  writeFileSync(join(p.home, 'factory/memory/currency.md'), '# Currency\n\n- Learned in [[T-099]].\n');
  assert.match(factory(p, ['memcheck']).stderr, /currency\.md links \[\[T-099\]\]/, 'a memory note must link an existing ticket');
});

test('report groups usage per ticket and agent and compares with the reported session cost', () => {
  const p = project();
  ticket(p, 'T-001', { line: 'bug' });
  mkdirSync(join(p.home, 'factory/logs'), { recursive: true });
  const header = 'ticket_id,session_id,agent,model,input,output,cache_read,cache_create,started,finished,agent_id,cache_create_1h,cost_usd';
  writeFileSync(join(p.home, 'factory/usage.csv'), `${header}\nT-001,s1,coder,claude-opus-5-5,10,100,1000,0,a,b,c1,0,0.150000\nT-001,s1,main,claude-sonnet-5-5,10,10,100,0,a,b,main,0,0.050000\n`);
  writeFileSync(join(p.home, 'factory/logs/T-001.results.jsonl'), JSON.stringify({ ticket_id: 'T-001', session_id: 's1', total_cost_usd: 0.2 }) + '\n');
  const r = factory(p, ['report']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Per agent\n[^]*coder[^]*0\.1500/);
  assert.match(r.stdout, /Per line\n[^]*bug[^]*0\.2000/);
  assert.match(r.stdout, /T-001\s+s1\s+0\.2000\s+0\.2000\s+0\.0%/);
});

// ---------- Unattended mode: run.sh watch and run.sh retro ----------

const watchLog = (p) => (existsSync(join(p.home, 'factory/logs/watch.log')) ? readFileSync(join(p.home, 'factory/logs/watch.log'), 'utf8') : '');
const mergedTicket = (p, id) => ticket(p, id, { status: 'merged', pr: `https://github.com/acme/pilot/pull/${Number(id.slice(2))}` });
const USAGE_HEADER = 'ticket_id,session_id,agent,model,input,output,cache_read,cache_create,started,finished,agent_id,cache_create_1h,cost_usd';
const usageRow = (id, session, agentId, cost) => `${id},${session},coder,claude-opus-5-5,1,2,3,4,a,b,${agentId},0,${cost}`;
const notifyFile = () => join(realpathSync(tmpdir()), `factory-notify-${process.pid}-${Math.random().toString(36).slice(2)}.log`);

// A second clone stands for the git host after a person merged a PR.
function pushFromClone(p, files, message) {
  const dir = join(p.base, 'merged-on-host');
  if (!existsSync(dir)) {
    run('git', ['clone', '-q', join(p.base, 'origin.git'), dir], p.base);
    run('git', ['config', 'user.email', 'host@example.com'], dir);
    run('git', ['config', 'user.name', 'host'], dir);
  }
  run('git', ['pull', '-q', '--ff-only'], dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  run('git', ['add', '-A'], dir);
  run('git', ['commit', '-q', '-m', message], dir);
  run('git', ['push', '-q', 'origin', 'main'], dir);
}

test('a watch tick fills free slots without waiting for running sessions, and a first SIGTERM waits for them', async () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001');
  const w = startFactory(p, ['watch', '--interval', '1'], { FAKE_SLEEP: '4' });
  await until(() => calls(p).some((c) => c.id === 'T-001' && c.start), 'T-001 starts');
  assert.equal(readFileSync(join(p.home, 'factory/.watch.lock'), 'utf8').trim(), String(w.child.pid), 'the lock holds the watcher pid');
  ticket(p, 'T-002');
  await until(() => calls(p).some((c) => c.id === 'T-002' && c.start), 'T-002 starts on a later tick');
  assert.ok(!calls(p).some((c) => c.id === 'T-001' && c.end), 'T-002 started while T-001 still ran');
  w.child.kill('SIGTERM');
  const r = await w.exited;
  assert.equal(r.status, 0, r.stderr);
  for (const id of ['T-001', 'T-002']) assert.equal(field(p, id, 'status'), 'pr-open', `${id} finished after the stop signal`);
  assert.ok(!existsSync(join(p.home, 'factory/.watch.lock')), 'the lock is released');
  const log = watchLog(p);
  assert.match(log, /watch started: pid \d+, every 1 s, 3 slots, auto retro off/);
  assert.match(log, /SIGTERM: no new work starts\. Waiting for 2 running sessions/);
  assert.match(log, /watch stopped/);
  assert.ok(log.split('\n').filter(Boolean).every((line) => line.startsWith('[factory ')), 'one line per event');
});

test('a second stop signal ends the running sessions, marks their tickets needs-human and releases the lock', async () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001');
  const w = startFactory(p, ['watch', '--interval', '1'], { FAKE_SLEEP: '30' });
  await until(() => calls(p).some((c) => c.id === 'T-001' && c.start), 'T-001 starts');
  w.child.kill('SIGINT');
  await until(() => /SIGINT: no new work starts/.test(watchLog(p)), 'the first signal is logged');
  w.child.kill('SIGINT');
  const r = await w.exited;
  assert.equal(r.status, 130);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /run\.sh watch was stopped while the session ran/);
  assert.ok(!calls(p).some((c) => c.id === 'T-001' && c.end), 'the session was ended before it finished');
  assert.ok(!existsSync(join(p.home, 'factory/.watch.lock')));
});

test('a merge seen on one tick releases the dependent and marks the other open PR stale', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/1' });
  ticket(p, 'T-002', { depends_on: '[T-001]' });
  ticket(p, 'T-003', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/3' });
  const first = factory(p, ['watch', '--once']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(calls(p).length, 0, 'tick 1: T-002 waits for the merge of T-001');
  writeFileSync(p.merged, 'https://github.com/acme/pilot/pull/1\n');
  const second = factory(p, ['watch', '--once']);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.deepEqual(calls(p).filter((c) => c.start).map((c) => c.id).sort(), ['T-002', 'T-003'], 'tick 2 starts the dependent and reruns the stale ticket');
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-003.md'), 'utf8'), /stale after T-001 merged/);
  assert.match(watchLog(p), /T-001 is merged[^]*T-003 is stale after T-001 merged/);
});

test('the checkout sync fast-forwards the main checkout and keeps the local usage rows', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  const usage = join(p.home, 'factory/usage.csv');
  writeFileSync(usage, `${USAGE_HEADER}\n${usageRow('T-001', 's1', 'c1', '0.10')}\n`);
  writeFileSync(join(p.home, 'factory/BOARD.md'), '# Factory board\n');
  run('git', ['add', 'factory/usage.csv', 'factory/BOARD.md'], p.home);
  run('git', ['commit', '-q', '-m', 'chore: runtime files'], p.home);
  run('git', ['push', '-q', 'origin', 'main'], p.home);
  // The retro PR a person merged: the usage rows of its time and a memory note.
  const merged = `${USAGE_HEADER}\n${usageRow('T-001', 's1', 'c1', '0.10')}\n${usageRow('T-002', 's2', 'c2', '0.20')}\n`;
  pushFromClone(p, { 'factory/usage.csv': merged, 'factory/memory/currency.md': '# Currency\n' }, 'chore(retro): lessons for T-002');
  // Meanwhile this machine recorded a new session and refreshed the board.
  writeFileSync(usage, `${USAGE_HEADER}\n${usageRow('T-001', 's1', 'c1', '0.10')}\n${usageRow('T-003', 's3', 'c3', '0.30')}\n`);
  writeFileSync(join(p.home, 'factory/BOARD.md'), '# Factory board\n\nlocal\n');
  const r = factory(p, ['watch', '--once']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(run('git', ['rev-parse', 'HEAD'], p.home), run('git', ['rev-parse', 'origin/main'], p.home), 'the main checkout is on origin/main');
  assert.ok(existsSync(join(p.home, 'factory/memory/currency.md')), 'the merged memory note arrived');
  const rows = [USAGE_HEADER, usageRow('T-001', 's1', 'c1', '0.10'), usageRow('T-002', 's2', 'c2', '0.20'), usageRow('T-003', 's3', 'c3', '0.30')];
  assert.deepEqual(readFileSync(usage, 'utf8').trim().split('\n'), rows, 'one header, every row once');
  assert.match(watchLog(p), /checkout synced: main fast-forwarded to [0-9a-f]{7}, 1 local usage rows added back/);
  const changed = run('git', ['diff', '--name-only', 'HEAD'], p.home).split('\n').sort();
  assert.deepEqual(changed, ['factory/BOARD.md', 'factory/usage.csv'], 'only the runtime files differ from HEAD');
});

test('the checkout sync skips a checkout with another changed tracked file or on another branch, and changes nothing', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  const before = run('git', ['rev-parse', 'HEAD'], p.home);
  pushFromClone(p, { 'docs/new.md': 'merged\n' }, 'docs: a merged change');
  writeFileSync(join(p.home, 'README.md'), 'a local edit\n');
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(run('git', ['rev-parse', 'HEAD'], p.home), before, 'no fast-forward');
  assert.equal(readFileSync(join(p.home, 'README.md'), 'utf8'), 'a local edit\n', 'the local edit stays');
  assert.equal(run('git', ['stash', 'list'], p.home), '', 'nothing was stashed');
  assert.match(watchLog(p), /checkout sync skipped: local changes to the tracked files README\.md\. Commit or discard them/);
  run('git', ['checkout', '--', 'README.md'], p.home);
  run('git', ['switch', '-q', '-c', 'topic'], p.home);
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(run('git', ['rev-parse', 'HEAD'], p.home), before);
  assert.match(watchLog(p), /checkout sync skipped: the main checkout is on topic, not main/);
});

test('the watch lock refuses a second watcher, takes over the lock of a dead one, and watch refuses inside a session', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  const lock = join(p.home, 'factory/.watch.lock');
  writeFileSync(lock, `${process.pid}\n`);
  const refused = factory(p, ['watch', '--once']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, new RegExp(`another watcher runs in this checkout, pid ${process.pid}`));
  assert.equal(readFileSync(lock, 'utf8'), `${process.pid}\n`, 'the live lock stays');
  ticket(p, 'T-001');
  for (const mode of ['sequential', 'parallel']) {
    const beside = factory(p, [mode]);
    assert.equal(beside.status, 1, mode);
    assert.match(beside.stderr, /a watcher \(pid \d+\) runs tickets in this checkout/);
  }
  assert.equal(calls(p).length, 0, 'no second scheduler starts a ticket next to the watcher');
  rmSync(join(p.home, 'factory/tickets/T-001.md'));
  const dead =spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(lock, `${dead}\n`);
  const taken = factory(p, ['watch', '--once']);
  assert.equal(taken.status, 0, taken.stderr);
  assert.match(watchLog(p), new RegExp(`took over the stale watch lock of pid ${dead}`));
  assert.ok(!existsSync(lock), 'the lock is released at the end');
  const inSession = factory(p, ['watch', '--once'], { FACTORY_TICKET: 'T-001' });
  assert.equal(inSession.status, 2);
  assert.match(inSession.stderr, /watch is for a person/);
  assert.equal(factory(p, ['retro', 'T-001'], { FACTORY_TICKET: 'T-001' }).status, 2, 'retro too');
});

test('run.sh retro runs the session in a fresh retro worktree with its own settings, and sets done only when the retro PR exists', () => {
  const p = project();
  mergedTicket(p, 'T-001');
  const usage = `${USAGE_HEADER}\n${usageRow('T-001', 's1', 'c1', '0.10')}\n`;
  writeFileSync(join(p.home, 'factory/usage.csv'), usage);
  const tree = join(p.base, 'factory-worktrees/pilot/retro-T-001');

  const failed = factory(p, ['retro', 'T-001']);
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'merged', 'no retro PR, so the ticket stays merged');
  assert.match(failed.stdout, /the retro session ended without a PR \(exit 0\)\. T-001 stays merged/);
  assert.ok(!existsSync(tree), 'the worktree is removed after a failed retro too');
  assert.ok(!existsSync(join(p.home, 'factory/.retro.lock')), 'the lock is released');

  const done = factory(p, ['retro', 'T-001'], { FAKE_RETRO_PR: 'https://github.com/acme/pilot/pull/101' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'done');
  assert.ok(!existsSync(tree), 'the worktree is removed');
  assert.ok(!existsSync(join(p.home, 'factory/.retro.lock')));
  assert.equal(run('git', ['rev-parse', '--abbrev-ref', 'factory/retro-T-001'], p.home), 'factory/retro-T-001', 'the branch stays for the PR');

  const sessions = calls(p).filter((c) => c.retro);
  assert.equal(sessions.length, 2);
  const session = sessions.at(-1);
  assert.equal(session.cwd, tree);
  assert.equal(session.branch, 'factory/retro-T-001');
  assert.deepEqual(
    [session.env.FACTORY_TICKET, session.env.FACTORY_RETRO, session.env.FACTORY_WORKTREE, session.env.FACTORY_HOME, session.env.FACTORY_LOCAL],
    ['retro-T-001', '1', tree, p.home, '0'],
  );
  assert.equal(session.args[session.args.indexOf('-p') + 1], '/factory:retro T-001');
  assert.equal(session.args[session.args.indexOf('--max-budget-usd') + 1], '1.00', 'retro_budget_usd');
  assert.equal(session.args[session.args.indexOf('--settings') + 1], join(p.home, 'factory/logs/retro-T-001.settings.json'));
  assert.match(session.lock, /^T-001 \d+\n$/, 'run.sh holds the retro lock during the session');
  assert.equal(session.usage, usage, 'run.sh copied usage.csv into the retro worktree');
  assert.match(session.board, /## Done \(1\)[^]*\[\[T-001\]\]/, 'and a board that shows the ticket done');
  assert.equal(session.envFile, 'PORT=3104\nDB_PATH=./data/slot-4.db\n', 'the retro takes the slot after the last ticket slot');

  const settings = JSON.parse(readFileSync(join(p.home, 'factory/logs/retro-T-001.settings.json'), 'utf8'));
  const { allow, deny } = settings.permissions;
  assert.ok(allow.includes(`Read(/${p.home}/factory/tickets/T-001.md)`), 'the session reads the merged ticket');
  assert.ok(allow.includes(`Edit(/${p.home}/factory/logs/promotion-T-001*)`), 'and writes the promotion draft');
  assert.ok(allow.includes(`Bash(${tree}/factory/run.sh memcheck)`));
  assert.ok(allow.includes(`Bash(${p.home}/factory/run.sh pr *)`));
  assert.ok(!deny.includes(`Edit(/${tree}/factory/memory/**)`) && !deny.includes(`Edit(/${tree}/factory/archive/**)`), 'memory and archive writes in R');
  for (const rule of [`Edit(/${p.home}/factory/memory/**)`, `Edit(/${p.home}/factory/archive/**)`, `Edit(/${tree}/factory/run.sh)`, `Edit(/${tree}/.claude/**)`, `Bash(${p.home}/factory/run.sh retro *)`, `Bash(${p.home}/factory/run.sh watch *)`]) {
    assert.ok(deny.includes(rule), rule);
  }
  assert.equal(settings.sandbox.filesystem.allowWrite[0], tree, 'the retro worktree is the write area');
  assert.deepEqual(settings.sandbox.filesystem.denyWrite, [join(p.home, 'factory/logs/retro-T-001.settings.json')]);

  const again = factory(p, ['retro', 'T-001']);
  assert.equal(again.status, 1, 'a done ticket gets no second retro');
  assert.equal(calls(p).filter((c) => c.retro).length, 2);
});

test('the watcher starts one retro per merged ticket, waits while a retro PR is open, and auto_retro false starts none', () => {
  const off = project({ extraConfig: { auto_retro: false } });
  mergedTicket(off, 'T-001');
  assert.equal(factory(off, ['watch', '--once']).status, 0);
  assert.equal(calls(off).filter((c) => c.retro).length, 0, 'auto_retro false starts no retro');
  assert.equal(field(off, 'T-001', 'status'), 'merged');

  const notifyLog = notifyFile();
  const p = project({ extraConfig: { notify_command: 'printf "%s|%s|%s\\n" "$FACTORY_EVENT" "$FACTORY_TICKET_ID" "$FACTORY_URL" >> "$NOTIFY_LOG"' } });
  mergedTicket(p, 'T-001');
  run('git', ['push', '-q', 'origin', 'main:refs/heads/factory/retro-T-009'], p.home);
  const pr90 = (state) => `${JSON.stringify({ branch: 'factory/retro-T-009', url: 'https://github.com/acme/pilot/pull/90', number: 90, state })}\n`;
  writeFileSync(p.prs, pr90('OPEN'));
  assert.equal(factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog }).status, 0);
  assert.equal(calls(p).filter((c) => c.retro).length, 0, 'an open retro PR holds the next retro back');
  assert.match(watchLog(p), /auto retro for T-001 waits: factory\/retro-T-009 has the open PR https:\/\/github\.com\/acme\/pilot\/pull\/90/);

  writeFileSync(p.prs, pr90('MERGED'));
  const r = factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog, FAKE_RETRO_PR: 'https://github.com/acme/pilot/pull/101' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls(p).filter((c) => c.retro).length, 1, 'the merge of the open retro PR releases the next retro');
  assert.equal(field(p, 'T-001', 'status'), 'done');
  assert.match(readFileSync(notifyLog, 'utf8'), /^retro-pr-opened\|T-001\|https:\/\/github\.com\/acme\/pilot\/pull\/101$/m);
});

test('notify_command gets the event in its environment, never runs a value as a command, and its failure is not fatal', () => {
  const notifyLog = notifyFile();
  const command = 'printf "%s|%s|%s|%s|%s\\n" "$FACTORY_EVENT" "$FACTORY_TICKET_ID" "$FACTORY_STATUS" "$FACTORY_REASON" "$FACTORY_URL" >> "$NOTIFY_LOG"; exit 3';
  const p = project({ extraConfig: { auto_retro: false, notify_command: command } });
  ticket(p, 'T-001');
  ticket(p, 'T-002');
  ticket(p, 'T-003', { loop_count: '3' });
  const reason = 'tests need a database: $(touch pwned) `touch pwned` "quoted" \'single\'';
  const r = factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog, FAKE_OUTCOME_T_002: 'needs-human', FAKE_REASON_T_002: reason });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readFileSync(notifyLog, 'utf8').trim().split('\n').sort(), [
    `needs-human|T-002|needs-human|${reason}|`,
    'needs-human|T-003|needs-human|the QC gate failed 3 rounds (loop_count 3). Fix the cause, then set loop_count to 0 and status to ready to try again.|',
    'pr-opened|T-001|pr-open||https://github.com/acme/pilot/pull/1',
  ]);
  assert.ok(!existsSync(join(p.home, 'pwned')) && !existsSync(join(p.base, 'pwned')), 'the reason never ran as a command');
  assert.match(watchLog(p), /notify_command failed for pr-opened T-001: exit 3/);
});

// The plist subset launchd agents use: dict, array, key, string, integer, true and false.
function parsePlist(text) {
  const body = /<plist version="1\.0">([^]*)<\/plist>\s*$/.exec(text.replace(/<!--[^]*?-->/g, ''));
  assert.ok(body, 'a plist root element');
  const tokens = [...body[1].matchAll(/<(\/?)(dict|array|key|string|integer|true|false)(\/?)>([^<]*)/g)];
  let i = 0;
  const closes = (tag) => assert.deepEqual([tokens[i][1], tokens[i++][2]], ['/', tag]);
  const value = () => {
    const [, close, tag, empty, text] = tokens[i++];
    assert.equal(close, '', `unexpected </${tag}>`);
    if (tag === 'true' || tag === 'false') {
      assert.equal(empty, '/');
      return tag === 'true';
    }
    if (tag === 'string' || tag === 'integer') {
      closes(tag);
      return tag === 'integer' ? Number(text) : text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    }
    if (tag === 'array') {
      const out = [];
      while (tokens[i][1] !== '/') out.push(value());
      closes('array');
      return out;
    }
    assert.equal(tag, 'dict');
    const out = {};
    while (tokens[i][1] !== '/') {
      const [, , keyTag, , key] = tokens[i++];
      assert.equal(keyTag, 'key');
      closes('key');
      out[key] = value();
    }
    closes('dict');
    return out;
  };
  const root = value();
  assert.equal(i, tokens.length, 'one root dict');
  return root;
}

test('watch --print-launchd prints a valid launchd plist for this checkout and writes nothing', () => {
  const p = project();
  mkdirSync(join(p.home, 'factory/launchd'));
  copyFileSync(join(plugin, 'templates/launchd/factory-watch.plist'), join(p.home, 'factory/launchd/factory-watch.plist'));
  const userHome = join(p.base, 'user-home');
  mkdirSync(userHome);
  const r = factory(p, ['watch', '--print-launchd', '--interval', '120'], { HOME: userHome });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /\{\{/);
  const plist = parsePlist(r.stdout);
  assert.equal(plist.Label, 'com.factory.watch.pilot');
  assert.equal(plist.WorkingDirectory, p.home);
  assert.deepEqual(plist.ProgramArguments, [join(p.home, 'factory/run.sh'), 'watch', '--interval', '120']);
  assert.equal(plist.RunAtLoad, true);
  assert.equal(plist.KeepAlive, true);
  assert.equal(plist.StandardOutPath, join(p.home, 'factory/logs/watch.stdout.log'));
  assert.equal(plist.StandardErrorPath, join(p.home, 'factory/logs/watch.stderr.log'));
  const path = plist.EnvironmentVariables.PATH.split(':');
  assert.ok(path.includes(p.bin), 'the folder of claude and gh found at print time');
  const gitPath = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(path.includes(dirname(gitPath)), 'the folder of git');
  if (existsSync('/usr/bin/plutil')) {
    const file = join(p.base, 'agent.plist');
    writeFileSync(file, r.stdout);
    const lint = spawnSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' });
    assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  }
  assert.match(r.stderr, /launchctl bootstrap gui\/\$\(id -u\) ~\/Library\/LaunchAgents\/com\.factory\.watch\.pilot\.plist/);
  assert.match(r.stderr, /launchctl bootout gui\/\$\(id -u\)\/com\.factory\.watch\.pilot/);
  assert.ok(!existsSync(join(userHome, 'Library')), 'nothing is written into ~/Library');
  assert.ok(!existsSync(join(p.home, 'factory/.watch.lock')), 'printing takes no lock');
});

test('ticket sessions may not start the watcher or a retro, even when the project rules allow it', () => {
  const p = project();
  mkdirSync(join(p.home, '.claude'));
  writeFileSync(join(p.home, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Bash(factory/run.sh watch *)', 'Bash(npm test)'], deny: [] } }));
  run('git', ['add', '.claude/settings.json'], p.home);
  run('git', ['commit', '-q', '-m', 'chore: project rules'], p.home);
  run('git', ['push', '-q', 'origin', 'main'], p.home);
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const tree = join(p.base, 'factory-worktrees/pilot/T-001');
  const { allow, deny } = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.settings.json'), 'utf8')).permissions;
  assert.ok(allow.includes('Bash(npm test)'), 'the other project rules travel with the session');
  assert.ok(!allow.some((rule) => /run\.sh (watch|retro)/.test(rule)), 'the person-only rule stays out');
  for (const rule of ['Bash(factory/run.sh watch *)', 'Bash(factory/run.sh retro *)', `Bash(${p.home}/factory/run.sh watch)`, `Bash(${tree}/factory/run.sh retro *)`]) assert.ok(deny.includes(rule), rule);
});
