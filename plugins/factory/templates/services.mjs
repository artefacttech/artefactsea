// factory/services.mjs from the factory plugin. /factory:init copies it from the plugin's templates/services.mjs, and
// the guard hook loads the plugin's own copy. Do not edit it in a project: /factory:init --upgrade replaces it.
//
// The services the factory knows, in one table. The doctor reads it to diagnose a refused port and to propose slot
// commands. run.sh reads it when a session asks for a service (`run.sh env need <kind>`) and at each slot start for
// the services the project needs. envPlan is the ladder of such a request, a pure function of facts run.sh probed.
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';

const pick = (values, re) => Object.fromEntries(Object.entries(values ?? {}).filter(([key]) => re.test(key)).map(([key, value]) => [key, String(value ?? '')]));
const enc = encodeURIComponent;

// Each kind: its usual port, the image names that mark it, the URL schemes that name it. The four with start facts can
// run per slot: the default image, the offset of their slot port from the slot's app port, the variables the image
// needs, the probe that says the server is ready inside its container, the connection URL and its usual names, and
// for postgres and redis the binaries of a local instance and the command that installs them.
export const SERVICES = {
  postgres: {
    port: 5432,
    marks: /postgres|postgis|timescale/,
    scheme: /^postgres(ql)?:$/,
    start: {
      image: 'postgres:16-alpine',
      offset: 20000,
      variables: (given) => ({ POSTGRES_PASSWORD: 'postgres', POSTGRES_DB: 'app', ...pick(given, /^POSTGRES_/) }),
      ready: (v) => ['pg_isready', '-h', '127.0.0.1', '-U', v.POSTGRES_USER ?? 'postgres'],
      url: (v, host, port) => `postgresql://${enc(v.POSTGRES_USER ?? 'postgres')}:${enc(v.POSTGRES_PASSWORD)}@${host}:${port}/${v.POSTGRES_DB}`,
      name: 'DATABASE_URL',
      names: /DATABASE_URL|DB_URL/,
      binaries: ['initdb', 'pg_ctl', 'psql'],
      install: { darwin: 'brew install postgresql@16', linux: 'sudo apt-get install -y postgresql' },
    },
  },
  mysql: {
    port: 3306,
    marks: /mysql|mariadb/,
    scheme: /^(mysql2?|mariadb):$/,
    start: {
      image: 'mysql:8',
      offset: 30000,
      variables: (given) => ({ MYSQL_ROOT_PASSWORD: 'mysql', MYSQL_DATABASE: 'app', ...pick(given, /^MYSQL_/) }),
      // Over TCP: the image's first start runs a server without networking, which a socket ping takes for ready.
      ready: () => ['mysqladmin', 'ping', '-h', '127.0.0.1', '--silent'],
      url: (v, host, port) => `mysql://root:${enc(v.MYSQL_ROOT_PASSWORD)}@${host}:${port}/${v.MYSQL_DATABASE}`,
      name: 'DATABASE_URL',
      names: /DATABASE_URL|DB_URL/,
    },
  },
  redis: {
    port: 6379,
    marks: /redis|valkey|keydb/,
    scheme: /^rediss?:$/,
    start: {
      image: 'redis:7-alpine',
      offset: 40000,
      variables: () => ({}),
      ready: () => ['redis-cli', 'ping'],
      url: (v, host, port) => `redis://${host}:${port}`,
      name: 'REDIS_URL',
      names: /REDIS_URL/,
      binaries: ['redis-server'],
      install: { darwin: 'brew install redis', linux: 'sudo apt-get install -y redis-server' },
    },
  },
  mongo: {
    port: 27017,
    marks: /mongo/,
    scheme: /^mongodb(\+srv)?:$/,
    start: {
      image: 'mongo:7',
      offset: 50000,
      variables: (given) => pick(given, /^MONGO_INITDB_/),
      ready: () => ['mongosh', '--quiet', '--eval', 'db.runCommand({ ping: 1 }).ok'],
      url: (v, host, port) => {
        const user = v.MONGO_INITDB_ROOT_USERNAME;
        const auth = user ? `${enc(user)}:${enc(v.MONGO_INITDB_ROOT_PASSWORD ?? '')}@` : '';
        return `mongodb://${auth}${host}:${port}/${v.MONGO_INITDB_DATABASE ?? 'app'}${user ? '?authSource=admin' : ''}`;
      },
      name: 'MONGODB_URI',
      names: /^MONGO(DB)?_(URI|URL)$/,
    },
  },
  rabbitmq: { port: 5672, marks: /rabbitmq/ },
  elasticsearch: { port: 9200, marks: /elasticsearch|opensearch/ },
  kafka: { port: 9092, marks: /kafka|redpanda/ },
  minio: { port: 9000, marks: /minio/ },
};

export const KNOWN_PORTS = Object.fromEntries(Object.entries(SERVICES).map(([kind, s]) => [kind, s.port]));
export const serviceKind = (image) => Object.keys(SERVICES).find((kind) => SERVICES[kind].marks.test(String(image ?? ''))) ?? 'service';
// The closed set `run.sh env need` takes.
export const STARTABLE = Object.keys(SERVICES).filter((kind) => SERVICES[kind].start);

