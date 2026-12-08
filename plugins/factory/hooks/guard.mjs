// Factory guard, FACTORY_BUILD.md B4. Runs as a PreToolUse hook inside factory ticket sessions.
// Mode "scope": Edit, Write, MultiEdit, NotebookEdit. Mode "bash": every Bash command. Mode "agent": every subagent launch.
// Exit 2 with a reason on stderr blocks the tool call. Exit 0 lets the normal permission rules decide.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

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
const ownLogName = new RegExp(`^${ticket}([-.]|$)`);
const tempDirs = [...new Set([tmpdir(), '/tmp', '/private/tmp'])].filter(existsSync).map((d) => realpathSync(d));

const isOwnFile = (path) => path === ticketFile || (dirname(path) === logsDir && ownLogName.test(basename(path)));

function checkWriteTarget(path, { allowTemp = false } = {}) {
  if (path === '/dev/null') return;
  const target = real(path);
  if (isOwnFile(target)) return;
  if (allowTemp && tempDirs.some((dir) => inside(target, dir))) return;
  if (!inside(target, worktree)) deny(`${target} is outside the worktree ${worktree}.`);
  if (inside(target, resolve(worktree, 'factory'))) {
    deny(`${target} is factory state. A ticket session writes only its own ticket file and log files.`);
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
  if (name === 'cd' && rest[0]) checkDir(rest[0]);
  if (name === 'git') {
    const at = rest.indexOf('-C');
    if (at >= 0 && rest[at + 1]) checkDir(rest[at + 1]);
  }
}

const QA_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'pwd', 'date', 'echo', 'diff', 'cd']);
const QA_GIT = new Set(['status', 'diff', 'log', 'show', 'rev-parse']);

function checkQa(command) {
  const allowed = [config().commands?.test, config().commands?.lint].filter(Boolean);
  if (/\$\(|`/.test(command)) deny('qa may not use command substitution.');
  for (const segment of segments(command)) {
    const { plain, files } = splitRedirects(words(expand(segment)));
    if (files.some((f) => f !== '/dev/null')) deny('qa may not write files. Remove the redirect.');
    const ws = withoutEnvAssignments(plain);
    const line = ws.join(' ');
    if (allowed.some((c) => line === c || line.startsWith(`${c} `))) continue;
    const [name, ...rest] = ws;
    if (name === 'git' && QA_GIT.has(rest.find((w) => !w.startsWith('-')))) continue;
    if (name === 'find' && rest.some((w) => /^-(exec|execdir|ok|okdir|delete|fprint)/.test(w))) {
      deny('qa may not run find with -exec, -ok or -delete.');
    }
    if (QA_COMMANDS.has(name)) continue;
    deny(`qa may run only the test command, the lint command and read-only commands. Blocked: ${segment}`);
  }
}

function isRemoteCommand(ws) {
  const [name, ...rest] = ws;
  return name === 'gh' || (name === 'git' && rest.find((w) => !w.startsWith('-')) === 'push');
}

// The sandbox lets only a bare push or gh command out (excludedCommands in session-settings.json).
// Inside it, git and gh cannot read the GitHub login, so a compound command fails.
function checkRemoteCommand(command) {
  if (config().sandbox === false) return;
  const parts = segments(command);
  for (const segment of parts) {
    const raw = words(segment);
    const ws = withoutEnvAssignments(raw);
    const nested = /(\$\(|`)\s*(gh|git\s+push)\s/.test(segment);
    if (!nested && !isRemoteCommand(ws)) continue;
    if (nested || parts.length > 1 || ws.length !== raw.length) {
      deny(
        `run \`${segment}\` as a command on its own, with no other command, ";", "&&", "|", variable assignment or "$(...)" around it. ` +
          'Only a bare git push or gh command runs outside the sandbox, where it can use the GitHub login.',
      );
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

function runTests() {
  const settings = config();
  const testCommand = settings.commands?.test;
  if (!testCommand) deny('factory/config.json has no test command, so the commit cannot be checked.');
  const seconds = Math.min(Number(settings.test_timeout_seconds) || 600, 840);
  const run = spawnSync('/bin/sh', ['-c', testCommand], {
    cwd: worktree,
    encoding: 'utf8',
    timeout: seconds * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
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

if (mode === 'bash') {
  const command = input.tool_input?.command ?? '';
  const agent = String(input.agent_type ?? '').split(':').pop();
  if (agent === 'qa') checkQa(command);
  for (const segment of segments(command)) checkSegment(segment);
  checkRemoteCommand(command);
  if (isCommit(command)) {
    checkCommitTitle(command);
    if (!commitMessage(command)?.startsWith('test(red):')) runTests();
  }
  process.exit(0);
}

// The QC gate stops after 3 failed rounds (ticket skill, section 6). The main session counts the rounds in
// loop_count. This hook keeps a fourth coder round from starting even when the session does not act on the count.
const GATE_ROUNDS = 3;

if (mode === 'agent') {
  const type = String(input.tool_input?.subagent_type ?? '').split(':').pop();
  if (type === 'coder') {
    const file = resolve(home, 'factory/tickets', `${ticket}.md`);
    const loops = Number(/^loop_count:[ \t]*(\d+)/m.exec(existsSync(file) ? readFileSync(file, 'utf8') : '')?.[1] ?? 0);
    if (loops >= GATE_ROUNDS) {
      deny(`loop_count is ${loops}: the QC gate failed ${GATE_ROUNDS} rounds. Launch no coder. Set status needs-human with the reason "the QC gate failed ${GATE_ROUNDS} rounds" and stop.`);
    }
  }
  process.exit(0);
}

deny(`unknown guard mode "${mode}".`);
