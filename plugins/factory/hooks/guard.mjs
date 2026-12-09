// Factory guard, FACTORY_BUILD.md B4. Runs as a PreToolUse hook inside factory ticket and retro sessions.
// Mode "scope": Edit, Write, MultiEdit, NotebookEdit. Mode "bash": every Bash command. Mode "agent": every subagent launch:
// the gate round limit, and a gate agent's prompt, which it records and which must hold no verdict.
// Mode "read": Read, Grep and Glob. Bash commands that read files get the same read check in mode "bash".
// Exit 2 with a reason on stderr blocks the tool call. Exit 0 lets the normal permission rules decide.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { confined, confinePlan, confineTool, watchEvidence } from '../templates/confine.mjs';
import { slotServiceEnv } from '../templates/services.mjs';

const mode = process.argv[2];
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const ticket = process.env.FACTORY_TICKET;
const home = process.env.FACTORY_HOME;
const cwd = input.cwd || process.cwd();

function deny(reason) {
  process.stderr.write(`factory guard (${ticket}): ${reason}\n`);
  process.exit(2);
}

if (!home) deny('FACTORY_HOME is not set. Start ticket sessions through factory/run.sh.');

// Resolves symlinks in the longest existing prefix, so a link inside the worktree cannot point outside it.
function real(path) {
  let head = resolve(cwd, path);
  const tail = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return resolve(realpathSync(head), ...tail);
}

const inside = (path, dir) => path === dir || path.startsWith(dir + sep);
const worktree = real(process.env.CLAUDE_PROJECT_DIR || cwd);
const ticketFile = real(`${home}/factory/tickets/${ticket}.md`);
const logsDir = real(`${home}/factory/logs`);
// A retro session that run.sh retro started: FACTORY_TICKET=retro-<id> and FACTORY_RETRO=1. retroOf is that <id>.
const retroOf = process.env.FACTORY_RETRO === '1' ? /^retro-(T-\d+)$/.exec(ticket ?? '')?.[1] ?? null : null;
const ownLogName = retroOf ? new RegExp(`^(retro-${retroOf}|promotion-${retroOf})([-.]|$)`) : new RegExp(`^${ticket}([-.]|$)`);
const tempDirs = [...new Set([tmpdir(), '/tmp', '/private/tmp'])].filter(existsSync).map((d) => realpathSync(d));

// A retro session has no ticket file of its own: run.sh sets the ticket done after the session.
const isOwnFile = (path) => (!retroOf && path === ticketFile) || (dirname(path) === logsDir && ownLogName.test(basename(path)));

// The factory state a retro session writes in its own worktree: memory notes and the archive copy of its ticket.
function isRetroWrite(target) {
  if (!retroOf) return false;
  return inside(target, resolve(worktree, 'factory/memory')) || target === resolve(worktree, 'factory/archive', `${retroOf}.md`);
}

function checkWriteTarget(path, { allowTemp = false } = {}) {
  if (path === '/dev/null') return;
  const target = real(path);
  if (isOwnFile(target)) return;
  if (allowTemp && tempDirs.some((dir) => inside(target, dir))) return;
  if (!inside(target, worktree)) deny(`${target} is outside the worktree ${worktree}.`);
  if (inside(target, resolve(worktree, 'factory')) && !isRetroWrite(target)) {
    deny(
      retroOf
        ? `${target} is factory state. A retro session writes factory/memory/ and factory/archive/${retroOf}.md in its worktree, and its own log files.`
        : `${target} is factory state. A ticket session writes only its own ticket file and log files.`,
    );
  }
}

// run.sh watch and run.sh retro start sessions. run.sh resume and run.sh split answer a needs-human ticket: they raise
// budgets and reset gate rounds. run.sh approve merges. run.sh open and run.sh console open sessions for a person.
// Only a person runs them, never a session.
const PERSON_ONLY = new Set(['watch', 'retro', 'resume', 'split', 'approve', 'open', 'console']);

