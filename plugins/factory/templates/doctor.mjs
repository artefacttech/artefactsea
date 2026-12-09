#!/usr/bin/env node
// The factory doctor: is this repository ready for the factory on this machine? Node 18 or later, no packages.
// /factory:init runs it from the plugin before any factory file exists. Later it runs as factory/doctor.mjs,
// which /factory:init copies, through `factory/run.sh doctor`.
//
//   node doctor.mjs --root <repo> [--json] [--fix] [--quick] [--no-ai] [--no-verify] [--no-save] [--out <file>]
//                   [--base <branch>] [--timeout <seconds>]
//   factory/run.sh doctor [the same options]
//
// It works in this order:
//   1. detect  from files and git only: package managers and workspaces, scripts, the team's CI files, versions,
//              .env examples, compose services and ports, the integration branch, the code host, .gitignore effects
//              on the factory's paths, tracked and untracked secret files, the repository size.
//   2. verify  in a fresh git worktree of the integration branch, never in the person's checkout: install,
//              typecheck, fast tests, full tests and lint per workspace, each timed. A script that cannot fail and
//              a red baseline are named.
//   3. diagnose each failure from a table of known patterns. Only an unmatched failure goes to `claude -p`
//              (Sonnet, at most 0.30 USD) with the output tail and the relevant files. --no-ai skips it.
//   4. fix     with --fix: only safe, local and reversible fixes, each printed before it runs. Repository changes
//              become factory/logs/doctor-proposed.patch. The person's uncommitted work is never touched.
//   5. size    the proposals: commands, targeted test commands, slots, timeout, budgets, per-machine fixes.
//   6. mode    host mode when the git host adapter reads the remote and the host CLI or credential is signed in,
//              else local mode, with the reason.
// --quick runs only the cheap checks (tools, host sign-in, docker, factory files on the base branch).
//
// Output: one line per check (✔ pass, ✘ fail, ? unknown, ! warning) with its fix, or with --json one object with
// every fact, measurement, proposal and question. The object is saved to factory/logs/doctor.json when factory/
// exists, unless --no-save. --out writes it to that file too.
// Exit: 0 no check failed; 1 a check failed; 2 a usage error.
// Environment for tests: FACTORY_CLAUDE (the claude binary), FACTORY_DOCTOR_DOCKER (the docker binary).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLAUDE = process.env.FACTORY_CLAUDE || 'claude';
const DOCKER = process.env.FACTORY_DOCTOR_DOCKER || 'docker';
const AI_MODEL = 'sonnet';
const AI_BUDGET_USD = 0.3;
const STEP_TIMEOUT_S = 1200;
// A suite under this many seconds counts as fast. A suite over HEAVY_S limits the parallel slots to 2: on the
// first real monorepo two 45-second frontend suites in parallel slots made timing-sensitive tests flake.
const FAST_S = 60;
const HEAVY_S = 30;
const MARK = { pass: '✔', fail: '✘', unknown: '?', warn: '!' };
const LANGUAGE = { node: 'JavaScript or TypeScript', python: 'Python', go: 'Go', rust: 'Rust', java: 'Java', make: 'make' };
const USAGE =
  'usage: node doctor.mjs --root <repo> [--json] [--fix] [--quick] [--no-ai] [--no-verify] [--no-save] [--out <file>] [--base <branch>] [--timeout <seconds>]\n' +
  '       factory/run.sh doctor [the same options]';

class UsageError extends Error {}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const uniq = (list) => [...new Set(list)];
const first = (text) => String(text ?? '').trim().split('\n')[0] ?? '';
const stripAnsi = (text) => String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n');
const tailLines = (text, n) => String(text).trimEnd().split('\n').slice(-n).join('\n');
const rel = (p) => posix.normalize(String(p)).replace(/^\.\//, '').replace(/^\/+/, '') || '.';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const seconds = (s) => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);
const quote = (s) => (/^[\w./@:=+-]+$/.test(s) ? s : `'${String(s).replaceAll("'", "'\\''")}'`);

// ---------- processes ----------

function run(cmd, args, { cwd, env, input, timeout = 60000 } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: 256 * 1024 * 1024,
  });
  const missing = r.error?.code === 'ENOENT';
  return { ok: r.status === 0, code: r.status, out: r.stdout ?? '', err: `${r.stderr ?? ''}${r.error && !missing ? r.error.message : ''}`, missing };
}
const git = (args, cwd, options) => run('git', args, { cwd, ...options });

// One step in its own process group, so a timeout ends the whole tree (npm, then the test runner).
let activeStep = null;
function runStep(command, cwd, { timeout = STEP_TIMEOUT_S, env = {} } = {}) {
  return new Promise((done) => {
    const start = Date.now();
    let out = '';
    const cap = 4 * 1024 * 1024;
    const child = spawn('/bin/sh', ['-c', command], {
      cwd,
      env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', ...env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeStep = child;
    const add = (chunk) => {
      out += chunk;
      if (out.length > cap) out = out.slice(-cap / 2);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let timedOut = false;
    const kill = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      setTimeout(() => kill('SIGKILL'), 5000).unref();
    }, timeout * 1000);
    child.on('error', (error) => add(`\n${error.message}\n`));
    child.on('close', (code) => {
      clearTimeout(timer);
      activeStep = null;
      done({ code: timedOut ? null : code, timedOut, seconds: Math.round((Date.now() - start) / 100) / 10, output: stripAnsi(out) });
    });
  });
}

// ---------- a git tree: the integration branch's files, read without a checkout ----------

function openTree(root, ref) {
  const list = ref ? git(['ls-tree', '-r', '-z', '--name-only', ref], root) : git(['ls-files', '-z'], root);
  const files = list.out.split('\0').filter(Boolean);
  const set = new Set(files);
  const cache = new Map();
  const read = (path) => {
    const p = rel(path);
    if (!set.has(p)) return null;
    if (!cache.has(p)) {
      if (ref) cache.set(p, git(['show', `${ref}:${p}`], root).out);
      else {
        try {
          cache.set(p, readFileSync(join(root, p), 'utf8'));
        } catch {
          cache.set(p, null);
        }
      }
    }
    return cache.get(p);
  };
  const json = (path) => {
    try {
      return JSON.parse(read(path));
    } catch {
      return null;
    }
  };
  return { root, ref, files, has: (path) => set.has(rel(path)), read, json };
}

// ---------- YAML: the subset CI and compose files use ----------
// Maps, sequences, plain and quoted scalars, block scalars, flow collections, anchors, aliases, merge keys and
// several documents. Scalars stay strings except true, false and null, so versions such as 3.10 keep their digits.

const KEY_LINE = /^((?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"[\]{},][^#]*?))\s*:(?=\s|$)(.*)$/;
const isItem = (text) => text === '-' || text.startsWith('- ');

function stripComment(line) {
  let quoteChar = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoteChar) {
      if (c === '\\' && quoteChar === '"') i++;
      else if (c === quoteChar) {
        if (quoteChar === "'" && line[i + 1] === "'") i++;
        else quoteChar = null;
      }
      continue;
    }
    if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,-]/.test(line[i - 1]))) quoteChar = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
  }
  return line;
}

function unquote(text) {
  const t = text.trim();
  if (t.length >= 2 && t[0] === '"' && t.endsWith('"')) {
    try {
      return JSON.parse(t.replace(/\\(?!["\\/bfnrtu])/g, '\\\\'));
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.length >= 2 && t[0] === "'" && t.endsWith("'")) return t.slice(1, -1).replaceAll("''", "'");
  return t;
}

function scalar(text) {
  const t = text.trim();
  if (t[0] === '"' || t[0] === "'") return unquote(t);
  if (/^(true|True|TRUE)$/.test(t)) return true;
  if (/^(false|False|FALSE)$/.test(t)) return false;
  if (/^(null|Null|NULL|~)?$/.test(t)) return null;
  return t;
}

function balanced(text) {
  let depth = 0;
  let q = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '\\' && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0;
}

function parseFlow(text) {
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  const item = (key) => {
    ws();
    const c = text[i];
    if (c === '"' || c === "'") {
      const start = i++;
      while (i < text.length && text[i] !== c) i += text[i] === '\\' && c === '"' ? 2 : 1;
      i++;
      return unquote(text.slice(start, i));
    }
    const start = i;
    while (i < text.length && !',]}'.includes(text[i]) && !(key && text[i] === ':' && /[\s,\]}]/.test(text[i + 1] ?? ' '))) i++;
    return scalar(text.slice(start, i));
  };
  const value = () => {
    ws();
    if (text[i] === '[') {
      i++;
      const out = [];
      for (let guard = 0; guard < 10000; guard++) {
        ws();
        if (i >= text.length || text[i] === ']') break;
        out.push(value());
        ws();
        if (text[i] === ',') i++;
        else break;
      }
      if (text[i] === ']') i++;
      return out;
    }
    if (text[i] === '{') {
      i++;
      const out = {};
      for (let guard = 0; guard < 10000; guard++) {
        ws();
        if (i >= text.length || text[i] === '}') break;
        const k = item(true);
        ws();
        let v = null;
        if (text[i] === ':') {
          i++;
          v = value();
        }
        out[String(k)] = v;
        ws();
        if (text[i] === ',') i++;
        else break;
      }
      if (text[i] === '}') i++;
      return out;
    }
    return item(false);
  };
  return value();
}

class Yaml {
  constructor(lines) {
    this.lines = lines;
    this.i = 0;
    this.anchors = Object.create(null);
  }
  peek() {
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        this.i++;
        continue;
      }
      return { indent: raw.length - raw.trimStart().length, text: stripComment(trimmed) };
    }
    return null;
  }
  node(indent) {
    const l = this.peek();
    if (!l || l.indent < indent) return null;
    return isItem(l.text) ? this.seq(l.indent) : this.map(l.indent);
  }
  seq(indent) {
    const out = [];
    for (let l = this.peek(); l && l.indent === indent && isItem(l.text); l = this.peek()) {
      const rest = l.text.slice(1).trimStart();
      if (!rest) {
        this.i++;
        const n = this.peek();
        out.push(n && n.indent > indent ? this.node(n.indent) : null);
        continue;
      }
      if (isItem(rest) || KEY_LINE.test(rest)) {
        // "- key: value" opens a map whose keys line up with "key". Rewrite the line and parse it as that map.
        const at = indent + (l.text.length - rest.length);
        this.lines[this.i] = ' '.repeat(at) + rest;
        out.push(this.node(at));
        continue;
      }
      this.i++;
      out.push(this.value(rest, indent));
    }
    return out;
  }
  map(indent) {
    const out = {};
    for (let l = this.peek(); l && l.indent >= indent && !(l.indent === indent && isItem(l.text)); l = this.peek()) {
      this.i++;
      if (l.indent > indent) continue;
      const m = KEY_LINE.exec(l.text);
      if (!m) continue;
      const key = unquote(m[1]);
      let rest = m[2].trim();
      let anchor = null;
      const a = /^&(\S+)\s*(.*)$/.exec(rest);
      if (a) [, anchor, rest] = a;
      let value = null;
      if (!/^!reference\b/.test(rest)) {
        rest = rest.replace(/^!!?[\w/:.-]+\s*/, '');
        if (!rest) {
          const n = this.peek();
          if (n && (n.indent > indent || (n.indent === indent && isItem(n.text)))) value = this.node(n.indent);
        } else value = this.value(rest, indent);
      }
      if (anchor) this.anchors[anchor] = value;
      if (key === '<<') {
        for (const v of [].concat(value ?? [])) if (isObject(v)) for (const [k, x] of Object.entries(v)) if (!(k in out)) out[k] = x;
      } else out[key] = value;
    }
    return out;
  }
  value(rest, indent) {
    let anchor = null;
    const a = /^&(\S+)\s*(.*)$/.exec(rest);
    if (a) [, anchor, rest] = a;
    let v;
    if (/^\*\S+$/.test(rest)) v = this.anchors[rest.slice(1)] ?? null;
    else if (/^[|>][-+0-9]*$/.test(rest)) v = this.block(indent, rest[0]);
    else if (rest[0] === '[' || rest[0] === '{') {
      let text = rest;
      while (!balanced(text) && this.i < this.lines.length) text += ` ${stripComment(this.lines[this.i++].trim())}`;
      v = parseFlow(text);
    } else {
      let text = rest;
      // A plain or quoted scalar continues on more-indented lines.
      while (this.i < this.lines.length) {
        const raw = this.lines[this.i];
        if (!raw.trim() || raw.length - raw.trimStart().length <= indent) break;
        text += ` ${stripComment(raw.trim())}`;
        this.i++;
      }
      v = scalar(text);
    }
    if (anchor) this.anchors[anchor] = v;
    return v;
  }
  block(parentIndent, style) {
    const lines = [];
    let at = null;
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i];
      if (!raw.trim()) {
        lines.push('');
        this.i++;
        continue;
      }
      const ind = raw.length - raw.trimStart().length;
      if (ind <= parentIndent || (at !== null && ind < at)) break;
      at ??= ind;
      lines.push(raw.slice(at));
      this.i++;
    }
    while (lines.length && lines.at(-1) === '') lines.pop();
    if (style === '|') return lines.join('\n');
    return lines.map((l) => (l === '' ? '\n' : l)).join(' ').replace(/ ?\n ?/g, '\n');
  }
}

export function parseYaml(text) {
  const docs = [];
  let lines = [];
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^---(\s|$)/.test(line)) {
      docs.push(lines);
      lines = [];
      const rest = stripComment(line.slice(3).trim());
      if (rest) lines.push(rest);
    } else if (/^\.\.\.\s*$/.test(line)) {
      docs.push(lines);
      lines = [];
    } else lines.push(line);
  }
  docs.push(lines);
  return docs
    .filter((d) => d.some((l) => l.trim() && !l.trim().startsWith('#')))
    .map((d) => {
      const y = new Yaml(d);
      const l = y.peek();
      return l ? y.node(l.indent) : null;
    });
}

// ---------- CI files: the team's ground truth ----------

const GITLAB_RESERVED = new Set(['stages', 'variables', 'include', 'default', 'workflow', 'image', 'services', 'before_script', 'after_script', 'cache', 'spec']);
const COMMAND_KINDS = [
  ['install', /^(npm (ci|install|i)\b(?!.*\s-g\b)|pnpm (i|install)\b|yarn(\s+install)?(\s+--[\w-]+)*\s*$|bun install\b|(python3? -m )?pip3? install\b|poetry install\b|uv sync\b|uv pip install\b|pipenv (install|sync)\b|pdm (install|sync)\b|go mod (download|tidy)\b|bundle (install)?\b|composer install\b|cargo fetch\b)/],
  ['setup', /\b(db:(migrate|seed|setup|reset)\w*|migrate\b|seed\b|createdb|pg_isready|wait-on|dockerize)\b/],
  ['typecheck', /(\btypecheck\b|type-check|check:types\b|types:check|\btsc\b(?!\s+(-b|--build))|\bmypy\b|\bpyright\b|vue-tsc)/],
  ['lint', /(\blint\b|lint:|eslint|\bruff\b|flake8|pylint|golangci-lint|go vet|clippy|prettier\s+(--check|-c)\b|format:check|biome\s+(check|lint)|stylelint|rubocop|checkstyle|spotless:check|ktlint)/],
  ['test', /(^|\s|:)(test|tests)(\s|$|:)|\btest:|vitest|\bjest\b|pytest|\bmocha\b|go test|cargo test|\bmvnw? .*\b(test|verify)\b|gradlew? .*\btest\b|\btox\b|\bnox\b|playwright test|cypress run|ctest|phpunit|rspec|node --test/],
  ['build', /(\bbuild\b|tsc (-b|--build)|go build|cargo build|\bmvnw? .*\bpackage\b|gradlew? .*\b(assemble|build)\b)/],
];
const NOT_A_COMMAND = /^(echo|printf|export|set|cat|ls|cp|mv|mkdir|rm|apt-get|apt|apk|yum|dnf|brew|curl|wget|chmod|chown|source|\.|if|fi|then|else|for|do|done|git|docker|gcloud|aws|az|kubectl|helm|terraform|sleep|true|:)\b/;

export function classifyCommand(cmd) {
  const c = String(cmd).trim();
  if (!c || NOT_A_COMMAND.test(c)) return 'other';
  for (const [kind, re] of COMMAND_KINDS) if (re.test(c)) return kind;
  return 'other';
}

