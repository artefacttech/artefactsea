import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { NOTIFY, branch, eventsOf, factory, field, localPr, notified, plugin, project, run, setSection, ticket, ticketText } from './fixtures/factory-project.mjs';

// run.sh env need: the ladder against a fake docker, the record and its release, the question for a person, the
// slot env in the merge-result test, the learned need at the next slot start, and the hold of "cannot test here".
// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const test = (name, fn) => nodeTest(name, { timeout: 180000 }, fn);

// A docker that keeps its containers and compose projects in a JSON file and records every call. "up": false is a
// daemon that does not run.
const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const file = process.env.FAKE_DOCKER_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args);
let out = '';
let err = '';
const at = (flag) => args[args.indexOf(flag) + 1];
if (!state.up) err = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';
else if (args[0] === 'info') out = '27.0.0';
else if (args[0] === 'inspect') state.containers[args.at(-1)] ? (out = String(state.containers[args.at(-1)].running)) : (err = 'Error: No such object');
else if (args[0] === 'rm') state.containers[args.at(-1)] ? delete state.containers[args.at(-1)] : (err = 'Error response from daemon: No such container: ' + args.at(-1));
else if (args[0] === 'run') state.containers[at('--name')] = { running: true, args };
else if (args[0] === 'ps') out = state.projects[args.find((a) => a.startsWith('label=')).split('=').at(-1)] ? 'c0ffee' : '';
else if (args[0] === 'compose' && args.includes('up')) state.projects[at('-p')] = { args, override: fs.readFileSync(args[args.lastIndexOf('-f') + 1], 'utf8') };
else if (args[0] === 'compose' && args.includes('down')) delete state.projects[at('-p')];
fs.writeFileSync(file, JSON.stringify(state));
if (out) console.log(out);
if (err) console.error(err);
process.exit(err ? 1 : 0);
`;

function withDocker(p, { up = true } = {}) {
  const state = join(p.base, 'docker-state.json');
  writeFileSync(state, JSON.stringify({ up, containers: {}, projects: {}, calls: [] }));
  writeFileSync(join(p.bin, 'docker'), FAKE_DOCKER);
  chmodSync(join(p.bin, 'docker'), 0o755);
  return state;
}

const dockerState = (p) => JSON.parse(readFileSync(join(p.base, 'docker-state.json'), 'utf8'));
const calls = (p, verb) => dockerState(p).calls.filter((c) => c[0] === verb);
const services = (p) => JSON.parse(readFileSync(join(p.home, 'factory/.sessions/services.json'), 'utf8'));
const env = (p, extra = {}) => ({ FAKE_DOCKER_STATE: join(p.base, 'docker-state.json'), ...extra });
const need = (p, kind, id = 'T-001', extra = {}) => factory(p, ['env', 'need', kind], env(p, { FACTORY_TICKET: id, ...extra }));

// The record run.sh writes for a running session: this test process stands for the session, so run.sh runs below it.
function session(p, id, { slot = 1, pid = process.pid } = {}) {
  mkdirSync(join(p.home, 'factory/.sessions'), { recursive: true });
  writeFileSync(join(p.home, 'factory/.sessions', `${id}.json`), JSON.stringify({ id, kind: 'ticket', ticket: id, pid, start: null, slot }));
}

function commit(p, files) {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(p.home, path), content);
  run('git', ['add', '-A'], p.home);
  run('git', ['commit', '-q', '-m', 'chore: services'], p.home);
}

const containerOf = (p, slot, kind) => Object.keys(dockerState(p).containers).find((name) => name.endsWith(`-${kind}-slot${slot}`));

test('docker: the first request starts one container on the slot port, records and learns it; the second reuses it', () => {
  const p = project();
  withDocker(p);
  ticket(p, 'T-001', { status: 'running' });
  branch(p, 'T-001', {});
  session(p, 'T-001');

  const first = need(p, 'postgres');
  assert.equal(first.status, 0, first.stderr);
  const url = 'DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:23101/app';
  assert.equal(first.stdout.split('\n')[0], url);
  assert.match(first.stdout, /^postgres runs in Docker on 127\.0\.0\.1:23101 for slot 1: put that line in front of the test command, as in `DATABASE_URL=\S+ true`\.$/m);
  assert.match(first.stdout, /^Each slot start of this project now provisions postgres on this machine\. A person makes it permanent with "services": \["postgres"\] in factory\/config\.json\.$/m);
  const [started] = calls(p, 'run');
  assert.match(started.join(' '), /^run -d --name factory-pilot-[0-9a-f]{6}-postgres-slot1 -p 127\.0\.0\.1:23101:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=app postgres:16-alpine$/);
  const state = services(p);
  assert.deepEqual(state.learned, ['postgres']);
  assert.equal(state.services.length, 1);
  const [record] = state.services;
  assert.deepEqual({ ...record, started_at: Boolean(record.started_at) }, {
    ticket: 'T-001', slot: 1, kind: 'postgres', how: 'docker', host: '127.0.0.1', port: 23101,
    env: { DATABASE_URL: url.slice('DATABASE_URL='.length) }, started_at: true, stop: { container: containerOf(p, 1, 'postgres') },
  });
  assert.equal(readFileSync(join(p.worktrees, 'T-001/.env'), 'utf8'), `PORT=3101\n${url}\n`, 'the slot env file has it for the tests and the commit guard');

  const second = need(p, 'postgres');
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout.split('\n')[0], url);
  assert.doesNotMatch(second.stdout, /Each slot start/);
  assert.equal(calls(p, 'run').length, 1, 'the second request started nothing');
  assert.deepEqual(services(p).services, state.services);
});

test('existing: a server that listens where a slot_env line points is reported, and nothing starts or is learned', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  try {
    const port = server.address().port;
    const p = project({ config: { slot_env: [`DATABASE_URL=postgres://dev:dev@localhost:${port}/dev`] } });
    withDocker(p);
    ticket(p, 'T-001', { status: 'running' });
    session(p, 'T-001');
    const r = need(p, 'postgres');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.split('\n')[0], `DATABASE_URL=postgres://dev:dev@localhost:${port}/dev`);
    assert.match(r.stdout, new RegExp(`^postgres already runs on localhost:${port} for slot 1: put that line in front of the test command`, 'm'));
    assert.deepEqual(dockerState(p).calls.filter((c) => c[0] !== 'info'), [], 'no container, no compose project');
    assert.deepEqual(services(p).learned, []);
    assert.equal(services(p).services[0].stop, null, 'run.sh never stops a server it did not start');
  } finally {
    server.close();
  }
});