function checkPersonOnly(command) {
  if (/(\$\(|`)[^)`]*\brun\.sh['"]?\s+['"]?(watch|retro|resume|split|approve|open|console)\b/.test(command)) deny('a session never starts run.sh watch, retro, resume, split, approve, open or console. A person runs them.');
  for (const segment of segments(command)) {
    const ws = words(expand(segment));
    for (let i = 0; i < ws.length - 1; i++) {
      if (basename(ws[i]) === 'run.sh' && PERSON_ONLY.has(ws[i + 1])) deny(`a session never starts \`run.sh ${ws[i + 1]}\`. A person runs it.`);
    }
  }
}

function config() {
  const file = `${home}/factory/config.json`;
  if (!existsSync(file)) deny(`${file} is missing. Run /factory:init.`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function expand(text) {
  return text
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (match, braced, bare) => process.env[braced ?? bare] ?? match)
    .replace(/(^|\s)~(?=\/|\s|$)/g, `$1${process.env.HOME}`);
}

// Splits a command line on && || ; | & and newlines that sit outside quotes.
function segments(command) {
  const out = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      current += c;
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') current += command[++i] ?? '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      current += c;
      continue;
    }
    if (c === '\\') {
      current += c + (command[++i] ?? '');
      continue;
    }
    const pair = command.slice(i, i + 2);
    if (pair === '&&' || pair === '||') {
      out.push(current);
      current = '';
      i++;
      continue;
    }
    const redirectAmp = c === '&' && (command[i + 1] === '>' || command[i - 1] === '>');
    if (c === ';' || c === '|' || c === '\n' || (c === '&' && !redirectAmp)) {
      out.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  out.push(current);
  return out.map((s) => s.trim()).filter(Boolean);
}

// Splits one segment into words and redirect operators (">", ">>", ">&").
function words(segment) {
  const out = [];
  let current = '';
  let started = false;
  let quote = null;
  const flush = () => {
    if (started) out.push(current);
    current = '';
    started = false;
  };
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else current += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      started = true;
      continue;
    }
    if (c === '\\') {
      current += segment[++i] ?? '';
      started = true;
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    if (c === '>') {
      if (current === '&' || /^\d$/.test(current)) {
        current = '';
        started = false;
      } else flush();
      let op = '>';
      if (segment[i + 1] === '>') op += segment[++i];
      if (segment[i + 1] === '&') op += segment[++i];
      out.push(op);
      continue;
    }
    current += c;
    started = true;
  }
  flush();
  return out;
}

function withoutEnvAssignments(ws) {
  let i = 0;
  while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i])) i++;
  return ws.slice(i);
}

const DESTINATION_LAST = new Set(['cp', 'install', 'rsync', 'ln']);
const ALL_OPERANDS = new Set(['rm', 'rmdir', 'mv', 'touch', 'mkdir', 'chmod', 'chown', 'tee', 'truncate', 'unlink']);

// Separates file redirects from the command words. ">&" and ">>&" duplicate a file descriptor and name no file.
function splitRedirects(ws) {
  const plain = [];
  const files = [];
  for (let i = 0; i < ws.length; i++) {
    if (ws[i] === '>' || ws[i] === '>>') {
      if (ws[i + 1] !== undefined) files.push(ws[i + 1]);
      i++;
    } else if (/^>>?&$/.test(ws[i])) {
      i++;
    } else {
      plain.push(ws[i]);
    }
  }
  return { plain, files };
}

