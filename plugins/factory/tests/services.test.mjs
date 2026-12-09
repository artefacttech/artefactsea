import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { STARTABLE, envName, envPlan, serviceKind, slotPort, slotServiceEnv, urlKind } from '../templates/services.mjs';

// The ladder of `run.sh env need` as a pure function of the facts run.sh probes, and the table it shares with the doctor.
const facts = (over = {}) => ({ platform: 'darwin', record: null, configured: [], compose: null, docker: 'up', local: false, failed: {}, ...over });
const compose = { file: 'docker-compose.yml', name: 'db', image: 'postgres:15', ports: [{ host: 5432, container: 5432 }], environment: { POSTGRES_PASSWORD: 'secret' } };

test('env need takes the closed set of kinds the table can start and wait for', () => {
  assert.deepEqual(STARTABLE, ['postgres', 'mysql', 'redis', 'mongo']);
  assert.equal(serviceKind('bitnami/postgresql:16'), 'postgres');
  assert.equal(serviceKind('valkey/valkey:8'), 'redis');
  assert.equal(serviceKind('rabbitmq:3'), 'rabbitmq', 'the doctor still knows the kinds it cannot start');
});

test('existing: the slot has the service, or one listens where the config or an env example says, and nothing starts', () => {
  const record = { slot: 1, kind: 'postgres', how: 'docker', port: 23101 };
  assert.deepEqual(envPlan('postgres', facts({ record, compose, docker: 'down' })), { step: 'existing', record });
  const down = { name: 'DATABASE_URL', value: 'postgres://localhost:5432/dev', port: 5432, listening: false };
  const up = { name: 'TEST_DATABASE_URL', value: 'postgres://localhost:5433/test', port: 5433, listening: true };
  assert.deepEqual(envPlan('postgres', facts({ configured: [down, up], compose })), { step: 'existing', configured: up });
  assert.equal(envPlan('postgres', facts({ configured: [down], compose })).step, 'compose', 'a URL nobody listens on is no service');
});

test('compose, then docker, then local, each only when its facts allow it and it has not failed in this request', () => {
  assert.deepEqual(envPlan('postgres', facts({ compose })), { step: 'compose' });
  assert.deepEqual(envPlan('postgres', facts({ compose, failed: { compose: { why: 'x' } } })), { step: 'docker' });
  assert.deepEqual(envPlan('postgres', facts()), { step: 'docker' });
  assert.deepEqual(envPlan('postgres', facts({ docker: 'missing', local: true })), { step: 'local' });
  assert.deepEqual(envPlan('redis', facts({ docker: 'down', local: true, compose })), { step: 'local' }, 'compose needs Docker too');
  assert.deepEqual(envPlan('postgres', facts({ local: true, failed: { docker: { why: 'x' } } })), { step: 'local' }, 'a failed Docker start falls to a local instance');
  assert.equal(envPlan('mysql', facts({ docker: 'missing', local: true })).step, 'propose', 'mysql has no local instance');
});

test('propose: nothing safe works, and the command for a person fits the machine; it never installs', () => {
  assert.deepEqual(envPlan('mysql', facts({ docker: 'down' })), { step: 'propose', why: 'Docker is installed but not running', command: 'open -a Docker' });
  assert.equal(envPlan('mysql', facts({ docker: 'down', platform: 'linux' })).command, 'sudo systemctl start docker');
  assert.deepEqual(envPlan('postgres', facts({ docker: 'missing' })), { step: 'propose', why: 'neither Docker nor a local postgres server is installed', command: 'brew install postgresql@16' });
  assert.equal(envPlan('redis', facts({ docker: 'missing', platform: 'linux' })).command, 'sudo apt-get install -y redis-server');
  assert.deepEqual(envPlan('mongo', facts({ docker: 'missing' })), { step: 'propose', why: 'Docker is not installed, and the factory starts mongo only in Docker', command: 'brew install --cask docker' });
  const failed = { docker: { why: '`docker run` of postgres:16-alpine failed: pull access denied', command: 'docker run -d --name n postgres:16-alpine' }, local: { why: 'initdb failed: x', command: null } };
  assert.deepEqual(envPlan('postgres', facts({ local: true, failed })), { step: 'propose', why: failed.docker.why, command: failed.docker.command });
  assert.match(envPlan('postgres', facts({ docker: 'missing', local: true, failed: { local: { why: 'initdb failed: x', command: null } } })).why, /did not start: initdb failed: x$/);
});

test('the URL names the kind, the variable follows the env example, and each kind has its own port per slot', () => {
  assert.deepEqual(urlKind('postgresql://u:p@localhost:5433/app'), { kind: 'postgres', host: 'localhost', port: 5433 });
  assert.deepEqual(urlKind('redis://127.0.0.1'), { kind: 'redis', host: '127.0.0.1', port: 6379 });
  assert.equal(urlKind('https://example.com'), null);
  assert.equal(envName('postgres', { DB_URL: 'postgres://localhost/app', REDIS_URL: 'redis://localhost' }), 'DB_URL');
  assert.equal(envName('postgres', { DATABASE_URL: '', PG: 'postgres://x' }), 'DATABASE_URL', 'the usual name wins when the example has it');
  assert.equal(envName('redis', { DB_URL: '' }), 'REDIS_URL', 'a database key is no redis key');
  assert.deepEqual(STARTABLE.map((kind) => slotPort(kind, 3101)), [23101, 33101, 43101, 53101]);
  assert.equal(slotPort('mongo', 16000), null);
  assert.equal(envName('mongo', { MONGO_INITDB_ROOT_PASSWORD: 'x', MONGO_URL: '' }), 'MONGO_URL', 'a password is no URL');
});

test('a slot\'s tests get the variables of its finished services, and a sandbox opening only for what run.sh started', () => {
  const home = mkdtempSync(join(tmpdir(), 'factory-services-'));
  mkdirSync(join(home, 'factory/.sessions'), { recursive: true });
  const record = (slot, kind, port, extra) => ({ ticket: 'T-001', slot, kind, how: 'docker', host: '127.0.0.1', port, env: { [`${kind.toUpperCase()}_URL`]: `${kind}://127.0.0.1:${port}` }, started_at: 't', stop: { container: kind }, ...extra });
  const services = [
    record(1, 'postgres', 23101),
    record(1, 'redis', 6379, { how: 'existing', stop: null }),
    record(1, 'mongo', 53101, { started_at: null }),
    record(2, 'mysql', 33102),
  ];
  writeFileSync(join(home, 'factory/.sessions/services.json'), JSON.stringify({ services, learned: [] }));
  assert.deepEqual(slotServiceEnv(home, 1), { env: { POSTGRES_URL: 'postgres://127.0.0.1:23101', REDIS_URL: 'redis://127.0.0.1:6379' }, ports: [23101] });
});