test('a server an env example names, such as a person\'s own database, is never taken: the slot gets its own, under the example\'s variable name', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  try {
    const port = server.address().port;
    const p = project();
    withDocker(p);
    commit(p, { '.env.example': `DB_URL=postgres://dev:dev@localhost:${port}/dev\n` });
    ticket(p, 'T-001', { status: 'running' });
    session(p, 'T-001');
    const r = need(p, 'postgres');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout.split('\n')[0], /^DB_URL=postgresql:\/\/postgres:postgres@127\.0\.0\.1:\d+\/app$/);
    assert.doesNotMatch(r.stdout, new RegExp(`:${port}\\b`), 'the example\'s server is not handed to the tests');
    assert.equal(calls(p, 'run').length, 1, 'a container of the slot\'s own started');
    assert.equal(services(p).services[0].how, 'docker');
  } finally {
    server.close();
  }
});

test('compose: the compose service of the main checkout runs per slot with its own project and port, and cleanup takes it down', () => {
  const p = project();
  withDocker(p);
  commit(p, { 'docker-compose.yml': 'services:\n  db:\n    image: postgres:15\n    container_name: pilot-db\n    environment:\n      POSTGRES_PASSWORD: secret\n    ports:\n      - "5432:5432"\n' });
  ticket(p, 'T-001', { status: 'running' });
  session(p, 'T-001', { slot: 2 });
  const r = need(p, 'postgres');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'DATABASE_URL=postgresql://postgres:secret@127.0.0.1:23102/app');
  const [up] = calls(p, 'compose');
  const project_ = up[up.indexOf('-p') + 1];
  assert.match(project_, /^factory-pilot-[0-9a-f]{6}-postgres-slot2$/);
  assert.deepEqual(up.slice(up.indexOf('up')), ['up', '-d', '--no-deps', '--no-build', 'db']);
  assert.equal(up[up.indexOf('-f') + 1], join(p.home, 'docker-compose.yml'), 'the main checkout\'s file, never the worktree\'s');
  const override = dockerState(p).projects[project_].override;
  assert.match(override, /^services:\n  "db":\n    ports: !override\n      - "127\.0\.0\.1:23102:5432"\n/);
  for (const reset of ['container_name: !reset null', 'network_mode: !reset null', 'privileged: !reset null', 'volumes: !reset []', 'cap_add: !reset []', 'devices: !reset []']) {
    assert.ok(override.includes(`\n    ${reset}\n`), `the slot's copy shares nothing with the host or your stack: ${reset}`);
  }
  assert.ok(override.endsWith('    environment:\n      POSTGRES_DB: "app"\n'));
  assert.equal(services(p).services[0].how, 'compose');

  writeFileSync(join(p.home, 'factory/tickets/T-001.md'), ticketText(p, 'T-001').replace(/^status:.*$/m, 'status: merged'));
  const clean = factory(p, ['cleanup'], env(p));
  assert.equal(clean.status, 0, clean.stderr);
  assert.ok(calls(p, 'compose').some((c) => c.join(' ') === `compose -p ${project_} down -v`), 'the project and its volumes are gone');
  assert.deepEqual(dockerState(p).projects, {});
  assert.deepEqual(services(p).services, []);
  assert.ok(!existsSync(join(p.home, 'factory/.sessions/services', `${project_}.compose.yml`)));
});

