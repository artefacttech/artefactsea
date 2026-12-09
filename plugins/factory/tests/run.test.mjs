import { after, test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const plugin = join(import.meta.dirname, '..');

// No test may hang: each one has a hard timeout, every run.sh call too, and an after-hook kills what is left.
const TEST_MS = 120000;
const CALL_MS = 90000;
const test = (name, fn) => nodeTest(name, { timeout: TEST_MS }, fn);
const children = new Set();
const pids = new Set();
after(() => {
  for (const child of children) child.kill('SIGKILL');
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
});

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const id = process.env.FACTORY_TICKET;
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + '\\n');
// The telemetry variables the session got from run.sh.
const otel = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(OTEL_|CLAUDE_CODE_ENABLE_TELEMETRY$|CLAUDE_CODE_ENHANCED_TELEMETRY_BETA$)/.test(key)));
// A retro session records what run.sh gave it, and opens the retro PR when FAKE_RETRO_PR names one.
if (process.env.FACTORY_RETRO === '1') {
  const git = (...a) => require('child_process').execFileSync('git', a, { encoding: 'utf8' }).trim();
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('FACTORY_')));
  log({ id, retro: true, pid: process.pid, start: Date.now(), args, cwd: process.cwd(), env, otel, branch: git('branch', '--show-current'), usage: read('factory/usage.csv'), board: read('factory/BOARD.md'), envFile: read('.env'), lock: read(process.env.FACTORY_HOME + '/factory/.retro.lock') });
  if (process.env.FAKE_RETRO_PR) fs.appendFileSync(process.env.FAKE_PRS, JSON.stringify({ branch: 'factory/' + id, url: process.env.FAKE_RETRO_PR, number: 101, state: 'OPEN' }) + '\\n');
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: args[args.indexOf('--session-id') + 1], total_cost_usd: 0.1 }));
  process.exit(0);
}
log({ id, pid: process.pid, start: Date.now(), args, cwd: process.cwd(), base: process.env.FACTORY_BASE_REF, local: process.env.FACTORY_LOCAL, session: process.env.FACTORY_SESSION_ID, otel });
const file0 = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
const files = process.env['FAKE_FILES_' + id.replace('-', '_')];
if (files) fs.writeFileSync(file0, fs.readFileSync(file0, 'utf8').replace(/^files_changed:.*$/m, 'files_changed: ' + files));
console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_SLEEP || 0) * 1000);
const file = process.env.FACTORY_HOME + '/factory/tickets/' + id + '.md';
const outcome = process.env['FAKE_OUTCOME_' + id.replace('-', '_')] || 'pr-open';
const loops = process.env['FAKE_LOOPS_' + id.replace('-', '_')];
const reason = process.env['FAKE_REASON_' + id.replace('-', '_')];
let text = fs.readFileSync(file, 'utf8').replace(/^status:.*$/m, 'status: ' + outcome);
if (loops) text = text.replace(/^loop_count:.*$/m, 'loop_count: ' + loops);
if (reason) text = text.replace(/\\n## Needs human\\n[^]*$/, () => '\\n## Needs human\\n' + reason + '\\n');
// In local mode the session commits, writes the PR description and sets pr the way a real session did: quoted.
if (outcome === 'pr-open' && process.env.FACTORY_LOCAL === '1') {
  const git = (...a) => require('child_process').execFileSync('git', a, { encoding: 'utf8' });
  fs.appendFileSync(id + '.txt', id + ' change\\n');
  git('add', id + '.txt');
  git('commit', '-q', '-m', 'feat: ' + id);
  fs.writeFileSync(process.env.FACTORY_HOME + '/factory/logs/' + id + '-pr.md', '## ' + id + '\\nWhat changed and why.\\n');
  text = text.replace(/^pr:.*$/m, 'pr: "local: factory/logs/' + id + '-pr.md"');
} else if (outcome === 'pr-open') text = text.replace(/^pr:.*$/m, 'pr: https://github.com/acme/pilot/pull/' + Number(id.slice(2)));
fs.writeFileSync(file, text);
log({ id, end: Date.now() });
const cost = Number(process.env.FAKE_COST || 0.25);
console.log(JSON.stringify({ type: 'result', subtype: process.env.FAKE_SUBTYPE || 'success', session_id: args[args.indexOf('--session-id') + 1], total_cost_usd: cost }));
`;

// run.sh pr view <PR URL> calls gh pr view <number> --repo=github.com/acme/pilot --json=url,state,number,mergeable.
// A lookup by branch calls gh pr list --head=<branch>. FAKE_PRS holds one JSON line per PR: { branch, url, number, state }.
// A PR URL that is not in FAKE_PRS is OPEN, or MERGED when FAKE_MERGED lists it.
// FAKE_FEEDBACK holds { "<number>": { mergeable: true|false|null, checks: [{ name, bucket, link }],
// comments: [{ id, author, path, line, body, resolved }] } }. While the file FAKE_GH_DOWN exists, every call fails as on
// a network error. FAKE_GH_CALLS gets one line per call.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const read = (file, fallback) => (file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fallback);
if (process.env.FAKE_GH_CALLS) fs.appendFileSync(process.env.FAKE_GH_CALLS, JSON.stringify(args) + '\\n');
if (fs.existsSync(process.env.FAKE_GH_DOWN || '')) {
  console.error('error connecting to api.github.com: dial tcp: lookup api.github.com: no such host');
  process.exit(1);
}
const feedback = JSON.parse(read(process.env.FAKE_FEEDBACK, '{}'));
const of = (n) => feedback[String(n)] || {};
if (args[0] === 'api' && args[1] === 'graphql') {
  const n = Number((args.find((a) => a.startsWith('number=')) || '=0').split('=')[1]);
  const nodes = (of(n).comments || []).filter((c) => c.path).map((c) => ({ isResolved: Boolean(c.resolved), comments: { nodes: [{ fullDatabaseId: String(c.id) }] } }));
  console.log(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } }));
  process.exit(0);
}
if (args[0] === 'api') {
  const n = Number(/pulls\\/(\\d+)\\/comments/.exec(args.at(-1))[1]);
  console.log(JSON.stringify((of(n).comments || []).filter((c) => c.path).map((c) => ({ id: c.id, user: { login: c.author }, path: c.path, line: c.line, body: c.body }))));
  process.exit(0);
}
if (args[0] !== 'pr' || !args.includes('--repo=github.com/acme/pilot')) process.exit(1);
const prs = read(process.env.FAKE_PRS, '').split('\\n').filter(Boolean).map((line) => JSON.parse(line));
const MERGEABLE = { true: 'MERGEABLE', false: 'CONFLICTING' };
const shape = ({ url, state, number }) => ({ url, state, number, mergeable: MERGEABLE[of(number).mergeable] || 'UNKNOWN' });
if (args[1] === 'list') {
  const head = (args.find((a) => a.startsWith('--head=')) || '').slice(7);
  console.log(JSON.stringify(prs.filter((p) => p.branch === head).map(shape)));
  process.exit(0);
}
const number = Number(args[2]);
if (args[1] === 'checks') {
  const checks = of(number).checks || [];
  if (!checks.length) {
    console.error("no checks reported on the 'factory/T-" + number + "' branch");
    process.exit(1);
  }
  console.log(JSON.stringify(checks));
  process.exit(checks.some((c) => c.bucket === 'fail') ? 1 : checks.some((c) => c.bucket === 'pending') ? 8 : 0);
}
if (args[1] !== 'view') process.exit(1);
if (args.some((a) => a.includes('comments,reviews'))) {
  const general = (of(number).comments || []).filter((c) => !c.path);
  console.log(JSON.stringify({ reviews: [], comments: general.map((c) => ({ id: c.id, author: { login: c.author }, body: c.body })) }));
  process.exit(0);
}
const known = prs.find((p) => p.number === number);
if (known) {
  console.log(JSON.stringify(shape(known)));
  process.exit(0);
}
const url = 'https://github.com/acme/pilot/pull/' + number;
const merged = read(process.env.FAKE_MERGED, '').split('\\n');
console.log(JSON.stringify(shape({ url, number, state: merged.includes(url) ? 'MERGED' : 'OPEN' })));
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
  copyFileSync(join(plugin, 'templates/confine.mjs'), join(home, 'factory/confine.mjs'));
  chmodSync(join(home, 'factory/run.sh'), 0o755);
  run('git', ['add', '-A'], home);
  run('git', ['commit', '-q', '-m', 'baseline'], home);
  run('git', ['push', '-q', 'origin', 'main'], home);
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE);
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  chmodSync(join(bin, 'claude'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);
  return {
    base,
    home,
    bin,
    log: join(base, 'calls.jsonl'),
    merged: join(base, 'merged.txt'),
    prs: join(base, 'prs.jsonl'),
    feedback: join(base, 'feedback.json'),
    down: join(base, 'host-down'),
    ghCalls: join(base, 'gh-calls.jsonl'),
  };
}

function ticket(p, id, fields = {}) {
  const values = { title: `ticket ${id}`, line: 'small', status: 'ready', depends_on: '[]', files_expected: '[]', budget_usd: '1.00', ...fields };
  let text = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').replace('id: T-000', `id: ${id}`);
  for (const [key, value] of Object.entries(values)) text = text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
  writeFileSync(join(p.home, 'factory/tickets', `${id}.md`), text);
}

// The test's own telemetry variables stay out, so a session gets only what run.sh sets.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OTEL_|CLAUDE_CODE_ENABLE_TELEMETRY$|CLAUDE_CODE_ENHANCED_TELEMETRY_BETA$)/.test(key)));
const factoryEnv = (p, env) => ({
  ...cleanEnv(),
  PATH: `${p.bin}:${process.env.PATH}`,
  FAKE_LOG: p.log,
  FAKE_MERGED: p.merged,
  FAKE_PRS: p.prs,
  FAKE_FEEDBACK: p.feedback,
  FAKE_GH_DOWN: p.down,
  FAKE_GH_CALLS: p.ghCalls,
  FACTORY_WATCH_SECONDS: '1',
  ...env,
});

function factory(p, args, env = {}) {
  return spawnSync(join(p.home, 'factory/run.sh'), args, { cwd: p.home, encoding: 'utf8', env: factoryEnv(p, env), timeout: CALL_MS, killSignal: 'SIGKILL' });
}

// Starts run.sh without waiting. exited resolves with the status and the output once it ends.
function startFactory(p, args, env = {}) {
  const child = spawn(join(p.home, 'factory/run.sh'), args, { cwd: p.home, env: factoryEnv(p, env) });
  children.add(child);
  const deadline = setTimeout(() => child.kill('SIGKILL'), CALL_MS);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((done) =>
    child.on('close', (status, signal) => {
      clearTimeout(deadline);
      children.delete(child);
      done({ status, signal, stdout, stderr });
    }),
  );
  return { child, exited };
}

async function until(check, what, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

// The process start time as run.sh records it.
const startOf = (pid) => spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout.trim().replace(/\s+/g, ' ');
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
  assert.equal(sandbox.autoAllowBashIfSandboxed, true, 'session_bash "sandbox": the sandbox, not an allow rule per command, holds a Bash command');
  assert.deepEqual(sandbox.filesystem.allowWrite, [first.cwd, join(p.home, 'factory/tickets/T-001.md'), join(p.home, 'factory/logs'), ...new Set([realpathSync(tmpdir()), realpathSync('/tmp')])]);
  const git = (...parts) => join(p.home, '.git', ...parts);
  assert.deepEqual(
    sandbox.filesystem.denyWrite,
    [file, git('hooks'), git('config'), git('HEAD'), git('index'), git('packed-refs'), git('refs/heads/main'), join(first.cwd, '.git')],
    'the session cannot rewrite its own settings, nor the git files run.sh later uses outside the sandbox',
  );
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
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /`factory\/run\.sh resume T-001 --reset-loops --note "<what the coder should change>"`/, 'the person answers with a command, not by editing the ticket');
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
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /## Needs human\nQuestion: red baseline[^\n]* Recommended: [^\n]* Other options: [^\n]*\n\n[^]*2 failing/);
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
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /## Needs human\nQuestion: budget reached: the session spent 0\.2500 USD of the 0\.26 USD left/);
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
  const held = JSON.parse(readFileSync(join(p.home, 'factory/.watch.lock'), 'utf8'));
  assert.deepEqual([held.owner, held.pid, held.start], ['watch', w.child.pid, startOf(w.child.pid)], 'the lock holds the watcher pid and its start time');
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
  const retroLock = JSON.parse(session.lock);
  assert.equal(retroLock.owner, 'T-001', 'run.sh holds the retro lock during the session');
  assert.ok(retroLock.pid > 0 && retroLock.start, 'with its pid and start time');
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
  const denyWrite = settings.sandbox.filesystem.denyWrite;
  assert.equal(denyWrite[0], join(p.home, 'factory/logs/retro-T-001.settings.json'));
  for (const path of [join(p.home, '.git/hooks'), join(p.home, '.git/config'), join(tree, '.git')]) assert.ok(denyWrite.includes(path), path);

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

const desktopLog = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const fakeTool = (p, name, body) => {
  writeFileSync(join(p.bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(p.bin, name), 0o755);
};
const HOSTILE = 'tests need a database: $(touch pwned) `touch pwned` "quoted" \'single\'';

test('desktop_notify attention shows only what waits for a person, all shows every event, off shows nothing', () => {
  const seen = (mode) => {
    const file = notifyFile();
    const p = project({ extraConfig: { auto_retro: false, ...(mode === 'default' ? {} : { desktop_notify: mode }) } });
    ticket(p, 'T-001');
    ticket(p, 'T-002');
    const r = factory(p, ['watch', '--once'], { FACTORY_DESKTOP_NOTIFY: undefined, FACTORY_NOTIFY_LOG: file, FACTORY_NOTIFY_PLATFORM: 'linux', FAKE_OUTCOME_T_002: 'needs-human', FAKE_REASON_T_002: HOSTILE });
    assert.equal(r.status, 0, r.stderr);
    return desktopLog(file).map((n) => n.kind).sort();
  };
  assert.deepEqual(seen('default'), ['needs-human']);
  assert.deepEqual(seen('attention'), ['needs-human']);
  assert.deepEqual(seen('all'), ['needs-human', 'pr-opened']);
  assert.deepEqual(seen('off'), []);
  assert.deepEqual(seen(false), []);
});

test('a desktop notification names the repository and the ticket, carries the reason as an argument, and says how to answer', () => {
  const shown = (platform, setup = () => {}) => {
    const file = notifyFile();
    const p = project({ extraConfig: { auto_retro: false } });
    setup(p);
    ticket(p, 'T-002');
    const r = factory(p, ['watch', '--once'], { FACTORY_DESKTOP_NOTIFY: 'attention', FACTORY_NOTIFY_LOG: file, FACTORY_NOTIFY_PLATFORM: platform, FAKE_OUTCOME_T_002: 'needs-human', FAKE_REASON_T_002: HOSTILE });
    assert.equal(r.status, 0, r.stderr);
    const [n, ...rest] = desktopLog(file);
    assert.equal(rest.length, 0, 'one notification per event');
    assert.equal(n.title, 'factory pilot: T-002 needs you');
    assert.equal(n.body, `${HOSTILE} Answer with: factory/run.sh inbox`);
    return { n, p };
  };
  const mac = shown('macos', (p) => fakeTool(p, 'terminal-notifier', 'exit 0'));
  assert.equal(mac.n.command, 'terminal-notifier');
  assert.deepEqual(mac.n.args.slice(0, 6), ['-title', mac.n.title, '-message', mac.n.body, '-group', 'factory-pilot-T-002']);
  const launcher = join(mac.p.home, 'factory/.sessions/inbox.command');
  assert.deepEqual(mac.n.args.slice(6), ['-execute', `open '${launcher}'`]);
  assert.equal(readFileSync(launcher, 'utf8'), `#!/bin/sh\ncd '${mac.p.home}' && exec factory/run.sh inbox\n`, 'a click opens the inbox in a terminal');
  for (const platform of ['windows', 'wsl']) {
    const { n } = shown(platform);
    assert.equal(n.command, 'powershell.exe');
    assert.deepEqual(n.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    const script = Buffer.from(n.args[3], 'base64').toString('utf16le');
    assert.ok(script.includes(`CreateTextNode('${n.title}')`), script);
    assert.ok(script.includes(`CreateTextNode('${n.body.replaceAll("'", "''")}')`), 'a quote in the reason is doubled, so the reason stays inside its literal');
  }
  const linux = shown('linux', (p) => fakeTool(p, 'notify-send', 'exit 0'));
  assert.deepEqual([linux.n.command, ...linux.n.args], ['notify-send', '--app-name=factory', linux.n.title, linux.n.body]);
});

