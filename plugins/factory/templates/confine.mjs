// factory/confine.mjs from the factory plugin. /factory:init copies it from the plugin's templates/confine.mjs, and the
// guard hook loads the plugin's own copy. Do not edit it in a project: /factory:init --upgrade replaces it.
//
// Code a session wrote runs outside Claude Code's Bash sandbox in two places: the commit guard's test run (hooks run
// outside the sandbox) and run.sh's install and tests of a ticket branch or a merge result. This module runs that code
// in an OS sandbox instead: writes only in its own folder and the temp folders, no write to the main checkout or the git
// folder, and the network its step needs. macOS: /usr/bin/sandbox-exec with a generated Seatbelt profile. Linux: bwrap.
// confine_tests in factory/config.json decides what happens without either tool.
import { spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { delimiter, dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';

const onPath = (name, path = '') => path.split(delimiter).filter(Boolean).map((folder) => join(folder, name)).find(existsSync) ?? null;
const TOOLS = { darwin: { name: 'sandbox-exec', find: () => '/usr/bin/sandbox-exec' }, linux: { name: 'bwrap', find: (path) => onPath('bwrap', path) } };
// The tiny run that proves a tool works here: a nested or broken sandbox fails it, and then nothing counts as confined.
const PROBE = { 'sandbox-exec': ['-p', '(version 1)(allow default)', '/usr/bin/true'], bwrap: ['--ro-bind', '/', '/', '/bin/true'] };

// The sandbox tool of this machine: { name, path }, or { name: null, why }. FACTORY_CONFINE_TOOL=none acts as a machine
// without one.
export function confineTool(env = process.env) {
  if (env.FACTORY_CONFINE_TOOL === 'none') return { name: null, path: null, why: 'FACTORY_CONFINE_TOOL is "none"' };
  const tool = TOOLS[process.platform];
  if (!tool) return { name: null, path: null, why: `there is no sandbox tool for ${process.platform}` };
  const path = tool.find(env.PATH);
  if (!path || !existsSync(path)) return { name: null, path: null, why: `${tool.name} is not installed` };
  const probe = spawnSync(path, PROBE[tool.name], { encoding: 'utf8', timeout: 10000 });
  if (probe.status !== 0) return { name: null, path: null, why: `${tool.name} does not run here: ${`${probe.stderr ?? ''}`.trim().split('\n')[0] || probe.error?.message || `exit ${probe.status}`}` };
  return { name: tool.name, path, why: '' };
}

// What confine_tests ("require", "prefer" by default, or "off") and the tool make of a run of ticket code: confined;
// unconfined, when "prefer" finds no tool; off; or refused, when "require" finds no tool.
export function confinePlan(setting, tool) {
  if (setting === 'off') return { mode: 'off', why: 'confine_tests is "off" in factory/config.json' };
  if (tool.path) return { mode: 'confined', why: '' };
  if (setting === 'require') return { mode: 'refused', why: `confine_tests is "require" in factory/config.json, and ${tool.why}` };
  return { mode: 'unconfined', why: tool.why };
}

const inside = (path, folder) => path === folder || path.startsWith(folder + sep);
const real = (path) => (existsSync(path) ? realpathSync(path) : path);

// The spawn of command confined to cwd: { file, args, env }. env holds the package cache variables of the session
// sandbox (sandbox_env in factory/session-settings.json), which move the caches into the temp folder. network: "none";
// "local", localhost only, and only with localBinding; "any", every host, for installs. ports are the localhost ports of
// the slot's services (services.mjs), which "local" reaches even without localBinding. home is the main checkout.
export function confined(command, { cwd, home, network, localBinding = true, tool, ports = [] }) {
  const folder = realpathSync(cwd);
  const main = realpathSync(home);
  const temps = [...new Set([tmpdir(), '/tmp'].filter(existsSync).map((path) => realpathSync(path)))];
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: folder, encoding: 'utf8' });
  // What the code must never write, even inside a temp folder: the main checkout (only its factory folder when the run
  // happens inside it), the repository's git folder and the worktree's .git file, which point git at code to run.
  const kept = [inside(folder, main) ? join(main, 'factory') : main, common.status === 0 ? real(common.stdout.trim()) : null, join(folder, '.git')].filter(Boolean);
  const box = { writable: [folder, ...temps], kept, network, localBinding, ports: ports.filter(Number.isInteger) };
  const env = cacheEnv(main, temps[0]);
  if (tool.name === 'bwrap') return { file: tool.path, args: [...bwrapArgs(box), '--', '/bin/sh', '-c', command], env };
  return { file: tool.path, args: ['-p', seatbelt(box), '/bin/sh', '-c', command], env };
}