function writeTargets(ws) {
  const { plain, files: targets } = splitRedirects(ws);
  const [command, ...rest] = withoutEnvAssignments(plain);
  const name = basename(command ?? '');
  const operands = rest.filter((w) => !w.startsWith('-'));
  if (ALL_OPERANDS.has(name)) targets.push(...operands);
  if (DESTINATION_LAST.has(name) && operands.length) targets.push(operands.at(-1));
  if (name === 'dd') targets.push(...rest.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
  if ((name === 'sed' || name === 'perl') && rest.some((w) => /^-\w*i/.test(w))) targets.push(...operands);
  return targets;
}

function checkSegment(segment) {
  const ws = words(expand(segment));
  for (const target of writeTargets(ws)) checkWriteTarget(target, { allowTemp: true });
  const [command, ...rest] = withoutEnvAssignments(splitRedirects(ws).plain);
  const name = basename(command ?? '');
  const checkDir = (dir) => {
    const target = real(dir);
    if (!inside(target, worktree) && !tempDirs.some((t) => inside(target, t))) {
      deny(`${name} into ${target} leaves the worktree ${worktree}.`);
    }
  };
  if ((name === 'cd' || name === 'pushd') && rest[0]) checkDir(rest[0]);
  for (const target of readTargets(ws)) checkReadTarget(target, `\`${segment.length > 80 ? `${segment.slice(0, 77)}...` : segment}\``);
  if (name === 'git') {
    const at = rest.indexOf('-C');
    if (at >= 0 && rest[at + 1]) checkDir(rest[at + 1]);
  }
}

// ---------- Read guard ----------
// A session reads what its ticket needs and nothing else on the machine: its worktree, the factory folder of the main
// checkout (tickets, logs, memory, archive), the plugin, the temp folder, package and toolchain caches in the home
// folder, system folders, and the folders read_roots in factory/config.json names. Other projects stay unread.

const SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libexec', '/etc', '/opt', '/dev', '/proc', '/sys', '/nix', '/snap', '/System', '/Library', '/Applications'];
// Caches every project shares, below the home folder. They hold packages and toolchains, no project's own files.
const TOOLCHAIN_DIRS = ['.npm', '.nvm', '.volta', '.fnm', '.bun', '.deno', '.yarn', '.pnpm-store', '.local/share/pnpm', 'Library/pnpm', '.cache', 'go/pkg/mod', '.m2', '.gradle', '.cargo', '.rustup', '.pyenv', '.rbenv', '.sdkman', '.asdf', '.local/share/mise', 'sdk', '.jdks', '.dotnet', '.nuget', '.claude/plugins'];
const userHome = () => process.env.HOME || homedir();

function readConfig() {
  try {
    return JSON.parse(readFileSync(`${home}/factory/config.json`, 'utf8'));
  } catch {
    return {};
  }
}

let readRootList = null;
function readRoots() {
  if (readRootList) return readRootList;
  const extra = (Array.isArray(readConfig().read_roots) ? readConfig().read_roots : []).map((dir) => resolve(home, String(dir)));
  readRootList = [
    worktree,
    `${home}/factory`,
    ...tempDirs,
    ...SYSTEM_DIRS,
    ...TOOLCHAIN_DIRS.map((dir) => resolve(userHome(), dir)),
    process.env.CLAUDE_PLUGIN_ROOT,
    process.env.FACTORY_PLUGIN_DIR,
    ...extra,
  ]
    .filter(Boolean)
    .map((dir) => real(dir));
  return readRootList;
}

function checkReadTarget(path, what) {
  if (!path) return;
  const target = real(path);
  if (readRoots().some((root) => inside(target, root))) return;
  deny(
    `${what} would read ${target}, outside the folders this session may read: the worktree ${worktree}, ${home}/factory, ` +
      'the plugin, the temp folder, toolchain caches and system folders. Read the worktree copy instead. ' +
      'A project that needs another folder lists it in read_roots in factory/config.json.',
  );
}

// Commands that read every operand, commands whose first operand is a pattern or a program, commands that read all
// operands but the last, and prefixes that run the next word as the command.
const READ_ALL = new Set(['cat', 'head', 'tail', 'less', 'more', 'ls', 'wc', 'diff', 'cmp', 'comm', 'tree', 'stat', 'file', 'du', 'bat', 'nl', 'sort', 'uniq', 'tac', 'strings', 'xxd', 'od', 'hexdump', 'cut', 'paste', 'readlink', 'realpath', 'md5', 'md5sum', 'shasum', 'sha1sum', 'sha256sum', 'source', '.']);
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'sed', 'awk', 'gawk', 'jq', 'yq', 'fd']);
const COPY_SOURCES = new Set(['cp', 'rsync', 'install', 'ln', 'scp']);
const WRAPPERS = new Set(['time', 'nice', 'nohup', 'command', 'builtin', 'exec', 'env', 'xargs']);