test('the desktop notifier runs with the reason as one argument, and a notifier that fails does not stop the watcher', () => {
  const got = notifyFile();
  const p = project({ extraConfig: { auto_retro: false } });
  fakeTool(p, 'notify-send', `for a in "$@"; do printf '%s\\n' "$a" >> "${got}"; done; exit 4`);
  ticket(p, 'T-002');
  const r = factory(p, ['watch', '--once'], { FACTORY_DESKTOP_NOTIFY: 'attention', FACTORY_NOTIFY_PLATFORM: 'linux', FAKE_OUTCOME_T_002: 'needs-human', FAKE_REASON_T_002: HOSTILE });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readFileSync(got, 'utf8').trim().split('\n'), ['--app-name=factory', 'factory pilot: T-002 needs you', `${HOSTILE} Answer with: factory/run.sh inbox`]);
  assert.ok(!existsSync(join(p.home, 'pwned')) && !existsSync(join(p.base, 'pwned')), 'the reason never ran as a command');
  assert.match(watchLog(p), /the desktop notification failed \(notify-send\)/);
  assert.equal(field(p, 'T-002', 'status'), 'needs-human');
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
    'needs-human|T-003|needs-human|Question: the QC gate failed 3 rounds (loop_count 3). Can the coder fix the open findings at all? Recommended: Read the last round under "Gate results" and "PR feedback", then run `factory/run.sh resume T-003 --reset-loops --note "<what the coder should change>"`. Other options: Narrow the ticket: move criteria to a new ticket with `factory/run.sh split T-003 --criteria <AC ids>`, or close it.|',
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
  assert.equal(plist.ExitTimeOut, 900, 'a graceful stop gets 900 seconds before SIGKILL');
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

// ---------- Production hardening: reconcile, locks, host outages, PR feedback, CI, spend, attention, events, telemetry, config ----------

const ticketText = (p, id) => readFileSync(join(p.home, 'factory/tickets', `${id}.md`), 'utf8');
const section = (text, name) => (new RegExp(`\\n## ${name}\\n([^]*?)(?=\\n## |$)`).exec(text)?.[1] ?? '').trim();
const ATTENTION = /^Question: \S.* Recommended: \S.* Other options: \S.*$/;
const eventsOf = (p) => {
  const file = join(p.home, 'factory/logs/events.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
};
const notified = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []);
const NOTIFY = 'printf "%s|%s|%s\\n" "$FACTORY_EVENT" "$FACTORY_TICKET_ID" "$FACTORY_REASON" >> "$NOTIFY_LOG"';
// A pid that no longer runs: a process that has exited.
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim());
const writeFeedback = (p, value) => writeFileSync(p.feedback, JSON.stringify(value));
const today = () => new Date().toISOString().slice(0, 10);
const flow = (value) => String(value ?? '').replace(/^\[|\]$/g, '').split(',').map((v) => v.trim()).filter(Boolean);