function cacheEnv(main, temp) {
  try {
    const settings = JSON.parse(readFileSync(join(main, 'factory/session-settings.json'), 'utf8'));
    return Object.fromEntries(Object.entries(settings.sandbox_env ?? {}).map(([key, value]) => [key, String(value).replaceAll('{{TMPDIR}}', temp)]));
  } catch {
    return {};
  }
}

const quote = (path) => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const ancestors = (path) => (dirname(path) === path ? [] : [dirname(path), ...ancestors(dirname(path))]);

// The Seatbelt profile. The rules up to the network come from Anthropic's sandbox runtime, the base of Claude Code's own
// sandbox (SOURCES.md): deny by default, then the process, Mach, sysctl and device rules a toolchain needs. Seatbelt
// takes the last rule that matches, so the kept paths are denied after the writable folders are allowed.
function seatbelt({ writable, kept, network, localBinding, ports }) {
  return [
    ...SEATBELT_BASE,
    ...SEATBELT_NETWORK[network](localBinding !== false),
    ...(network === 'local' ? ports.map((port) => `(allow network-outbound (remote ip "localhost:${port}"))`) : []),
    '(allow file-read*)',
    '(allow file-write-data (literal "/dev/dtracehelper") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/[0-9]+$"))',
    `(allow file-write* ${writable.map((path) => `(subpath ${quote(path)})`).join(' ')})`,
    `(deny file-write* ${kept.map((path) => `(subpath ${quote(path)})`).join(' ')})`,
    // A rename of a folder above a kept path would move its content out from under the deny rule.
    `(deny file-write-unlink ${[...new Set(kept.flatMap(ancestors))].map((path) => `(literal ${quote(path)})`).join(' ')})`,
  ].join('\n');
}

// From generateSandboxProfile in src/sandbox/macos-sandbox-utils.ts of https://github.com/anthropics/sandbox-runtime at
// 0bbebed0aa9a8e628dc4df8bc30293550a1988eb, Apache-2.0. Its file read, write and network rules are not used.
const SEATBELT_BASE = [
  '(version 1)',
  '(deny default)',
  '(allow process-exec)',
  '(allow process-fork)',
  '(allow process-info* (target same-sandbox))',
  '(allow signal (target same-sandbox))',
  '(allow mach-priv-task-port (target same-sandbox))',
  '(allow user-preference-read)',
  `(allow mach-lookup ${[
    'com.apple.audio.systemsoundserver',
    'com.apple.distributed_notifications@Uv3',
    'com.apple.FontObjectsServer',
    'com.apple.fonts',
    'com.apple.logd',
    'com.apple.lsd.mapdb',
    'com.apple.PowerManagement.control',
    'com.apple.system.logger',
    'com.apple.system.notification_center',
    'com.apple.system.opendirectoryd.libinfo',
    'com.apple.system.opendirectoryd.membership',
    'com.apple.bsd.dirhelper',
    'com.apple.securityd.xpc',
    'com.apple.coreservices.launchservicesd',
    'com.apple.SecurityServer',
  ]
    .map((name) => `(global-name "${name}")`)
    .join(' ')})`,
  '(allow ipc-posix-shm)',
  '(allow ipc-posix-sem)',
  '(allow iokit-open (iokit-registry-entry-class "IOSurfaceRootUserClient") (iokit-registry-entry-class "RootDomainUserClient") (iokit-user-client-class "IOSurfaceSendRight"))',
  '(allow iokit-get-properties)',
  '(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))',
  `(allow sysctl-read ${[
    ...['hw.activecpu', 'hw.busfrequency_compat', 'hw.byteorder', 'hw.cacheconfig', 'hw.cachelinesize_compat', 'hw.cpufamily', 'hw.cpufrequency', 'hw.cpufrequency_compat', 'hw.cputype'],
    ...['hw.l1dcachesize_compat', 'hw.l1icachesize_compat', 'hw.l2cachesize_compat', 'hw.l3cachesize_compat', 'hw.logicalcpu', 'hw.logicalcpu_max', 'hw.machine', 'hw.memsize', 'hw.ncpu'],
    ...['hw.nperflevels', 'hw.packages', 'hw.pagesize_compat', 'hw.pagesize', 'hw.physicalcpu', 'hw.physicalcpu_max', 'hw.tbfrequency_compat', 'hw.vectorunit', 'kern.argmax', 'kern.bootargs'],
    ...['kern.hostname', 'kern.maxfiles', 'kern.maxfilesperproc', 'kern.maxproc', 'kern.ngroups', 'kern.osproductversion', 'kern.osrelease', 'kern.ostype', 'kern.osvariant_status', 'kern.osversion'],
    ...['kern.secure_kernel', 'kern.tcsm_available', 'kern.tcsm_enable', 'kern.usrstack64', 'kern.version', 'kern.willshutdown', 'machdep.cpu.brand_string', 'machdep.ptrauth_enabled'],
    ...['security.mac.lockdown_mode_state', 'sysctl.proc_cputype', 'vm.loadavg'],
  ]
    .map((name) => `(sysctl-name "${name}")`)
    .join(' ')} ${['hw.optional.arm', 'hw.optional.arm.', 'hw.optional.armv8_', 'hw.perflevel', 'kern.proc.all', 'kern.proc.pgrp.', 'kern.proc.pid.', 'machdep.cpu.', 'net.routetable.']
    .map((name) => `(sysctl-name-prefix "${name}")`)
    .join(' ')})`,
  '(allow sysctl-write (sysctl-name "kern.tcsm_enable"))',
  '(allow distributed-notification-post)',
  // The runtime also allows ioctl on /dev/tty. Left out: TIOCSTI there would type commands into the person's terminal.
  `(allow file-ioctl ${['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/dev/dtracehelper'].map((path) => `(literal "${path}")`).join(' ')})`,
  '(allow file-ioctl file-read-data file-write-data (require-all (literal "/dev/null") (vnode-type CHARACTER-DEVICE)))',
];