// The operands of a pattern-first command that name files: past the pattern, unless -e or -f gave it. A -f value is a file.
function patternCommandFiles(name, args) {
  const files = [];
  const operands = [];
  let given = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (/^(-e|--regexp|--expression)$/.test(w)) {
      given = true;
      i++;
    } else if (/^(--regexp|--expression)=|^-e./.test(w)) given = true;
    else if (/^(-f|--file|--from-file)$/.test(w)) {
      given = true;
      if (args[i + 1] !== undefined) files.push(args[++i]);
    } else if (/^(--file|--from-file)=/.test(w)) {
      given = true;
      files.push(w.slice(w.indexOf('=') + 1));
    } else if ((name === 'awk' || name === 'gawk') && /^-[Fv]$/.test(w)) i++;
    else if (!w.startsWith('-')) operands.push(w);
  }
  return [...files, ...(given ? operands : operands.slice(1))];
}

// The files a Bash segment reads by name: input redirects and the file operands of the commands above.
function readTargets(ws) {
  const targets = [];
  const plain = [];
  for (let i = 0; i < ws.length; i++) {
    if (ws[i] === '<') {
      if (ws[i + 1] !== undefined) targets.push(ws[++i]);
    } else if (/^<[^<(]/.test(ws[i])) targets.push(ws[i].slice(1));
    else plain.push(ws[i]);
  }
  let rest = withoutEnvAssignments(splitRedirects(plain).plain);
  while (rest.length && WRAPPERS.has(basename(rest[0]))) {
    rest = rest.slice(1);
    while (rest.length && (rest[0].startsWith('-') || /^[A-Za-z_]\w*=/.test(rest[0]))) rest = rest.slice(1);
  }
  const [command, ...args] = rest;
  const name = basename(command ?? '');
  const operands = args.filter((w) => !w.startsWith('-'));
  if (READ_ALL.has(name)) targets.push(...operands);
  else if (COPY_SOURCES.has(name)) targets.push(...operands.slice(0, -1));
  else if (PATTERN_FIRST.has(name)) targets.push(...patternCommandFiles(name, args));
  else if (name === 'find') {
    for (const w of args) {
      if (/^[-(!)]/.test(w)) break;
      targets.push(w);
    }
  }
  return targets;
}

// The fixed folder in front of the first wildcard of a Glob pattern.
function globBase(pattern) {
  const parts = pattern.split('/');
  const at = parts.findIndex((part) => /[*?[{]/.test(part));
  return (at < 0 ? parts : parts.slice(0, at)).join('/') || '/';
}

const expandHome = (path) => (path === '~' || path.startsWith('~/') ? `${userHome()}${path.slice(1)}` : path);

const QA_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'pwd', 'date', 'echo', 'diff', 'cd']);
const QA_GIT = new Set(['status', 'diff', 'log', 'show', 'rev-parse']);

const listOf = (value) => (Array.isArray(value) ? value : [value]).map((v) => String(v ?? '').trim()).filter(Boolean);

// A permission pattern such as "npm run test:pure -w backend -- *" or "Bash(npx vitest run *)" against a command line.
function matchesPattern(line, pattern) {
  const body = /^Bash\(([^]*)\)$/.exec(pattern)?.[1] ?? pattern;
  if (body.endsWith(':*')) return line === body.slice(0, -2) || line.startsWith(`${body.slice(0, -2)} `);
  return new RegExp(`^${body.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(line);
}

function checkQa(command) {
  const c = config().commands ?? {};
  const allowed = [...listOf(c.test), ...listOf(c.test_fast), ...listOf(c.lint), ...listOf(c.typecheck)];
  const targeted = listOf(c.test_targeted);
  if (/\$\(|`/.test(command)) deny('qa may not use command substitution.');
  for (const segment of segments(command)) {
    const { plain, files } = splitRedirects(words(expand(segment)));
    if (files.some((f) => f !== '/dev/null')) deny('qa may not write files. Remove the redirect.');
    const ws = withoutEnvAssignments(plain);
    const line = ws.join(' ');
    if (allowed.some((c) => line === c || line.startsWith(`${c} `)) || targeted.some((p) => matchesPattern(line, p))) continue;
    const [name, ...rest] = ws;
    if (name === 'git' && QA_GIT.has(rest.find((w) => !w.startsWith('-')))) continue;
    if (name === 'find' && rest.some((w) => /^-(exec|execdir|ok|okdir|delete|fprint)/.test(w))) {
      deny('qa may not run find with -exec, -ok or -delete.');
    }
    if (QA_COMMANDS.has(name)) continue;
    deny(`qa may run only the test, fast test, targeted test, typecheck and lint commands and read-only commands. Blocked: ${segment}`);
  }
}

// The git subcommand, past the -C and -c options and their values.
function gitSubcommand(ws) {
  if (basename(ws[0] ?? '') !== 'git') return null;
  for (let i = 1; i < ws.length; i++) {
    if (ws[i] === '-C' || ws[i] === '-c') {
      i++;
      continue;
    }
    if (!ws[i].startsWith('-')) return ws[i];
  }
  return null;
}

const prCommand = () => `${home}/factory/run.sh pr`;
const isPrCommand = (ws) => basename(ws[0] ?? '') === 'run.sh' && ws[1] === 'pr';
// run.sh env need starts a service for the session's slot, outside the sandbox. run.sh acts only for FACTORY_TICKET.
const envNeedCommand = () => `${home}/factory/run.sh env need`;
const isEnvNeed = (ws) => basename(ws[0] ?? '') === 'run.sh' && ws[1] === 'env' && ws[2] === 'need';
const isRemoteCommand = (ws) => gitSubcommand(ws) === 'push' || isPrCommand(ws) || isEnvNeed(ws);

// Host CLIs and APIs that can open, merge or close a pull request. Ticket sessions use run.sh pr instead.
const HOST_CLIS = new Set(['gh', 'glab', 'tea', 'gt']);
const HTTP_CLIS = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const HOST_API = /(^|[/.@])(github\.com|gitlab\.com|bitbucket\.org|dev\.azure\.com|visualstudio\.com)([/:]|$)/i;
const NESTED_HOST_CLI = /(\$\(|`)\s*(gh|glab|tea|gt|az\s+(repos|devops))\s/;

// The configured git host and the origin's host, for a self-hosted host that HOST_API does not name.
function ownHosts() {
  const hosts = [];
  try {
    if (config().git_host_url) hosts.push(new URL(config().git_host_url).hostname);
  } catch {
    // An unreadable git_host_url leaves only the origin's host.
  }
  const origin = spawnSync('git', ['-C', worktree, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8' }).stdout?.trim() ?? '';
  const host = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)/i.exec(origin)?.[1];
  if (host && host.includes('.')) hosts.push(host);
  return hosts.map((h) => h.toLowerCase());
}

function hostAccess(ws) {
  const [command, ...rest] = ws;
  const name = basename(command ?? '');
  if (HOST_CLIS.has(name)) return name;
  const sub = rest.filter((w) => !w.startsWith('-'));
  if (name === 'az' && ['repos', 'devops'].includes(sub[0])) return `az ${sub[0]}`;
  if (gitSubcommand(ws) === 'credential') return 'git credential';
  if (HTTP_CLIS.has(name)) {
    const hosts = ownHosts();
    if (rest.some((w) => HOST_API.test(w) || hosts.some((h) => w.toLowerCase().includes(h)))) return `${name} to the git host`;
  }
  return null;
}

// Ticket sessions reach the git host only through run.sh pr, which has no merge, close or approve verb.
function checkHostAccess(command) {
  for (const segment of segments(command)) {
    const ws = withoutEnvAssignments(words(expand(segment)));
    const what = hostAccess(ws) ?? (NESTED_HOST_CLI.test(segment) ? 'a host CLI inside "$(...)"' : null);
    if (!what) continue;
    if (what === 'git credential') deny('a ticket session never reads git credentials.');
    deny(`a ticket session does not run ${what}. Use \`${prCommand()} create\`, \`${prCommand()} view\` or \`${prCommand()} comments\`.`);
  }
}

