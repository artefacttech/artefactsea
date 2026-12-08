import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const plugin = join(import.meta.dirname, '..');

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const id = process.env.FACTORY_TICKET;
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + '\\n');
log({ id, start: Date.now(), args, cwd: process.cwd(), base: process.env.FACTORY_BASE_REF, local: process.env.FACTORY_LOCAL, session: process.env.FACTORY_SESSION_ID });
const file0 = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
const files = process.env['FAKE_FILES_' + id.replace('-', '_')];
if (files) fs.writeFileSync(file0, fs.readFileSync(file0, 'utf8').replace(/^files_changed:.*$/m, 'files_changed: ' + files));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_SLEEP || 0) * 1000);
const file = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
const outcome = process.env['FAKE_OUTCOME_' + id.replace('-', '_')] || 'pr-open';
const loops = process.env['FAKE_LOOPS_' + id.replace('-', '_')];
let text = fs.readFileSync(file, 'utf8').replace(/^status:.*$/m, 'status: ' + outcome);
if (loops) text = text.replace(/^loop_count:.*$/m, 'loop_count: ' + loops);
if (outcome === 'pr-open') text = text.replace(/^pr:.*$/m, 'pr: https://github.com/acme/pilot/pull/' + Number(id.slice(2)));
fs.writeFileSync(file, text);
log({ id, end: Date.now() });
console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: args[args.indexOf('--session-id') + 1], total_cost_usd: 0.25 }));
`;

// run.sh pr view <PR URL> calls gh pr view <number> --repo=github.com/acme/pilot --json=url,state,number.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const [pr, verb, number] = process.argv.slice(2);
if (pr !== 'pr' || verb !== 'view' || !process.argv.includes('--repo=github.com/acme/pilot')) process.exit(1);
const url = 'https://github.com/acme/pilot/pull/' + number;
const merged = fs.existsSync(process.env.FAKE_MERGED) ? fs.readFileSync(process.env.FAKE_MERGED, 'utf8').split('\\n') : [];
console.log(JSON.stringify({ url, number: Number(number), state: merged.includes(url) ? 'MERGED' : 'OPEN' }));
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
  return { base, home, bin, log: join(base, 'calls.jsonl'), merged: join(base, 'merged.txt') };
}

function ticket(p, id, fields = {}) {
  const values = { title: `ticket ${id}`, line: 'small', status: 'ready', depends_on: '[]', files_expected: '[]', budget_usd: '1.00', ...fields };
  let text = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').replace('id: T-000', `id: ${id}`);
  for (const [key, value] of Object.entries(values)) text = text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
  writeFileSync(join(p.home, 'factory/tickets', `${id}.md`), text);
}

function factory(p, args, env = {}) {
  return spawnSync(join(p.home, 'factory/run.sh'), args, {
    cwd: p.home,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${p.bin}:${process.env.PATH}`, FAKE_LOG: p.log, FAKE_MERGED: p.merged, FACTORY_WATCH_SECONDS: '1', ...env },
  });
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