test('propose: with Docker down and no local mysql the ticket is needs-human with the exact command, and the session end notifies', () => {
  const p = project({ config: { notify_command: NOTIFY } });
  withDocker(p, { up: false });
  ticket(p, 'T-001');
  // A session that asks for mysql once its record exists, then ends.
  writeFileSync(
    join(p.bin, 'claude'),
    `#!/usr/bin/env node
const fs = require('fs');
const { spawnSync } = require('child_process');
const record = process.env.FACTORY_HOME + '/factory/.sessions/' + process.env.FACTORY_TICKET + '.json';
for (let i = 0; i < 100 && !fs.existsSync(record); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
const r = spawnSync(process.env.FACTORY_HOME + '/factory/run.sh', ['env', 'need', 'mysql'], { encoding: 'utf8' });
fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }));
`,
  );
  const r = factory(p, ['sequential', '--local'], env(p));
  assert.equal(r.status, 0, r.stderr);
  const asked = JSON.parse(readFileSync(p.log, 'utf8'));
  assert.equal(asked.status, 1, asked.stderr);
  assert.match(asked.stderr, /mysql cannot start here: Docker is installed but not running\. T-001 is needs-human now with that question\. Stop the session\./);
  const command = process.platform === 'darwin' ? 'open -a Docker' : 'sudo systemctl start docker';
  const line =
    'Question: The tests of T-001 need a mysql server, and none can start here: Docker is installed but not running. How should they reach mysql? ' +
    `Recommended: Run \`${command}\`, then \`factory/run.sh resume T-001\`. The next session asks for mysql again. ` +
    'Other options: `factory/run.sh resume T-001 --note "cannot test here"`: the session goes on without mysql, names the criteria it could not test, and the merge waits for your approve.';
  assert.equal(field(p, 'T-001', 'status'), 'needs-human');
  assert.ok(ticketText(p, 'T-001').includes(`## Needs human\n${line}\n(run.sh env need, `));
  assert.deepEqual(notified(p).filter((n) => n.startsWith('needs-human|')), [`needs-human|T-001|${line}`], 'one notification, from the session end');
  assert.deepEqual(dockerState(p).calls.map((c) => c[0]), ['info'], 'it asked whether Docker runs, and installed and started nothing');
  const inbox = JSON.parse(factory(p, ['inbox', '--json'], env(p)).stdout).items.find((i) => i.ticket === 'T-001');
  assert.deepEqual(inbox.actions.map((a) => a.command), ['factory/run.sh resume T-001', 'factory/run.sh resume T-001 --note "cannot test here"']);
});