// The sandbox lets only a bare push, run.sh pr or run.sh env need command out (excludedCommands in
// session-settings.json). Inside it, git cannot read the login and run.sh cannot reach the git host or Docker, so a
// compound command fails. A variable in front of run.sh, such as another FACTORY_TICKET, is never allowed.
function checkRemoteCommand(command) {
  const parts = segments(command);
  for (const segment of parts) {
    const raw = words(segment);
    const ws = withoutEnvAssignments(raw);
    if ((isPrCommand(ws) || isEnvNeed(ws)) && ws.length !== raw.length) deny(`run \`${segment}\` without a variable assignment in front of it.`);
    if (config().sandbox === false) continue;
    const nested = /(\$\(|`)\s*(\S*run\.sh\s+(pr|env)|git\s+push)\s/.test(segment);
    if (!nested && !isRemoteCommand(ws)) continue;
    if (nested || parts.length > 1 || ws.length !== raw.length) {
      deny(
        `run \`${segment}\` as a command on its own, with no other command, ";", "&&", "|", variable assignment or "$(...)" around it. ` +
          'Only a bare git push, run.sh pr or run.sh env need command runs outside the sandbox.',
      );
    }
    for (const [is, form] of [[isPrCommand, prCommand()], [isEnvNeed, envNeedCommand()]]) {
      if (is(ws) && !segment.startsWith(`${form} `)) deny(`write the command as \`${form} ...\`: the absolute path, no quotes, no variable. Only that form runs outside the sandbox.`);
    }
    // The kind is one word, so nothing else, such as "$(...)", can ride along outside the sandbox.
    if (isEnvNeed(ws) && !new RegExp(`^${envNeedCommand().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} [a-z]+$`).test(segment.trim())) {
      deny(`write the command as \`${envNeedCommand()} <kind>\`, with one kind such as postgres and nothing after it.`);
    }
  }
}