// The kind, host and port a connection URL names, or null when it names no kind of the table.
export function urlKind(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  const kind = Object.keys(SERVICES).find((k) => SERVICES[k].scheme?.test(url.protocol));
  return kind ? { kind, host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || SERVICES[kind].port } : null;
}

export const isLocalHost = (host) => ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host);

// The variable that carries the URL of kind: the kind's usual name when an env example has it, else the key whose
// value is such a URL, else a key that looks like one, else the usual name.
export function envName(kind, values = {}) {
  const s = SERVICES[kind].start;
  const keys = Object.keys(values ?? {});
  return keys.find((k) => k === s.name) ?? keys.find((k) => urlKind(values[k])?.kind === kind) ?? keys.find((k) => s.names.test(k)) ?? s.name;
}

// The port of kind in a slot, from the slot's app port: postgres on 3101 is 23101. null when it would not be a port.
export function slotPort(kind, appPort) {
  const port = Number(appPort) + SERVICES[kind].start.offset;
  return Number.isInteger(port) && port <= 65535 ? port : null;
}

// The ladder of `run.sh env need <kind>`: the next step from the facts run.sh probed. facts:
//   platform    process.platform
//   record      the slot's record of this kind while its service answers, or null
//   configured  [{ name, value, port, listening }]: URLs of this kind on this machine that slot_env and the env
//               examples of the main checkout name
//   compose     { file, service, image, port, environment } or null: a service of this kind with an image in the
//               compose files of the main checkout
//   docker      'up', 'down' or 'missing'
//   local       true when the binaries of a local instance of this kind are installed
//   failed      { compose, docker, local }: { why, command } of each step that failed in this request
// Returns { step: 'existing', record }, { step: 'existing', configured }, { step: 'compose' | 'docker' | 'local' }, or
// { step: 'propose', why, command }: nothing safe worked, and a person runs command. The ladder installs nothing.
export function envPlan(kind, facts) {
  const failed = facts.failed ?? {};
  if (facts.record) return { step: 'existing', record: facts.record };
  const configured = (facts.configured ?? []).find((c) => c.listening);
  if (configured) return { step: 'existing', configured };
  if (facts.docker === 'up' && facts.compose && !failed.compose) return { step: 'compose' };
  if (facts.docker === 'up' && !failed.docker) return { step: 'docker' };
  if (SERVICES[kind].start.binaries && facts.local && !failed.local) return { step: 'local' };
  return { step: 'propose', ...proposal(kind, facts, failed) };
}

function proposal(kind, facts, failed) {
  const s = SERVICES[kind].start;
  const os = facts.platform === 'darwin' ? 'darwin' : 'linux';
  if (facts.docker === 'down') {
    return { why: 'Docker is installed but not running', command: os === 'darwin' ? 'open -a Docker' : 'sudo systemctl start docker' };
  }
  if (facts.docker === 'missing') {
    if (s.install && !facts.local) return { why: `neither Docker nor a local ${kind} server is installed`, command: s.install[os] };
    const local = failed.local ? `, and the local ${kind} server did not start: ${failed.local.why}` : `, and the factory starts ${kind} only in Docker`;
    return { why: `Docker is not installed${local}`, command: os === 'darwin' ? 'brew install --cask docker' : 'sudo apt-get install -y docker.io' };
  }
  const last = failed.docker ?? failed.compose ?? failed.local;
  return { why: last?.why ?? `no step could start ${kind}`, command: last?.command ?? `docker pull ${s.image}` };
}

// ---------- the services run.sh started, for run.sh and the guard ----------

// factory/.sessions/services.json: { services: [record], learned: [kind] }. One record per service per slot:
// { ticket, slot, kind, how: existing | compose | docker | local, host, port, env: { NAME: value }, started_at, stop }.
// ticket is the ticket the slot served when the service started or was last asked for. started_at is null while it
// starts. stop says how run.sh stops it: { container }, { project }, { dir }, or null for a service it did not start.
// learned holds the kinds a request started, which each slot start provisions. Sessions cannot write the file.
export const servicesFile = (home) => join(home, 'factory', '.sessions', 'services.json');

export function readServices(home) {
  try {
    const state = JSON.parse(readFileSync(servicesFile(home), 'utf8'));
    return { services: Array.isArray(state.services) ? state.services : [], learned: Array.isArray(state.learned) ? state.learned : [] };
  } catch {
    return { services: [], learned: [] };
  }
}

// What the tests of a slot get: the variables of its services, and the ports a sandbox lets them reach. Only the ports
// of services run.sh started: a server it found, such as your own, gets no opening in the sandbox.
export function slotServiceEnv(home, slot) {
  const records = readServices(home).services.filter((r) => r.slot === slot && r.started_at);
  return { env: Object.assign({}, ...records.map((r) => r.env ?? {})), ports: records.filter((r) => r.stop).map((r) => r.port).filter(Number.isInteger) };
}

// True when something accepts a TCP connection on host:port within ms.
export function listening(port, host = '127.0.0.1', ms = 800) {
  return new Promise((done) => {
    const socket = createConnection({ port, host });
    const end = (ok) => {
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(ms, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
}