// A session record as run.sh writes it, for a session whose process and run.sh are gone.
function deadRecord(p, id, fields = {}) {
  mkdirSync(join(p.home, 'factory/.sessions'), { recursive: true });
  const record = {
    id,
    kind: id.startsWith('retro-') ? 'retro' : 'ticket',
    ticket: id.replace(/^retro-/, ''),
    session_id: 'lost-session',
    pid: deadPid(),
    start: 'Thu Jan 1 00:00:00 1970',
    log: join(p.home, 'factory/logs', `${id}.log`),
    offset: 0,
    started_at: '2026-12-09T00:00:00Z',
    status_before: 'ready',
    pr_before: '',
    slot: 1,
    limit: 1,
    limited_by_day: false,
    owner: { pid: deadPid(), start: 'Thu Jan 1 00:00:00 1970' },
    ...fields,
  };
  writeFileSync(join(p.home, 'factory/.sessions', `${id}.json`), JSON.stringify(record));
  return record;
}

const sessionLogLines = (p, id, lines) => {
  mkdirSync(join(p.home, 'factory/logs'), { recursive: true });
  writeFileSync(join(p.home, 'factory/logs', `${id}.log`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
};

test('R1: a watcher killed with SIGKILL leaves its session running, and the next watcher adopts it instead of starting a second one', async () => {
  const notifyLog = notifyFile();
  const p = project({ extraConfig: { auto_retro: false, notify_command: NOTIFY } });
  ticket(p, 'T-001');
  const first = startFactory(p, ['watch', '--interval', '1'], { FAKE_SLEEP: '4', NOTIFY_LOG: notifyLog });
  await until(() => calls(p).some((c) => c.id === 'T-001' && c.start), 'T-001 starts');
  const session = calls(p).find((c) => c.id === 'T-001' && c.start);
  pids.add(session.pid);
  const record = JSON.parse(readFileSync(join(p.home, 'factory/.sessions/T-001.json'), 'utf8'));
  assert.deepEqual([record.pid, record.start, record.owner.pid], [session.pid, startOf(session.pid), first.child.pid], 'the record holds the session pid, its start time and the watcher');
  first.child.kill('SIGKILL');
  await first.exited;
  const second = factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(calls(p).filter((c) => c.id === 'T-001' && c.start).length, 1, 'no second session for T-001');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.match(watchLog(p), /took over the stale watch lock of pid \d+/);
  assert.match(watchLog(p), /T-001: adopted the running session pid \d+ of a stopped run\.sh/);
  assert.match(watchLog(p), /T-001 session ended: exit unknown, status pr-open/);
  assert.deepEqual(notified(notifyLog), ['pr-opened|T-001|'], 'the adopting watcher sends the end-of-session notification');
  assert.ok(!existsSync(join(p.home, 'factory/.sessions/T-001.json')), 'the record is removed after the end');
});

test('R1: a lost session gets one automatic restart, and the second loss needs a person', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001', { status: 'running' });
  sessionLogLines(p, 'T-001', [{ type: 'system', subtype: 'init' }]);
  deadRecord(p, 'T-001');
  const first = factory(p, ['watch', '--once']);
  assert.equal(first.status, 0, first.stderr);
  const text = ticketText(p, 'T-001');
  assert.match(text, /- run\.sh (\S+): session lost at \1, restarted\./, 'the Work log line');
  assert.equal(field(p, 'T-001', 'lost_sessions'), '1');
  assert.equal(calls(p).filter((c) => c.start).length, 1, 'the restart ran in the same tick');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.ok(eventsOf(p).some((e) => e.event === 'session-lost' && e.ticket === 'T-001'));

  const log = readFileSync(join(p.home, 'factory/logs/T-001.log'), 'utf8');
  ticket(p, 'T-001', { status: 'qc-gate', lost_sessions: '1' });
  writeFileSync(join(p.home, 'factory/logs/T-001.log'), `${log}${JSON.stringify({ type: 'assistant' })}\n`);
  deadRecord(p, 'T-001', { offset: Buffer.byteLength(log) });
  const second = factory(p, ['watch', '--once']);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.equal(field(p, 'T-001', 'lost_sessions'), '2');
  const reason = section(ticketText(p, 'T-001'), 'Needs human').split('\n')[0];
  assert.match(reason, ATTENTION);
  assert.match(reason, /stopped without a result for the second time[^]*`factory\/run\.sh resume T-001`\. It resets lost_sessions\./);
  assert.equal(calls(p).filter((c) => c.start).length, 1, 'no second restart');
});

test('R1: a session that ended with its result line while no run.sh watched gets the normal end-of-session handling', () => {
  const notifyLog = notifyFile();
  const p = project({ extraConfig: { auto_retro: false, notify_command: NOTIFY } });
  ticket(p, 'T-001', { status: 'qc-gate' });
  ticket(p, 'T-002', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/2' });
  sessionLogLines(p, 'T-001', [{ type: 'system' }, { type: 'result', subtype: 'success', session_id: 's1', total_cost_usd: 0.3 }]);
  sessionLogLines(p, 'T-002', [{ type: 'system' }, { type: 'result', subtype: 'success', session_id: 's2', total_cost_usd: 0.4 }]);
  deadRecord(p, 'T-001');
  deadRecord(p, 'T-002');
  const r = factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'needs-human', 'a ticket left mid-line stops, as after a live session');
  assert.match(section(ticketText(p, 'T-001'), 'Needs human'), /^Question: the session ended with status qc-gate/);
  assert.equal(field(p, 'T-001', 'lost_sessions'), '0', 'a session with a result is not lost');
  assert.equal(field(p, 'T-002', 'status'), 'pr-open');
  assert.ok(notified(notifyLog).includes('pr-opened|T-002|'), 'the PR the session opened is announced');
  assert.equal(JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.results.jsonl'), 'utf8')).total_cost_usd, 0.3);
  assert.equal(calls(p).length, 0, 'nothing restarts');
  assert.deepEqual(readdirSync(join(p.home, 'factory/.sessions')).filter((n) => n.startsWith('T-')), []);
});

test('R1: a retro whose run.sh died releases its lock and worktree, and gets one more try', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  mergedTicket(p, 'T-001');
  const tree = join(p.base, 'factory-worktrees/pilot/retro-T-001');
  mkdirSync(dirname(tree), { recursive: true });
  run('git', ['worktree', 'add', '-q', '-b', 'factory/retro-T-001', tree, 'main'], p.home);
  sessionLogLines(p, 'retro-T-001', [{ type: 'system' }]);
  const record = deadRecord(p, 'retro-T-001', { slot: 4 });
  writeFileSync(join(p.home, 'factory/.retro.lock'), JSON.stringify({ owner: 'T-001', ...record.owner }));
  const r = factory(p, ['watch', '--once']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(tree), 'the retro worktree is removed');
  assert.ok(!existsSync(join(p.home, 'factory/.retro.lock')), 'the stale retro lock is released');
  assert.ok(!existsSync(join(p.home, 'factory/.sessions/retro-T-001.json')));
  assert.equal(field(p, 'T-001', 'status'), 'merged', 'the ticket waits for its next retro');
  assert.equal(field(p, 'T-001', 'retro_lost'), '1');
  assert.match(ticketText(p, 'T-001'), /retro session lost at \S+, restarted\./);

  // A lock alone, left by a run.sh that died while it prepared the worktree.
  writeFileSync(join(p.home, 'factory/.retro.lock'), JSON.stringify({ owner: 'T-001', pid: deadPid(), start: 'x' }));
  run('git', ['worktree', 'add', '-q', tree, 'factory/retro-T-001'], p.home);
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.ok(!existsSync(tree) && !existsSync(join(p.home, 'factory/.retro.lock')));
  assert.ok(eventsOf(p).some((e) => e.event === 'retro-lock-released' && e.ticket === 'T-001'));
});

test('R2: a lock whose pid now names another process is taken over; a lock of the running owner is not', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  const lock = join(p.home, 'factory/.watch.lock');
  // The test process runs, but it started at another time than the lock says: the system reused the pid.
  writeFileSync(lock, JSON.stringify({ owner: 'watch', pid: process.pid, start: 'Thu Jan 1 00:00:00 1970' }));
  const taken = factory(p, ['watch', '--once']);
  assert.equal(taken.status, 0, taken.stderr);
  assert.match(watchLog(p), new RegExp(`took over the stale watch lock of pid ${process.pid} started Thu Jan 1 00:00:00 1970`));
  writeFileSync(lock, JSON.stringify({ owner: 'watch', pid: process.pid, start: startOf(process.pid) }));
  const refused = factory(p, ['watch', '--once']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, new RegExp(`another watcher runs in this checkout, pid ${process.pid}`));
  rmSync(lock);

  mergedTicket(p, 'T-001');
  const retroLock = join(p.home, 'factory/.retro.lock');
  writeFileSync(retroLock, JSON.stringify({ owner: 'T-009', pid: process.pid, start: startOf(process.pid) }));
  const waits = factory(p, ['retro', 'T-001']);
  assert.equal(waits.status, 1);
  assert.match(waits.stdout, /retro T-001 waits: factory\/\.retro\.lock is held by T-009/);
  writeFileSync(retroLock, JSON.stringify({ owner: 'T-009', pid: process.pid, start: 'Thu Jan 1 00:00:00 1970' }));
  const done = factory(p, ['retro', 'T-001'], { FAKE_RETRO_PR: 'https://github.com/acme/pilot/pull/101' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'done');
});

test('R3: a host outage backs off, keeps local work going, and notifies once when down and once when back', async () => {
  const notifyLog = notifyFile();
  const p = project({ extraConfig: { auto_retro: false, notify_command: NOTIFY } });
  ticket(p, 'T-001', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/1' });
  ticket(p, 'T-002');
  writeFileSync(p.down, '');
  const noPr = factory(p, ['pr', 'view', 'factory/T-009']);
  assert.equal(noPr.status, 2, 'a network error is exit 2, not "no PR"');
  assert.match(noPr.stderr, /error connecting to api\.github\.com/);
  const w = startFactory(p, ['watch', '--interval', '0.25'], { NOTIFY_LOG: notifyLog });
  await until(() => notified(notifyLog).some((line) => line.startsWith('host-down|')), 'the host-down notification');
  assert.ok(calls(p).some((c) => c.id === 'T-002' && c.start), 'local work went on: T-002 started while the host was down');
  const pauses = eventsOf(p)
    .filter((e) => e.event === 'host-failure')
    .map((e) => Number(/pause for ([\d.]+) s/.exec(e.detail)[1]));
  assert.deepEqual(pauses.slice(0, 3), [0.5, 1, 2], 'the wait doubles from the 0.25 s interval');
  assert.ok(readFileSync(p.ghCalls, 'utf8').trim().split('\n').length <= 4, 'no host call while the watcher backs off');
  rmSync(p.down);
  await until(() => notified(notifyLog).some((line) => line.startsWith('host-up|')), 'the host-up notification');
  await new Promise((done) => setTimeout(done, 600));
  w.child.kill('SIGTERM');
  const r = await w.exited;
  assert.equal(r.status, 0, r.stderr);
  const lines = notified(notifyLog);
  assert.equal(lines.filter((l) => l.startsWith('host-down|')).length, 1);
  assert.equal(lines.filter((l) => l.startsWith('host-up|')).length, 1);
  assert.match(lines.find((l) => l.startsWith('host-down|')), /\|Question: The git host failed 3 checks in a row: [^]* Recommended: [^]* Other options: /);
  assert.equal(factory(p, ['pr', 'view', 'factory/T-009']).status, 1, 'no PR is exit 1');
  assert.match(factory(p, ['status']).stdout, /host failures: +0 in a row/);
});

test('R4: failing checks and new unresolved comments send a PR back with a feedback round, never twice, and count toward loop_count', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/1' });
  const comments = [
    { id: 11, author: 'alice', path: 'src/app.js', line: 3, body: 'Use a constant.\nThe magic number hides the unit.' },
    { id: 12, author: 'bob', path: 'src/b.js', line: 1, body: 'Fixed already, resolved.', resolved: true },
  ];
  const checks = [
    { name: 'unit', bucket: 'fail', link: 'https://ci.example/run/1' },
    { name: 'lint', bucket: 'pass', link: 'https://ci.example/run/2' },
  ];
  writeFeedback(p, { 1: { checks, comments } });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  let text = ticketText(p, 'T-001');
  const round1 = section(text, 'PR feedback');
  assert.match(round1, /^### Feedback round 1, \S+\n- CI: unit failed\. Log: https:\/\/ci\.example\/run\/1\n- Comment \[alice\] src\/app\.js:3: Use a constant\.\n {2}The magic number hides the unit\.$/);
  assert.doesNotMatch(round1, /Fixed already|lint/, 'resolved comments and passing checks stay out');
  assert.equal(field(p, 'T-001', 'loop_count'), '1');
  assert.equal(field(p, 'T-001', 'ci'), 'red');
  assert.equal(flow(field(p, 'T-001', 'feedback_fp')).length, 2, 'one fingerprint per delivered item');
  assert.match(text, /PR feedback round 1: 1 failed checks, 1 comments\. loop_count 1\. Status ready\./);
  assert.equal(calls(p).filter((c) => c.start).length, 1, 'the ticket session answers it in the same tick');

  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(section(ticketText(p, 'T-001'), 'PR feedback'), round1, 'unchanged feedback is not sent again');
  assert.equal(field(p, 'T-001', 'loop_count'), '1');
  assert.equal(calls(p).filter((c) => c.start).length, 1);

  writeFeedback(p, { 1: { checks, comments: [...comments, { id: 13, author: 'carol', body: 'Please add a changelog line.' }] } });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  text = ticketText(p, 'T-001');
  assert.match(section(text, 'PR feedback'), /### Feedback round 2, \S+\n- Comment \[carol\]: Please add a changelog line\.$/, 'round 2 holds only the new comment');
  assert.equal(field(p, 'T-001', 'loop_count'), '2');
  assert.equal(calls(p).filter((c) => c.start).length, 2);

  writeFeedback(p, { 1: { checks: [{ name: 'unit', bucket: 'fail', link: 'https://ci.example/run/3' }], comments } });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(field(p, 'T-001', 'loop_count'), '3');
  assert.equal(field(p, 'T-001', 'status'), 'needs-human', 'the third failed round stops the ticket');
  assert.match(section(ticketText(p, 'T-001'), 'Needs human').split('\n')[0], ATTENTION);
  assert.match(section(ticketText(p, 'T-001'), 'PR feedback'), /### Feedback round 3, \S+\n- CI: unit failed\. Log: https:\/\/ci\.example\/run\/3$/);
  assert.equal(calls(p).filter((c) => c.start).length, 2, 'no session for the third round');
});

test('R4: a conflict the host reports through mergeable false marks the ticket stale after an outside merge, and run.sh rebases it', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const tree = join(p.base, 'factory-worktrees/pilot/T-001');
  writeFileSync(join(tree, 'feature.txt'), 'ticket change\n');
  run('git', ['add', '-A'], tree);
  run('git', ['commit', '-q', '-m', 'feat: ticket change'], tree);
  writeFeedback(p, { 1: { mergeable: false } });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open', 'a branch that contains the base has nothing to rebase, whatever the host says');
  assert.equal(section(ticketText(p, 'T-001'), 'PR feedback').startsWith('<'), true);

  pushFromClone(p, { 'docs/outside.md': 'merged outside the factory\n' }, 'docs: merged by a person');
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  const text = ticketText(p, 'T-001');
  assert.match(section(text, 'PR feedback'), /### Feedback round 1, \S+\n- Conflict: the host reports a merge conflict with main\. run\.sh rebases factory\/T-001 onto origin\/main before the session\.$/);
  assert.match(text, /PR feedback round 1: 0 failed checks, 0 comments, a conflict\. loop_count 1\. Status stale\./);
  assert.match(text, /run\.sh \S+: rebased onto origin\/main\./, 'the stale path rebased the branch');
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD'], { cwd: tree }).status, 0);
  assert.equal(calls(p).filter((c) => c.start).length, 2, 'the session reruns the gate and pushes');
});

test('R5: the board shows Awaiting CI while checks run, and pr-ready fires once, only when checks are green or none exist', () => {
  const notifyLog = notifyFile();
  const p = project({ extraConfig: { auto_retro: false, notify_command: NOTIFY } });
  ticket(p, 'T-001', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/1' });
  ticket(p, 'T-002', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/2' });
  writeFeedback(p, { 1: { checks: [{ name: 'unit', bucket: 'pending', link: 'https://ci.example/1' }] } });
  const tick = () => assert.equal(factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog }).status, 0);
  tick();
  const board = () => readFileSync(join(p.home, 'factory/BOARD.md'), 'utf8');
  assert.equal(field(p, 'T-001', 'ci'), 'pending');
  assert.match(board(), /## Awaiting CI \(2\)\n\n[^]*\[\[T-001\]\][^]*\[\[T-002\]\][^]*## Awaiting Merge \(0\)/, 'pending checks, and no checks seen once, wait in Awaiting CI');
  assert.deepEqual(notified(notifyLog), [], 'no pr-ready while checks run');
  writeFeedback(p, { 1: { checks: [{ name: 'unit', bucket: 'pass', link: 'https://ci.example/1' }] } });
  tick();
  assert.equal(field(p, 'T-001', 'ci'), 'green');
  assert.equal(field(p, 'T-002', 'ci'), 'none', 'no checks on two ticks in a row: the repository has no CI');
  assert.match(board(), /## Awaiting CI \(0\)[^]*## Awaiting Merge \(2\)/);
  tick();
  assert.deepEqual(notified(notifyLog).sort(), ['pr-ready|T-001|', 'pr-ready|T-002|'], 'once per ticket');
  assert.ok(eventsOf(p).filter((e) => e.event === 'pr-ready').length === 2);
});

test('R6: the daily cap starts nothing at or over daily_budget_usd, notifies once a day, and caps a session at what the day has left', () => {
  const notifyLog = notifyFile();
  const p = project({ extraConfig: { auto_retro: false, notify_command: NOTIFY, daily_budget_usd: 25 } });
  const row = (day, cost) => `T-009,s9,coder,claude-opus-5-5,1,2,3,4,${day}T01:00:00Z,${day}T01:10:00Z,c9,0,${cost}`;
  const usage = (todayCost) => writeFileSync(join(p.home, 'factory/usage.csv'), `${USAGE_HEADER}\n${row('2026-01-01', '90.000000')}\n${row(today(), todayCost)}\n`);
  usage('25.000000');
  ticket(p, 'T-001', { budget_usd: '2.00' });
  for (let i = 0; i < 2; i++) assert.equal(factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog }).status, 0);
  assert.equal(calls(p).length, 0, 'nothing starts');
  assert.equal(field(p, 'T-001', 'status'), 'ready');
  assert.equal(notified(notifyLog).filter((l) => l.startsWith('budget-cap|')).length, 1, 'one notification per day');
  assert.match(watchLog(p), /daily spending cap reached: today's spend 25\.00 USD is at or over daily_budget_usd 25\.00 USD/);
  assert.match(factory(p, ['status']).stdout, /spend today: +25\.00 of 25\.00 USD \(UTC \d{4}-\d\d-\d\d\), cap reached/);

  usage('24.500000');
  assert.equal(factory(p, ['sequential'], { FAKE_OUTCOME_T_001: 'running', FAKE_COST: '0.5', FAKE_SUBTYPE: 'error_max_budget_usd' }).status, 0);
  const sessions = calls(p).filter((c) => c.start);
  assert.equal(sessions.length, 1, 'a stop at the daily cap ends the day: no run of smaller sessions follows');
  assert.equal(sessions[0].args[sessions[0].args.indexOf('--max-budget-usd') + 1], '0.50', 'the day has 0.50 USD left, less than the ticket');
  assert.equal(field(p, 'T-001', 'status'), 'ready', 'a stop at the daily cap is no budget problem of the ticket');
  assert.match(ticketText(p, 'T-001'), /the session stopped at the daily spending cap after 0\.5000 USD\. Status ready: the next session resumes after 00:00 UTC\./);
});

test('R7: every needs-human reason run.sh writes reads Question, Recommended, Other options, and notify_command gets that line', () => {
  const notifyLog = notifyFile();
  const p = project({ extraConfig: { auto_retro: false, notify_command: NOTIFY } });
  ticket(p, 'T-001', { loop_count: '3' });
  ticket(p, 'T-002', { budget_usd: '1.00', cost_usd: '1.20' });
  ticket(p, 'T-003');
  const r = factory(p, ['watch', '--once'], { NOTIFY_LOG: notifyLog, FAKE_OUTCOME_T_003: 'qc-gate' });
  assert.equal(r.status, 0, r.stderr);
  const lines = notified(notifyLog);
  for (const id of ['T-001', 'T-002', 'T-003']) {
    assert.equal(field(p, id, 'status'), 'needs-human', id);
    const reason = section(ticketText(p, id), 'Needs human').split('\n')[0];
    assert.match(reason, ATTENTION, id);
    assert.ok(lines.includes(`needs-human|${id}|${reason}`), `${id}: FACTORY_REASON carries the line`);
  }
  const source = readFileSync(join(plugin, 'templates/run.sh'), 'utf8');
  assert.doesNotMatch(source, /needsHuman\([^,()]+,\s*[`'"]/, 'no needs-human reason is a bare string');
});

test('R8: events.jsonl has one JSON object per event, run.sh events filters it, and status starts with the health block', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001');
  ticket(p, 'T-002');
  assert.equal(factory(p, ['sequential']).status, 0);
  const events = eventsOf(p);
  for (const e of events) assert.deepEqual(Object.keys(e), ['time', 'event', 'ticket', 'status', 'cost_usd', 'detail']);
  const ends = events.filter((e) => e.event === 'session-end');
  assert.deepEqual(ends.map((e) => [e.ticket, e.status, e.cost_usd]), [['T-001', 'pr-open', 0.25], ['T-002', 'pr-open', 0.25]]);
  assert.deepEqual(events.filter((e) => e.event === 'session-start').map((e) => e.ticket), ['T-001', 'T-002']);
  const one = factory(p, ['events', '--ticket', 'T-002']);
  assert.equal(one.status, 0, one.stderr);
  assert.ok(one.stdout.trim().split('\n').every((line) => line.split('  ')[2] === 'T-002'), one.stdout);
  assert.match(one.stdout, /session-end {2}T-002 {2}pr-open {2}0\.2500 USD {2}exit 0/);
  assert.equal(factory(p, ['events', '--since', '2999-01-01T00:00:00Z']).stdout.trim(), '(no events)');
  const json = factory(p, ['events', '--json', '--since', events[0].time]).stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(json.length, events.length);
  assert.equal(factory(p, ['events', '--since', 'yesterday']).status, 2);

  writeFileSync(join(p.home, 'factory/.watch.lock'), JSON.stringify({ owner: 'watch', pid: process.pid, start: startOf(process.pid) }));
  const status = factory(p, ['status']).stdout.split('\n');
  assert.equal(status[0], 'Health');
  assert.match(status[1], new RegExp(`^ {2}watcher: +running, pid ${process.pid}$`));
  assert.match(status[2], /^ {2}last tick: +none yet$/);
  assert.match(status[3], /^ {2}host failures: +0 in a row$/);
  assert.match(status[4], /^ {2}spend today: +0\.00 of 25\.00 USD \(UTC \d{4}-\d\d-\d\d\)$/);
  assert.match(status[5], /^ {2}slots in use: +0 of 3$/);
  assert.match(status[6], /^ {2}sessions: +0 tracked$/);
  rmSync(join(p.home, 'factory/.watch.lock'));
  assert.match(factory(p, ['status']).stdout, /^Health\n {2}watcher: +not running\n/);
});

test('R9: with telemetry on, every ticket and retro session gets the documented OpenTelemetry variables; with it off, none', () => {
  const telemetry = { enabled: true, otlp_endpoint: 'http://collector.test:4317', protocol: 'grpc', metrics: true, logs: true, traces: true, metrics_temporality: 'cumulative', headers_env: 'FACTORY_OTEL_HEADERS', headers: 'Authorization=Bearer from-config' };
  const p = project({ extraConfig: { auto_retro: false, telemetry } });
  ticket(p, 'T-001', { line: 'bug' });
  mergedTicket(p, 'T-002');
  const env = { FACTORY_OTEL_HEADERS: 'Authorization=Bearer t0ken', FAKE_RETRO_PR: 'https://github.com/acme/pilot/pull/101' };
  const seq = factory(p, ['sequential'], env);
  assert.equal(seq.status, 0, seq.stderr);
  assert.match(seq.stdout, /telemetry\.headers in factory\/config\.json is ignored/);
  assert.equal(factory(p, ['retro', 'T-002'], env).status, 0);
  const [ticketSession, retroSession] = [calls(p).find((c) => c.start && !c.retro), calls(p).find((c) => c.retro)];
  const expected = (id, line, kind) => ({
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
    OTEL_METRICS_EXPORTER: 'otlp',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_TRACES_EXPORTER: 'otlp',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.test:4317',
    OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer t0ken',
    OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: 'cumulative',
    OTEL_RESOURCE_ATTRIBUTES: `factory.project=pilot,factory.ticket=${id},factory.line=${line},factory.kind=${kind}`,
  });
  assert.deepEqual(ticketSession.otel, expected('T-001', 'bug', 'ticket'));
  assert.deepEqual(retroSession.otel, expected('T-002', 'small', 'retro'));
  assert.doesNotMatch(readFileSync(p.log, 'utf8'), /from-config/, 'headers never come from config.json');

  const off = project({ extraConfig: { auto_retro: false } });
  ticket(off, 'T-001');
  mergedTicket(off, 'T-002');
  assert.equal(factory(off, ['sequential'], env).status, 0);
  assert.equal(factory(off, ['retro', 'T-002'], env).status, 0);
  for (const c of calls(off).filter((x) => x.start || x.retro)) assert.deepEqual(c.otel, {}, `${c.id}: no telemetry variable when it is off`);
});

test('R9: the monitoring stack has a collector, Prometheus and Grafana, and the dashboard queries only documented metrics', () => {
  const dir = join(plugin, 'templates/monitoring');
  const compose = readFileSync(join(dir, 'docker-compose.yml'), 'utf8');
  for (const service of ['otel-collector', 'prometheus', 'grafana']) assert.match(compose, new RegExp(`^ {2}${service}:$`, 'm'), service);
  const collector = readFileSync(join(dir, 'otel-collector.yaml'), 'utf8');
  assert.match(collector, /endpoint: 0\.0\.0\.0:4317/);
  assert.match(collector, /exporters:\n {2}prometheus:/);
  assert.match(readFileSync(join(dir, 'prometheus.yml'), 'utf8'), /otel-collector:8889/);
  const dashboard = JSON.parse(readFileSync(join(dir, 'grafana/dashboards/factory.json'), 'utf8'));
  const titles = dashboard.panels.map((panel) => panel.title);
  for (const title of ['Sessions', 'Cost per ticket', 'Cost per agent', 'Cost per day', 'Tokens', 'Commits', 'Pull requests', 'Tool permission decisions']) assert.ok(titles.includes(title), title);
  const exprs = dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((t) => t.expr));
  // The metric names of the Claude Code monitoring documentation, with dots as underscores.
  const DOCUMENTED = ['claude_code_session_count', 'claude_code_lines_of_code_count', 'claude_code_pull_request_count', 'claude_code_commit_count', 'claude_code_cost_usage', 'claude_code_token_usage', 'claude_code_code_edit_tool_decision', 'claude_code_active_time_total'];
  for (const expr of exprs) {
    const names = [...expr.matchAll(/claude_code_[a-z_]+/g)].map((m) => m[0]);
    assert.ok(names.length, expr);
    for (const name of names) assert.ok(DOCUMENTED.includes(name), `${name} is a documented metric`);
  }
  assert.ok(exprs.some((e) => /by \(factory_ticket\)/.test(e)), 'cost per ticket groups by the factory.ticket attribute');
  assert.ok(exprs.some((e) => /by \(agent_name\)/.test(e)));
  assert.ok(exprs.some((e) => /by \(decision, source\)/.test(e)));
  for (const file of ['grafana/provisioning/datasources/prometheus.yml', 'grafana/provisioning/dashboards/factory.yml']) assert.ok(existsSync(join(dir, file)), file);
});

test('R10: the watcher re-reads factory/config.json at every tick', async () => {
  const p = project({ extraConfig: { auto_retro: false, slots: { count: 1, base_port: 3101 } } });
  ticket(p, 'T-001');
  ticket(p, 'T-002');
  const w = startFactory(p, ['watch', '--interval', '0.3'], { FAKE_SLEEP: '4' });
  await until(() => calls(p).some((c) => c.id === 'T-001' && c.start), 'T-001 starts');
  await new Promise((done) => setTimeout(done, 1000));
  assert.ok(!calls(p).some((c) => c.id === 'T-002' && c.start), 'one slot: T-002 waits');
  const config = JSON.parse(readFileSync(join(p.home, 'factory/config.json'), 'utf8'));
  config.slots.count = 2;
  writeFileSync(join(p.home, 'factory/config.json'), JSON.stringify(config, null, 2));
  await until(() => calls(p).some((c) => c.id === 'T-002' && c.start), 'T-002 starts after the config change');
  assert.ok(!calls(p).some((c) => c.id === 'T-001' && c.end), 'T-002 started while T-001 still ran, so the watcher read the new slot count');
  writeFileSync(join(p.home, 'factory/config.json'), '{ not json');
  await new Promise((done) => setTimeout(done, 700));
  assert.match(watchLog(p), /factory\/config\.json could not be read, the watcher keeps the last good copy/);
  w.child.kill('SIGTERM');
  const r = await w.exited;
  assert.equal(r.status, 0, r.stderr);
});

// ---------- The person's commands: inbox, resume, split, review, local merges, the init base, fast tests ----------

const setTicketSection = (p, id, name, body) => {
  const file = join(p.home, 'factory/tickets', `${id}.md`);
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text.replace(new RegExp(`(\\n## ${name}\\n)[^]*?(?=\\n## |$)`), (match, heading) => `${heading}${body}\n`));
};
// Everything git knows about the main checkout: refs, HEAD and the working tree state.
const gitState = (p) => [run('git', ['for-each-ref', '--format=%(refname) %(objectname)'], p.home), run('git', ['rev-parse', 'HEAD'], p.home), run('git', ['status', '--porcelain', '--untracked-files=no'], p.home)].join('\n');
const INBOX_KEYS = ['kind', 'ticket', 'title', 'status', 'line', 'question', 'recommended', 'options', 'reason', 'pr', 'cost_usd', 'budget_usd', 'loop_count', 'gate', 'actions'];

test('inbox lists needs-human tickets with their parsed reason and commands, PRs to review, blocked tickets and the cap, as JSON and as text', () => {
  const p = project({ extraConfig: { auto_retro: false, daily_budget_usd: 5 } });
  ticket(p, 'T-001', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/1', ci: 'green' });
  ticket(p, 'T-002', { title: 'Filter the export by date', status: 'needs-human', cost_usd: '1.87', budget_usd: '3.00', loop_count: '1' });
  setTicketSection(p, 'T-002', 'Gate results', '### Round 1\n- reviewer: PASS\n- security: PASS\n- qa: FAIL\nFindings:\n- [qa] major src/export.js:31, AC2 has no test, add one');
  setTicketSection(
    p,
    'T-002',
    'Needs human',
    'Question: budget reached: the session spent 1.8700 USD of the 3.00 USD left. Should the ticket get more budget? Recommended: Raise the budget: `factory/run.sh resume T-002 --budget 5`. Other options: Move AC3 to a new ticket with `factory/run.sh split T-002 --criteria AC3`, or close the PR.\n(run.sh, 2026-12-09T10:00:00Z)',
  );
  ticket(p, 'T-003', { status: 'needs-human' });
  setTicketSection(p, 'T-003', 'Needs human', 'The coder could not reach the database.\nLog: connect ECONNREFUSED 127.0.0.1:55432');
  ticket(p, 'T-004', { depends_on: '[T-001, T-003]' });
  writeFileSync(join(p.home, 'factory/usage.csv'), `${USAGE_HEADER}\nT-009,s9,coder,claude-opus-5-5,1,2,3,4,${today()}T01:00:00Z,${today()}T01:10:00Z,c9,0,5.000000\n`);

  const r = factory(p, ['inbox', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const { items, health } = JSON.parse(r.stdout);
  assert.deepEqual(items.map((i) => [i.kind, i.ticket]), [['cap', ''], ['needs-human', 'T-002'], ['needs-human', 'T-003'], ['review', 'T-001'], ['blocked', 'T-004']]);
  for (const item of items) assert.deepEqual(Object.keys(item), INBOX_KEYS, `${item.kind} ${item.ticket}: the contract keys, in order`);

  const t2 = items[1];
  assert.equal(t2.title, 'Filter the export by date');
  assert.equal(t2.question, 'budget reached: the session spent 1.8700 USD of the 3.00 USD left. Should the ticket get more budget?');
  assert.equal(t2.recommended, 'Raise the budget: `factory/run.sh resume T-002 --budget 5`.');
  assert.deepEqual(t2.options, ['Move AC3 to a new ticket with `factory/run.sh split T-002 --criteria AC3`.', 'Close the PR.']);
  assert.match(t2.reason, /^Question: budget reached[^]*\n\(run\.sh, 2026-12-09T10:00:00Z\)$/, 'reason is the full text');
  assert.deepEqual([t2.cost_usd, t2.budget_usd, t2.loop_count, t2.gate, t2.line, t2.status], [1.87, 3, 1, 'R1 PASS/PASS/FAIL/-', 'small', 'needs-human']);
  assert.deepEqual(t2.actions, [
    { label: 'Raise the budget to 5 USD and resume', command: 'factory/run.sh resume T-002 --budget 5' },
    { label: 'Move AC3 to a new ticket', command: 'factory/run.sh split T-002 --criteria AC3' },
  ]);

  const t3 = items[2];
  assert.deepEqual([t3.question, t3.recommended, t3.options], ['', '', []], 'an older free-text reason gets no made-up question');
  assert.equal(t3.reason, 'The coder could not reach the database.\nLog: connect ECONNREFUSED 127.0.0.1:55432');
  assert.deepEqual(t3.actions, [{ label: 'Resume with a note', command: 'factory/run.sh resume T-003 --note "<your answer>"' }]);

  assert.equal(items[3].pr, 'https://github.com/acme/pilot/pull/1');
  assert.deepEqual(items[3].actions, [
    { label: 'Review T-001', command: 'factory/run.sh review T-001' },
    { label: 'Merge T-001: you run it in a terminal', command: 'factory/run.sh approve T-001' },
  ]);
  assert.equal(items[4].reason, 'T-004 waits for T-001 (pr-open), T-003 (needs-human) to merge.');
  assert.deepEqual(items[4].actions, [{ label: 'Review T-001', command: 'factory/run.sh review T-001' }]);
  assert.match(items[0].question, /^The factory spent 5\.00 USD today \(UTC \d{4}-\d\d-\d\d\), at or over daily_budget_usd 5\.00 USD\./);
  assert.deepEqual([items[0].cost_usd, items[0].budget_usd, items[0].gate], [5, 5, '-']);
  assert.deepEqual([health.watcher, health.slots, health.cap_reached, health.base.ref, health.base.fallback], ['not running', 3, true, 'origin/main', false]);

  const text = factory(p, ['inbox']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^Inbox: 5 items\n/);
  assert.match(text.stdout, /\n2\. T-002 needs you: Filter the export by date\n {3}small, needs-human, 1\.87 of 3\.00 USD, loop 1, gate R1 PASS\/PASS\/FAIL\/-\n {3}Question: budget reached/);
  assert.match(text.stdout, /\n {3}- Raise the budget to 5 USD and resume: factory\/run\.sh resume T-002 --budget 5\n/);
  assert.match(text.stdout, /\n {3}The coder could not reach the database\.\n {3}Log: connect ECONNREFUSED/);
  assert.match(text.stdout, /\nHealth: watcher not running\. Spend today 5\.00 of 5\.00 USD\. Slots 0 of 3\. Host failures 0\. Base origin\/main\.$/m);
  assert.equal(factory(p, ['inbox', '--all']).status, 2, 'an unknown option is a usage error');
});

test('resume answers a needs-human ticket: budget, gate rounds, note, resolved reason, event and board, once, and never changes git', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001', { status: 'needs-human', cost_usd: '1.87', budget_usd: '1.50', loop_count: '3', lost_sessions: '2' });
  setTicketSection(p, 'T-001', 'Needs human', 'Question: the QC gate failed 3 rounds (loop_count 3). Can the coder fix the open findings at all? Recommended: Narrow AC2. Other options: Close it.');
  // T-002 has a PR and the base moved past its branch. T-003 has a PR on a branch that holds the base.
  run('git', ['branch', 'factory/T-002'], p.home);
  run('git', ['branch', 'factory/T-003'], p.home);
  ticket(p, 'T-002', { status: 'needs-human', pr: 'https://github.com/acme/pilot/pull/2' });
  pushFromClone(p, { 'docs/moved.md': 'the base moved\n' }, 'docs: move the base');
  run('git', ['fetch', '-q', 'origin'], p.home);
  run('git', ['branch', '-f', 'factory/T-003', 'origin/main'], p.home);
  ticket(p, 'T-003', { status: 'needs-human', pr: 'https://github.com/acme/pilot/pull/3' });
  const before = gitState(p);
  const file = join(p.home, 'factory/tickets/T-001.md');

  let r = factory(p, ['resume', 'T-001', '--note', 'go on']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /T-001 has spent 1\.87 USD of budget_usd 1\.50, so a session would stop at once\. Give it more: factory\/run\.sh resume T-001 --budget 4\./);
  r = factory(p, ['resume', 'T-001', '--budget', '5']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /loop_count 3[^]*factory\/run\.sh resume T-001 --reset-loops --note "<what to change>"/);
  for (const args of [['--budget', '5', '--add-budget', '1'], ['--budget', 'lots'], ['--note', ''], ['--frobnicate']]) assert.equal(factory(p, ['resume', 'T-001', ...args]).status, 2, args.join(' '));
  assert.equal(factory(p, ['resume', 'T-001', '--budget', '5', '--reset-loops'], { FACTORY_TICKET: 'T-001' }).status, 2, 'a session cannot resume itself');
  assert.equal(field(p, 'T-001', 'status'), 'needs-human', 'a refused resume changes nothing');

  const args = ['resume', 'T-001', '--budget', '5', '--reset-loops', '--note', 'Answer the qa findings of round 3: add the missing AC2 test.'];
  r = factory(p, args);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^T-001 resumed: status needs-human -> ready, budget_usd 1\.50 -> 5\.00, loop_count 3 -> 0, lost_sessions 2 -> 0\. The next session reads your note first\./);
  assert.deepEqual(['status', 'budget_usd', 'loop_count', 'lost_sessions'].map((key) => field(p, 'T-001', key)), ['ready', '5.00', '0', '0']);
  const text = readFileSync(file, 'utf8');
  assert.match(section(text, 'Work log'), /^- person (\S+): Answer the qa findings of round 3: add the missing AC2 test\.\n- run\.sh \1: resumed by a person \[[0-9a-f]{12}\]: status needs-human -> ready, budget_usd 1\.50 -> 5\.00, loop_count 3 -> 0, lost_sessions 2 -> 0\.$/);
  assert.match(section(text, 'Needs human'), /^Resolved \S+: see the Work log\.$/);
  assert.ok(eventsOf(p).some((e) => e.event === 'resumed' && e.ticket === 'T-001' && e.status === 'ready'));
  assert.match(readFileSync(join(p.home, 'factory/BOARD.md'), 'utf8'), /## To Do \(\d\)\n\n[^]*\[\[T-001\]\]/);

  r = factory(p, args);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already resumed that way[^]*Nothing changed\./);
  assert.equal(readFileSync(file, 'utf8'), text, 'the same resume twice changes nothing');

  assert.equal(factory(p, ['resume', 'T-002', '--note', 'The reviewer is right.']).status, 0);
  assert.equal(field(p, 'T-002', 'status'), 'stale', 'a PR whose base moved goes to stale, so run.sh rebases it');
  assert.equal(factory(p, ['resume', 'T-003']).status, 0);
  assert.equal(field(p, 'T-003', 'status'), 'ready', 'a PR branch that holds the base goes to ready');

  ticket(p, 'T-004', { status: 'running' });
  r = factory(p, ['resume', 'T-004']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /T-004 is running: a session works on it now/);
  ticket(p, 'T-005', { status: 'pr-open', pr: '"local: factory/logs/T-005-pr.md"' });
  assert.equal(factory(p, ['resume', 'T-005']).status, 1, 'an open PR goes back only with a note that says what to change');
  assert.equal(factory(p, ['resume', 'T-005', '--note', 'Rename the flag to --since.']).status, 0);
  assert.equal(field(p, 'T-005', 'status'), 'ready');
  assert.equal(gitState(p), before, 'resume only reads git');
});

test('split moves criteria into a new follow-up ticket and prints its id, once, and keeps at least one criterion', () => {
  const p = project({ extraConfig: { budgets_usd: { feature: 5, small: 2, bug: 2.5 } } });
  ticket(p, 'T-002', { title: 'Filter the export by date', status: 'needs-human', line: 'feature', files_expected: '[src/export.js]' });
  setTicketSection(p, 'T-002', 'Request', 'Filter the CSV export by a date range.');
  setTicketSection(p, 'T-002', 'Acceptance criteria', '- [ ] AC1: the export takes from and to dates\n- [x] AC2: the range keeps the time zone\n  across midnight\n- [ ] AC3: the browser shows the date picker');
  setTicketSection(p, 'T-002', 'Knowledge used', '- [[dates]]: store UTC, show local time');
  ticket(p, 'T-007', { status: 'done' });
  copyFileSync(join(p.home, 'factory/tickets/T-007.md'), join(p.home, 'factory/archive/T-007.md'));
  rmSync(join(p.home, 'factory/tickets/T-007.md'));
  const reason = 'Question: AC3 needs a browser test runner, and the project has none. Who adds Playwright? Recommended: Add Playwright, then run `factory/run.sh resume T-008`. Other options: Drop AC3.';
  const args = ['split', 'T-002', '--criteria', 'AC2,ac3', '--status', 'needs-human', '--reason', reason];

  const r = factory(p, args);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'T-008\n', 'the next id after the archive too, alone on stdout');
  assert.match(r.stderr, /T-008 holds AC2, AC3 of T-002: line small, status needs-human, budget_usd 2\.00, depends on T-002\./);
  const made = ticketText(p, 'T-008');
  assert.deepEqual(
    ['id', 'title', 'line', 'status', 'depends_on', 'files_expected', 'budget_usd', 'loop_count', 'cost_usd', 'pr'].map((key) => field(p, 'T-008', key)),
    ['T-008', 'Filter the export by date (follow-up: AC2, AC3)', 'small', 'needs-human', '[T-002]', '[]', '2.00', '0', '0', ''],
  );
  assert.equal(section(made, 'Acceptance criteria'), '- [ ] AC1: the range keeps the time zone (was T-002 AC2)\n  across midnight\n- [ ] AC2: the browser shows the date picker (was T-002 AC3)');
  assert.match(section(made, 'Request'), /^Split from T-002 \(Filter the export by date\) by a person on \S+\.\n\nThe request of T-002:\nFilter the CSV export by a date range\.$/);
  assert.equal(section(made, 'Knowledge used'), '- [[dates]]: store UTC, show local time');
  assert.equal(section(made, 'Needs human').split('\n')[0], reason);
  const source = ticketText(p, 'T-002');
  assert.equal(section(source, 'Acceptance criteria'), '- [ ] AC1: the export takes from and to dates');
  assert.match(section(source, 'Work log'), /- run\.sh \S+: split by a person: AC2, AC3 moved to T-008\.$/);
  assert.equal(field(p, 'T-002', 'status'), 'needs-human', 'the source keeps its status: a person resumes it');
  assert.match(readFileSync(join(p.home, 'factory/BOARD.md'), 'utf8'), /\[\[T-008\]\]/);
  assert.ok(eventsOf(p).some((e) => e.event === 'split' && e.ticket === 'T-002' && /AC2, AC3 moved to T-008/.test(e.detail)));

  const again = factory(p, args);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, 'T-008\n');
  assert.ok(!existsSync(join(p.home, 'factory/tickets/T-009.md')), 'the same split twice makes one ticket');
  assert.equal(ticketText(p, 'T-002'), source);

  let refused = factory(p, ['split', 'T-002', '--criteria', 'AC1']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /T-002 would keep no criterion/);
  refused = factory(p, ['split', 'T-002', '--criteria', 'AC9']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /AC9 is not in the acceptance criteria of T-002\. It has AC1\./);
  for (const bad of [['--criteria', 'AC1', '--status', 'needs-human'], ['--criteria', 'AC1', '--reason', 'Please look at it.'], ['--criteria', 'first'], ['--criteria', 'AC1', '--line', 'epic']]) {
    assert.equal(factory(p, ['split', 'T-002', ...bad]).status, 2, bad.join(' '));
  }
  assert.equal(factory(p, ['split', 'T-002', '--criteria', 'AC1'], { FACTORY_TICKET: 'T-002' }).status, 2, 'a session cannot split its own ticket');
});

test('review shows a local PR with its description, gate, diffstat and the commands a person runs; a host PR shows its URL and the gate', () => {
  const p = project();
  ticket(p, 'T-001', { title: 'Add the date filter' });
  assert.equal(factory(p, ['sequential', '--local']).status, 0);
  assert.equal(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8').match(/^pr:.*$/m)[0], 'pr: "local: factory/logs/T-001-pr.md"', 'the session wrote the value quoted');
  setTicketSection(
    p,
    'T-001',
    'Gate results',
    '### Round 1\n- reviewer: PASS\n- security: PASS\n- qa: FAIL\nFindings:\n- [qa] major src/a.js:3, AC2 has no test, add one\n\n### Round 2\n- reviewer: PASS\n- security: PASS\n- qa: PASS\n- po: ACCEPT\nFindings: none',
  );
  const tree = join(p.base, 'factory-worktrees/pilot/T-001');
  const before = gitState(p);
  const r = factory(p, ['review', 'T-001']);
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout;
  assert.match(out, /^T-001: Add the date filter\nstatus pr-open, line small, 0\.00 of 1\.00 USD, loop_count 0\n/);
  assert.match(out, /PR description \(factory\/logs\/T-001-pr\.md\):\n## T-001\nWhat changed and why\.\n/);
  assert.match(out, /Gate:\n {2}Round 1: reviewer PASS, security PASS, qa FAIL, po -\n {4}findings:\n {4}- \[qa\] major src\/a\.js:3, AC2 has no test, add one\n {2}Round 2: reviewer PASS, security PASS, qa PASS, po ACCEPT\n {4}open findings: none\n/);
  assert.match(out, /Changes against origin\/main:\n {2}T-001\.txt \| 1 \+\n {2}1 file changed, 1 insertion\(\+\)\n/);
  for (const line of [`  git -C ${p.home} diff origin/main...factory/T-001`, `  cd ${tree}`, 'Merge it with one command:', '  factory/run.sh approve T-001', 'Or merge it by hand:', `  git -C ${p.home} switch main`, `  git -C ${p.home} merge --no-ff factory/T-001`, `  git -C ${p.home} push origin main`, '  factory/run.sh resume T-001 --note "<what to change>"']) {
    assert.ok(out.split('\n').includes(line), line);
  }
  assert.equal(gitState(p), before, 'review merges nothing');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.match(readFileSync(join(p.home, 'factory/BOARD.md'), 'utf8'), /\| local: factory\/logs\/T-001-pr\.md \|/, 'the board shows the PR without quotes');
  assert.match(factory(p, ['status']).stdout, /T-001 +small +pr-open .* local: factory\/logs\/T-001-pr\.md$/m);

  ticket(p, 'T-002', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/2', ci: 'green' });
  const host = factory(p, ['review', 'T-002']);
  assert.equal(host.status, 0, host.stderr);
  assert.match(host.stdout, /, CI green\n\nPR: https:\/\/github\.com\/acme\/pilot\/pull\/2\n\nGate:\n {2}no gate round recorded\.\n {2}Recorded verdicts: no recorded reviewer, security, qa or po verdict for commit none: no gate of this ticket was recorded\.\n\nMerge it with one command:\n {2}factory\/run\.sh approve T-002\nIt checks the gate and CI, runs the full test command on the merge result/);
  ticket(p, 'T-003');
  const none = factory(p, ['review', 'T-003']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /T-003 has no PR yet: its status is ready\./);
  assert.equal(factory(p, ['review']).status, 2);
});

test('a local PR a person merged marks the ticket merged, releases its dependent and makes the other local PR stale, with an origin and without one', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  ticket(p, 'T-001');
  ticket(p, 'T-003');
  assert.equal(factory(p, ['sequential', '--local']).status, 0);
  ticket(p, 'T-002', { depends_on: '[T-001]' });
  assert.equal(factory(p, ['status']).status, 0);
  assert.deepEqual(['T-001', 'T-003'].map((id) => field(p, id, 'status')), ['pr-open', 'pr-open'], 'an unmerged local PR stays open');
  // The person merges the way review prints it, and pushes.
  run('git', ['merge', '--no-ff', '-q', '-m', 'Merge factory/T-001', 'factory/T-001'], p.home);
  run('git', ['push', '-q', 'origin', 'main'], p.home);
  const r = factory(p, ['sequential', '--local']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.ok(eventsOf(p).some((e) => e.event === 'merged' && e.ticket === 'T-001' && e.detail === 'factory/T-001 is in origin/main'));
  assert.match(ticketText(p, 'T-003'), /stale after T-001 merged/);
  assert.match(ticketText(p, 'T-003'), /rebased onto origin\/main\./, 'the stale local ticket was rebased');
  assert.deepEqual(calls(p).filter((c) => c.start).map((c) => c.id).slice(2).sort(), ['T-002', 'T-003'], 'the dependent and the stale ticket ran');

  const q = project({ extraConfig: { auto_retro: false } });
  run('git', ['remote', 'remove', 'origin'], q.home);
  ticket(q, 'T-001');
  assert.equal(factory(q, ['sequential', '--local']).status, 0);
  assert.equal(calls(q)[0].base, 'main', 'without an origin the local branch is the base');
  ticket(q, 'T-002', { depends_on: '[T-001]' });
  run('git', ['merge', '--no-ff', '-q', '-m', 'Merge factory/T-001', 'factory/T-001'], q.home);
  const inbox = JSON.parse(factory(q, ['inbox', '--json']).stdout);
  assert.equal(field(q, 'T-001', 'status'), 'merged');
  assert.deepEqual(inbox.items, [], 'nothing waits: T-002 may start');
});

test('while the default branch has no factory/run.sh, tickets start from the local factory/init branch, and status shows it', () => {
  const p = project({ extraConfig: { auto_retro: false } });
  run('git', ['branch', 'factory/init'], p.home);
  // The default branch on the host has no factory files yet: the init PR is not merged.
  const clone = join(p.base, 'host-clone');
  run('git', ['clone', '-q', join(p.base, 'origin.git'), clone], p.base);
  run('git', ['-c', 'user.email=h@example.com', '-c', 'user.name=h', 'rm', '-q', '-r', 'factory'], clone);
  run('git', ['-c', 'user.email=h@example.com', '-c', 'user.name=h', 'commit', '-q', '-m', 'chore: main before the init'], clone);
  run('git', ['push', '-q', 'origin', 'main'], clone);
  ticket(p, 'T-001');
  const r = factory(p, ['sequential']);
  assert.equal(r.status, 0, r.stderr);
  const first = calls(p).find((c) => c.id === 'T-001' && c.start);
  assert.equal(first.base, 'factory/init');
  assert.ok(existsSync(join(first.cwd, 'factory/run.sh')), 'the worktree holds the factory files');
  assert.equal(r.stdout.match(/origin\/main has no factory\/run\.sh yet: tickets start from the local branch factory\/init until the init is merged/g)?.length, 1, 'logged once');
  assert.match(factory(p, ['status']).stdout, /\n {2}base: +factory\/init \(fallback: origin\/main has no factory\/run\.sh until the init is merged\)\n/);
  assert.equal(JSON.parse(factory(p, ['inbox', '--json']).stdout).health.base.fallback, true);

  ticket(p, 'T-002');
  assert.equal(factory(p, ['sequential'], { FACTORY_BASE_BRANCH: 'main' }).status, 0);
  assert.equal(calls(p).find((c) => c.id === 'T-002' && c.start).base, 'origin/main', 'FACTORY_BASE_BRANCH turns the fallback off');

  run('git', ['push', '-q', '-f', 'origin', 'factory/init:main'], p.home);
  ticket(p, 'T-003');
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.equal(calls(p).find((c) => c.id === 'T-003' && c.start).base, 'origin/main', 'after the init merged, tickets start from the default branch');
  assert.match(factory(p, ['status']).stdout, /\n {2}base: +origin\/main\n/);
});

test('session rules allow the fast, targeted and typecheck commands of config.json, and deny resume and split', () => {
  const commands = {
    install: '',
    test: 'true',
    test_fast: 'npm run test:pure -w backend',
    test_targeted: ['npm run test:pure -w backend -- *', 'Bash(npm run test:unit -w frontend -- *)'],
    typecheck: ['npm run typecheck -w backend', 'npm run typecheck -w frontend'],
    lint: '',
    build: '',
  };
  const p = project({ extraConfig: { commands } });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const { allow, deny } = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-001.settings.json'), 'utf8')).permissions;
  for (const rule of [
    'Bash(npm run test:pure -w backend)',
    'Bash(npm run test:pure -w backend *)',
    'Bash(npm run test:pure -w backend -- *)',
    'Bash(npm run test:unit -w frontend -- *)',
    'Bash(npm run typecheck -w backend)',
    'Bash(npm run typecheck -w frontend *)',
  ]) {
    assert.ok(allow.includes(rule), rule);
  }
  for (const rule of ['Bash(factory/run.sh resume *)', 'Bash(factory/run.sh split *)', `Bash(${p.home}/factory/run.sh resume *)`]) assert.ok(deny.includes(rule), rule);
});

test('the needs-human reasons run.sh writes and the ticket skill asks for name the commands a person runs, never a hand edit', () => {
  const source = readFileSync(join(plugin, 'templates/run.sh'), 'utf8');
  assert.doesNotMatch(source, /set (status|loop_count|lost_sessions) to|Raise budget_usd in the ticket/, 'no reason asks a person to edit the ticket');
  const usageHook = readFileSync(join(plugin, 'hooks/usage.mjs'), 'utf8');
  assert.match(usageHook, /factory\/run\.sh resume \$\{ticket\} --budget \$\{suggested\}/);
  const skill = readFileSync(join(plugin, 'skills/ticket/SKILL.md'), 'utf8');
  for (const text of ['factory/run.sh resume <id> --budget <usd>', 'factory/run.sh resume <id> --reset-loops --note', 'factory/run.sh split <id> --criteria AC<n>', '- person <time>: <note>', 'acted on the person note of <note time>', 'commands.test_fast']) {
    assert.ok(skill.includes(text), text);
  }
  assert.doesNotMatch(skill, /set status to ready|set loop_count to 0/);
});