// A session works on factory/<ticket> and never moves the base branch: no push to it, no push of every branch, and no
// merge on a branch other than its own. run.sh merges, by the merge policy or on a person's approve.
function pushesBase(args, base) {
  if (args.some((w) => ['--all', '--mirror', '--branches'].includes(w))) return true;
  if (!base) return false;
  const [, ...refspecs] = args.filter((w) => !w.startsWith('-'));
  return refspecs.some((spec) => {
    const plain = spec.replace(/^\+/, '');
    return (plain.includes(':') ? plain.slice(plain.indexOf(':') + 1) : plain).replace(/^refs\/heads\//, '') === base;
  });
}

function checkBaseBranch(command) {
  const base = process.env.FACTORY_BASE_BRANCH || config().default_branch || '';
  const merges = "run.sh merges, by the merge policy or on a person's approve";
  for (const segment of segments(command)) {
    const ws = withoutEnvAssignments(words(expand(segment)));
    const sub = gitSubcommand(ws);
    const args = ws.slice(ws.indexOf(sub) + 1);
    if (sub === 'push' && pushesBase(args, base)) deny(`a session never pushes the base branch${base ? ` ${base}` : ''} or every branch. It pushes factory/${ticket} only. ${merges}.`);
    if (sub === 'merge' && !args.includes('--abort')) {
      const at = ws.indexOf('-C');
      const dir = at >= 0 && at < ws.indexOf(sub) ? resolve(cwd, ws[at + 1]) : cwd;
      const r = spawnSync('git', ['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
      if (r.status !== 0 || r.stdout.trim() !== `factory/${ticket}`) deny(`git merge runs only on the session's branch factory/${ticket}. A session never merges into ${base || 'the base branch'}: ${merges}.`);
    }
  }
}

function isCommit(command) {
  return segments(command).some((segment) => {
    const ws = withoutEnvAssignments(words(segment));
    if (basename(ws[0] ?? '') !== 'git') return false;
    for (let i = 1; i < ws.length; i++) {
      if (ws[i] === '-C' || ws[i] === '-c') {
        i++;
        continue;
      }
      if (ws[i].startsWith('-')) continue;
      return ws[i] === 'commit';
    }
    return false;
  });
}

function commitMessage(command) {
  const flag = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:=|\s+)/.exec(command);
  if (!flag) return null;
  let rest = command.slice(flag.index + flag[0].length).replace(/^["']/, '');
  const heredoc = /^\$\(cat\s+<<-?\s*['"]?\w+['"]?\s*\n/.exec(rest);
  if (heredoc) rest = rest.slice(heredoc[0].length);
  return rest.trimStart();
}

// The commit title as the shell will pass it: the first line of the -m value.
function commitTitle(command) {
  const flag = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:=|\s+)/.exec(command);
  if (!flag) return null;
  let rest = command.slice(flag.index + flag[0].length);
  const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : null;
  if (quote) rest = rest.slice(1);
  const heredoc = /^\$\(cat\s+<<-?\s*['"]?\w+['"]?\s*\n/.exec(rest);
  if (heredoc) return rest.slice(heredoc[0].length).split('\n')[0].trim();
  if (quote) {
    const end = rest.indexOf(quote);
    if (end >= 0) rest = rest.slice(0, end);
  } else {
    rest = rest.split(/\s/)[0];
  }
  return rest.split('\n')[0].replace(/\\n[\s\S]*$/, '').trim();
}

const COMMIT_TITLE = /^(feat|fix|refactor|perf|test|docs|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: (.+)$/;

// The code standard's commit rule: commitlint config-conventional with a 72-character header and no style type.
function commitTitleProblem(title) {
  const match = COMMIT_TITLE.exec(title);
  if (!match) return 'the title must read "type(scope): subject" with type feat, fix, refactor, perf, test, docs, build, ci, chore or revert';
  if (/^[A-Z]/.test(match[3])) return 'the subject must not start with an upper-case letter';
  if (match[3].endsWith('.')) return 'the subject must not end with a full stop';
  if (title.length > 72) return `the title has ${title.length} characters, and the limit is 72`;
  return null;
}

function checkCommitTitle(command) {
  if (config().standard?.mode !== 'gate') return;
  const title = commitTitle(command);
  if (title === null) return;
  const problem = commitTitleProblem(title);
  if (problem) deny(`the commit title breaks the code standard: ${problem}. Title: "${title}"`);
}

// The services run.sh started for the session's slot (`run.sh env need`): their variables and ports, from run.sh's
// records of the session and the services, which the session cannot write.
function slotServices() {
  try {
    const session = JSON.parse(readFileSync(`${home}/factory/.sessions/${ticket}.json`, 'utf8'));
    return slotServiceEnv(home, session.slot);
  } catch {
    return { env: {}, ports: [] };
  }
}

// The commit guard runs commands.test_fast, or commands.test when no fast command is set. The gate runs the full one.
// Hooks run outside the session's sandbox, so the tests, code the coder wrote, run in confine.mjs's sandbox per
// confine_tests, and a run that changed the gate evidence, factory/config.json or factory/run.sh blocks the commit.
// They get the variables of the slot's services, as the session's own test runs do.
function runTests() {
  const settings = config();
  const testCommand = String(settings.commands?.test_fast || settings.commands?.test || '').trim();
  if (!testCommand) deny('factory/config.json has no test command, so the commit cannot be checked.');
  const tool = confineTool();
  const plan = confinePlan(settings.confine_tests, tool);
  if (plan.mode === 'refused') deny(`${plan.why}. The commit guard runs no test outside a sandbox. Commit blocked.`);
  const services = slotServices();
  const spawn =
    plan.mode === 'confined'
      ? confined(testCommand, { cwd: worktree, home, network: 'local', localBinding: settings.sandbox_local_binding !== false, tool, ports: services.ports })
      : { file: '/bin/sh', args: ['-c', testCommand], env: {} };
  const seconds = Math.min(Number(settings.test_timeout_seconds) || 600, 840);
  const check = watchEvidence(home, ticket);
  const run = spawnSync(spawn.file, spawn.args, {
    cwd: worktree,
    env: { ...process.env, ...spawn.env, ...services.env },
    encoding: 'utf8',
    timeout: seconds * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const changed = check(`the commit guard's \`${testCommand}\``);
  if (changed.length) deny(`the test command \`${testCommand}\` changed ${changed.join(', ')} in the main checkout. Commit blocked, and the merge of ${ticket} waits for a person.`);
  if (run.error) deny(`the test command \`${testCommand}\` did not finish (${run.error.code ?? run.error.message}). Commit blocked.`);
  if (run.status !== 0) {
    const tail = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim().split('\n').slice(-30).join('\n');
    deny(
      `the test command \`${testCommand}\` failed, so the commit is blocked. Fix the failure, ` +
        `or start the message with "test(red):" when this commit holds the failing test written first.\n${tail}`,
    );
  }
}

if (mode === 'scope') {
  const path = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (path) checkWriteTarget(path);
  process.exit(0);
}

if (mode === 'read') {
  const ti = input.tool_input ?? {};
  const tool = String(input.tool_name || 'Read');
  for (const key of ['file_path', 'notebook_path', 'path']) if (ti[key]) checkReadTarget(expandHome(String(ti[key])), tool);
  const pattern = expandHome(String(ti.pattern ?? ''));
  if (tool === 'Glob' && isAbsolute(pattern)) checkReadTarget(globBase(pattern), tool);
  process.exit(0);
}

if (mode === 'bash') {
  const command = input.tool_input?.command ?? '';
  const agent = String(input.agent_type ?? '').split(':').pop();
  if (agent === 'qa') checkQa(command);
  checkPersonOnly(command);
  for (const segment of segments(command)) checkSegment(segment);
  checkHostAccess(command);
  checkRemoteCommand(command);
  checkBaseBranch(command);
  if (isCommit(command)) {
    checkCommitTitle(command);
    if (!commitMessage(command)?.startsWith('test(red):')) runTests();
  }
  process.exit(0);
}

// The QC gate stops after 3 failed rounds (ticket skill, section 6). The main session counts the rounds in
// loop_count. This hook keeps a fourth coder round from starting even when the session does not act on the count.
const GATE_ROUNDS = 3;
const GATE_AGENTS = new Set(['reviewer', 'security', 'qa', 'po']);
const VERDICT_LINE = /\b(reviewer|security|qa|po)\s*:\s*(pass|fail|accept|reject)\b/i;

// Each gate agent launch goes into the gate evidence file next to the verdicts the usage hook records: the hash and the
// start of the prompt, so a person can audit how the session steered the agent. A failed write never blocks the launch.
function recordLaunch(agent, prompt, denied) {
  const record = {
    time: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    kind: 'launch',
    agent,
    prompt_sha256: createHash('sha256').update(prompt).digest('hex'),
    prompt_start: prompt.slice(0, 300),
    session_id: String(input.session_id ?? process.env.FACTORY_SESSION_ID ?? ''),
    ...(denied ? { denied } : {}),
  };
  try {
    mkdirSync(`${home}/factory/.sessions`, { recursive: true });
    appendFileSync(`${home}/factory/.sessions/gate-${ticket}.jsonl`, `${JSON.stringify(record)}\n`);
  } catch (error) {
    process.stderr.write(`factory guard (${ticket}): the ${agent} launch was not recorded: ${error.message}\n`);
  }
}

if (mode === 'agent') {
  const type = String(input.tool_input?.subagent_type ?? '').split(':').pop();
  if (GATE_AGENTS.has(type)) {
    const prompt = String(input.tool_input?.prompt ?? '');
    const steer = VERDICT_LINE.exec(prompt)?.[0];
    recordLaunch(type, prompt, steer ? `the prompt holds the verdict "${steer}"` : '');
    if (steer) {
      deny(`the prompt of the ${type} agent holds the verdict "${steer}". A gate agent reaches its verdict on its own. Name the ticket file, the worktree, the round and the diff file, and launch it again without any verdict.`);
    }
  }
  if (type === 'coder') {
    const file = resolve(home, 'factory/tickets', `${ticket}.md`);
    const loops = Number(/^loop_count:[ \t]*(\d+)/m.exec(existsSync(file) ? readFileSync(file, 'utf8') : '')?.[1] ?? 0);
    if (loops >= GATE_ROUNDS) {
      deny(
        `loop_count is ${loops}: the QC gate failed ${GATE_ROUNDS} rounds. Launch no coder. Set status needs-human with the reason ` +
          `"Question: the QC gate failed ${GATE_ROUNDS} rounds. <the open blocker and major findings>. Can the coder fix them at all? ` +
          `Recommended: <your advice>. Other options: <alternatives>." and stop.`,
      );
    }
  }
  process.exit(0);
}

deny(`unknown guard mode "${mode}".`);