// A postgres installation for the local step: initdb, pg_ctl and psql record their calls. pg_ctl start runs a server
// that listens on the port and writes postmaster.pid as postgres does, and stops on SIGINT, postgres's fast shutdown.
const FAKE_POSTGRES = {
  initdb: `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const dir = args[args.indexOf('-D') + 1];
const from = args.find((a) => a.startsWith('--pwfile=')).slice('--pwfile='.length);
const password = fs.readFileSync(from, 'utf8').trim();
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(process.env.FAKE_PG_LOG, JSON.stringify({ tool: 'initdb', args, password }) + '\\n');
`,
  pg_ctl: `#!/usr/bin/env node
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_PG_LOG, JSON.stringify({ tool: 'pg_ctl', args }) + '\\n');
const dir = args[args.indexOf('-D') + 1];
const port = Number(/-p (\\d+)/.exec(args[args.indexOf('-o') + 1])[1]);
spawn(process.execPath, [__dirname + '/postgres-server.js', dir, String(port)], { detached: true, stdio: 'ignore' }).unref();
const probe = () => net.connect(port, '127.0.0.1').on('connect', () => process.exit(0)).on('error', () => setTimeout(probe, 50));
probe();
`,
  psql: `#!/usr/bin/env node
require('fs').appendFileSync(process.env.FAKE_PG_LOG, JSON.stringify({ tool: 'psql', args: process.argv.slice(2), password: process.env.PGPASSWORD ?? null }) + '\\n');
`,
  'postgres-server.js': `const [dir, port] = process.argv.slice(2);
require('fs').writeFileSync(dir + '/postmaster.pid', process.pid + '\\n' + dir + '\\n');
require('net').createServer().listen(Number(port), '127.0.0.1');
process.on('SIGINT', () => process.exit(0));
`,
};

test('local: without Docker an installed postgres runs per slot from factory/.sessions, with a locked superuser, and cleanup stops it', () => {
  const p = project();
  withDocker(p, { up: false });
  const log = join(p.base, 'pg-calls.jsonl');
  for (const [name, text] of Object.entries(FAKE_POSTGRES)) {
    writeFileSync(join(p.bin, name), text);
    chmodSync(join(p.bin, name), 0o755);
  }
  ticket(p, 'T-001', { status: 'running' });
  session(p, 'T-001');
  const r = need(p, 'postgres', 'T-001', { FAKE_PG_LOG: log });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'DATABASE_URL=postgresql://factory:factory@127.0.0.1:23101/app');
  assert.match(r.stdout, /^postgres runs as a local instance on 127\.0\.0\.1:23101 for slot 1/m);
  const dir = join(p.home, 'factory/.sessions/services/postgres-slot1');
  const [record] = services(p).services;
  assert.deepEqual([record.how, record.stop], ['local', { dir }]);
  const pgCalls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const [init, start, psql] = pgCalls;
  assert.equal(init.args.find((a) => a.startsWith('--pwfile=')), '--pwfile=/dev/stdin', 'the password never touches a file');
  assert.match(init.password, /^[0-9a-f-]{36}$/);
  assert.deepEqual(start.args.slice(-2), ['-p 23101 -c listen_addresses=127.0.0.1 -c unix_socket_directories=\'\'', 'start']);
  assert.equal(psql.password, init.password);
  assert.deepEqual(psql.args.filter((a, i) => psql.args[i - 1] === '-c'), ["CREATE ROLE factory LOGIN CREATEDB PASSWORD 'factory'", 'CREATE DATABASE app OWNER factory', 'ALTER ROLE postgres PASSWORD NULL']);
  const pid = Number(readFileSync(join(dir, 'postmaster.pid'), 'utf8').split('\n')[0]);
  try {
    writeFileSync(join(p.home, 'factory/tickets/T-001.md'), ticketText(p, 'T-001').replace(/^status:.*$/m, 'status: merged'));
    assert.equal(factory(p, ['cleanup'], env(p)).status, 0);
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the local postgres stopped');
    assert.ok(!existsSync(dir), 'its data went with it');
    assert.deepEqual(services(p).services, []);
  } finally {
    try {
      process.kill(pid, 'SIGINT');
    } catch {}
  }
});