function cdTo(cwd, target) {
  if (/^["']?\$\{?(CI_PROJECT_DIR|GITHUB_WORKSPACE|BITBUCKET_CLONE_DIR|WORKSPACE|BUILD_SOURCESDIRECTORY|Build\.SourcesDirectory)/.test(target) || target === '~' || target.startsWith('/')) return '.';
  return rel(posix.join(cwd, target.replace(/^["']|["']$/g, '')));
}

// Script lines in order, with the folder each runs in. `cd dir` lines move the folder for the lines after them.
function commandSteps(blocks, start = '.') {
  let cwd = start;
  const out = [];
  for (const block of blocks.flat(Infinity)) {
    if (block === null || block === undefined) continue;
    const text = isObject(block) ? Object.entries(block).map(([k, v]) => `${k}: ${v}`).join(' ') : String(block);
    for (const line of text.split('\n')) {
      for (const part of line.split(/\s*&&\s*/)) {
        const cmd = part.trim();
        if (!cmd || cmd.startsWith('#')) continue;
        const cd = /^cd\s+(\S+)\s*$/.exec(cmd);
        if (cd) cwd = cdTo(cwd, cd[1]);
        else out.push({ cmd, cwd });
      }
    }
  }
  return out;
}

const RUNTIME_IMAGES = [
  ['node', /^(?:[\w.-]+\/)*node:v?(\d+(?:\.\d+){0,2})/],
  ['python', /^(?:[\w.-]+\/)*python:(\d+(?:\.\d+){0,2})/],
  ['go', /^(?:[\w.-]+\/)*golang:(\d+(?:\.\d+){0,2})/],
  ['java', /^(?:[\w.-]+\/)*(?:eclipse-temurin|openjdk|amazoncorretto|maven:[\w.-]*?(?:jdk|temurin)-?)[:-]?(\d+)/],
  ['rust', /^(?:[\w.-]+\/)*rust:(\d+(?:\.\d+){0,2})/],
];
function imageVersions(image) {
  const out = {};
  for (const [runtime, re] of RUNTIME_IMAGES) {
    const m = re.exec(String(image ?? ''));
    if (m) out[runtime] = [m[1]];
  }
  return out;
}
const imageName = (image) => (isObject(image) ? image.name ?? null : image ?? null);
function serviceOf(s) {
  if (typeof s === 'string') return { image: s, alias: null, ports: [] };
  if (isObject(s)) return { image: s.name ?? s.image ?? null, alias: s.alias ?? null, ports: [].concat(s.ports ?? []).map(String) };
  return null;
}
const flatVars = (v) => (isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isObject(x) ? String(x.value ?? '') : String(x ?? '')])) : {});

function mergeVersions(target, add) {
  for (const [k, list] of Object.entries(add ?? {})) target[k] = uniq([...(target[k] ?? []), ...[].concat(list).filter((x) => x !== null && x !== undefined && x !== '').map(String)]);
  return target;
}

function readYaml(tree, file, ci) {
  try {
    return parseYaml(tree.read(file));
  } catch (error) {
    ci.errors.push(`${file}: ${error.message}`);
    return [];
  }
}

function globRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      re += pattern[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += pattern[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function gitlabCi(tree, file, ci, seen) {
  if (seen.has(file) || !tree.has(file)) return;
  seen.add(file);
  ci.files.push(file);
  const docs = readYaml(tree, file, ci).filter(isObject);
  const top = Object.assign({}, ...docs.filter((d) => !(Object.keys(d).length === 1 && 'spec' in d)));
  for (const inc of [].concat(top.include ?? [])) {
    const local = typeof inc === 'string' ? (/^https?:/.test(inc) ? null : inc) : isObject(inc) ? inc.local : null;
    if (local) {
      const pattern = rel(String(local));
      const re = globRegex(pattern);
      for (const f of tree.files.filter((x) => x === pattern || (pattern.includes('*') && re.test(x)))) gitlabCi(tree, f, ci, seen);
    } else if (isObject(inc) && inc.component) {
      ci.components.push({ file, component: String(inc.component).replace(/^\$CI_SERVER_FQDN\//, ''), inputs: isObject(inc.inputs) ? inc.inputs : {} });
    } else if (inc) {
      ci.unread.push(typeof inc === 'string' ? inc : inc.project ? `${inc.project}: ${[].concat(inc.file ?? []).join(', ')}` : String(inc.remote ?? inc.template ?? 'an include'));
    }
  }
  for (const [name, v] of Object.entries(top)) if (name.startsWith('.') && isObject(v)) ci.hidden[name] = v;
  const defaults = isObject(top.default) ? top.default : {};
  const vars = flatVars(top.variables);
  const resolveJob = (job, depth = 0) => {
    if (depth > 5) return job;
    const bases = [].concat(job.extends ?? []).map((n) => ci.hidden[n] ?? null).filter(Boolean).map((b) => resolveJob(b, depth + 1));
    return Object.assign({}, ...bases, job);
  };
  for (const [name, raw] of Object.entries(top)) {
    if (GITLAB_RESERVED.has(name) || name.startsWith('.') || !isObject(raw)) continue;
    const job = resolveJob(raw);
    if (!job.script) continue;
    const image = imageName(job.image ?? defaults.image ?? top.image);
    ci.jobs.push({
      file,
      name,
      image,
      services: [].concat(job.services ?? defaults.services ?? top.services ?? []).map(serviceOf).filter(Boolean),
      variables: { ...vars, ...flatVars(job.variables) },
      steps: commandSteps([job.before_script ?? defaults.before_script ?? top.before_script ?? [], job.script]),
      versions: imageVersions(image),
      allow_failure: job.allow_failure === true || isObject(job.allow_failure),
    });
  }
}

// A GitHub matrix expression (matrix.node inside the expression braces) becomes every value of that matrix key.
function matrixValues(value, matrix) {
  const m = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(String(value ?? '').trim());
  if (m) return [].concat(matrix?.[m[1]] ?? []).map(String);
  return value === null || value === undefined ? [] : [String(value)];
}

const SETUP_ACTIONS = [
  ['node', /actions\/setup-node@/, 'node-version'],
  ['python', /actions\/setup-python@/, 'python-version'],
  ['go', /actions\/setup-go@/, 'go-version'],
  ['java', /actions\/setup-java@/, 'java-version'],
];

function githubCi(tree, file, ci) {
  ci.files.push(file);
  const [wf] = readYaml(tree, file, ci).filter(isObject);
  if (!wf || !isObject(wf.jobs)) return;
  for (const [name, job] of Object.entries(wf.jobs)) {
    if (!isObject(job)) continue;
    const matrix = isObject(job.strategy?.matrix) ? job.strategy.matrix : {};
    const dir = job.defaults?.run?.['working-directory'] ?? wf.defaults?.run?.['working-directory'] ?? '.';
    const versions = {};
    const steps = [];
    for (const step of [].concat(job.steps ?? []).filter(isObject)) {
      if (step.run) steps.push(...commandSteps([step.run], rel(step['working-directory'] ?? dir)));
      for (const [runtime, re, key] of SETUP_ACTIONS) if (re.test(String(step.uses ?? ''))) mergeVersions(versions, { [runtime]: matrixValues(step.with?.[key], matrix) });
    }
    const container = imageName(job.container);
    mergeVersions(versions, imageVersions(container));
    ci.jobs.push({
      file,
      name,
      image: container,
      services: Object.entries(isObject(job.services) ? job.services : {}).map(([alias, s]) => ({ ...serviceOf(s), alias })),
      variables: { ...flatVars(wf.env), ...flatVars(job.env) },
      steps,
      versions,
      allow_failure: job['continue-on-error'] === true,
    });
  }
}

// Every object under `root` that has `key`, depth first.
function findAll(value, key, out = []) {
  if (Array.isArray(value)) for (const v of value) findAll(v, key, out);
  else if (isObject(value)) {
    if (key in value) out.push(value);
    for (const v of Object.values(value)) findAll(v, key, out);
  }
  return out;
}

function bitbucketCi(tree, file, ci) {
  ci.files.push(file);
  const [doc] = readYaml(tree, file, ci).filter(isObject);
  if (!doc) return;
  const defs = isObject(doc.definitions?.services) ? doc.definitions.services : {};
  for (const holder of findAll(doc.pipelines ?? {}, 'step')) {
    const step = holder.step;
    if (!isObject(step)) continue;
    const image = imageName(step.image ?? doc.image);
    ci.jobs.push({
      file,
      name: step.name ?? 'step',
      image,
      services: [].concat(step.services ?? []).map((n) => ({ ...serviceOf(defs[n] ?? n), alias: n })),
      variables: {},
      steps: commandSteps([step.script ?? []]),
      versions: imageVersions(image),
      allow_failure: false,
    });
  }
}

function azureCi(tree, file, ci) {
  ci.files.push(file);
  const [doc] = readYaml(tree, file, ci).filter(isObject);
  if (!doc) return;
  const versions = {};
  for (const t of findAll(doc, 'task')) {
    const task = String(t.task);
    const spec = t.inputs?.versionSpec ?? t.inputs?.version;
    if (/^(NodeTool|UseNode)@/.test(task)) mergeVersions(versions, { node: [spec] });
    if (/^UsePythonVersion@/.test(task)) mergeVersions(versions, { python: [spec] });
    if (/^GoTool@/.test(task)) mergeVersions(versions, { go: [spec] });
  }
  const blocks = [];
  for (const key of ['script', 'bash', 'pwsh', 'powershell']) for (const s of findAll(doc, key)) if (typeof s[key] === 'string') blocks.push(s[key]);
  const containers = findAll(doc, 'container').map((c) => imageName(c.container)).filter((x) => typeof x === 'string');
  ci.jobs.push({
    file,
    name: 'pipeline',
    image: containers[0] ?? null,
    services: Object.values(isObject(doc.services) ? doc.services : {}).map(serviceOf).filter(Boolean),
    variables: flatVars(doc.variables),
    steps: commandSteps(blocks),
    versions: mergeVersions(versions, imageVersions(containers[0])),
    allow_failure: false,
  });
}

function jenkinsCi(tree, file, ci) {
  ci.files.push(file);
  const text = tree.read(file) ?? '';
  const blocks = [];
  for (const m of text.matchAll(/\b(?:sh|bat)\s*\(?\s*(?:script:\s*)?('''([\s\S]*?)'''|"""([\s\S]*?)"""|'([^'\n]*)'|"([^"\n]*)")/g)) blocks.push(m[2] ?? m[3] ?? m[4] ?? m[5] ?? '');
  const images = [...text.matchAll(/\bimage\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const versions = imageVersions(images[0]);
  for (const m of text.matchAll(/\bnodejs\s+['"][^'"\d]*(\d+(?:\.\d+)*)/g)) mergeVersions(versions, { node: [m[1]] });
  ci.jobs.push({ file, name: 'Jenkinsfile', image: images[0] ?? null, services: [], variables: {}, steps: commandSteps(blocks), versions, allow_failure: false });
}

export function ciFacts(tree) {
  const ci = { files: [], jobs: [], components: [], unread: [], hidden: {}, errors: [] };
  const seen = new Set();
  for (const f of tree.files) {
    if (f === '.gitlab-ci.yml' || f === '.gitlab-ci.yaml') gitlabCi(tree, f, ci, seen);
    else if (/^\.(github|gitea|forgejo)\/workflows\/[^/]+\.ya?ml$/.test(f)) githubCi(tree, f, ci);
    else if (f === 'bitbucket-pipelines.yml') bitbucketCi(tree, f, ci);
    else if (/(^|\/)azure-pipelines[\w.-]*\.ya?ml$/.test(f)) azureCi(tree, f, ci);
    else if (/(^|\/)Jenkinsfile$/.test(f)) jenkinsCi(tree, f, ci);
  }
  const versions = {};
  const services = [];
  const commands = [];
  for (const job of ci.jobs) {
    mergeVersions(versions, job.versions);
    for (const s of job.services) if (s.image) services.push({ image: s.image, alias: s.alias, job: job.name, file: job.file });
    for (const step of job.steps) {
      const kind = classifyCommand(step.cmd);
      if (kind !== 'other') commands.push({ kind, cmd: step.cmd, cwd: step.cwd, job: job.name, file: job.file, services: job.services.map((s) => s.image).filter(Boolean) });
    }
  }
  // Inputs of GitLab CI components name workspaces, scripts and versions the component runs.
  const component = [];
  for (const c of ci.components) {
    const inputs = c.inputs;
    for (const [k, v] of Object.entries(inputs)) {
      const m = /^(node|python|go|java)_version$/.exec(k);
      if (m && v !== null) mergeVersions(versions, { [m[1]]: [v] });
    }
    const workspace = inputs.workspace ?? inputs.path ?? inputs.directory ?? inputs.working_directory ?? null;
    const scripts = Object.fromEntries(Object.entries(inputs).filter(([k, v]) => typeof v === 'string' && /(^|_)(script|command)s?$/.test(k) && !/^(before|after)_/.test(k)));
    component.push({ component: c.component, file: c.file, workspace: workspace === null ? null : rel(String(workspace)), scripts, inputs });
  }
  const { hidden, ...rest } = ci;
  return { ...rest, components: component, versions, services: uniqBy(services, (s) => s.image), commands };
}

const uniqBy = (list, key) => [...new Map(list.map((x) => [key(x), x])).values()];

// ---------- stacks: package managers, workspaces and their scripts ----------

const IGNORED_DIRS = /(^|\/)(node_modules|vendor|third_party|fixtures?|__fixtures__|testdata|examples?|dist|build|out|target|\.venv|venv)\//;
const NODE_LOCKS = [
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];
const FAST_SCRIPTS = ['test:pure', 'test:unit', 'test:fast', 'test:quick', 'unit', 'test:units'];
const FULL_SCRIPTS = ['test', 'test:all', 'test:ci'];
const TYPECHECK_SCRIPTS = ['typecheck', 'type-check', 'check:types', 'types:check', 'tsc', 'types'];
const LINT_SCRIPTS = ['lint', 'lint:all', 'eslint'];
const NO_TEST = /no test specified|^\s*(echo|exit)\b[^&|;]*$/;

const dirOf = (file) => (file.includes('/') ? posix.dirname(file) : '.');
const inDir = (dir, path) => (dir === '.' ? path : posix.join(dir, path));
const depth = (file) => file.split('/').length;
const withCd = (dir, cmd) => (dir === '.' ? cmd : `cd ${quote(dir)} && ${cmd}`);

function nodeScript(manager, stackDir, unit, script) {
  const root = unit.dir === stackDir;
  const where = root ? '' : posix.relative(stackDir === '.' ? '' : stackDir, unit.dir);
  let cmd;
  if (manager === 'pnpm') cmd = root ? `pnpm run ${script}` : `pnpm --filter ${quote(unit.name || `./${where}`)} run ${script}`;
  else if (manager === 'yarn') cmd = root ? `yarn run ${script}` : `yarn workspace ${quote(unit.name || where)} run ${script}`;
  else if (manager === 'bun') cmd = root ? `bun run ${script}` : `bun run --filter ${quote(unit.name || `./${where}`)} ${script}`;
  else if (script === 'test') cmd = root ? 'npm test' : `npm test -w ${quote(where)}`;
  else cmd = root ? `npm run ${script}` : `npm run ${script} -w ${quote(where)}`;
  return withCd(stackDir, cmd);
}

function nodeInstall(tree, dir, manager, pkg, lockfile) {
  if (manager === 'pnpm') return withCd(dir, lockfile ? 'pnpm install --frozen-lockfile' : 'pnpm install');
  if (manager === 'yarn') {
    const berry = tree.has(inDir(dir, '.yarnrc.yml')) || /^yarn@[2-9]/.test(pkg.packageManager ?? '');
    return withCd(dir, lockfile ? (berry ? 'yarn install --immutable' : 'yarn install --frozen-lockfile') : 'yarn install');
  }
  if (manager === 'bun') return withCd(dir, lockfile ? 'bun install --frozen-lockfile' : 'bun install');
  return withCd(dir, lockfile ? 'npm ci' : 'npm install');
}

function workspacePatterns(tree, dir, pkg) {
  if (Array.isArray(pkg.workspaces)) return pkg.workspaces;
  if (Array.isArray(pkg.workspaces?.packages)) return pkg.workspaces.packages;
  const pnpm = tree.read(inDir(dir, 'pnpm-workspace.yaml'));
  if (pnpm) {
    try {
      const [doc] = parseYaml(pnpm);
      if (Array.isArray(doc?.packages)) return doc.packages;
    } catch {}
  }
  return [];
}

// Picks a unit's commands from its scripts. CI evidence (a component's test_script, `npm run x -w dir`) wins.
function nodeUnit(manager, stackDir, dir, pkg, ciScripts) {
  const scripts = isObject(pkg.scripts) ? pkg.scripts : {};
  const has = (s) => typeof scripts[s] === 'string' && !NO_TEST.test(scripts[s]);
  const unit = { name: pkg.name ?? '', dir, label: dir === '.' ? '(root)' : dir, scripts: {}, commands: {}, ci: ciScripts };
  const pick = (kind, names) => {
    const s = names.find(has);
    if (!s) return;
    unit.scripts[kind] = s;
    unit.commands[kind] = nodeScript(manager, stackDir, unit, s);
  };
  pick('typecheck', TYPECHECK_SCRIPTS);
  pick('lint', LINT_SCRIPTS);
  // The unit's own test script first; without one, the test script CI runs for this folder.
  const ciTest = ciScripts.filter((s) => has(s) && /test|spec|unit/.test(s));
  pick('test', [...FULL_SCRIPTS, ...ciTest, ...FAST_SCRIPTS]);
  pick('test_fast', FAST_SCRIPTS.filter((s) => s !== unit.scripts.test));
  pick('build', ['build']);
  unit.raw = scripts;
  return unit;
}

// The script names CI runs for each workspace folder: `npm run x -w dir`, `cd dir && npm run x`, component inputs.
function ciScriptsByDir(ci) {
  const out = new Map();
  const add = (dir, script) => out.set(dir, uniq([...(out.get(dir) ?? []), script]));
  for (const c of ci.commands) {
    const m = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)(.*)$/.exec(c.cmd);
    if (!m || ['ci', 'install', 'i', 'exec', 'x'].includes(m[1])) continue;
    const ws = /(?:-w|--workspace)[= ]+["']?([^\s"']+)/.exec(m[2]);
    add(ws ? rel(ws[1]) : c.cwd, m[1] === 't' ? 'test' : m[1]);
  }
  for (const c of ci.components) {
    if (!c.workspace) continue;
    for (const v of Object.values(c.scripts)) for (const s of String(v).split(/\s+/).filter(Boolean)) add(c.workspace, s);
  }
  return out;
}

function nodeStacks(tree, ci) {
  const manifests = tree.files.filter((f) => /(^|\/)package\.json$/.test(f) && !IGNORED_DIRS.test(f) && depth(f) <= 4).sort((a, b) => depth(a) - depth(b));
  const ciScripts = ciScriptsByDir(ci);
  const stacks = [];
  const claimed = new Set();
  for (const file of manifests) {
    const dir = dirOf(file);
    if (claimed.has(dir)) continue;
    const pkg = tree.json(file);
    if (!isObject(pkg)) continue;
    const lock = NODE_LOCKS.find(([f]) => tree.has(inDir(dir, f)));
    // A nested package outside every workspace list counts only with its own lockfile.
    if (dir !== '.' && !lock && stacks.some((s) => dir.startsWith(`${s.dir === '.' ? '' : `${s.dir}/`}`))) continue;
    const manager = (pkg.packageManager ?? '').split('@')[0] || lock?.[1] || (tree.has(inDir(dir, 'pnpm-workspace.yaml')) ? 'pnpm' : 'npm');
    const patterns = workspacePatterns(tree, dir, pkg);
    const include = patterns.filter((p) => !String(p).startsWith('!')).map((p) => globRegex(rel(inDir(dir, String(p).replace(/\/+$/, '')))));
    const exclude = patterns.filter((p) => String(p).startsWith('!')).map((p) => globRegex(rel(inDir(dir, String(p).slice(1).replace(/\/+$/, '')))));
    const wsDirs = manifests.map(dirOf).filter((d) => d !== dir && include.some((re) => re.test(d)) && !exclude.some((re) => re.test(d)));
    claimed.add(dir);
    for (const d of wsDirs) claimed.add(d);
    const units = [nodeUnit(manager, dir, dir, pkg, ciScripts.get(dir) ?? [])];
    for (const d of wsDirs) {
      const wpkg = tree.json(inDir(d, 'package.json'));
      if (isObject(wpkg)) units.push(nodeUnit(manager, dir, d, wpkg, ciScripts.get(d) ?? []));
    }
    stacks.push({
      ecosystem: 'node',
      dir,
      manager,
      lockfile: lock ? inDir(dir, lock[0]) : null,
      workspaces: wsDirs,
      install: nodeInstall(tree, dir, manager, pkg, Boolean(lock)),
      units,
      targeted: [],
    });
  }
  for (const s of stacks) {
    for (const u of s.units) {
      for (const kind of ['test_fast', 'test', 'typecheck']) if (u.commands[kind]) s.targeted.push(u.commands[kind]);
    }
    s.targeted = uniq(s.targeted);
  }
  return stacks;
}

function toml(text) {
  const sections = new Set([...String(text ?? '').matchAll(/^\s*\[\[?([\w.-]+)\]?\]/gm)].map((m) => m[1]));
  const value = (key) => new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm').exec(text ?? '')?.[1] ?? null;
  return { sections, value, text: String(text ?? '') };
}

function pythonStacks(tree) {
  const names = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'];
  const dirs = uniq(tree.files.filter((f) => names.includes(posix.basename(f)) && !IGNORED_DIRS.test(f) && depth(f) <= 3).map(dirOf)).sort((a, b) => depth(a) - depth(b));
  const stacks = [];
  for (const dir of dirs) {
    if (stacks.some((s) => s.dir === '.' || dir.startsWith(`${s.dir}/`))) continue;
    const at = (f) => inDir(dir, f);
    const py = toml(tree.read(at('pyproject.toml')));
    const deps = [py.text, tree.read(at('requirements.txt')), tree.read(at('requirements-dev.txt')), tree.read(at('Pipfile')), tree.read(at('setup.cfg'))].join('\n');
    let manager = 'pip';
    if (tree.has(at('uv.lock')) || py.sections.has('tool.uv')) manager = 'uv';
    else if (tree.has(at('poetry.lock')) || py.sections.has('tool.poetry')) manager = 'poetry';
    else if (tree.has(at('Pipfile'))) manager = 'pipenv';
    else if (tree.has(at('pdm.lock')) || py.sections.has('tool.pdm')) manager = 'pdm';
    const prefix = { uv: 'uv run ', poetry: 'poetry run ', pipenv: 'pipenv run ', pdm: 'pdm run ', pip: '.venv/bin/' }[manager];
    const reqs = ['requirements.txt', 'requirements-dev.txt', 'requirements/dev.txt', 'requirements/test.txt'].filter((f) => tree.has(at(f)));
    const install = {
      uv: tree.has(at('uv.lock')) ? 'uv sync --frozen' : 'uv sync',
      poetry: 'poetry install',
      pipenv: 'pipenv install --dev',
      pdm: 'pdm install',
      pip: `python3 -m venv .venv && ${reqs.length ? reqs.map((r) => `.venv/bin/pip install -r ${r}`).join(' && ') : '.venv/bin/pip install -e .'}`,
    }[manager];
    const pytest = py.sections.has('tool.pytest.ini_options') || tree.has(at('pytest.ini')) || tree.has(at('conftest.py')) || /\bpytest\b/.test(deps);
    const commands = {};
    commands.test = pytest ? `${prefix}pytest -q` : manager === 'pip' ? '.venv/bin/python -m unittest' : `${prefix}python -m unittest`;
    if (pytest && /markers[\s\S]{0,400}\b(slow|integration)\b/.test(py.text + (tree.read(at('pytest.ini')) ?? ''))) commands.test_fast = `${prefix}pytest -q -m "not slow and not integration"`;
    if (py.sections.has('tool.ruff') || tree.has(at('ruff.toml')) || tree.has(at('.ruff.toml')) || /\bruff\b/.test(deps)) commands.lint = `${prefix}ruff check .`;
    else if (tree.has(at('.flake8')) || /\[flake8\]/.test(deps) || /\bflake8\b/.test(deps)) commands.lint = `${prefix}flake8`;
    if (py.sections.has('tool.mypy') || tree.has(at('mypy.ini')) || /\bmypy\b/.test(deps)) commands.typecheck = `${prefix}mypy .`;
    else if (py.sections.has('tool.pyright') || tree.has(at('pyrightconfig.json'))) commands.typecheck = `${prefix}pyright`;
    for (const k of Object.keys(commands)) commands[k] = withCd(dir, commands[k]);
    stacks.push({
      ecosystem: 'python',
      dir,
      manager,
      lockfile: ['uv.lock', 'poetry.lock', 'Pipfile.lock', 'pdm.lock'].map(at).find((f) => tree.has(f)) ?? null,
      workspaces: [],
      install: withCd(dir, install),
      units: [{ name: posix.basename(dir === '.' ? tree.root : dir), dir, label: dir === '.' ? '(root)' : dir, scripts: {}, commands, ci: [] }],
      targeted: uniq([withCd(dir, pytest ? `${prefix}pytest` : commands.test), commands.typecheck].filter(Boolean)),
      requires_python: py.value('requires-python'),
    });
  }
  return stacks;
}

function goStacks(tree) {
  const mods = tree.files.filter((f) => posix.basename(f) === 'go.mod' && !IGNORED_DIRS.test(f) && depth(f) <= 4).sort((a, b) => depth(a) - depth(b));
  return mods.map((file) => {
    const dir = dirOf(file);
    const text = tree.read(file) ?? '';
    const golangci = ['.golangci.yml', '.golangci.yaml', '.golangci.toml'].some((f) => tree.has(inDir(dir, f)));
    const commands = {
      typecheck: withCd(dir, 'go vet ./...'),
      lint: withCd(dir, golangci ? 'golangci-lint run' : 'go vet ./...'),
      test_fast: withCd(dir, 'go test -short ./...'),
      test: withCd(dir, 'go test ./...'),
      build: withCd(dir, 'go build ./...'),
    };
    if (!golangci) delete commands.typecheck;
    return {
      ecosystem: 'go',
      dir,
      manager: 'go',
      lockfile: tree.has(inDir(dir, 'go.sum')) ? inDir(dir, 'go.sum') : null,
      workspaces: [],
      install: withCd(dir, 'go mod download'),
      units: [{ name: /^module\s+(\S+)/m.exec(text)?.[1] ?? dir, dir, label: dir === '.' ? '(root)' : dir, scripts: {}, commands, ci: [] }],
      targeted: [withCd(dir, 'go test'), withCd(dir, 'go vet')],
      go_version: /^go\s+(\d+(?:\.\d+){0,2})/m.exec(text)?.[1] ?? null,
    };
  });
}

function otherStacks(tree) {
  const stacks = [];
  if (tree.has('Cargo.toml')) {
    stacks.push({
      ecosystem: 'rust',
      dir: '.',
      manager: 'cargo',
      lockfile: tree.has('Cargo.lock') ? 'Cargo.lock' : null,
      workspaces: [],
      install: 'cargo fetch',
      units: [{ name: 'cargo', dir: '.', label: '(root)', scripts: {}, commands: { lint: 'cargo clippy --all-targets -- -D warnings', test_fast: 'cargo test --lib', test: 'cargo test', build: 'cargo build' }, ci: [] }],
      targeted: ['cargo test'],
    });
  }
  if (tree.has('pom.xml')) {
    const mvn = tree.has('mvnw') ? './mvnw' : 'mvn';
    stacks.push({
      ecosystem: 'java',
      dir: '.',
      manager: 'maven',
      lockfile: null,
      workspaces: [],
      install: `${mvn} -B -q dependency:resolve`,
      units: [{ name: 'maven', dir: '.', label: '(root)', scripts: {}, commands: { test: `${mvn} -B -q test`, build: `${mvn} -B -q -DskipTests package` }, ci: [] }],
      targeted: [`${mvn} -B -q test`],
    });
  } else if (tree.has('build.gradle') || tree.has('build.gradle.kts')) {
    const gradle = tree.has('gradlew') ? './gradlew' : 'gradle';
    stacks.push({
      ecosystem: 'java',
      dir: '.',
      manager: 'gradle',
      lockfile: tree.has('gradle.lockfile') ? 'gradle.lockfile' : null,
      workspaces: [],
      install: '',
      units: [{ name: 'gradle', dir: '.', label: '(root)', scripts: {}, commands: { test: `${gradle} test`, build: `${gradle} assemble` }, ci: [] }],
      targeted: [`${gradle} test`],
    });
  }
  return stacks;
}

// A Makefile fills in only what no manifest gave.
function makeTargets(tree) {
  const text = tree.read('Makefile') ?? tree.read('makefile') ?? '';
  return new Set([...text.matchAll(/^([A-Za-z][\w-]*)\s*:(?!=)/gm)].map((m) => m[1]));
}

export function detectStacks(tree, ci) {
  const stacks = [...nodeStacks(tree, ci), ...pythonStacks(tree), ...goStacks(tree), ...otherStacks(tree)];
  const make = makeTargets(tree);
  if (!stacks.length && make.size) {
    const commands = Object.fromEntries(
      [
        ['test', ['test', 'check']],
        ['lint', ['lint']],
        ['build', ['build']],
      ]
        .map(([k, names]) => [k, names.find((n) => make.has(n))])
        .filter(([, n]) => n)
        .map(([k, n]) => [k, `make ${n}`]),
    );
    stacks.push({ ecosystem: 'make', dir: '.', manager: 'make', lockfile: null, workspaces: [], install: make.has('install') ? 'make install' : make.has('setup') ? 'make setup' : '', units: [{ name: 'make', dir: '.', label: '(root)', scripts: {}, commands, ci: [] }], targeted: commands.test ? [commands.test] : [] });
  }
  stacks.forEach((s, i) => {
    s.id = stacks.length === 1 ? s.ecosystem : `${s.ecosystem}${s.dir === '.' ? '' : `:${s.dir}`}`;
    if (stacks.filter((x) => x.id === s.id).length > 1) s.id = `${s.id}#${i}`;
  });
  return stacks;
}

// ---------- scripts that cannot fail ----------

const CANNOT_FAIL = [
  [/\|\|\s*true\b/, '`|| true` turns every failure into success'],
  [/\|\|\s*:\s*($|[;&|)])/, '`|| :` turns every failure into success'],
  [/\|\|\s*exit\s+0\b/, '`|| exit 0` turns every failure into success'],
  [/(^|;|&&)\s*exit\s+0\s*$/, 'it ends with `exit 0`'],
  [/;\s*true\s*$/, 'it ends with `; true`'],
  [/^\s*(echo|printf)\b[^&|;]*$/, 'it only prints a message'],
];

// Why a script can never fail, or null. Follows `npm run <other>` one level inside the same package.
export function cannotFail(script, scripts = {}, seen = new Set()) {
  const text = String(script ?? '');
  for (const [re, why] of CANNOT_FAIL) if (re.test(text)) return why;
  for (const m of text.matchAll(/(?:npm|pnpm|yarn|bun)\s+run\s+([\w:.-]+)/g)) {
    if (seen.has(m[1]) || typeof scripts[m[1]] !== 'string') continue;
    seen.add(m[1]);
    const why = cannotFail(scripts[m[1]], scripts, seen);
    if (why) return `its script ${m[1]} cannot fail: ${why}`;
  }
  return null;
}

// A step that passed while its output reports errors did not really check anything.
const PASSED_WITH_ERRORS = [
  /Oops! Something went wrong/,
  /ESLint couldn't find/,
  /Cannot find (?:module|package) ['"][^'"]+['"]/,
  /command not found/,
  /\b[1-9]\d* errors?\b(?! and 0)/,
  /^\s*Error: /m,
];

// ---------- failing tests ----------

export function failingTests(output) {
  const text = stripAnsi(output);
  const found = [];
  const add = (name) => {
    const n = String(name).trim().replace(/\s+\d+(\.\d+)?\s*m?s$/, '');
    if (n && !found.includes(n)) found.push(n);
  };
  for (const m of text.matchAll(/^\s*FAIL\s+(\S.*?>.*?)\s*$/gm)) add(m[1]); // vitest: FAIL  file > suite > name
  for (const m of text.matchAll(/^\s*●\s+(.+?)\s*$/gm)) if (!/Console|Test suite failed to run/.test(m[1])) add(m[1]); // jest
  for (const m of text.matchAll(/^FAILED\s+(\S+::\S+)/gm)) add(m[1]); // pytest -q
  for (const m of text.matchAll(/^(\S+\.py::\S+)\s+FAILED/gm)) add(m[1]); // pytest -v
  for (const m of text.matchAll(/^\s*--- FAIL: (\S+)/gm)) add(m[1]); // go test
  for (const m of text.matchAll(/^test (\S+) \.\.\. FAILED/gm)) add(m[1]); // cargo test
  for (const m of text.matchAll(/^not ok \d+ - (.+)$/gm)) add(m[1]); // node --test, TAP
  for (const m of text.matchAll(/<<< FAIL(?:URE|ED)!\s*-?\s*(?:in\s+)?(\S+)/g)) add(m[1]); // surefire
  if (!found.length) {
    for (const m of text.matchAll(/^\s*FAIL\s+(\S+\.(?:test|spec)\.\w+)\b/gm)) add(m[1]); // vitest or jest file lines
    for (const m of text.matchAll(/^\s*[×✗✖]\s+(.+?)\s*$/gm)) add(m[1]);
  }
  return found.slice(0, 50);
}

// ---------- known failures ----------

const KNOWN_PORTS = { postgres: 5432, mysql: 3306, redis: 6379, mongo: 27017, rabbitmq: 5672, elasticsearch: 9200, kafka: 9092, minio: 9000 };
const SERVICE_KINDS = [
  ['postgres', /postgres|postgis|timescale/],
  ['mysql', /mysql|mariadb/],
  ['redis', /redis|valkey|keydb/],
  ['mongo', /mongo/],
  ['rabbitmq', /rabbitmq/],
  ['elasticsearch', /elasticsearch|opensearch/],
  ['kafka', /kafka|redpanda/],
  ['minio', /minio/],
];
const serviceKind = (image) => SERVICE_KINDS.find(([, re]) => re.test(String(image ?? '')))?.[0] ?? 'service';

function lockVersion(lock, pkg) {
  if (!isObject(lock?.packages)) return null;
  for (const [path, entry] of Object.entries(lock.packages)) if (path.endsWith(`node_modules/${pkg}`) && entry?.version) return entry.version;
  for (const entry of Object.values(lock.packages)) if (entry?.optionalDependencies?.[pkg]) return entry.optionalDependencies[pkg];
  return null;
}

const PLATFORM = `${platform()}-${arch()}`;
const BREW = platform() === 'darwin' ? 'brew install' : 'your package manager';

// Each pattern: id, a regex over the output tail, and what it means here. kind: safe (doctor --fix applies it
// locally and reversibly), repo (a repository change: a proposed patch or a fix branch), config (a factory/config.json
// value init writes), manual (a person does it).
export const PATTERNS = [
  {
    id: 'platform-binary',
    re: /(?:Cannot find (?:module|package)|Unable to resolve|Failed to load|missing the package|Could not find) ['"]?((?:@[\w.-]+\/)?[\w.-]*?(?:darwin|linux|win32|freebsd)[-.](?:arm64|x64|ia32|arm|universal)[\w.-]*?)['".\s]|Could not load the "sharp" module using the ([\w-]+) runtime|The package "(@esbuild\/[\w-]+)" could not be found/,
    build(m, ctx) {
      const pkg = m[1] ?? m[3] ?? (m[2] ? `@img/sharp-${m[2]}` : null);
      const version = lockVersion(ctx.lock, pkg);
      const spec = version ? `${pkg}@${version}` : pkg;
      const npm = ctx.manager === 'npm' || !ctx.manager;
      return {
        cause: `the platform package ${pkg} of an optional dependency is missing: the lockfile was made on another platform, so the install skipped it on ${PLATFORM}.`,
        fix: npm ? `npm install --no-save ${spec}` : `reinstall the dependencies on this machine (${ctx.manager} install --force)`,
        kind: npm ? 'safe' : 'manual',
        machine: npm ? { after_install: [`npm install --no-save ${spec}`] } : null,
        rerun: true,
      };
    },
  },
  {
    id: 'docker-down',
    re: /Cannot connect to the Docker daemon|Is the docker daemon running|error during connect:.*docker|docker\.sock: connect: (no such file|connection refused)/i,
    build: () => ({
      cause: 'Docker is not running.',
      fix: platform() === 'darwin' ? 'open -a Docker' : 'start the Docker daemon, for example sudo systemctl start docker',
      kind: platform() === 'darwin' ? 'safe' : 'manual',
      action: platform() === 'darwin' ? { type: 'start-docker' } : null,
      rerun: true,
    }),
  },
  {
    id: 'refused-port',
    re: /ECONNREFUSED\s+\[?(?:[\w.:-]*?)\]?:(\d{2,5})\b|connect ECONNREFUSED [\w.:[\]]*:(\d{2,5})|[Cc]onnection refused[^\n]*?(?:port\s+|:)(\d{2,5})\b|Is the server running on [\s\S]{0,160}?port (\d{2,5})|Can't connect to MySQL server on '[^']*?:?(\d{2,5})?'/,
    build(m, ctx) {
      const port = Number(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? 0) || null;
      const svc = ctx.compose.find((s) => s.ports.some((p) => p.host === port));
      if (svc) {
        return {
          cause: `the tests connect to port ${port}, where ${svc.file} publishes the ${svc.kind} service "${svc.name}" (${svc.image}), but nothing listens there.`,
          fix: `docker compose -f ${quote(svc.file)} up -d ${quote(svc.name)}`,
          kind: 'safe',
          action: { type: 'compose-up', file: svc.file, service: svc.name, port },
          undo: `docker compose -f ${quote(svc.file)} stop ${quote(svc.name)}`,
          service: { ...svc, port },
          rerun: true,
        };
      }
      const kind = Object.entries(KNOWN_PORTS).find(([, p]) => p === port)?.[0];
      return {
        cause: `the tests connect to port ${port ?? '(unknown)'}, but nothing listens there${kind ? `: they expect a ${kind} server` : ''}.`,
        fix: kind ? `start a ${kind} server on port ${port}, or give each slot its own with slot_setup_command` : `start the service the tests expect on port ${port}`,
        kind: 'manual',
        service: kind ? { kind, port, image: null, name: kind, file: null, environment: {} } : null,
      };
    },
  },
  {
    id: 'database-missing',
    re: /database "([\w-]+)" does not exist|Unknown database '([\w-]+)'/,
    build: (m) => ({
      cause: `the database ${m[1] ?? m[2]} does not exist on the server the tests reach.`,
      fix: `create it and run the migrations, or set slot_setup_command so each slot creates its own`,
      kind: 'config',
    }),
  },
  {
    id: 'port-in-use',
    re: /EADDRINUSE[^\n]*?:(\d{2,5})|address already in use[^\n]*?:(\d{2,5})/i,
    build: (m) => ({ cause: `another process already listens on port ${m[1] ?? m[2]}.`, fix: `find it with lsof -nP -iTCP:${m[1] ?? m[2]} -sTCP:LISTEN and stop it, or move slots.base_port`, kind: 'manual' }),
  },
  {
    id: 'runtime-version',
    re: /The engine "(\w+)" is incompatible with this module\. Expected version "([^"]+)"\. Got "([^"]+)"|go: go\.mod requires go >= ([\d.]+) \(running go ([\d.]+)|requires a different Python: ([\d.]+) not in '([^']+)'|Unsupported engine[\s\S]{0,200}?required: \{[^}]*node: '([^']+)'/,
    build: (m) => ({
      cause: m[1]
        ? `${m[1]} ${m[3]} runs here, but the module wants ${m[2]}.`
        : m[4]
          ? `go ${m[5]} runs here, but go.mod wants go ${m[4]} or later.`
          : m[6]
            ? `Python ${m[6]} runs here, but the project wants ${m[7]}.`
            : `this Node.js version does not satisfy ${m[8]}.`,
      fix: 'install and select the wanted version (nvm, fnm, pyenv, asdf or mise), then run the doctor again',
      kind: 'manual',
    }),
  },
  {
    id: 'missing-env',
    re: /(?:[Mm]issing|[Rr]equired|[Uu]ndefined) (?:required )?(?:environment variable|env(?:ironment)? var(?:iable)?|env)s?:?\s*['"`]?([A-Z][A-Z0-9_]{2,})|\b([A-Z][A-Z0-9_]{2,}) (?:is not set|is required|must be set|environment variable is (?:missing|required))|KeyError: '([A-Z][A-Z0-9_]{2,})'|Invalid environment variables?[\s\S]{0,200}?\b([A-Z][A-Z0-9_]{2,})\b/,
    build(m, ctx) {
      const name = m[1] ?? m[2] ?? m[3] ?? m[4];
      const example = ctx.env.find((e) => e.keys.includes(name));
      return {
        cause: `the environment variable ${name} is not set. Fresh worktrees have no .env file: run.sh writes only the slot_env lines into env_file.`,
        fix: `add a ${name}=<value> line to slot_env${example ? ` (${example.file} documents it)` : ''}`,
        kind: 'config',
        env: name,
      };
    },
  },
  {
    id: 'lockfile-sync',
    re: /can only install packages when your package\.json and package-lock\.json[\s\S]{0,40}are in sync|ERR_PNPM_OUTDATED_LOCKFILE|Your lockfile needs to be updated|The lockfile would have been modified|YN0028/,
    build: () => ({
      cause: 'the lockfile does not match package.json on the integration branch.',
      fix: 'on a fix branch, run the install command without the frozen flag (npm install) and commit the lockfile',
      kind: 'repo',
    }),
  },
  {
    id: 'playwright-browsers',
    re: /Executable doesn't exist at [^\n]*ms-playwright|npx playwright install/,
    build: () => ({ cause: 'the Playwright browsers are not installed on this machine.', fix: 'npx playwright install chromium', kind: 'safe', action: { type: 'shell', command: 'npx playwright install chromium', where: 'worktree' }, rerun: true }),
  },
  {
    id: 'sandbox-block',
    re: /Operation not permitted|sandbox-exec|deny\(\d+\) (?:file-write|network)|EPERM: operation not permitted/,
    build: () => ({
      cause: 'the operating system sandbox blocked a write or a network call.',
      fix: 'add the folder to sandbox.filesystem.allowWrite in factory/session-settings.json, or move the cache with sandbox_env',
      kind: 'manual',
    }),
  },
  {
    id: 'disk-full',
    re: /ENOSPC|No space left on device/,
    build: () => ({ cause: 'the disk is full.', fix: 'free disk space, for example the package caches and old factory worktrees (factory/run.sh cleanup)', kind: 'manual' }),
  },
  {
    id: 'host-login',
    re: /You are not logged into any GitHub hosts|gh auth login|glab auth login|No token found|could not read Username for|Authentication failed for/,
    build: () => ({ cause: 'the git host CLI or credential is not signed in.', fix: 'sign in (gh auth login, glab auth login or az login), or run in local mode', kind: 'manual' }),
  },
  {
    id: 'missing-tool',
    re: /(?:^|\n)(?:\/bin\/)?(?:sh|bash|zsh)(?::\s*line \d+)?:\s*([\w.+-]+):\s*(?:command )?not found|command not found:\s*([\w.+-]+)|spawn ([\w.+-]+) ENOENT|exec: "([\w.+-]+)": executable file not found/,
    build: (m) => ({ cause: `the tool ${m[1] ?? m[2] ?? m[3] ?? m[4]} is not installed on this machine.`, fix: `install ${m[1] ?? m[2] ?? m[3] ?? m[4]} with ${BREW}`, kind: 'manual' }),
  },
  {
    id: 'network',
    re: /ENOTFOUND|EAI_AGAIN|getaddrinfo|ETIMEDOUT|socket hang up|Could not resolve host/,
    build: () => ({ cause: 'a download failed: the package registry or a host is unreachable from this machine.', fix: 'check the network, the proxy and the registry settings (.npmrc, pip.conf), then run the doctor again', kind: 'manual' }),
  },
  {
    id: 'python-module',
    re: /ModuleNotFoundError: No module named '([\w.]+)'/,
    build: (m) => ({ cause: `the Python module ${m[1]} is not installed in the environment the command used.`, fix: 'run the install command, or declare the module in the project dependencies', kind: 'manual' }),
  },
  {
    id: 'module-missing',
    re: /Cannot find (?:module|package) ['"]([^'"./][^'"]*)['"]/,
    build: (m) => ({ cause: `the package ${m[1]} is not installed: it is missing from the dependencies or the install skipped it.`, fix: `declare ${m[1]} in the package that imports it, on a fix branch`, kind: 'repo' }),
  },
];

export function diagnose(output, ctx = {}) {
  const text = stripAnsi(output ?? '');
  const c = { compose: [], env: [], lock: null, manager: 'npm', ...ctx };
  for (const p of PATTERNS) {
    const m = p.re.exec(text);
    if (m) return { pattern: p.id, source: 'table', match: m[0].slice(0, 200), ...p.build(m, c) };
  }
  return null;
}

// Missing platform packages, found in the lockfile before anything runs: an optional dependency lists packages for
// several platforms, and the lockfile has none of them for this one.
export function lockfilePlatformGaps(lock, current = PLATFORM) {
  if (!isObject(lock?.packages)) return [];
  const [os, cpu] = current.split('-');
  const present = new Set(Object.keys(lock.packages).map((p) => p.replace(/^.*node_modules\//, '')));
  const gaps = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    const opts = Object.entries(entry?.optionalDependencies ?? {});
    const platformOpts = opts.filter(([name]) => /(darwin|linux|win32|freebsd)[-.](arm64|x64|ia32|arm|universal)/.test(name));
    if (platformOpts.length < 2) continue;
    const mine = platformOpts.filter(([name]) => name.includes(`${os}-${cpu}`) || (os === 'darwin' && name.includes('darwin-universal')));
    if (!mine.length || mine.some(([name]) => present.has(name))) continue;
    const [name, version] = mine.find(([n]) => !/-(musl|gnueabihf)\b/.test(n)) ?? mine[0];
    gaps.push({ parent: path.replace(/^.*node_modules\//, ''), package: name, version });
  }
  return uniqBy(gaps, (g) => g.package);
}

// ---------- the code host ----------

const KNOWN_HOSTS = [
  [/^github\.com$/, 'github'],
  [/^gitlab\.com$/, 'gitlab'],
  [/^bitbucket\.org$/, 'bitbucket'],
  [/^(ssh\.)?dev\.azure\.com$|^vs-ssh\.visualstudio\.com$|\.visualstudio\.com$/, 'azure'],
  [/^codeberg\.org$/, 'gitea'],
  [/gitlab/, 'gitlab'],
  [/gitea|forgejo/, 'gitea'],
  [/bitbucket/, 'bitbucket'],
  [/github/, 'github'],
];
const PUBLIC_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'dev.azure.com', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com']);
const HOST_CLI = { github: 'gh', gitlab: 'glab', azure: 'az' };
const HOST_NAMES = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps', gitea: 'Gitea or Forgejo' };
const CI_HOST = [
  [/^\.gitlab-ci\.ya?ml$/, 'gitlab'],
  [/^\.github\/workflows\//, 'github'],
  [/^bitbucket-pipelines\.yml$/, 'bitbucket'],
  [/azure-pipelines/, 'azure'],
  [/^\.(gitea|forgejo)\/workflows\//, 'gitea'],
];

// The same reading as splitRemote in factory/run.sh: scheme, host and path segments of the origin URL, or null for
// a local path or a file:// URL.
export function splitRemote(url) {
  let scheme;
  let host;
  let raw;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    scheme = u.protocol.slice(0, -1).toLowerCase();
    if (scheme === 'file' || !u.host) return null;
    host = u.host;
    raw = u.pathname;
  } else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(url);
    if (!scp) return null;
    scheme = 'ssh';
    host = scp[1];
    raw = scp[2];
  }
  const segments = raw
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  host = host.toLowerCase();
  return { scheme, host, hostname: host.replace(/:\d+$/, ''), segments };
}

const redact = (url) => String(url ?? '').replace(/\/\/[^/@]*@/, '//');
const webOrigin = (r) => (r.scheme === 'http' || r.scheme === 'https' ? `${r.scheme}://${r.host}` : `https://${r.hostname}`);

const PROBES = [
  ['gitlab', '/api/v4/version', (res, body) => (res.status === 401 && /"message"\s*:\s*"401 Unauthorized"/.test(body)) || (res.ok && /"version"/.test(body) && /"revision"/.test(body))],
  ['gitea', '/api/v1/version', (res, body) => res.ok && /^\s*\{\s*"version"/.test(body)],
  ['bitbucket', '/rest/api/1.0/application-properties', (res, body) => res.ok && /"displayName"\s*:\s*"Bitbucket"/i.test(body)],
  ['github', '/api/v3/meta', (res, body) => Boolean(res.headers.get('x-github-enterprise-version')) || /"installed_version"/.test(body)],
  ['azure', '/_apis/connectionData', (res) => [...res.headers.keys()].some((h) => /^x-(tfs|vss)-/i.test(h))],
  ['azure', '/tfs/_apis/connectionData', (res) => [...res.headers.keys()].some((h) => /^x-(tfs|vss)-/i.test(h))],
];

// Unauthenticated version endpoints of the self-hosted hosts. The first that answers names the host.
export async function probeHost(origin, timeoutMs = 4000) {
  const answers = await Promise.all(
    PROBES.map(async ([kind, path, ok]) => {
      try {
        const res = await fetch(`${origin}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
        const body = (await res.text()).slice(0, 4096);
        return ok(res, body) ? { kind, endpoint: path } : null;
      } catch {
        return null;
      }
    }),
  );
  return answers.find(Boolean) ?? null;
}

async function detectHost(remoteUrl, tree, config, { probe }) {
  const host = { remote: redact(remoteUrl), kind: null, url: '', host: '', source: '', reason: '', ci_hint: null };
  host.ci_hint = CI_HOST.find(([re]) => tree.files.some((f) => re.test(f)))?.[1] ?? null;
  if (!remoteUrl) host.reason = 'the repository has no remote "origin"';
  const r = remoteUrl ? splitRemote(remoteUrl) : null;
  if (remoteUrl && !r) host.reason = `the origin remote ${host.remote} is a local path, not a code host`;
  if (r) {
    host.host = r.hostname;
    const known = KNOWN_HOSTS.find(([re]) => re.test(r.hostname))?.[1];
    if (known) {
      host.kind = known;
      host.source = 'the remote host name';
      if (!PUBLIC_HOSTS.has(r.hostname) && !r.hostname.endsWith('.visualstudio.com')) host.url = webOrigin(r);
    } else if (probe) {
      const found = await probeHost(webOrigin(r));
      if (found) {
        host.kind = found.kind;
        host.url = webOrigin(r);
        host.source = `${webOrigin(r)}${found.endpoint}`;
      } else host.reason = `${r.hostname} answered none of the GitLab, Gitea or Forgejo, Bitbucket Data Center, GitHub Enterprise and Azure DevOps Server version endpoints`;
    } else host.reason = `${r.hostname} is no known host name (the full doctor probes it)`;
  }
  if (config?.git_host) host.configured = { kind: config.git_host, url: config.git_host_url ?? '' };
  return host;
}

// The adapter's own reading when factory/run.sh exists; before init, the same rules run.sh applies.
function adapterCheck(root, host) {
  const runSh = join(root, 'factory', 'run.sh');
  if (existsSync(runSh) && existsSync(join(root, 'factory', 'config.json'))) {
    const r = run(runSh, ['pr', 'repo'], { cwd: root, timeout: 30000 });
    if (r.ok) return { ok: true, how: 'factory/run.sh pr repo', repo: safeJson(r.out) };
    const why = first(`${r.err}\n${r.out}`.replace(/factory\/run\.sh pr: /g, ''));
    return { ok: false, how: 'factory/run.sh pr repo', error: /usage:/.test(why) ? 'factory/run.sh has no pr verbs: it is older than plugin 1.2.0. Run /factory:init --upgrade.' : why };
  }
  const kind = host.configured?.kind ?? host.kind;
  if (!kind) return { ok: false, how: 'the origin remote', error: host.reason || 'the code host is unknown' };
  const r = splitRemote(host.remoteFull ?? '');
  if (!r) return { ok: false, how: 'the origin remote', error: host.reason || 'the origin URL has no host' };
  const segs = r.segments;
  const need = {
    github: segs.length >= 2,
    gitea: segs.length >= 2,
    gitlab: segs.length >= 2,
    bitbucket: r.hostname === 'bitbucket.org' ? segs.length === 2 : segs.length >= 2,
    azure: segs.includes('_git') || (segs[0] === 'v3' && segs.length === 4),
  }[kind];
  return need ? { ok: true, how: 'the origin remote', repo: { kind, host: r.hostname, path: segs.join('/') } } : { ok: false, how: 'the origin remote', error: `the origin URL does not have the form git_host ${kind} needs` };
}

const safeJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function hostLogin(kind, hostname) {
  const cli = (cmd, args, what) => {
    const r = run(cmd, args, { timeout: 20000 });
    if (r.missing) return { ok: false, what, detail: `${cmd} is not installed`, fix: `install ${cmd} with ${BREW}` };
    return r.ok ? { ok: true, what, detail: `${what} is signed in to ${hostname}` } : { ok: false, what, detail: first(`${r.err}\n${r.out}`) || `${what} is not signed in`, fix: `${cmd === 'az' ? 'az login' : `${cmd} auth login --hostname ${hostname}`}` };
  };
  if (kind === 'github') return cli('gh', ['auth', 'status', '--hostname', hostname], 'gh');
  if (kind === 'gitlab') return cli('glab', ['auth', 'status', '--hostname', hostname], 'glab');
  if (kind === 'azure') {
    const a = cli('az', ['account', 'show', '--output', 'none'], 'az');
    if (!a.ok) return a;
    const e = run('az', ['extension', 'show', '--name', 'azure-devops', '--output', 'none'], { timeout: 20000 });
    return e.ok ? a : { ok: false, what: 'az', detail: 'the azure-devops extension is missing', fix: 'az extension add --name azure-devops' };
  }
  // Bitbucket and Gitea go through the credential git push uses. Only its presence is kept; the value is dropped here.
  const r = run('git', ['credential', 'fill'], { input: `protocol=https\nhost=${hostname}\n\n`, env: { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' }, timeout: 15000 });
  const stored = r.ok && /^password=./m.test(r.out);
  return stored
    ? { ok: true, what: 'git credential', detail: `git has a stored credential for https://${hostname}` }
    : { ok: false, what: 'git credential', detail: `git has no stored credential for https://${hostname}`, fix: 'store one with a git credential helper, for example by one HTTPS push' };
}

const LOCAL_NOTE = 'Local mode opens no PR: each ticket leaves a branch and factory/logs/<id>-pr.md.';

export function decideMode({ host, adapter, login }) {
  const kind = host.configured?.kind ?? host.kind;
  if (!kind || (!host.kind && host.reason && !adapter.ok)) return { value: 'local', reason: `${host.reason || 'the code host is unknown'}. ${LOCAL_NOTE}` };
  if (!adapter.ok) return { value: 'local', reason: `the git host adapter cannot read the remote (${adapter.how}): ${adapter.error}` };
  if (!login?.ok) return { value: 'local', reason: `${login?.what ?? 'the host login'} is not ready: ${login?.detail ?? 'not checked'}. Sign in (${login?.fix ?? 'see above'}) for host mode.` };
  return { value: 'host', reason: `${adapter.how} reads ${HOST_NAMES[kind]} at ${adapter.repo?.web ?? adapter.repo?.host ?? host.host}, and ${login.detail}.` };
}

// ---------- git: the integration branch ----------

function integrationBranch(root, forced, configured) {
  const refOf = (b) => (git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`], root).ok ? `origin/${b}` : git(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], root).ok ? b : null);
  // --base also takes any commit, so the doctor can check the state before an earlier install.
  const anyRef = (b) => refOf(b) ?? (git(['rev-parse', '--verify', '--quiet', `${b}^{commit}`], root).ok ? b : null);
  if (forced) return { branch: forced, ref: anyRef(forced), reason: 'given with --base or FACTORY_BASE_BRANCH', sure: true, candidates: [forced] };
  if (configured) return { branch: configured, ref: refOf(configured), reason: 'default_branch in factory/config.json', sure: true, candidates: [configured] };
  const head = first(git(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], root).out);
  if (head) {
    const branch = head.replace(/^origin\//, '');
    return { branch, ref: refOf(branch), reason: 'origin/HEAD points to it', sure: true, candidates: [branch] };
  }
  const time = (args) => Number(first(git(['log', '-1', ...args, '--format=%ct'], root).out)) || 0;
  const candidates = ['main', 'master', 'develop', 'dev', 'trunk']
    .map((branch) => ({ branch, ref: refOf(branch) }))
    .filter((c) => c.ref)
    .map((c) => ({ ...c, merged: time(['--merges', c.ref]), last: time([c.ref]) }))
    .sort((a, b) => b.merged - a.merged || b.last - a.last);
  if (!candidates.length) return { branch: null, ref: null, reason: 'no origin/HEAD, and none of main, master, develop, dev or trunk exists', sure: false, candidates: [] };
  const best = candidates[0];
  return {
    branch: best.branch,
    ref: best.ref,
    reason: candidates.length === 1 ? `no origin/HEAD; ${best.branch} is the only usual integration branch` : `no origin/HEAD; ${best.branch} has the most recent merge of ${candidates.map((c) => c.branch).join(', ')}`,
    sure: candidates.length === 1,
    candidates: candidates.map((c) => c.branch),
  };
}

// ---------- .gitignore and the paths the factory commits ----------

// [path, the negation glob that covers files like it]. Runtime paths (tickets, logs) stay ignored on purpose.
export const FACTORY_PATHS = [
  ['.claude/settings.json'],
  ['.claude/skills/repo-conventions/SKILL.md'],
  ['.claude/rules/code-standard.md'],
  ['CLAUDE.md'],
  ['CONTEXT.md'],
  ['.mcp.json'],
  ['docs/adr/README.md', '/docs/adr/*.md'],
  ['docs/conventions/code-standard.md'],
  ['factory/README.md'],
  ['factory/VERSION'],
  ['factory/BOARD.md'],
  ['factory/config.json'],
  ['factory/run.sh'],
  ['factory/doctor.mjs'],
  ['factory/confine.mjs'],
  ['factory/monitor.mjs'],
  ['factory/standard-check.mjs'],
  ['factory/standard-baseline.json'],
  ['factory/prices.json'],
  ['factory/session-settings.json'],
  ['factory/usage.csv'],
  ['factory/tickets/_TEMPLATE.md'],
  ['factory/memory/INDEX.md', '/factory/memory/*.md'],
  ['factory/archive/T-001.md', '/factory/archive/*.md'],
  ['factory/archive/.gitkeep'],
  ['factory/seeds/.gitkeep'],
  ['factory/integrations/board_sync.sh'],
  ['factory/integrations/jira.md'],
  ['factory/launchd/factory-watch.plist'],
];

// A scratch repository with the integration branch's .gitignore files and the person's info/exclude, where
// `git check-ignore --no-index` answers for paths that do not exist yet.
function ignoreLab(root, tree) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'factory-doctor-ignore-'));
  git(['init', '-q'], dir);
  const sources = tree.files.filter((f) => posix.basename(f) === '.gitignore');
  for (const f of sources) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), tree.read(f) ?? '');
  }
  const exclude = first(git(['rev-parse', '--git-path', 'info/exclude'], root).out);
  const excludeFile = exclude ? resolve(root, exclude) : null;
  if (excludeFile && existsSync(excludeFile)) writeFileSync(join(dir, '.git', 'info', 'exclude'), readFileSync(excludeFile, 'utf8'));
  const sourceSet = new Set(sources);
  return {
    sources,
    check(paths) {
      const r = git(['check-ignore', '--no-index', '-v', '-n', '--stdin'], dir, { input: `${paths.join('\n')}\n` });
      const out = new Map();
      for (const line of r.out.split('\n').filter(Boolean)) {
        const tab = line.lastIndexOf('\t');
        const path = line.slice(tab + 1);
        const m = /^(.*?):(\d*):(.*)$/.exec(line.slice(0, tab)) ?? [];
        const pattern = m[3] ?? '';
        const source = m[1] ?? '';
        out.set(path, {
          ignored: Boolean(pattern) && !pattern.startsWith('!'),
          source: source.startsWith(dir) ? source.slice(dir.length + 1) : source,
          line: Number(m[2]) || null,
          pattern,
          scope: sourceSet.has(source) ? 'repo' : source ? 'machine' : null,
        });
      }
      return out;
    },
    append(lines) {
      const file = join(dir, '.gitignore');
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n`);
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// For each wanted path that the team's .gitignore ignores: re-include every ignored parent folder and ignore its other
// content again, then re-include the file. Git cannot re-include a file inside an ignored folder, so the order counts.
export function gitignoreFacts(root, tree, wanted = FACTORY_PATHS) {
  const lab = ignoreLab(root, tree);
  try {
    const paths = wanted.map(([p]) => p);
    const before = lab.check(paths);
    const ignored = paths.filter((p) => before.get(p)?.ignored).map((p) => ({ path: p, ...before.get(p) }));
    const lines = [];
    const add = (list) => {
      const fresh = list.filter((l) => !lines.includes(l));
      if (!fresh.length) return;
      lines.push(...fresh);
      lab.append(fresh);
    };
    for (const [path, glob] of wanted) {
      if (!before.get(path)?.ignored || before.get(path)?.scope !== 'repo') continue;
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join('/');
        const st = lab.check([`${d}/`]).get(`${d}/`);
        if (st?.ignored && st.scope === 'repo') add([`!/${d}/`, `/${d}/*`]);
      }
      if (lab.check([path]).get(path)?.ignored) add([glob ? `!${glob}` : `!/${path}`]);
    }
    const after = lab.check(paths);
    const unresolved = paths.filter((p) => after.get(p)?.ignored).map((p) => ({ path: p, ...after.get(p) }));
    const text = tree.read('.gitignore');
    const block = lines.length ? ['# factory: paths the factory commits, re-included from the rules above', ...lines] : [];
    return { ignored, negations: block, unresolved, patch: block.length ? appendPatch('.gitignore', text, block) : '' };
  } finally {
    lab.cleanup();
  }
}

// A unified diff that appends lines to a file; `git apply` takes it.
export function appendPatch(file, oldText, added) {
  if (oldText === null || oldText === undefined || oldText === '') {
    return [`--- /dev/null`, `+++ b/${file}`, `@@ -0,0 +1,${added.length} @@`, ...added.map((l) => `+${l}`), ''].join('\n');
  }
  const lines = oldText.split('\n');
  const newline = oldText.endsWith('\n');
  if (newline) lines.pop();
  const ctx = lines.slice(-3);
  const start = lines.length - ctx.length + 1;
  const out = [`--- a/${file}`, `+++ b/${file}`];
  if (newline) {
    out.push(`@@ -${start},${ctx.length} +${start},${ctx.length + added.length} @@`, ...ctx.map((l) => ` ${l}`), ...added.map((l) => `+${l}`));
  } else {
    out.push(
      `@@ -${start},${ctx.length} +${start},${ctx.length + added.length} @@`,
      ...ctx.slice(0, -1).map((l) => ` ${l}`),
      `-${ctx.at(-1)}`,
      '\\ No newline at end of file',
      `+${ctx.at(-1)}`,
      ...added.map((l) => `+${l}`),
    );
  }
  return `${out.join('\n')}\n`;
}

// A unified diff that replaces one line of a file.
function replaceLinePatch(file, text, index, replacement) {
  const lines = text.split('\n');
  const from = Math.max(0, index - 3);
  const to = Math.min(lines.length - (text.endsWith('\n') ? 1 : 0), index + 4);
  const ctx = lines.slice(from, to);
  const at = index - from;
  return [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${from + 1},${ctx.length} +${from + 1},${ctx.length} @@`,
    ...ctx.map((l, i) => (i === at ? `-${l}\n+${replacement}` : ` ${l}`)),
    '',
  ].join('\n');
}

// ---------- secrets ----------

const SECRET_FILES = [
  ['**/.env', /(^|\/)\.env$/],
  ['**/.env.*', /(^|\/)\.env\.(?!(example|sample|template|dist|defaults?|schema)$)[^/]+$/],
  ['**/*.pem', /\.pem$/],
  ['**/*.key', /\.key$/],
  ['**/*.p12', /\.p12$/],
  ['**/*.pfx', /\.pfx$/],
  ['**/*.jks', /\.jks$/],
  ['**/*.keystore', /\.keystore$/],
  ['**/*.ppk', /\.ppk$/],
  ['**/id_rsa', /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/],
  ['**/credentials.json', /(^|\/)credentials\.json$/],
  ['**/service-account*.json', /(^|\/)service-account[^/]*\.json$/],
  ['**/*.tfvars', /\.tfvars$/],
  ['**/*.tfstate', /\.tfstate(\.backup)?$/],
  ['**/.netrc', /(^|\/)\.netrc$/],
  ['**/.npmrc', /(^|\/)\.npmrc$/],
];
const SECRET_DIRS = /(^|\/)(secrets?|\.secrets|credentials|\.ssh|\.aws|\.gnupg|private[-_]?keys?)\/$/;
// Ignored folders of dependencies, caches and build output: never searched for secret files.
const BULK_DIRS = /(^|\/)(node_modules|\.venv|venv|\.tox|vendor|dist|build|out|target|coverage|\.next|\.nuxt|\.cache|\.turbo|\.gradle|\.idea|__pycache__|\.pytest_cache|\.mypy_cache|\.git)\/$/;

export function secretFacts(root, tree) {
  const tracked = uniq([...tree.files, ...git(['ls-files', '-z'], root).out.split('\0').filter(Boolean)]);
  // Untracked files one by one, ignored ones with each ignored folder collapsed, then the files of the ignored
  // folders that are not dependency or build output: a certs/ or terraform/ folder may hold keys and state.
  const ls = (args) => git(['ls-files', '-z', '-o', ...args], root, { timeout: 120000 }).out.split('\0').filter(Boolean);
  const collapsed = ls(['-i', '--exclude-standard', '--directory', '--no-empty-directory']);
  const searched = collapsed.filter((p) => p.endsWith('/') && !BULK_DIRS.test(p) && !SECRET_DIRS.test(p)).slice(0, 40);
  const untrackedList = uniq([...ls(['--exclude-standard']), ...collapsed, ...(searched.length ? ls(['-i', '--exclude-standard', '--', ...searched]) : [])]).slice(0, 50000);
  const match = (path) => SECRET_FILES.find(([, re]) => re.test(path))?.[0] ?? null;
  const trackedHits = tracked.map((path) => ({ path, pattern: match(path) })).filter((x) => x.pattern && !(x.pattern === '**/.npmrc'));
  const untrackedHits = untrackedList.filter((p) => !p.endsWith('/')).map((path) => ({ path, pattern: match(path) })).filter((x) => x.pattern);
  // A secret folder, listed itself when ignored, or through the untracked files inside it.
  const parents = (p) => p.split('/').slice(0, -1).map((_, i, parts) => `${parts.slice(0, i + 1).join('/')}/`);
  const dirs = uniq(untrackedList.flatMap(parents).filter((d) => SECRET_DIRS.test(d))).filter((d, _, all) => !all.some((o) => o !== d && d.startsWith(o)));
  const deny = uniq([...untrackedHits.flatMap(({ path }) => [`Read(**/${path})`, `Edit(**/${path})`]), ...dirs.flatMap((d) => [`Read(**/${d}**)`, `Edit(**/${d}**)`])]);
  return {
    tracked: trackedHits,
    untracked: untrackedHits,
    dirs,
    deny,
    patterns_with_fixtures: uniq(trackedHits.map((x) => x.pattern)),
  };
}

// A Read or Edit deny rule of the project settings that hides a tracked file: on the first real repository,
// Read(**/*.key) hid a committed TLS test fixture and the suite failed inside the sandbox.
export function denyRuleHits(settingsText, tracked) {
  let rules = [];
  try {
    rules = JSON.parse(settingsText ?? '{}').permissions?.deny ?? [];
  } catch {
    return [];
  }
  const hits = [];
  for (const rule of rules) {
    const m = /^(?:Read|Edit)\((.*)\)$/.exec(String(rule));
    if (!m || /^(~|\/\/)/.test(m[1])) continue;
    const re = globRegex(m[1].replace(/^\.?\//, ''));
    const file = tracked.find((f) => re.test(f));
    if (file) hits.push({ rule, file });
  }
  return hits;
}

// ---------- the rest of the facts ----------

const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|rb|php|cs|swift|scala|c|cc|cpp|h|hpp|vue|svelte)$/;

function sizeFacts(root, tree) {
  const sources = tree.files.filter((f) => SOURCE_EXT.test(f) && !IGNORED_DIRS.test(f) && !/(^|\/)(generated|__generated__|gen)\//.test(f) && !/\.min\.js$/.test(f));
  let lines = 0;
  if (sources.length) {
    const exts = uniq(sources.map((f) => `*${posix.extname(f)}`));
    const args = ['grep', '-I', '-c', '', ...(tree.ref ? [tree.ref] : []), '--', ...exts];
    for (const line of git(args, root, { timeout: 120000 }).out.split('\n')) {
      const n = Number(line.slice(line.lastIndexOf(':') + 1));
      if (Number.isFinite(n)) lines += n;
    }
  }
  const df = run('df', ['-Pk', root]).out.trim().split('\n').at(-1)?.split(/\s+/) ?? [];
  return {
    source_files: sources.length,
    lines,
    cpus: cpus().length,
    memory_gb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    disk_free_gb: Number(df[3]) ? Math.round((Number(df[3]) / 1024 ** 2) * 10) / 10 : null,
  };
}

function envFacts(root, tree) {
  const examples = tree.files.filter((f) => /(^|\/)\.env\.(example|sample|template|dist|defaults?)$/.test(f) || /(^|\/)(example|sample)\.env$/.test(f));
  return examples.map((file) => {
    const text = tree.read(file) ?? '';
    const values = {};
    for (const m of text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/gm)) values[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    const dir = dirOf(file);
    const local = inDir(dir, '.env');
    return { file, dir, keys: Object.keys(values), values, env_file: local, present: existsSync(join(root, local)) };
  });
}

function composeFacts(tree) {
  const files = tree.files.filter((f) => /^(docker-)?compose([.-][\w.-]+)?\.ya?ml$/.test(posix.basename(f)) && !IGNORED_DIRS.test(f));
  const services = [];
  for (const file of files) {
    let doc;
    try {
      [doc] = parseYaml(tree.read(file));
    } catch {
      continue;
    }
    if (!isObject(doc?.services)) continue;
    for (const [name, s] of Object.entries(doc.services)) {
      if (!isObject(s)) continue;
      const ports = [].concat(s.ports ?? []).map((p) => {
        if (isObject(p)) return { host: Number(p.published) || null, container: Number(p.target) || null };
        const parts = String(p).replace(/\/(tcp|udp)$/, '').split(':');
        return parts.length === 1 ? { host: null, container: Number(parts[0]) || null } : { host: Number(parts.at(-2)) || null, container: Number(parts.at(-1)) || null };
      });
      const environment = Array.isArray(s.environment)
        ? Object.fromEntries(s.environment.map((l) => String(l).split(/=(.*)/s).slice(0, 2)))
        : isObject(s.environment)
          ? Object.fromEntries(Object.entries(s.environment).map(([k, v]) => [k, String(v ?? '')]))
          : {};
      services.push({ file, name, image: s.image ?? null, container_name: s.container_name ?? null, ports, environment, kind: serviceKind(s.image ?? name) });
    }
  }
  return services;
}

function listening(port, host = '127.0.0.1', ms = 600) {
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

function versionOf(cmd, args, re = /(\d+\.\d+(?:\.\d+)?)/) {
  const r = run(cmd, args, { timeout: 15000 });
  if (r.missing) return null;
  return re.exec(`${r.out}\n${r.err}`)?.[1] ?? null;
}

const parseVer = (v) => {
  const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v ?? ''));
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
};
const cmpVer = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// A subset of semver ranges: ||, >=, >, <=, <, ^, ~, x-ranges and exact versions. Unknown parts count as satisfied.
export function satisfies(version, range) {
  const v = parseVer(version);
  if (!v) return null;
  const text = String(range ?? '').trim();
  if (!text || /^(lts|node|latest|stable|\*)/i.test(text)) return true;
  return text.split('||').some((alt) =>
    alt
      .trim()
      .replace(/([<>=~^]+)\s+/g, '$1')
      .split(/\s+/)
      .filter(Boolean)
      .every((c) => {
        const m = /^(\^|~|>=|<=|>|<|=)?v?(\d+|x|\*)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/.exec(c);
        if (!m) return true;
        const parts = [m[2], m[3], m[4]].map((x) => (x === undefined || x === 'x' || x === '*' ? null : Number(x)));
        const want = parts.map((n) => n ?? 0);
        const cmp = cmpVer(v, want);
        switch (m[1] ?? '') {
          case '>=':
            return cmp >= 0;
          case '>':
            return cmp > 0;
          case '<=':
            return cmp <= 0;
          case '<':
            return cmp < 0;
          case '^':
            return v[0] === want[0] && cmp >= 0;
          case '~':
            return v[0] === want[0] && (parts[1] === null || v[1] === want[1]) && cmp >= 0;
          default:
            return parts.every((n, i) => n === null || v[i] === n);
        }
      }),
  );
}

function versionFacts(tree, stacks, ci) {
  const out = {};
  const want = (runtime, source, value, kind) => {
    if (value === null || value === undefined || value === '') return;
    (out[runtime] ??= { wanted: [], have: null }).wanted.push({ source, value: String(value).trim(), kind });
  };
  const toolVersions = tree.read('.tool-versions') ?? '';
  for (const s of stacks.filter((x) => x.ecosystem === 'node')) {
    for (const u of s.units) {
      for (const f of ['.nvmrc', '.node-version']) want('node', inDir(u.dir, f), first(tree.read(inDir(u.dir, f))), 'exact');
      const pkg = tree.json(inDir(u.dir, 'package.json'));
      want('node', `${inDir(u.dir, 'package.json')} engines`, pkg?.engines?.node, 'range');
      want('node', `${inDir(u.dir, 'package.json')} volta`, pkg?.volta?.node, 'exact');
    }
  }
  want('node', '.tool-versions', /^nodejs\s+(\S+)/m.exec(toolVersions)?.[1], 'exact');
  for (const s of stacks.filter((x) => x.ecosystem === 'python')) {
    want('python', inDir(s.dir, '.python-version'), first(tree.read(inDir(s.dir, '.python-version'))), 'exact');
    want('python', `${inDir(s.dir, 'pyproject.toml')} requires-python`, s.requires_python, 'range');
  }
  want('python', '.tool-versions', /^python\s+(\S+)/m.exec(toolVersions)?.[1], 'exact');
  for (const s of stacks.filter((x) => x.ecosystem === 'go')) want('go', `${inDir(s.dir, 'go.mod')} go`, s.go_version ? `>=${s.go_version}` : null, 'range');
  for (const [runtime, list] of Object.entries(ci.versions ?? {})) for (const v of list) if (!/\$/.test(v)) want(runtime, 'CI', v, 'ci');
  const have = {
    node: () => versionOf('node', ['--version']),
    python: () => versionOf('python3', ['--version']),
    go: () => versionOf('go', ['version'], /go(\d+\.\d+(?:\.\d+)?)/),
    java: () => versionOf('java', ['-version'], /version "?(\d+(?:\.\d+){0,2})/),
    rust: () => versionOf('rustc', ['--version']),
  };
  for (const [runtime, facts] of Object.entries(out)) {
    facts.have = have[runtime]?.() ?? null;
    facts.checks = facts.wanted.map((w) => ({
      ...w,
      ok: facts.have === null ? null : w.kind === 'range' ? satisfies(facts.have, w.value) : satisfies(facts.have, w.value.replace(/^v/, '').split('.').length === 1 ? `${w.value.replace(/^v/, '')}.x` : w.value.replace(/^v/, '')),
    }));
  }
  return out;
}

function commitFormat(root, ref) {
  const subjects = git(['log', '-50', '--no-merges', '--format=%s', ...(ref ? [ref] : [])], root).out.split('\n').filter(Boolean);
  if (!subjects.length) return 'no history yet: Conventional Commits, type(scope): subject';
  const conventional = subjects.filter((s) => /^(feat|fix|refactor|perf|test|docs|build|ci|chore|revert|style)(\([\w./-]+\))?!?: /.test(s)).length;
  return conventional / subjects.length >= 0.6 ? 'Conventional Commits: type(scope): subject' : `free-form subjects (${conventional} of the last ${subjects.length} follow Conventional Commits)`;
}

// ---------- the report document ----------

function newDoc(root, args) {
  return {
    schema: 1,
    doctor_version: doctorVersion(),
    time: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    root,
    platform: PLATFORM,
    options: { quick: args.quick, fix: args.fix, ai: args.ai, verify: args.verify && !args.quick },
    facts: {},
    checks: [],
    verify: null,
    diagnoses: [],
    fixes: [],
    proposals: {},
    questions: [],
    repo_changes: [],
    summary: {},
  };
}

function doctorVersion() {
  for (const file of [join(HERE, '..', '.claude-plugin', 'plugin.json'), join(HERE, 'VERSION')]) {
    try {
      const text = readFileSync(file, 'utf8');
      return file.endsWith('.json') ? JSON.parse(text).version : text.trim().split(/\s/)[0];
    } catch {}
  }
  return 'unknown';
}

function check(doc, id, status, title, extra = {}) {
  const entry = { id, status, title, ...extra };
  const at = doc.checks.findIndex((c) => c.id === id);
  if (at >= 0) doc.checks[at] = entry;
  else doc.checks.push(entry);
  return entry;
}

// ---------- tools ----------

function toolChecks(doc, stacks, needs) {
  const tools = [
    ['git', ['--version'], true, 'git is required'],
    ['node', ['--version'], true, 'factory/run.sh needs Node.js 18 or later'],
    [CLAUDE, ['--version'], true, 'the factory starts claude sessions'],
  ];
  const managers = { npm: 'npm', pnpm: 'pnpm', yarn: 'yarn', bun: 'bun', uv: 'uv', poetry: 'poetry', pipenv: 'pipenv', pdm: 'pdm', pip: 'python3', go: 'go', cargo: 'cargo', maven: 'mvn', gradle: 'gradle', make: 'make' };
  for (const s of stacks) {
    const tool = s.manager === 'maven' && s.install.startsWith('./mvnw') ? null : s.manager === 'gradle' && s.units[0]?.commands.test?.startsWith('./gradlew') ? null : managers[s.manager];
    if (tool && !tools.some(([t]) => t === tool)) tools.push([tool, ['--version'], true, `the ${s.id} stack uses ${tool}`]);
  }
  if (needs.docker) tools.push([DOCKER, ['--version'], true, needs.docker]);
  if (needs.hostCli) tools.push([needs.hostCli, ['--version'], false, `git_host ${needs.hostKind} goes through ${needs.hostCli}`]);
  for (const [tool, args, required, why] of tools) {
    const r = run(tool, args, { timeout: 15000 });
    const name = basename(tool);
    const version = /(\d+\.\d+(?:\.\d+)?)/.exec(`${r.out}\n${r.err}`)?.[1] ?? '';
    if (r.missing) check(doc, `tools.${name}`, required ? 'fail' : 'warn', `${name}: not installed`, { detail: why, fix: `install ${name} with ${BREW}`, fix_kind: 'manual' });
    else if (name === 'node' && parseVer(version)?.[0] < 18) check(doc, `tools.${name}`, 'fail', `node ${version}: too old`, { detail: why, fix: 'install Node.js 18 or later', fix_kind: 'manual' });
    else check(doc, `tools.${name}`, 'pass', `${name} ${version}`.trim());
  }
}

async function dockerState(doc, compose, needed) {
  if (!needed) return null;
  const r = run(DOCKER, ['info', '--format', '{' + '{.ServerVersion}}'], { timeout: 20000 });
  const up = r.ok;
  const state = { up, detail: up ? `server ${first(r.out)}` : first(r.err) || 'docker info failed', services: [] };
  for (const s of compose) {
    for (const p of s.ports.filter((x) => x.host)) state.services.push({ file: s.file, name: s.name, kind: s.kind, port: p.host, listening: await listening(p.host) });
  }
  if (r.missing) check(doc, 'docker', 'fail', 'docker: not installed', { detail: 'the compose services and CI services need it', fix: `install Docker Desktop or ${BREW} docker`, fix_kind: 'manual' });
  else if (!up) {
    const d = PATTERNS.find((p) => p.id === 'docker-down').build();
    check(doc, 'docker', 'fail', 'docker: not running', { detail: state.detail, fix: d.fix, fix_kind: d.kind, action: d.action });
  } else check(doc, 'docker', 'pass', `docker: running (${state.detail})`);
  return state;
}

// ---------- verify ----------

export function planSteps(stacks) {
  const steps = [];
  for (const s of stacks) {
    if (s.install) steps.push({ id: `install${stacks.length > 1 ? `:${s.id}` : ''}`, kind: 'install', stack: s.id, unit: null, command: s.install });
    for (const u of s.units) {
      for (const kind of ['typecheck', 'lint', 'test_fast', 'test']) {
        const command = u.commands[kind];
        if (!command || (kind === 'test_fast' && command === u.commands.test)) continue;
        steps.push({ id: `${kind}:${u.label}`, kind, stack: s.id, unit: u.label, command, script: u.scripts[kind] ? u.raw?.[u.scripts[kind]] ?? null : null, raw: u.raw ?? {} });
      }
    }
  }
  return steps;
}

function makeWorktree(root, ref) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), 'factory-doctor-'));
  const dir = join(parent, basename(root));
  const r = git(['worktree', 'add', '--detach', '--quiet', dir, ref], root, { timeout: 600000 });
  if (!r.ok) {
    rmSync(parent, { recursive: true, force: true });
    return { error: first(r.err) || 'git worktree add failed' };
  }
  return { dir, parent };
}

function removeWorktree(root, wt) {
  if (!wt?.dir) return;
  git(['worktree', 'remove', '--force', wt.dir], root, { timeout: 600000 });
  rmSync(wt.parent, { recursive: true, force: true });
}

function stepContext(facts, wtDir, stack) {
  const lockFile = stack?.lockfile && stack.manager === 'npm' ? join(wtDir, stack.lockfile) : null;
  let lock = null;
  if (lockFile && existsSync(lockFile)) lock = safeJson(readFileSync(lockFile, 'utf8'));
  return { compose: facts.compose, env: facts.env, lock, manager: stack?.manager };
}

async function verify(doc, facts, args, logDir) {
  const steps = planSteps(facts.stacks);
  const base = facts.git.base;
  doc.verify = { ref: base.ref, sha: null, worktree: null, steps: [] };
  if (!base.ref) {
    check(doc, 'verify.worktree', 'unknown', 'verify: skipped, no integration branch to check out', { fix: 'name it with --base <branch>', fix_kind: 'manual' });
    return;
  }
  const wt = makeWorktree(facts.git.root, base.ref);
  if (wt.error) {
    check(doc, 'verify.worktree', 'fail', `verify: cannot create a worktree of ${base.ref}`, { detail: wt.error, fix_kind: 'manual' });
    return;
  }
  cleanupWorktree = () => removeWorktree(facts.git.root, wt);
  doc.verify.sha = first(git(['rev-parse', '--short', 'HEAD'], wt.dir).out);
  doc.verify.worktree = wt.dir;
  check(doc, 'verify.worktree', 'pass', `verify: fresh worktree of ${base.ref} at ${doc.verify.sha}`, { detail: wt.dir });
  const failedInstall = new Set();
  try {
    for (const step of steps) {
      const stack = facts.stacks.find((s) => s.id === step.stack);
      if (failedInstall.has(step.stack)) {
        doc.verify.steps.push({ ...step, status: 'unknown', seconds: null, reason: 'the install failed' });
        check(doc, `verify.${step.id}`, 'unknown', `${step.id}: not run, the install failed`, { command: step.command });
        continue;
      }
      progress(args, `running ${step.id}: ${step.command}`);
      let result = await runStep(step.command, wt.dir, { timeout: args.timeout });
      let entry = record(doc, step, result, stepContext(facts, wt.dir, stack), logDir);
      if (step.kind === 'install' && entry.status === 'pass') {
        const fixes = await installMachineFixes(doc, facts, stack, wt.dir, args);
        if (fixes.length) entry.machine_fixes = fixes;
      }
      if (entry.status === 'fail' && entry.diagnosis?.kind === 'safe' && args.fix) {
        const applied = await applyFix(doc, entry.diagnosis, { root: facts.git.root, worktree: wt.dir, args, stack });
        if (applied && entry.diagnosis.rerun) {
          progress(args, `running ${step.id} again after the fix`);
          result = await runStep(step.command, wt.dir, { timeout: args.timeout });
          const again = record(doc, step, result, stepContext(facts, wt.dir, stack), logDir, entry);
          entry = again;
        }
      }
      if (step.kind === 'install' && entry.status === 'fail') failedInstall.add(step.stack);
    }
  } finally {
    removeWorktree(facts.git.root, wt);
    cleanupWorktree = null;
  }
}

// The lockfile check before the first command: a missing platform package of this machine.
async function installMachineFixes(doc, facts, stack, wtDir, args) {
  if (!stack || stack.manager !== 'npm' || !stack.lockfile) return [];
  const gaps = facts.lockfile_gaps?.[stack.id] ?? [];
  if (!gaps.length || !args.fix) return [];
  const applied = [];
  for (const g of gaps) {
    const command = `npm install --no-save ${g.package}@${g.version}`;
    const ok = await applyFix(doc, { pattern: 'platform-binary', fix: command, kind: 'safe', machine: { after_install: [command] } }, { root: facts.git.root, worktree: wtDir, args, stack });
    if (ok) applied.push(command);
  }
  return applied;
}

function record(doc, fullStep, result, ctx, logDir, earlier = null) {
  const { raw, ...step } = fullStep;
  const output = result.output ?? '';
  const status = result.code === 0 ? 'pass' : 'fail';
  const entry = { ...step, status, seconds: result.seconds, exit: result.code, timed_out: result.timedOut, output_tail: tailLines(output, 40) };
  if (earlier) entry.first_attempt = { status: earlier.status, seconds: earlier.seconds, diagnosis: earlier.diagnosis ?? null };
  if (logDir) {
    const log = join(logDir, `doctor-${step.id.replace(/[^\w.-]+/g, '_')}.log`);
    try {
      writeFileSync(log, output);
      entry.log = log;
    } catch {}
  }
  const why = step.script ? cannotFail(step.script, raw ?? {}) : null;
  if (why && step.kind !== 'install') entry.cannot_fail = why;
  // Test output often prints expected errors, so only lint and typecheck output counts here.
  else if (status === 'pass' && (step.kind === 'lint' || step.kind === 'typecheck') && PASSED_WITH_ERRORS.some((re) => re.test(output))) entry.cannot_fail = `it passed, but its output reports errors: "${first(PASSED_WITH_ERRORS.map((re) => re.exec(output)?.[0]).find(Boolean))}"`;
  if (result.timedOut) entry.diagnosis = { pattern: 'timeout', source: 'table', cause: `the step ran longer than ${Math.round(result.seconds)} s and was stopped.`, fix: 'raise --timeout, or look for a test that hangs (an open handle or a server that never stops)', kind: 'manual' };
  else if (status === 'fail') entry.diagnosis = diagnose(tailLines(output, 400), ctx);
  if (status === 'fail' && step.kind.startsWith('test')) {
    entry.failing_tests = failingTests(output);
    if (!entry.diagnosis && entry.failing_tests.length) entry.red = true;
    if (entry.diagnosis && ['module-missing', 'missing-tool'].includes(entry.diagnosis.pattern) && entry.failing_tests.length) entry.red = true;
  }
  if (status === 'fail' && step.kind === 'typecheck' && !entry.diagnosis) {
    // Type errors name their files: tsc (plain and pretty) and mypy.
    const files = uniq([...output.matchAll(/^(\S+\.\w+)(?:\(\d+,\d+\)|:\d+:\d+ -) error TS\d+|^(\S+\.py):\d+: error:/gm)].map((m) => m[1] ?? m[2])).slice(0, 20);
    if (files.length) {
      entry.red = true;
      entry.failing_tests = files;
    }
  }
  const at = doc.verify.steps.findIndex((s) => s.id === step.id);
  if (at >= 0) doc.verify.steps[at] = entry;
  else doc.verify.steps.push(entry);
  const title = `${step.id}: ${status === 'pass' ? 'passed' : entry.timed_out ? 'timed out' : 'failed'} in ${seconds(result.seconds)}`;
  const extra = { command: step.command, seconds: result.seconds };
  if (entry.diagnosis) Object.assign(extra, { detail: entry.diagnosis.cause, fix: entry.diagnosis.fix, fix_kind: entry.diagnosis.kind });
  else if (entry.red) Object.assign(extra, { detail: `red baseline: ${plural(entry.failing_tests.length, step.kind === 'typecheck' ? 'file' : 'failing test')} on the integration branch: ${entry.failing_tests.slice(0, 5).join('; ')}`, fix: 'quarantine the suite (leave it out of commands.test) or fix it first on its own branch', fix_kind: 'repo' });
  else if (status === 'fail') Object.assign(extra, { detail: `exit ${result.code}: ${first(tailLines(output, 3)) || 'no output'}` });
  check(doc, `verify.${step.id}`, status, title, extra);
  if (entry.cannot_fail) check(doc, `cannot-fail.${step.id}`, 'fail', `${step.id}: cannot fail`, { command: step.command, detail: entry.cannot_fail, fix: 'make the script able to fail (see the proposed patch); until then the factory leaves it out', fix_kind: 'repo' });
  return entry;
}

// ---------- the AI fallback ----------

// The files of the integration branch that explain a step: the unit's manifest and test config, and the CI files.
function relevantFiles(facts, step) {
  const stack = facts.stacks.find((s) => s.id === step.stack);
  const unit = stack?.units.find((u) => u.label === step.unit);
  const names = ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'vitest.config.ts', 'vitest.config.js', 'jest.config.js', 'jest.config.ts', 'pytest.ini', 'tsconfig.json'];
  const files = unit ? names.map((f) => inDir(unit.dir, f)).filter((f) => facts.tree.has(f)) : [];
  return [...files, ...facts.ci.files.slice(0, 2)];
}

function askClaude(facts, step) {
  const parts = relevantFiles(facts, step).map((f) => `--- ${f}\n${(facts.tree.read(f) ?? '').slice(0, 4000)}`);
  const prompt = [
    'A repository health check ran one command in a fresh git worktree, and it failed. Find the most likely cause and the fix.',
    `Machine: ${PLATFORM}, Node.js ${process.version}.`,
    `Command: ${step.command}`,
    `Exit code: ${step.exit}`,
    'Last lines of the output:',
    step.output_tail,
    'Relevant files:',
    ...parts,
    'Answer with one JSON object and nothing else: {"cause": "<one sentence>", "fix": "<one command or one sentence>", "safe": <true only when the fix is local to this machine and reversible>}',
  ].join('\n');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'factory-doctor-ai-'));
  try {
    const r = run(CLAUDE, ['-p', prompt, '--model', AI_MODEL, '--max-budget-usd', String(AI_BUDGET_USD), '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk', '--strict-mcp-config', '--setting-sources', 'project', '--no-session-persistence'], { cwd: dir, timeout: 240000 });
    const out = safeJson(r.out);
    const text = String(out?.result ?? r.out ?? '');
    const answer = safeJson(/\{[\s\S]*\}/.exec(text)?.[0] ?? '');
    if (!answer?.cause) return { error: first(r.err) || 'no answer', cost_usd: out?.total_cost_usd ?? null };
    return { pattern: 'ai', source: 'ai', cause: String(answer.cause), fix: String(answer.fix ?? ''), kind: 'manual', ai_safe: answer.safe === true, cost_usd: out?.total_cost_usd ?? null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- fixes ----------

async function applyFix(doc, d, { root, worktree, args, stack }) {
  const entry = { pattern: d.pattern, fix: d.fix, kind: d.kind, applied: false, undo: d.undo ?? null };
  if (d.kind !== 'safe') return false;
  say(args, `fix: ${d.fix}${d.undo ? `   (undo: ${d.undo})` : ''}`);
  let r;
  if (d.action?.type === 'compose-up') r = run(DOCKER, ['compose', '-f', d.action.file, 'up', '-d', d.action.service], { cwd: root, timeout: 600000 });
  else if (d.action?.type === 'start-docker') {
    r = run('open', ['-a', 'Docker']);
    for (let i = 0; r.ok && i < 45; i++) {
      if (run(DOCKER, ['info'], { timeout: 10000 }).ok) break;
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  } else if (d.pattern === 'platform-binary' && worktree) r = run('/bin/sh', ['-c', d.fix], { cwd: worktree, timeout: 600000 });
  else if (d.action?.type === 'shell') r = run('/bin/sh', ['-c', d.action.command], { cwd: d.action.where === 'worktree' && worktree ? worktree : root, timeout: 600000 });
  else return false;
  entry.applied = r.ok;
  entry.result = r.ok ? 'done' : first(r.err) || 'failed';
  if (r.ok && d.machine) entry.machine = d.machine;
  doc.fixes.push(entry);
  return r.ok;
}

// ---------- proposals ----------

const joinCommands = (list) => uniq(list.filter(Boolean)).map((c, _, all) => (all.length > 1 && /^cd /.test(c) ? `(${c})` : c)).join(' && ');
const contains = (script, cmd) => {
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const c = norm(cmd).replace(/^cd \S+ && /, '');
  return norm(script).includes(c);
};

function budgets(lines) {
  const factor = lines <= 20000 ? 1 : lines <= 100000 ? 1.3 : lines <= 300000 ? 1.6 : 2;
  const r = (n) => Math.round(n * factor * 2) / 2;
  return { feature: r(5), small: r(2), bug: r(2.5), factor };
}

function slotProposal(size, heavyS) {
  const byCpu = Math.max(1, Math.floor(size.cpus / 3));
  const byMem = Math.max(1, Math.floor(size.memory_gb / 4));
  let count = Math.min(byCpu, byMem, 4);
  const reasons = [`${size.cpus} CPU cores allow ${byCpu}`, `${size.memory_gb} GB memory allows ${byMem}`];
  if (heavyS > HEAVY_S && count > 2) {
    count = 2;
    reasons.push(`the longest suite takes ${seconds(heavyS)}: heavy suites in parallel make timing-sensitive tests flake`);
  }
  return { count, base_port: 3101, reason: reasons.join('; ') };
}

// Each slot gets its own database container on the app port with a 1 in front (3101 becomes 13101).
function slotDatabase(svc, project, unit, envExample, setupCommands) {
  if (!svc || svc.kind !== 'postgres' && svc.kind !== 'mysql' && svc.kind !== 'redis' && svc.kind !== 'mongo') return null;
  const name = `${project.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}-${svc.kind}-slot{slot}`;
  const container = svc.ports.find((p) => p.host === svc.port)?.container ?? KNOWN_PORTS[svc.kind];
  const env = svc.environment ?? {};
  const image = svc.image ?? { postgres: 'postgres:16-alpine', mysql: 'mysql:8', redis: 'redis:7-alpine', mongo: 'mongo:7' }[svc.kind];
  const pass = env.POSTGRES_PASSWORD ?? env.MYSQL_ROOT_PASSWORD ?? 'postgres';
  const db = env.POSTGRES_DB ?? env.MYSQL_DATABASE ?? 'app';
  const envFlags = Object.entries(env)
    .filter(([k]) => /^(POSTGRES|MYSQL|MONGO_INITDB)_/.test(k))
    .map(([k, v]) => `-e ${k}=${quote(v)}`)
    .join(' ');
  const ready = {
    postgres: `until docker exec ${name} pg_isready -U ${quote(env.POSTGRES_USER ?? 'postgres')} >/dev/null 2>&1; do sleep 1; done`,
    mysql: `until docker exec ${name} mysqladmin ping --silent >/dev/null 2>&1; do sleep 1; done`,
    redis: `until docker exec ${name} redis-cli ping >/dev/null 2>&1; do sleep 1; done`,
    mongo: 'sleep 3',
  }[svc.kind];
  const url = {
    postgres: `DATABASE_URL=postgresql://${env.POSTGRES_USER ?? 'postgres'}:${pass}@localhost:1{port}/${db}`,
    mysql: `DATABASE_URL=mysql://root:${pass}@localhost:1{port}/${db}`,
    redis: 'REDIS_URL=redis://localhost:1{port}',
    mongo: `MONGODB_URI=mongodb://localhost:1{port}/${db}`,
  }[svc.kind];
  const urlKey = url.split('=')[0];
  const key = envExample?.keys.find((k) => k === urlKey) ?? envExample?.keys.find((k) => /DATABASE_URL|DB_URL|REDIS_URL|MONGO/.test(k)) ?? urlKey;
  const setup = [`docker run -d --name ${name} ${envFlags} -p 1{port}:${container} ${image}`.replace(/\s+/g, ' '), ready, ...setupCommands].join(' && ');
  return {
    slot_setup_command: setup,
    slot_teardown_command: `docker rm -f ${name}`,
    slot_env: [`${key}=${url.slice(urlKey.length + 1)}`],
    env_file: envExample?.env_file ?? (unit?.dir && unit.dir !== '.' ? `${unit.dir}/.env` : '.env'),
    test_database: `${svc.kind} (${image}) per slot on port 1{port}, from ${svc.file ? `${svc.file} service ${svc.name}` : 'the CI services'}`,
  };
}

function propose(doc, facts) {
  const steps = doc.verify?.steps ?? [];
  const byId = new Map(steps.map((s) => [s.id, s]));
  const units = facts.stacks.flatMap((s) => s.units.map((u) => ({ ...u, stack: s })));
  const green = (id) => byId.get(id)?.status === 'pass' && !byId.get(id)?.cannot_fail;
  const measured = steps.length > 0;
  const quarantine = [];
  const questions = [];
  const repo = [];
  const findings = [];

  const fast = [];
  const full = [];
  const lint = [];
  const typecheck = [];
  const rootFull = units.find((u) => u.dir === u.stack.dir && u.commands.test);
  const rootScript = rootFull?.raw?.[rootFull.scripts.test] ?? '';
  let heavy = 0;
  let fullSeconds = 0;
  for (const u of units) {
    const fastId = `test_fast:${u.label}`;
    const fullId = `test:${u.label}`;
    const f = byId.get(fullId);
    const q = byId.get(fastId);
    if (f?.seconds) heavy = Math.max(heavy, f.seconds);
    if (u.commands.test_fast && u.commands.test_fast !== u.commands.test && (!measured || green(fastId))) fast.push(u.commands.test_fast);
    else if (u.commands.test && (!measured ? FAST_SCRIPTS.includes(u.scripts.test) : green(fullId) && f.seconds <= FAST_S)) fast.push(u.commands.test);
    if (u.commands.test) {
      const covered = rootFull && u !== rootFull && u.stack === rootFull.stack && contains(rootScript, u.commands.test) && (!measured || green(`test:${rootFull.label}`));
      if (!measured || green(fullId)) {
        if (!covered) {
          full.push(u.commands.test);
          fullSeconds += f?.seconds ?? 0;
        }
      } else if (f?.red) {
        quarantine.push({ unit: u.label, command: u.commands.test, failing_tests: f.failing_tests });
        questions.push({
          id: `quarantine:${u.label}`,
          question: `${u.label}: ${plural(f.failing_tests.length, 'test')} already fail on ${facts.git.base.branch}: ${f.failing_tests.slice(0, 3).join('; ')}${f.failing_tests.length > 3 ? '; ...' : ''}. Leave this suite out of the gate until it is fixed?`,
          options: [
            { label: 'quarantine: leave it out of commands.test and list it in factory/README.md', facts: {} },
            { label: 'fix first: stop the install; fix the tests on their own branch, then run /factory:init again', stop: true },
          ],
          default: 0,
        });
      } else if (f?.status === 'fail' && f.diagnosis?.service) {
        const unitEnv = facts.env.find((e) => e.dir === u.dir) ?? facts.env[0];
        const ciSetup = facts.ci.commands.filter((c) => c.kind === 'setup' && c.services.some((s) => serviceKind(s) === f.diagnosis.service.kind));
        const setupCmds = uniq(ciSetup.map((c) => {
          const m = /^npm run ([\w:.-]+)$/.exec(c.cmd);
          return m && u.stack.ecosystem === 'node' && c.cwd === u.dir ? nodeScript(u.stack.manager, u.stack.dir, u, m[1]) : null;
        }).filter(Boolean));
        const plan = slotDatabase({ ...f.diagnosis.service, ports: f.diagnosis.service.ports ?? [] }, facts.project, u, unitEnv, setupCmds);
        if (plan) {
          questions.push({
            id: `slot-database:${u.label}`,
            question: `${u.label}: the full tests need ${f.diagnosis.service.kind} on port ${f.diagnosis.service.port}. Give each slot its own ${f.diagnosis.service.kind} container (setup: ${plan.slot_setup_command}) and add \`${u.commands.test}\` to the gate?`,
            options: [
              { label: 'yes: a container per slot, the suite joins commands.test', facts: { ...plan, add_to_test: u.commands.test } },
              { label: 'no: leave the suite out of commands.test', facts: {} },
            ],
            default: 0,
          });
        }
        findings.push(`${u.label}: the full suite needs ${f.diagnosis.service.kind} on port ${f.diagnosis.service.port}; it is left out of commands.test until a slot database exists.`);
      } else if (f) findings.push(`${u.label}: \`${u.commands.test}\` ${f.status === 'unknown' ? 'did not run' : `failed: ${f.diagnosis?.cause ?? 'see the output'}`}. It is left out of commands.test.`);
    }
    const l = byId.get(`lint:${u.label}`);
    if (u.commands.lint) {
      if (l?.cannot_fail || (!measured && cannotFail(u.raw?.[u.scripts.lint], u.raw ?? {}))) {
        const why = l?.cannot_fail ?? cannotFail(u.raw?.[u.scripts.lint], u.raw ?? {});
        findings.push(`${u.label}: the lint script \`${u.raw?.[u.scripts.lint] ?? u.commands.lint}\` cannot fail (${why}). It is left out of commands.lint.`);
        const file = inDir(u.dir, 'package.json');
        const text = facts.tree.read(file);
        const script = u.raw?.[u.scripts.lint];
        if (text && script) {
          const fixed = script.replace(/\s*(\|\|\s*(true|:|exit 0)|;\s*true|;?\s*exit 0)\s*$/, '');
          const index = text.split('\n').findIndex((line) => line.includes(JSON.stringify(u.scripts.lint)) && line.includes(JSON.stringify(script).slice(1, -1)));
          if (fixed !== script && index >= 0) {
            const line = text.split('\n')[index];
            repo.push({ file, change: `lint script: \`${script}\` becomes \`${fixed}\``, why: 'a lint that cannot fail checks nothing; it fails until its errors are fixed', patch: replaceLinePatch(file, text, index, line.replace(JSON.stringify(script).slice(1, -1), JSON.stringify(fixed).slice(1, -1))), applied: false });
          }
        }
      } else if (!measured || green(`lint:${u.label}`)) lint.push(u.commands.lint);
      else if (l) findings.push(`${u.label}: \`${u.commands.lint}\` fails on ${facts.git.base.branch}. It is left out of commands.lint.`);
    }
    if (u.commands.typecheck) {
      if (!measured || green(`typecheck:${u.label}`)) typecheck.push(u.commands.typecheck);
      else if (byId.get(`typecheck:${u.label}`)) findings.push(`${u.label}: \`${u.commands.typecheck}\` fails on ${facts.git.base.branch}: ${byId.get(`typecheck:${u.label}`).diagnosis?.cause ?? 'type errors'}. It is left out of commands.build.`);
    }
  }
  if (rootFull && (!measured || green(`test:${rootFull.label}`))) {
    // The root test script runs first: it is the team's own entry point.
    const at = full.indexOf(rootFull.commands.test);
    if (at > 0) full.unshift(...full.splice(at, 1));
  }
  const rootBuild = units.find((u) => u.dir === u.stack.dir && u.commands.build && u.stack.dir === '.');
  const build = rootBuild && (!measured || green(`build:${rootBuild.label}`)) ? rootBuild.commands.build : joinCommands(typecheck);
  const install = joinCommands(facts.stacks.map((s) => s.install));
  const testCmd = joinCommands(full);
  const testFast = joinCommands(fast);
  const timeoutS = Math.min(3600, Math.max(300, Math.ceil((fullSeconds * 3) / 60) * 60));
  const slots = slotProposal(facts.size, heavy);
  const money = budgets(facts.size.lines);
  const machine = { platform: PLATFORM, after_install: uniq(doc.fixes.filter((f) => f.applied && f.machine?.after_install).flatMap((f) => f.machine.after_install)) };
  for (const gaps of Object.values(facts.lockfile_gaps ?? {})) for (const g of gaps) machine.after_install = uniq([...machine.after_install, `npm install --no-save ${g.package}@${g.version}`]);

  if (facts.gitignore.negations.length) {
    repo.unshift({ file: '.gitignore', change: `append ${plural(facts.gitignore.negations.length - 1, 'line')} that re-include the factory's paths`, why: `the team's .gitignore ignores ${facts.gitignore.ignored.map((i) => i.path).join(', ')}`, patch: facts.gitignore.patch, lines: facts.gitignore.negations, applied: false });
    questions.push({
      id: 'gitignore',
      question: `The team's .gitignore ignores ${plural(facts.gitignore.ignored.length, 'path')} the factory must commit (${facts.gitignore.ignored.slice(0, 4).map((i) => i.path).join(', ')}${facts.gitignore.ignored.length > 4 ? ', ...' : ''}). Append the negation lines to .gitignore on factory/init?`,
      options: [
        { label: 'yes: append them; the init commit lists them', facts: { apply_repo_changes: true } },
        { label: 'no: keep them as the proposed patch; the ignored factory files stay uncommitted and ticket worktrees miss them', facts: { apply_repo_changes: false } },
      ],
      default: 0,
    });
  }
  if (!facts.git.base.sure && facts.git.base.branch) {
    questions.push({ id: 'base-branch', question: `Which branch do tickets start from and PRs target? ${facts.git.base.reason}.`, options: facts.git.base.candidates.map((b) => ({ label: b, facts: { default_branch: b } })), default: 0 });
  }
  const hostKind = facts.host.configured?.kind ?? facts.host.kind ?? facts.host.ci_hint;
  if (!facts.host.kind && !facts.host.configured) {
    questions.push({
      id: 'git-host',
      question: `Which code host does the team use? ${facts.host.reason}.${facts.host.ci_hint ? ` The CI files suggest ${HOST_NAMES[facts.host.ci_hint]}.` : ''} The factory runs in local mode until the remote points at it.`,
      options: ['github', 'gitlab', 'bitbucket', 'azure', 'gitea'].sort((a, b) => (b === facts.host.ci_hint) - (a === facts.host.ci_hint)).map((k) => ({ label: k, facts: { git_host: k } })),
      default: 0,
    });
  }

  const node = facts.stacks.filter((s) => s.ecosystem === 'node');
  const stackText = facts.stacks.length
    ? facts.stacks.map((s) => `${LANGUAGE[s.ecosystem]}${s.workspaces.length ? ` (${plural(s.workspaces.length, 'workspace')})` : ''}${s.dir === '.' ? '' : ` in ${s.dir}/`}`).join(', ')
    : 'unknown';
  const managerText = facts.stacks.map((s) => `${s.manager}${s.lockfile ? ` with ${s.lockfile}` : ''}`).join(', ') || 'none';
  const composeDbs = facts.compose.filter((s) => s.kind !== 'service');
  const web = node.some((s) => s.units.some((u) => /\b(react|vue|svelte|@angular\/core|next|nuxt|solid-js|preact)\b/.test(JSON.stringify(facts.tree.json(inDir(u.dir, 'package.json')) ?? {}))));
  const dbQuestion = questions.find((q) => q.id.startsWith('slot-database:'));
  const lockHot = facts.stacks.map((s) => s.lockfile).filter(Boolean).map((f) => `- \`${f}\``);
  const migrations = uniq(facts.tree.files.filter((f) => /(^|\/)(migrations?|db\/migrate|alembic\/versions)\//.test(f)).map((f) => f.replace(/(migrations?|db\/migrate|alembic\/versions)\/.*$/, '$1/'))).slice(0, 5).map((f) => `- \`${f}\``);
  const topDirs = uniq(facts.tree.files.filter((f) => f.includes('/') && !f.startsWith('.')).map((f) => f.split('/')[0])).slice(0, 15);
  const wsDirs = new Set(node.flatMap((s) => s.workspaces));

  doc.proposals = {
    commands: { install, test: testCmd, test_fast: testFast, lint: joinCommands(lint), build, typecheck: uniq(typecheck) },
    targeted_tests: uniq(facts.stacks.flatMap((s) => s.targeted)),
    test_duration: fullSeconds ? `about ${seconds(fullSeconds)} for commands.test, measured by the doctor` : measured ? 'not measured: no full suite passed' : 'not measured (--no-verify)',
    test_timeout_seconds: fullSeconds ? timeoutS : 600,
    slots,
    budgets_usd: { feature: money.feature, small: money.small, bug: money.bug },
    budgets_reason: `${facts.size.lines} source lines: ${money.factor === 1 ? 'the template budgets' : `the template budgets times ${money.factor}`}`,
    quarantine,
    findings,
    machine,
    secrets: { fixtures: facts.secrets.tracked.map((x) => x.path), deny: facts.secrets.deny, untracked: facts.secrets.untracked.map((x) => x.path) },
    gitignore_negations: facts.gitignore.negations,
    mode: facts.mode,
  };
  doc.repo_changes = repo;
  doc.questions = questions;
  // The facts render.mjs takes with --doctor. The person's answers and the judgement facts override them.
  doc.proposals.facts = {
    project_name: facts.project,
    git_host: hostKind ?? 'github',
    git_host_url: facts.host.configured?.url ?? facts.host.url ?? '',
    default_branch: facts.git.base.branch ?? 'main',
    commands: doc.proposals.commands,
    stack: stackText,
    package_manager: managerText,
    folder_layout: topDirs.map((d) => `- \`${d}/\`${wsDirs.has(d) ? ': a workspace' : ''}`).join('\n') || '- (flat)',
    test_duration: doc.proposals.test_duration,
    commit_format: facts.commit_format,
    hot_files: [...lockHot, ...migrations].join('\n') || 'none',
    web_ui: web,
    test_database: dbQuestion ? dbQuestion.options[0].facts.test_database : composeDbs.length ? composeDbs.map((s) => `${s.kind} from ${s.file}`).join(', ') : 'no database',
    test_ports: composeDbs.flatMap((s) => s.ports.filter((p) => p.host).map((p) => `${p.host} (${s.name})`)).join(', ') || 'no ports',
    test_caches_and_files: 'none detected',
    test_isolation: dbQuestion ? 'each slot gets its own database container and port' : 'each slot gets its own port',
    source_files: facts.size.source_files,
    slots: { count: slots.count, base_port: slots.base_port },
    budgets_usd: doc.proposals.budgets_usd,
    test_timeout_seconds: doc.proposals.test_timeout_seconds,
    targeted_tests: doc.proposals.targeted_tests,
    secrets: { fixtures: doc.proposals.secrets.fixtures, deny: doc.proposals.secrets.deny },
    gitignore_negations: facts.gitignore.negations,
    machine,
    mode: facts.mode,
    quarantine,
    assumptions: findings,
  };
}

// ---------- output ----------

function say(args, line) {
  if (!args.json) console.log(line);
  else console.error(line);
}
function progress(args, line) {
  if (process.stderr.isTTY || process.env.FACTORY_DOCTOR_PROGRESS) console.error(`doctor: ${line}`);
}

function report(doc) {
  const out = [];
  const f = doc.facts;
  out.push(`factory doctor ${doc.doctor_version} · ${doc.root}`);
  if (f.git?.base?.branch) out.push(`integration branch ${f.git.base.branch} (${f.git.base.reason})${doc.verify?.sha ? ` at ${doc.verify.sha}` : ''}`);
  out.push('');
  const groups = [
    ['Detect', (c) => !c.id.startsWith('verify.') && !c.id.startsWith('cannot-fail.')],
    ['Verify', (c) => c.id.startsWith('verify.') || c.id.startsWith('cannot-fail.')],
  ];
  for (const [name, pick] of groups) {
    const list = doc.checks.filter(pick);
    if (!list.length) continue;
    out.push(name);
    for (const c of list) {
      out.push(`  ${MARK[c.status]} ${c.title}`);
      if (c.command && c.status !== 'pass') out.push(`      $ ${c.command}`);
      if (c.detail && c.status !== 'pass') out.push(`      ${c.detail}`);
      if (c.fix && c.status !== 'pass') out.push(`      fix (${c.fix_kind ?? 'manual'}): ${c.fix}`);
    }
    out.push('');
  }
  if (doc.fixes.length) {
    out.push('Fixes applied');
    for (const x of doc.fixes) out.push(`  ${x.applied ? MARK.pass : MARK.fail} ${x.fix}${x.undo ? ` (undo: ${x.undo})` : ''}${x.applied ? '' : `: ${x.result}`}`);
    out.push('');
  }
  const p = doc.proposals;
  if (p.commands) {
    out.push('Proposals');
    for (const [k, v] of Object.entries(p.commands)) out.push(`  commands.${k}: ${(Array.isArray(v) ? v.join(' | ') : v) || '(none)'}`);
    out.push(`  test_timeout_seconds: ${p.test_timeout_seconds}`);
    out.push(`  slots: ${p.slots.count} from port ${p.slots.base_port} (${p.slots.reason})`);
    out.push(`  budgets_usd: feature ${p.budgets_usd.feature}, small ${p.budgets_usd.small}, bug ${p.budgets_usd.bug} (${p.budgets_reason})`);
    if (p.targeted_tests.length) out.push(`  targeted test commands allowed: ${p.targeted_tests.join(' | ')}`);
    if (p.machine.after_install.length) out.push(`  this machine only (factory/.machine.json): after install, ${p.machine.after_install.join(' && ')}`);
    if (p.secrets.fixtures.length) out.push(`  tracked secret-looking files kept readable as fixtures: ${p.secrets.fixtures.join(', ')}`);
    if (p.secrets.deny.length) out.push(`  untracked secret files denied: ${p.secrets.untracked.join(', ') || p.secrets.deny.length}`);
    for (const q of p.quarantine) out.push(`  quarantine ${q.unit}: ${q.failing_tests.slice(0, 3).join('; ')}`);
    for (const line of p.findings) out.push(`  note: ${line}`);
    out.push('');
  }
  if (doc.repo_changes.length) {
    out.push('Repository changes, proposed (never applied by the doctor)');
    for (const r of doc.repo_changes) out.push(`  ${r.file}: ${r.change}`);
    if (doc.patch_file) out.push(`  patch: ${doc.patch_file}`);
    out.push('');
  }
  if (f.mode) out.push(`Mode: ${f.mode.value}. ${f.mode.reason}`, '');
  if (doc.questions.length) {
    out.push('Questions');
    doc.questions.forEach((q, i) => {
      out.push(`  ${i + 1}. ${q.question}`);
      q.options.forEach((o, j) => out.push(`     ${j === q.default ? '*' : ' '} ${o.label}`));
    });
    out.push('');
  }
  const s = doc.summary;
  out.push(`${s.pass} passed, ${s.fail} failed, ${s.unknown} unknown, ${s.warn} warnings.`);
  return out.join('\n');
}

// ---------- main ----------

let cleanupWorktree = null;

// `factory/run.sh doctor ...` passes the verb along: a leading "doctor" is dropped.
export function parseArgs(argv) {
  const args = { json: false, fix: false, quick: false, ai: true, verify: true, save: true, out: null, base: null, root: null, timeout: STEP_TIMEOUT_S, help: false };
  const list = argv[0] === 'doctor' ? argv.slice(1) : argv;
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    const value = () => {
      const v = list[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      return v;
    };
    if (arg === '--root') args.root = value();
    else if (arg === '--json') args.json = true;
    else if (arg === '--fix') args.fix = true;
    else if (arg === '--quick') args.quick = true;
    else if (arg === '--no-ai') args.ai = false;
    else if (arg === '--no-verify') args.verify = false;
    else if (arg === '--no-save') args.save = false;
    else if (arg === '--out') args.out = value();
    else if (arg === '--base') args.base = value();
    else if (arg === '--timeout') {
      args.timeout = Number(value());
      if (!(args.timeout > 0)) throw new UsageError('--timeout needs a number of seconds above 0');
    } else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new UsageError(`unknown argument "${arg}"`);
  }
  if (args.quick && args.fix) throw new UsageError('--quick runs no fixes: leave out --fix');
  return args;
}

function readConfig(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'factory', 'config.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function detect(doc, root, args) {
  const config = readConfig(root);
  const inside = git(['rev-parse', '--is-inside-work-tree'], root);
  if (!inside.ok || inside.out.trim() !== 'true') throw new UsageError(`${root} is not inside a git work tree`);
  const top = first(git(['rev-parse', '--show-toplevel'], root).out);
  const head = first(git(['symbolic-ref', '--short', '-q', 'HEAD'], top).out) || first(git(['rev-parse', '--short', 'HEAD'], top).out);
  const dirty = git(['status', '--porcelain'], top).out.split('\n').filter(Boolean);
  const remote = first(git(['config', '--get', 'remote.origin.url'], top).out);
  const base = integrationBranch(top, args.base || process.env.FACTORY_BASE_BRANCH || null, config?.default_branch);
  const tree = openTree(top, base.ref);
  const facts = (doc.facts = { git: { root: top, head, dirty: dirty.length, remote: redact(remote), base } });
  Object.defineProperty(facts, 'tree', { value: tree, enumerable: false });
  facts.project = basename(top);

  check(doc, 'git.base', base.ref ? (base.sure ? 'pass' : 'warn') : 'fail', base.ref ? `integration branch: ${base.branch} (${base.reason})` : 'integration branch: not found', base.ref ? {} : { detail: base.reason, fix: 'name it with --base <branch>', fix_kind: 'manual' });
  const factoryHere = existsSync(join(top, 'factory', 'config.json'));
  const factoryOnBase = base.ref ? git(['cat-file', '-e', `${base.ref}:factory/config.json`], top).ok : false;
  facts.git.factory_on_base = factoryOnBase;
  if (factoryOnBase) check(doc, 'git.factory', 'pass', `factory files: on ${base.branch}`);
  else if (factoryHere) check(doc, 'git.factory', 'fail', `factory files: in this checkout (${head}) but not on ${base.branch ?? 'the integration branch'}`, { detail: 'ticket worktrees start from the integration branch and would not see them', fix: `merge factory/init into ${base.branch}, or run tickets with FACTORY_BASE_BRANCH=${head}`, fix_kind: 'manual' });
  else check(doc, 'git.factory', 'pass', 'factory files: none yet (/factory:init adds them)');
  if (dirty.length) check(doc, 'git.dirty', 'warn', `checkout: ${plural(dirty.length, 'uncommitted change')} on ${head}`, { detail: 'the doctor never touches them; /factory:init needs them committed or stashed first' });
  else check(doc, 'git.dirty', 'pass', `checkout: clean, on ${head}`);
  return { config, tree, remote };
}

async function full(doc, root, args) {
  const { config, tree, remote } = await detect(doc, root, args);
  const facts = doc.facts;
  facts.ci = ciFacts(tree);
  facts.stacks = detectStacks(tree, facts.ci);
  facts.env = envFacts(facts.git.root, tree);
  facts.compose = composeFacts(tree);
  facts.size = sizeFacts(facts.git.root, tree);
  facts.versions = versionFacts(tree, facts.stacks, facts.ci);
  facts.secrets = secretFacts(facts.git.root, tree);
  facts.gitignore = gitignoreFacts(facts.git.root, tree);
  facts.commit_format = commitFormat(facts.git.root, tree.ref);
  facts.lockfile_gaps = {};
  for (const s of facts.stacks.filter((x) => x.manager === 'npm' && x.lockfile)) {
    const gaps = lockfilePlatformGaps(tree.json(s.lockfile));
    if (gaps.length) facts.lockfile_gaps[s.id] = gaps;
  }
  const host = await detectHost(remote, tree, config, { probe: !args.quick });
  Object.defineProperty(host, 'remoteFull', { value: remote, enumerable: false });
  facts.host = host;

  // Stacks and CI.
  if (facts.stacks.length) {
    for (const s of facts.stacks) {
      const ws = s.workspaces.length ? `, ${plural(s.workspaces.length, 'workspace')}: ${s.workspaces.join(', ')}` : '';
      check(doc, `stack.${s.id}`, 'pass', `stack: ${s.manager}${s.lockfile ? ` (${s.lockfile})` : ' (no lockfile)'}${s.dir === '.' ? '' : ` in ${s.dir}/`}${ws}`);
    }
  } else check(doc, 'stack', 'unknown', 'stack: no package manager or build file found', { fix: 'name the commands in the confirmation screen', fix_kind: 'manual' });
  if (facts.ci.files.length) {
    const extra = [facts.ci.components.length ? plural(facts.ci.components.length, 'component') : '', facts.ci.unread.length ? `${plural(facts.ci.unread.length, 'remote include')} not readable` : ''].filter(Boolean).join(', ');
    check(doc, 'ci', 'pass', `CI: ${plural(facts.ci.files.length, 'file')}, ${plural(facts.ci.jobs.length, 'job')}, ${plural(facts.ci.commands.length, 'command')}${extra ? ` (${extra})` : ''}`, { detail: facts.ci.files.join(', ') });
  } else check(doc, 'ci', 'warn', 'CI: no CI file found', { detail: 'the commands come from the manifests alone' });
  for (const e of facts.ci.errors) check(doc, `ci.parse.${e.split(':')[0]}`, 'warn', `CI: could not read ${e}`);

  // Versions.
  for (const [runtime, v] of Object.entries(facts.versions)) {
    const bad = v.checks.filter((c) => c.ok === false && c.kind !== 'ci');
    const ciOff = v.checks.filter((c) => c.ok === false && c.kind === 'ci');
    if (v.have === null) check(doc, `versions.${runtime}`, 'fail', `${runtime}: not installed (wanted ${v.wanted.map((w) => `${w.value} by ${w.source}`).join(', ')})`, { fix: `install ${runtime}`, fix_kind: 'manual' });
    else if (bad.length) check(doc, `versions.${runtime}`, 'fail', `${runtime} ${v.have}: wanted ${bad.map((c) => `${c.value} by ${c.source}`).join(', ')}`, { fix: 'install and select the wanted version (nvm, fnm, pyenv, asdf or mise)', fix_kind: 'manual' });
    else if (ciOff.length) check(doc, `versions.${runtime}`, 'warn', `${runtime} ${v.have}: CI uses ${uniq(ciOff.map((c) => c.value)).join(', ')}`, { detail: 'tests may behave differently from CI' });
    else check(doc, `versions.${runtime}`, 'pass', `${runtime} ${v.have}${v.wanted.length ? `: matches ${uniq(v.wanted.map((w) => w.source)).join(', ')}` : ''}`);
  }
  for (const [id, gaps] of Object.entries(facts.lockfile_gaps)) {
    const cmd = `npm install --no-save ${gaps.map((g) => `${g.package}@${g.version}`).join(' ')}`;
    check(doc, `lockfile.${id}`, 'fail', `lockfile: no ${PLATFORM} package for ${gaps.map((g) => g.parent).join(', ')}`, {
      detail: `the lockfile was made on another platform, so the install skips ${gaps.map((g) => g.package).join(', ')} on this machine`,
      fix: `${cmd} after each install, kept for this machine only in factory/.machine.json${args.fix ? '' : ' (doctor --fix applies it in its worktree)'}`,
      fix_kind: 'safe',
    });
  }

  // Environment and services.
  if (facts.env.length) check(doc, 'env', 'pass', `env examples: ${facts.env.map((e) => `${e.file} (${plural(e.keys.length, 'key')})`).join(', ')}`);
  const services = [...facts.compose.filter((s) => s.kind !== 'service').map((s) => `${s.kind} ${s.ports.filter((p) => p.host).map((p) => p.host).join(',')} (${s.file})`), ...facts.ci.services.map((s) => `${s.image} (CI ${s.job})`)];
  if (services.length) check(doc, 'services', 'pass', `services: ${uniq(services).join(', ')}`);
  facts.docker = await dockerState(doc, facts.compose, (facts.compose.length || facts.ci.services.length) ? 'the compose and CI services need it' : null);
  if (facts.docker?.up) {
    for (const s of facts.docker.services.filter((x) => x.kind !== 'service')) {
      check(doc, `services.${s.name}`, s.listening ? 'pass' : 'warn', `${s.kind} "${s.name}" on port ${s.port}: ${s.listening ? 'listening' : 'not running'}`, s.listening ? {} : { fix: `docker compose -f ${quote(s.file)} up -d ${quote(s.name)}`, fix_kind: 'safe' });
    }
  }

  // .gitignore, secrets, disk.
  const gi = facts.gitignore;
  if (gi.ignored.length) {
    check(doc, 'gitignore', 'fail', `gitignore: ${plural(gi.ignored.length, 'factory path')} ignored: ${gi.ignored.map((i) => `${i.path} (${i.source}:${i.line} ${i.pattern})`).slice(0, 6).join(', ')}${gi.ignored.length > 6 ? ', ...' : ''}`, {
      detail: gi.unresolved.length ? `still ignored after the proposed lines: ${gi.unresolved.map((u) => `${u.path} by ${u.source}`).join(', ')}` : `${plural(gi.negations.length - 1, 'negation line')} re-include them`,
      fix: 'append the proposed negation lines to .gitignore (the init confirmation asks)',
      fix_kind: 'repo',
    });
  } else check(doc, 'gitignore', 'pass', 'gitignore: every factory path can be committed');
  const settingsHits = denyRuleHits(existsSync(join(facts.git.root, '.claude', 'settings.json')) ? readFileSync(join(facts.git.root, '.claude', 'settings.json'), 'utf8') : tree.read('.claude/settings.json'), tree.files);
  facts.secrets.blocked_fixtures = settingsHits;
  for (const h of settingsHits) {
    check(doc, `settings.deny.${h.rule}`, 'fail', `settings: the deny rule ${h.rule} hides the tracked file ${h.file}`, {
      detail: 'sessions cannot read it, so tests that load it fail inside the sandbox',
      fix: `remove ${h.rule} from .claude/settings.json; the doctor's rules name the untracked secret files instead`,
      fix_kind: 'repo',
    });
  }
  const sec = facts.secrets;
  check(doc, 'secrets', sec.tracked.length ? 'warn' : 'pass', `secrets: ${plural(sec.untracked.length, 'untracked secret file')}${sec.dirs.length ? `, ${plural(sec.dirs.length, 'secret folder')}` : ''} denied; ${plural(sec.tracked.length, 'tracked file')} ${sec.tracked.length === 1 ? 'matches' : 'match'} a secret pattern`, sec.tracked.length ? { detail: `kept readable as fixtures, never denied: ${sec.tracked.map((x) => x.path).slice(0, 5).join(', ')}${sec.tracked.length > 5 ? ', ...' : ''}` } : {});
  const disk = facts.size.disk_free_gb;
  if (disk !== null) check(doc, 'disk', disk < 2 ? 'fail' : disk < 10 ? 'warn' : 'pass', `disk: ${disk} GB free`, disk < 10 ? { fix: 'free disk space: each slot holds a full worktree with its dependencies', fix_kind: 'manual' } : {});

  // Host and mode.
  const kind = host.configured?.kind ?? host.kind;
  if (host.kind) check(doc, 'host', 'pass', `code host: ${HOST_NAMES[host.kind]}${host.url ? ` at ${host.url}` : ''} (from ${host.source})`);
  else check(doc, 'host', 'unknown', `code host: unknown`, { detail: host.reason, fix: host.ci_hint ? `the CI files suggest ${HOST_NAMES[host.ci_hint]}; point origin at it for host mode` : 'point origin at the team host for host mode', fix_kind: 'manual' });
  const adapter = adapterCheck(facts.git.root, host);
  check(doc, 'host.adapter', adapter.ok ? 'pass' : kind ? 'fail' : 'unknown', `git host adapter: ${adapter.ok ? `reads the remote (${adapter.how})` : `cannot read the remote (${adapter.how})`}`, adapter.ok ? {} : { detail: adapter.error });
  const login = kind && adapter.ok ? hostLogin(kind, adapter.repo?.host ? String(adapter.repo.host).replace(/:\d+$/, '') : host.host) : null;
  if (login) check(doc, 'host.login', login.ok ? 'pass' : 'fail', `host sign-in: ${login.detail}`, login.ok ? {} : { fix: login.fix, fix_kind: 'manual' });
  facts.mode = decideMode({ host, adapter, login });
  check(doc, 'mode', 'pass', `mode: ${facts.mode.value}`, { detail: facts.mode.reason });
  // The host CLI matters only when the remote names a host: a local remote runs in local mode anyway.
  toolChecks(doc, facts.stacks, { docker: null, hostCli: host.kind ? HOST_CLI[host.kind] : null, hostKind: host.kind });
  return { config, tree };
}

async function quick(doc, root, args) {
  const { config, tree, remote } = await detect(doc, root, args);
  const facts = doc.facts;
  facts.stacks = detectStacks(tree, { commands: [], components: [] });
  facts.compose = composeFacts(tree);
  const host = await detectHost(remote, tree, config, { probe: false });
  Object.defineProperty(host, 'remoteFull', { value: remote, enumerable: false });
  facts.host = host;
  const kind = host.configured?.kind ?? host.kind;
  const needsDocker = facts.compose.length > 0 || /docker/.test(config?.slot_setup_command ?? '');
  toolChecks(doc, facts.stacks, { docker: needsDocker ? 'the slot services need it' : null, hostCli: host.kind ? HOST_CLI[host.kind] : null, hostKind: host.kind });
  if (needsDocker) facts.docker = await dockerState(doc, facts.compose, 'the slot services need it');
  const adapter = adapterCheck(facts.git.root, host);
  const login = kind && adapter.ok ? hostLogin(kind, adapter.repo?.host ? String(adapter.repo.host).replace(/:\d+$/, '') : host.host) : null;
  if (login) check(doc, 'host.login', login.ok ? 'pass' : 'fail', `host sign-in: ${login.detail}`, login.ok ? {} : { fix: login.fix, fix_kind: 'manual' });
  facts.mode = decideMode({ host, adapter, login });
  check(doc, 'mode', 'pass', `mode: ${facts.mode.value}`, { detail: facts.mode.reason });
}

function summarize(doc) {
  const s = { pass: 0, fail: 0, unknown: 0, warn: 0 };
  for (const c of doc.checks) s[c.status] += 1;
  doc.summary = s;
}

function save(doc, args) {
  const root = doc.facts.git?.root ?? doc.root;
  const logs = join(root, 'factory', 'logs');
  const targets = [];
  if (args.save && existsSync(join(root, 'factory'))) targets.push(join(logs, 'doctor.json'));
  if (args.out) targets.push(resolve(args.out));
  const patch = doc.repo_changes.map((r) => r.patch).filter(Boolean).join('');
  if (patch && targets.length) {
    const patchFile = join(dirname(targets[0]), 'doctor-proposed.patch');
    mkdirSync(dirname(patchFile), { recursive: true });
    writeFileSync(patchFile, patch);
    doc.patch_file = patchFile;
  }
  // --fix keeps the per-machine fixes that worked in factory/.machine.json, never in shared config.
  if (args.fix && existsSync(join(root, 'factory')) && doc.proposals.machine?.after_install?.length) {
    const file = join(root, 'factory', '.machine.json');
    const old = existsSync(file) ? safeJson(readFileSync(file, 'utf8')) ?? {} : {};
    const merged = { ...old, platform: PLATFORM, after_install: uniq([...(old.after_install ?? []), ...doc.proposals.machine.after_install]), written_by: `doctor ${doc.doctor_version}`, time: doc.time };
    writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`);
    doc.machine_file = file;
  }
  for (const file of targets) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  }
  return targets;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const start = resolve(args.root ?? process.env.FACTORY_CHECKOUT ?? process.cwd());
  if (!existsSync(start) || !statSync(start).isDirectory()) throw new UsageError(`${start} is not a folder`);
  const doc = newDoc(start, args);
  if (args.quick) await quick(doc, start, args);
  else {
    await full(doc, start, args);
    const root = doc.facts.git.root;
    const logDir = args.save && existsSync(join(root, 'factory')) ? join(root, 'factory', 'logs') : null;
    if (logDir) mkdirSync(logDir, { recursive: true });
    if (args.verify) await verify(doc, doc.facts, args, logDir);
    if (args.ai) {
      for (const step of doc.verify?.steps ?? []) {
        if (step.status !== 'fail' || step.diagnosis || step.red) continue;
        progress(args, `asking ${AI_MODEL} about ${step.id} (at most ${AI_BUDGET_USD.toFixed(2)} USD)`);
        const answer = askClaude(doc.facts, step);
        if (answer.error) continue;
        step.diagnosis = answer;
        check(doc, `verify.${step.id}`, 'fail', doc.checks.find((c) => c.id === `verify.${step.id}`)?.title ?? step.id, { command: step.command, detail: `${answer.cause} (diagnosed by ${AI_MODEL}${answer.cost_usd ? `, ${answer.cost_usd.toFixed(2)} USD` : ''})`, fix: answer.fix, fix_kind: 'manual' });
      }
    }
    doc.diagnoses = (doc.verify?.steps ?? []).filter((s) => s.diagnosis).map((s) => ({ step: s.id, ...s.diagnosis }));
    propose(doc, doc.facts);
    if (!args.verify) check(doc, 'verify', 'unknown', 'verify: skipped (--no-verify)');
  }
  summarize(doc);
  const saved = save(doc, args);
  if (args.json) process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
  else {
    console.log(report(doc));
    for (const f of saved) console.log(`saved ${f}`);
  }
  return doc.summary.fail ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // Ctrl-C ends the running step's process group and removes the doctor's worktree.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (activeStep) {
        try {
          process.kill(-activeStep.pid, 'SIGKILL');
        } catch {}
      }
      cleanupWorktree?.();
      process.exit(130);
    });
  }
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`doctor: ${error.message}`);
      if (error instanceof UsageError) console.error(USAGE);
      process.exitCode = error instanceof UsageError ? 2 : 1;
      cleanupWorktree?.();
    },
  );
}