const LOCAL_TCP = ['(allow network-bind (local ip "*:*"))', '(allow network-inbound (local ip "*:*"))', '(allow network-outbound (remote ip "localhost:*"))'];
// Seatbelt filters by address and port, never by host name, so installs get "any": every host. Name lookups go through
// mDNSResponder's socket, and Go's TLS checks certificates through trustd. No other Unix socket opens, Docker's neither.
const SEATBELT_NETWORK = {
  none: () => [],
  local: (binding) => (binding ? LOCAL_TCP : []),
  any: (binding) => [
    ...(binding ? LOCAL_TCP : []),
    '(allow network-outbound (remote ip "*:*"))',
    '(allow system-socket (socket-domain AF_UNIX))',
    '(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
    '(allow mach-lookup (global-name "com.apple.trustd.agent"))',
  ],
};

// bwrap: the whole file system read-only, the writable folders bound again read-write, then the kept paths read-only on
// top. /run, with Docker's and the user's service sockets, is an empty tmpfs except the resolver's folder. Only "none"
// gets its own network namespace: bwrap cannot limit the host network to localhost or to a host name.
function bwrapArgs({ writable, kept, network }) {
  return [
    '--die-with-parent',
    '--new-session',
    '--ro-bind', '/', '/',
    '--dev-bind', '/dev', '/dev',
    '--tmpfs', '/run',
    '--ro-bind-try', '/run/systemd/resolve', '/run/systemd/resolve',
    ...writable.flatMap((path) => ['--bind', path, path]),
    ...kept.flatMap((path) => ['--ro-bind-try', path, path]),
    ...(network === 'none' ? ['--unshare-net'] : []),
  ];
}

// The files repository code must never change: the ticket's gate evidence, factory/config.json and factory/run.sh.
const evidence = (id) => [`factory/.sessions/gate-${id}.jsonl`, 'factory/config.json', 'factory/run.sh'];

function fileState(file) {
  try {
    const s = lstatSync(file);
    return s.isFile() ? `${s.uid} ${s.nlink} ${createHash('sha256').update(readFileSync(file)).digest('hex')}` : `${s.uid} not a regular file`;
  } catch {
    return 'missing';
  }
}

// Takes the state of the evidence files of ticket id now. The returned check(by) names the ones that differ afterwards,
// relative to home, and records them as a tamper line in the gate evidence, which holds the ticket's merge for a person.
// by names the run, such as "the commit guard's `npm test`".
export function watchEvidence(home, id) {
  const files = evidence(id);
  const before = files.map((file) => fileState(join(home, file)));
  return (by) => {
    const changed = files.filter((file, i) => fileState(join(home, file)) !== before[i]);
    if (changed.length) recordTamper(join(home, files[0]), { by, files: changed });
    return changed;
  };
}

// Appends without following a link: a gate file that a test replaced with a link holds the merge on the reading side.
function recordTamper(file, record) {
  const line = `${JSON.stringify({ time: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), kind: 'tamper', ...record })}\n`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
    try {
      writeSync(fd, line);
    } finally {
      closeSync(fd);
    }
  } catch {}
}