test('env need refuses an unknown kind, extra words, a call outside a session and a call for a session it does not run below', () => {
  const p = project();
  withDocker(p);
  ticket(p, 'T-001', { status: 'running' });
  ticket(p, 'T-002', { status: 'running' });
  session(p, 'T-001');
  const unknown = need(p, 'postgresql');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /"postgresql" is no service run\.sh can start: it starts postgres, mysql, redis, mongo\. Do not try again: ask a person with needs-human/);
  assert.equal(need(p, 'postgres; touch /tmp/x').status, 2);
  const extra = factory(p, ['env', 'need', 'postgres', 'T-002'], env(p, { FACTORY_TICKET: 'T-001' }));
  assert.equal(extra.status, 2);
  assert.match(extra.stderr, /usage: factory\/run\.sh env need <kind>/);
  const outside = factory(p, ['env', 'need', 'postgres'], env(p));
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /env need runs inside a ticket session/);
  const other = need(p, 'postgres', 'T-002');
  assert.equal(other.status, 2);
  assert.match(other.stderr, /no running session of T-002 started this command/);
  // T-002's session runs, but not above this command: another process asks in its name.
  const sleeper = spawn('sleep', ['30']);
  try {
    session(p, 'T-002', { slot: 2, pid: sleeper.pid });
    assert.equal(need(p, 'postgres', 'T-002').status, 2);
  } finally {
    sleeper.kill();
  }
  assert.deepEqual(dockerState(p).calls, [], 'no refused request reached Docker');
  assert.ok(!existsSync(join(p.home, 'factory/.sessions/services.json')));
});

test('the merge-result test gets the needed service in its own slot, by env and env file, and the merge releases every service of the ticket', () => {
  // Slot 5 is the merge slot of 3 ticket slots: app port 3105, postgres 23105.
  const merged = 'postgresql://postgres:postgres@127.0.0.1:23105/app';
  const p = project({ testCommand: `test "$DATABASE_URL" = "${merged}" && grep -qx "DATABASE_URL=${merged}" .env` });
  withDocker(p);
  localPr(p, 'T-001', { 'src/a.js': 'export const a = 1;\n' });
  session(p, 'T-001');
  assert.equal(need(p, 'postgres').status, 0);
  const ticketContainer = containerOf(p, 1, 'postgres');
  // The session ended: a person approves.
  writeFileSync(join(p.home, 'factory/.sessions/T-001.json'), '{}');
  const r = factory(p, ['approve', 'T-001'], env(p));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  const runs = calls(p, 'run').map((c) => c[c.indexOf('--name') + 1]);
  assert.deepEqual(runs.map((name) => name.replace(/-[0-9a-f]{6}-/, '-x-')), ['factory-pilot-x-postgres-slot1', 'factory-pilot-x-postgres-slot5']);
  assert.ok(calls(p, 'rm').some((c) => c.at(-1) === runs[1] && c.includes('-v')), 'the merge slot\'s container went after the test');
  assert.ok(calls(p, 'rm').some((c) => c.at(-1) === ticketContainer), 'the merge released the ticket\'s container');
  assert.deepEqual(dockerState(p).containers, {});
  assert.deepEqual(services(p).services, []);
  assert.deepEqual(services(p).learned, ['postgres'], 'the project still needs postgres');
  assert.ok(eventsOf(p).some((e) => e.event === 'env-stopped' && e.ticket === 'T-001' && /slot 1/.test(e.detail)));
});

test('the next slot start removes what another ticket left in the slot, provisions a learned need up front, and the baseline gets it', () => {
  const p = project({ testCommand: 'test "$DATABASE_URL" = "postgresql://postgres:postgres@127.0.0.1:23101/app"' });
  withDocker(p);
  // T-001 used slot 1 and left a postgres with its own migrations in it.
  const left = { ticket: 'T-001', slot: 1, kind: 'postgres', how: 'docker', host: '127.0.0.1', port: 23101, env: { DATABASE_URL: 'x' }, started_at: '2026-12-09T10:00:00Z', stop: { container: 'left-by-T-001' } };
  mkdirSync(join(p.home, 'factory/.sessions'), { recursive: true });
  writeFileSync(join(p.home, 'factory/.sessions/services.json'), JSON.stringify({ services: [left], learned: ['postgres'] }));
  const state = dockerState(p);
  state.containers['left-by-T-001'] = { running: true };
  writeFileSync(join(p.base, 'docker-state.json'), JSON.stringify(state));
  ticket(p, 'T-002');
  const r = factory(p, ['sequential', '--local'], env(p));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-002', 'status'), 'pr-open', 'the baseline passed with the service\'s variables, and the session ran');
  assert.ok(calls(p, 'rm').some((c) => c.at(-1) === 'left-by-T-001'), 'T-002 does not get T-001\'s database');
  assert.equal(calls(p, 'run').length, 1);
  assert.deepEqual(services(p).services.map((s) => [s.ticket, s.stop.container === 'left-by-T-001']), [['T-002', false]]);
  assert.match(readFileSync(join(p.worktrees, 'T-002/.env'), 'utf8'), /^DATABASE_URL=postgresql:\/\/postgres:postgres@127\.0\.0\.1:23101\/app$/m);
});

test('cannot test here: untested criteria hold the merge for a person, review names them, and approve sets the hold aside', () => {
  const p = project({ config: { merge: { mode: 'auto', protected_paths: [], require_ci: true }, notify_command: NOTIFY } });
  localPr(p, 'T-001', { 'src/export.js': 'export const rows = [];\n' });
  setSection(
    p,
    'T-001',
    'Work log',
    '- main 2026-12-09T10:00:00Z: untested AC2: no postgres. The export query needs a postgres server.\n- main 2026-12-09T10:00:01Z: untested AC3: no postgres. Same query.',
  );
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  const why = 'AC2, AC3 were not tested here: no postgres. Check them where postgres runs, then approve with `factory/run.sh approve T-001`';
  assert.deepEqual(eventsOf(p).filter((e) => e.event === 'merge-held').map((e) => e.detail), [why]);
  assert.match(factory(p, ['review', 'T-001']).stdout, /^Not tested here: AC2, AC3 were not tested here: no postgres\. The Work log says why\.$/m);

  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^Set aside by your approve: AC2, AC3 were not tested here: no postgres\.$/m);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
});

test('env need never writes through a link the session put at the env file', () => {
  const p = project();
  withDocker(p);
  ticket(p, 'T-001', { status: 'running' });
  branch(p, 'T-001', {});
  session(p, 'T-001');
  const outside = join(p.base, 'authorized_keys');
  writeFileSync(outside, 'ssh-ed25519 AAAA person\n');
  symlinkSync(outside, join(p.worktrees, 'T-001/.env'));
  const hard = join(p.base, 'profile');
  writeFileSync(hard, 'export PATH\n');
  assert.equal(need(p, 'postgres').status, 0);
  assert.equal(readFileSync(outside, 'utf8'), 'ssh-ed25519 AAAA person\n', 'the link target is untouched');
  assert.ok(!lstatSync(join(p.worktrees, 'T-001/.env')).isSymbolicLink(), 'the link was replaced by the env file');
  rmSync(join(p.worktrees, 'T-001/.env'));
  linkSync(hard, join(p.worktrees, 'T-001/.env'));
  assert.equal(need(p, 'postgres').status, 0);
  assert.equal(readFileSync(hard, 'utf8'), 'export PATH\n', 'a hard link is replaced, not written through');
  assert.match(readFileSync(join(p.worktrees, 'T-001/.env'), 'utf8'), /^DATABASE_URL=/m);
});

test('env status shows each slot\'s services, whom they serve, and what each slot start provisions', () => {
  const p = project({ config: { services: ['redis'] } });
  withDocker(p);
  ticket(p, 'T-001', { status: 'running' });
  session(p, 'T-001');
  assert.equal(need(p, 'postgres').status, 0);
  const r = factory(p, ['env', 'status'], env(p));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^slot 1: postgres in Docker on 127\.0\.0\.1:23101, for T-001, since \S+\. DATABASE_URL\. container factory-pilot-[0-9a-f]{6}-postgres-slot1\.$/m);
  assert.match(r.stdout, /^Each slot start provisions: redis \(factory\/config\.json\), postgres \(a session asked for it\)\.$/m);
  assert.match(r.stdout, /^Make it permanent with "services": \["redis","postgres"\] in factory\/config\.json\.$/m);
  assert.match(factory(p, ['env', 'status', 'T-002'], env(p)).stdout, /^T-002 has no service from run\.sh\.$/m);
});

test('the session settings let run.sh env need out of the sandbox, with an allow rule', () => {
  const settings = JSON.parse(readFileSync(join(plugin, 'templates/session-settings.json'), 'utf8'));
  assert.ok(settings.permissions.allow.includes('Bash({{FACTORY_HOME}}/factory/run.sh env need *)'));
  assert.ok(settings.sandbox.excludedCommands.includes('{{FACTORY_HOME}}/factory/run.sh env need *'));
});
