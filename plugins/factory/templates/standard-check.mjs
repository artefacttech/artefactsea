#!/usr/bin/env node
// factory/standard-check.mjs from the factory plugin. /factory:init copies it from the plugin's templates/standard-check.mjs.
// Do not edit it in a project: /factory:init --upgrade replaces it. docs/conventions/code-standard.md section 9 is its rule book.
//
// Usage: node factory/standard-check.mjs [--root <dir>] [--mode off|report|gate] [--base <ref>]
//          [--checks id,id] [--json] [--out <file>] [--write-baseline]
// Exit: 0 when checks are off, in report mode, or when the gate holds; 1 when the gate fails; 2 on a usage or config error.
// Node 18 or later, no packages.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';

const CHECK_IDS = [
  'layout',
  'profiles',
  'file-names',
  'import-rings',
  'environment',
  'branch',
  'commits',
  'generated',
  'secrets',
  'supply-chain',
  'migrations-immutable',
  'migrations-order',
  'contracts-pin',
];
const MODES = ['off', 'report', 'gate'];
const LANGUAGES = ['typescript', 'javascript', 'python', 'java', 'go'];
const DRAFT = new Set(['java', 'go']);
const DEFAULTS = {
  mode: 'report',
  branch_exempt: ['factory/*', 'promote/*', 'dependabot/*', 'renovate/*'],
  commands: {},
  baseline: 'factory/standard-baseline.json',
};

const PRODUCT_RULE = /^[a-z][a-z0-9]{1,15}$/;
const KEBAB_TWO_WORDS = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const TYPES = 'feat|fix|refactor|perf|test|docs|build|ci|chore|revert';
const BRANCH_RULE = new RegExp(`^(${TYPES})/[a-z0-9]+(-[a-z0-9]+)*$`);
const TITLE_RULE = new RegExp(`^(${TYPES})(\\([a-z0-9-]+\\))?!?: (.*)$`);
const TITLE_MAX = 72;
// Titles git writes on its own; commitlint ignores them too.
const GIT_TITLE = /^(Merge |Revert "|Reapply "|(fixup|squash|amend)! )/;
const OUTPUT_LINES = 20;

const NAME_RULES = {
  typescript: /^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.tsx?$/,
  component: /^[A-Z][A-Za-z0-9]*\.tsx$/,
  javascript: /^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.(js|mjs|cjs)$/,
  python: /^[a-z0-9_]+\.py$/,
  java: /^[A-Z][A-Za-z0-9]*\.java$/,
  go: /^[a-z0-9_]+\.go$/,
  adr: /^\d{4}-[a-z0-9-]+\.md$/,
  doc: /^[a-z0-9]+(-[a-z0-9]+)*\.md$/,
  migration: /^\d{14}_[a-z0-9_]+(\.(up|down))?\.sql$/,
};
// Java requires these two names, so the class-name rule cannot apply to them.
const JAVA_SPECIAL = new Set(['package-info.java', 'module-info.java']);

const ENV_NAME = '([A-Za-z_][A-Za-z0-9_]*)';
const ENV_READS = {
  script: [new RegExp(`process\\.env\\.${ENV_NAME}`, 'g'), new RegExp(`process\\.env\\[\\s*['"\`]${ENV_NAME}['"\`]\\s*\\]`, 'g')],
  python: [
    new RegExp(`os\\.environ\\[\\s*['"]${ENV_NAME}['"]\\s*\\]`, 'g'),
    new RegExp(`os\\.environ\\.get\\(\\s*['"]${ENV_NAME}['"]`, 'g'),
    new RegExp(`os\\.getenv\\(\\s*['"]${ENV_NAME}['"]`, 'g'),
  ],
};
const NAMING_DOC = 'docs/conventions/naming.md';

const LOCKFILES = {
  'package.json': { language: 'typescript', locks: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'] },
  'pyproject.toml': { language: 'python', locks: ['uv.lock', 'poetry.lock'] },
  'go.mod': { language: 'go', locks: ['go.sum'] },
  'build.gradle': { language: 'java', locks: ['gradle.lockfile'] },
  'build.gradle.kts': { language: 'java', locks: ['gradle.lockfile'] },
};

const USAGE =
  'Usage: node factory/standard-check.mjs [--root <dir>] [--mode off|report|gate] [--base <ref>] [--checks id,id] [--json] [--out <file>] [--write-baseline]';

function die(message) {
  process.stderr.write(`standard-check: ${message}\n`);
  process.exit(2);
}

// ---------- files and processes ----------

function run(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, signal: r.signal, error: r.error, out: r.stdout ?? '', err: r.stderr ?? '' };
}
const git = (root, ...args) => run('git', args, root);
const lines = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean);

function stat(root, rel) {
  try {
    return statSync(join(root, rel));
  } catch {
    return null;
  }
}
const isDir = (root, rel) => stat(root, rel)?.isDirectory() ?? false;
const isFile = (root, rel) => stat(root, rel)?.isFile() ?? false;

function read(root, rel) {
  try {
    return readFileSync(join(root, rel), 'utf8');
  } catch {
    return null;
  }
}
const contains = (root, rel, text) => read(root, rel)?.includes(text) ?? false;

function folders(root, rel) {
  if (!isDir(root, rel)) return [];
  return readdirSync(join(root, rel), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== '__pycache__')
    .map((e) => e.name);
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    die(`${what} is not valid JSON: ${error.message}`);
  }
}

const snake = (name) => String(name).replace(/-/g, '_');
const escapeRegex = (text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
// "*" matches any run of characters, "/" included: dependabot names branches like dependabot/npm_and_yarn/x.
const globRegex = (glob) => new RegExp(`^${glob.split('*').map(escapeRegex).join('.*')}$`);
const isMigration = (file) => /(^|\/)db\/migrations\//.test(file);
const migrationVersion = (file) => /^\d+/.exec(posix.basename(file))?.[0] ?? posix.basename(file);

// ---------- results ----------

const issue = (check, path, message) => ({ check, path, message, key: `${check}:${path}:${message}` });
// WARN: only draft-profile warnings, which never fail a gate.
const statusOf = (violations, warnings) => (violations.length ? 'FAIL' : warnings.length ? 'WARN' : 'PASS');
const outcome = (id, violations = [], warnings = []) => ({ id, status: statusOf(violations, warnings), violations, warnings });
const skip = (id, reason) => ({ id, status: 'SKIP', reason, violations: [], warnings: [] });

// Collects issues for one check. Issues of a draft language (java, go) become warnings that never fail a gate.
function collector(id) {
  const violations = new Map();
  const warnings = new Map();
  return {
    add(path, message, language) {
      const found = issue(id, path, message);
      (DRAFT.has(language) ? warnings : violations).set(found.key, found);
    },
    result: () => outcome(id, [...violations.values()], [...warnings.values()]),
  };
}

// ---------- configuration ----------

function parseArgs(argv) {
  const opts = { root: process.cwd(), mode: null, base: null, checks: null, json: false, out: null, writeBaseline: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) die(`${arg} needs a value.`);
      return next;
    };
    if (arg === '--root') opts.root = resolve(value());
    else if (arg === '--mode') opts.mode = value();
    else if (arg === '--base') opts.base = value();
    else if (arg === '--checks') opts.checks = value().split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--json') opts.json = true;
    else if (arg === '--out') opts.out = resolve(value());
    else if (arg === '--write-baseline') opts.writeBaseline = true;
    else die(`unknown argument ${arg}. ${USAGE}`);
  }
  const unknown = (opts.checks ?? []).filter((id) => !CHECK_IDS.includes(id));
  if (unknown.length) die(`unknown check ${unknown.join(', ')}. Checks: ${CHECK_IDS.join(', ')}.`);
  if (opts.mode && !MODES.includes(opts.mode)) die(`--mode must be one of ${MODES.join(', ')}.`);
  return opts;
}

// factory/config.json holds the block under "standard"; .factory-standard.json may hold it bare or under "standard".
function loadSettings(root) {
  let block = {};
  let defaultBranches = ['main', 'master'];
  if (existsSync(join(root, 'factory/config.json'))) {
    const config = readJson(join(root, 'factory/config.json'), 'factory/config.json');
    block = config.standard ?? {};
    if (config.default_branch) defaultBranches = [config.default_branch];
  } else if (existsSync(join(root, '.factory-standard.json'))) {
    const json = readJson(join(root, '.factory-standard.json'), '.factory-standard.json');
    block = json.standard ?? json;
  }
  return { ...DEFAULTS, ...block, commands: { ...block.commands }, default_branches: defaultBranches };
}

function deployableProblem(d, product) {
  const name = String(d.name ?? '');
  if (!LANGUAGES.includes(d.language)) return `deployable "${name}" has language "${d.language}", expected one of ${LANGUAGES.join(', ')}`;
  if (!d.path) return `deployable "${name}" has no path`;
  if (!KEBAB_TWO_WORDS.test(name)) return `deployable "${name}" is not kebab-case with two words or more`;
  if (d.kind === 'service' && !name.startsWith(`${product}-`)) return `service "${name}" does not start with "${product}-"`;
  if (d.kind === 'job' && !name.startsWith('job-')) return `job "${name}" does not start with "job-"`;
  if (d.kind === 'stub' && !name.endsWith('-stub')) return `stub "${name}" does not end with "-stub"`;
  if (!['service', 'job', 'stub'].includes(d.kind)) return `deployable "${name}" has kind "${d.kind}", expected service, job or stub`;
  return null;
}

function loadServices(root) {
  const text = read(root, 'services.json');
  if (text === null) return { data: null, problems: [{ message: 'missing' }] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { data: null, problems: [{ message: 'not valid JSON' }] };
  }
  const problems = [];
  const product = PRODUCT_RULE.test(data.product ?? '') ? data.product : null;
  if (!product) problems.push({ message: `product "${data.product ?? ''}" does not match ${PRODUCT_RULE.source}` });
  if (!['monorepo', 'single-service'].includes(data.layout)) problems.push({ message: `layout "${data.layout}" is neither monorepo nor single-service` });
  const deployables = Array.isArray(data.deployables) ? data.deployables : [];
  for (const d of deployables) {
    const message = deployableProblem(d, data.product);
    if (message) problems.push({ message, language: d.language });
    if (data.layout === 'single-service' && d.path && posix.normalize(d.path) !== '.') {
      problems.push({ message: `deployable "${d.name}" has path "${d.path}"; a single-service repository uses "."`, language: d.language });
    }
  }
  return { data, product, problems, deployables: deployables.filter((d) => d.path && LANGUAGES.includes(d.language)) };
}

// One entry per package folder, with the deployables built from it.
function packagesOf(deployables) {
  const byPath = new Map();
  for (const d of deployables) {
    const path = posix.normalize(d.path).replace(/\/$/, '');
    if (!byPath.has(path)) byPath.set(path, { path, name: d.package || posix.basename(path), language: d.language, deployables: [] });
    byPath.get(path).deployables.push(d);
  }
  return [...byPath.values()];
}

function createContext(opts, settings) {
  const root = opts.root;
  const services = loadServices(root);
  const memo = (fn) => {
    let value;
    return () => (value ??= fn());
  };
  const ctx = {
    root,
    opts,
    settings,
    services,
    product: services.product ?? null,
    packages: packagesOf(services.deployables ?? []),
    files: memo(() => {
      const r = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
      return [...new Set(r.out.split('\0').filter(Boolean))].filter((f) => existsSync(join(root, f)));
    }),
    tracked: memo(() => new Set(git(root, 'ls-files', '-z', '--cached').out.split('\0').filter(Boolean))),
    base: memo(() => {
      const r = git(root, 'rev-parse', '--verify', '--quiet', `${opts.base}^{commit}`);
      return r.status === 0 ? { sha: r.out.trim() } : { error: `base ref "${opts.base}" not found` };
    }),
  };
  return ctx;
}

// TypeScript, JavaScript, Java and Go keep the tree in <package>/src/; Python in the import root <package>/src/<prod>_<package>/.
function sourceRoot(ctx, pkg) {
  const src = posix.join(pkg.path, 'src');
  return pkg.language === 'python' ? posix.join(src, `${ctx.product}_${snake(pkg.name)}`) : src;
}

// ---------- checks ----------

function foldersWithoutInit(root, dir) {
  if (!isDir(root, dir)) return [];
  const missing = isFile(root, posix.join(dir, '__init__.py')) ? [] : [dir];
  return missing.concat(folders(root, dir).flatMap((name) => foldersWithoutInit(root, posix.join(dir, name))));
}

function checkLayout(ctx) {
  const c = collector('layout');
  for (const problem of ctx.services.problems) c.add('services.json', problem.message, problem.language);
  for (const pkg of ctx.packages) {
    const src = sourceRoot(ctx, pkg);
    const modules = posix.join(src, 'modules');
    for (const feature of folders(ctx.root, modules)) {
      const dir = posix.join(modules, feature);
      const application = posix.join(dir, 'application');
      // Java keeps its ports in application/ports/, so a folder counts as well as a file.
      const hasPorts = isDir(ctx.root, application) && readdirSync(join(ctx.root, application)).some((n) => /^ports/i.test(n));
      if (!hasPorts) c.add(dir, 'has no application/ports* file', pkg.language);
      if (!isDir(ctx.root, posix.join(dir, 'infrastructure'))) c.add(dir, 'has no infrastructure/ folder', pkg.language);
    }
    for (const d of pkg.deployables) {
      const entrypoint = posix.join(src, 'entrypoints', pkg.language === 'python' ? snake(d.name) : d.name);
      if (!isDir(ctx.root, entrypoint)) c.add(entrypoint, 'entrypoint folder missing', pkg.language);
      const doc = `docs/components/${d.name}.md`;
      if (!isFile(ctx.root, doc)) c.add(doc, 'component doc missing', pkg.language);
    }
    if (pkg.language === 'python') {
      for (const dir of foldersWithoutInit(ctx.root, src)) c.add(dir, 'has no __init__.py', 'python');
    }
  }
  return c.result();
}

const PROFILES = {
  typescript: {
    expected: 'eslint.config.{js,mjs,cjs,ts} that uses boundaries',
    found: (ctx, dir) => ['js', 'mjs', 'cjs', 'ts'].some((ext) => contains(ctx.root, posix.join(dir, `eslint.config.${ext}`), 'boundaries')),
  },
  javascript: {
    expected: 'eslint.config.{js,mjs,cjs} that uses boundaries',
    found: (ctx, dir) => ['js', 'mjs', 'cjs'].some((ext) => contains(ctx.root, posix.join(dir, `eslint.config.${ext}`), 'boundaries')),
  },
  python: {
    expected: '.importlinter, or [tool.importlinter] in pyproject.toml',
    found: (ctx, dir) => isFile(ctx.root, posix.join(dir, '.importlinter')) || contains(ctx.root, posix.join(dir, 'pyproject.toml'), '[tool.importlinter]'),
  },
  java: {
    expected: 'an ArchRule test under src/test/',
    found: (ctx, dir) => {
      const tests = `${posix.join(dir, 'src/test')}/`;
      return ctx.files().some((f) => f.startsWith(tests) && contains(ctx.root, f, 'ArchRule'));
    },
  },
  go: {
    expected: '.go-arch-lint.yml, or depguard in .golangci.yml',
    found: (ctx, dir) => isFile(ctx.root, posix.join(dir, '.go-arch-lint.yml')) || contains(ctx.root, posix.join(dir, '.golangci.yml'), 'depguard'),
  },
};

function checkProfiles(ctx) {
  const c = collector('profiles');
  for (const language of new Set(ctx.packages.map((p) => p.language))) {
    const doc = `docs/conventions/${language}.md`;
    if (!isFile(ctx.root, doc)) c.add(doc, 'profile doc missing', language);
  }
  for (const pkg of ctx.packages) {
    const profile = PROFILES[pkg.language];
    if (!profile.found(ctx, pkg.path)) c.add(pkg.path, `no boundary linter config: expected ${profile.expected}`, pkg.language);
  }
  return c.result();
}

const under = (file, dir) => dir === '.' || file.startsWith(`${dir}/`);

// Returns the rule for one file, or null when no naming rule covers it.
function nameRule(ctx, file) {
  const parts = file.split('/');
  const name = parts.at(-1);
  if (name.startsWith('.')) return null;
  if (isMigration(file)) return { rules: [NAME_RULES.migration] };
  if (file.startsWith('docs/') && name.endsWith('.md')) {
    if (!file.startsWith('docs/adr/')) return { rules: [NAME_RULES.doc] };
    return name === 'README.md' ? null : { rules: [NAME_RULES.adr] };
  }
  if (parts.includes('generated') || parts.includes('node_modules')) return null;
  if (name.endsWith('.java')) return JAVA_SPECIAL.has(name) ? null : { rules: [NAME_RULES.java], language: 'java' };
  if (name.endsWith('.go')) return { rules: [NAME_RULES.go], language: 'go' };
  for (const pkg of ctx.packages) {
    const src = posix.join(pkg.path, 'src');
    if (pkg.language === 'typescript' && /\.tsx?$/.test(name) && under(file, src)) {
      const inComponents = file.slice(src.length).split('/').slice(0, -1).includes('components');
      return { rules: inComponents ? [NAME_RULES.component, NAME_RULES.typescript] : [NAME_RULES.typescript], language: 'typescript' };
    }
    if (pkg.language === 'javascript' && /\.[cm]?js$/.test(name) && under(file, src)) {
      return { rules: [NAME_RULES.javascript], language: 'javascript' };
    }
    if (pkg.language === 'python' && name.endsWith('.py') && (under(file, src) || under(file, posix.join(pkg.path, 'tests')))) {
      return { rules: [NAME_RULES.python], language: 'python' };
    }
  }
  return null;
}

function checkFileNames(ctx) {
  const c = collector('file-names');
  for (const file of ctx.files()) {
    const rule = nameRule(ctx, file);
    const name = posix.basename(file);
    if (rule && !rule.rules.some((r) => r.test(name))) {
      c.add(file, `file name does not match ${rule.rules.map((r) => r.source).join(' or ')}`, rule.language);
    }
  }
  return c.result();
}

function tail(text) {
  return text.trim().split('\n').slice(-OUTPUT_LINES).join('\n');
}

// Runs commands.<key> with /bin/sh in the root. An empty command means the project has no such step.
function runCommand(ctx, id, key) {
  const command = String(ctx.settings.commands[key] ?? '').trim();
  if (!command) return skip(id, 'not configured');
  const r = run('/bin/sh', ['-c', command], ctx.root);
  if (r.status === 0) return outcome(id);
  const path = `commands.${key}`;
  const output = `$ ${command}\n${tail(`${r.out}\n${r.err}\n${r.error?.message ?? ''}`)}`;
  // The shell exits 127 when it finds no such tool: a missing scanner must never read as a pass.
  if (r.status === 127 || r.error?.code === 'ENOENT') return { ...outcome(id, [issue(id, path, 'command not available')]), output };
  const how = r.status === null ? `was stopped (${r.signal ?? r.error?.code ?? 'no exit status'})` : `exited with status ${r.status}`;
  return { ...outcome(id, [issue(id, path, `\`${command}\` ${how}`)]), output };
}

const CONFIG_NAMES = ['config.ts', 'config.js', 'config.mjs', 'config.cjs', 'config.py', 'settings.py'];
const isConfigModule = (file) => /(^|\/)shared\/config\//.test(file) || CONFIG_NAMES.includes(posix.basename(file));

// Returns each read as { name, line }.
function envReads(file, text) {
  const patterns = file.endsWith('.py') ? ENV_READS.python : /\.[cm]?[jt]sx?$/.test(file) ? ENV_READS.script : [];
  const lineAt = (index) => text.slice(0, index).split('\n').length;
  return patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => ({ name: m[1], line: lineAt(m.index) })));
}

function checkEnvironment(ctx) {
  if (!ctx.product) return skip('environment', 'no valid product in services.json');
  const c = collector('environment');
  const prefix = `${ctx.product.toUpperCase()}_`;
  const naming = read(ctx.root, NAMING_DOC) ?? '';
  for (const file of ctx.files().filter(isConfigModule)) {
    if (file.split('/').some((p) => p === 'node_modules' || p === 'generated')) continue;
    for (const { name, line } of envReads(file, read(ctx.root, file) ?? '')) {
      const at = `${file}:${line}`;
      if (!name.startsWith(prefix) && !name.startsWith('OTEL_')) c.add(at, `${name} does not start with ${prefix} or OTEL_`);
      if (!new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(naming)) c.add(at, `${name} is not listed in ${NAMING_DOC}`);
    }
  }
  return c.result();
}

function checkBranch(ctx) {
  const r = git(ctx.root, 'branch', '--show-current');
  if (r.status !== 0) return outcome('branch', [issue('branch', '.', `git branch failed: ${lines(r.err)[0] ?? ''}`)]);
  const branch = r.out.trim();
  if (!branch) return skip('branch', 'detached HEAD');
  // The rule names work branches. The default branch itself is never one of them.
  if (ctx.settings.default_branches.includes(branch)) return outcome('branch');
  if (BRANCH_RULE.test(branch) || ctx.settings.branch_exempt.some((glob) => globRegex(glob).test(branch))) return outcome('branch');
  return outcome('branch', [issue('branch', branch, 'does not match <type>/<kebab-description> or a branch_exempt glob')]);
}

function titleProblems(title) {
  if (GIT_TITLE.test(title)) return [];
  const problems = [];
  const match = TITLE_RULE.exec(title);
  if (!match) problems.push(`is not <type>(<scope>)!: <subject> with a type of ${TYPES.split('|').join(', ')}`);
  else if (!match[3].trim()) problems.push('has an empty subject');
  else {
    if (/^\p{Lu}/u.test(match[3])) problems.push('has a subject that starts with an upper-case letter');
    if (match[3].endsWith('.')) problems.push('has a subject that ends with "."');
  }
  if ([...title].length > TITLE_MAX) problems.push(`is longer than ${TITLE_MAX} characters`);
  return problems;
}

// Resolves --base for the git checks: { skipped } without --base, { failed } when the ref is unknown.
function baseFor(ctx, id) {
  if (!ctx.opts.base) return { skipped: skip(id, 'no --base') };
  const base = ctx.base();
  if (base.error) return { failed: outcome(id, [issue(id, ctx.opts.base, base.error)]) };
  return base;
}

function checkCommits(ctx) {
  const base = baseFor(ctx, 'commits');
  if (!base.sha) return base.skipped ?? base.failed;
  const r = git(ctx.root, 'log', '--no-merges', '--format=%H%x1f%B%x1e', `${base.sha}..HEAD`);
  if (r.status !== 0) return outcome('commits', [issue('commits', ctx.opts.base, `git log failed: ${lines(r.err)[0] ?? ''}`)]);
  const violations = [];
  for (const record of r.out.split('\x1e')) {
    const [sha, body] = record.replace(/^\s+/, '').split('\x1f');
    if (!sha || body === undefined) continue;
    const title = body.split('\n')[0];
    for (const problem of titleProblems(title)) violations.push(issue('commits', sha.slice(0, 12), `"${title}" ${problem}`));
  }
  return outcome('commits', violations);
}

function checkGenerated(ctx) {
  const ran = runCommand(ctx, 'generated', 'gen');
  if (ran.status !== 'PASS') return ran;
  const changed = lines(git(ctx.root, 'diff', '--name-only', '--relative', '--', '*/generated/*').out);
  const untracked = lines(git(ctx.root, 'ls-files', '--others', '--exclude-standard', '--', '*/generated/*').out);
  return outcome('generated', [
    ...changed.map((f) => issue('generated', f, 'differs from the output of commands.gen; run it and commit the result')),
    ...untracked.map((f) => issue('generated', f, 'is written by commands.gen but not committed')),
  ]);
}

// Looks for a committed lockfile next to each manifest or in a parent folder, as workspaces keep one at the top.
function lockfileProblems(ctx) {
  const tracked = ctx.tracked();
  const dirs = new Set(['.', ...ctx.packages.map((p) => p.path)]);
  const problems = [];
  for (const dir of dirs) {
    for (const [manifest, { language, locks }] of Object.entries(LOCKFILES)) {
      const path = posix.join(dir, manifest);
      if (!isFile(ctx.root, path)) continue;
      const parents = [];
      for (let d = dir; ; d = posix.dirname(d)) {
        parents.push(d);
        if (d === '.') break;
      }
      const locked = parents.some((d) => locks.some((lock) => tracked.has(posix.join(d, lock))));
      if (!locked) problems.push({ path, message: `has no committed lockfile (${locks.join(', ')})`, language });
    }
  }
  return problems;
}

function checkSupplyChain(ctx) {
  const ran = runCommand(ctx, 'supply-chain', 'deps');
  const c = collector('supply-chain');
  for (const v of ran.violations) c.add(v.path, v.message);
  for (const p of lockfileProblems(ctx)) c.add(p.path, p.message, p.language);
  const result = { ...c.result(), output: ran.output };
  if (ran.status === 'SKIP' && result.status === 'PASS') return { ...result, status: 'SKIP', reason: 'not configured; lockfiles checked' };
  return result;
}

function checkSecrets(ctx) {
  return runCommand(ctx, 'secrets', 'secrets');
}

function checkImportRings(ctx) {
  return runCommand(ctx, 'import-rings', 'boundaries');
}

// Compares with the merge base, so migrations merged into the base after this branch started are not read as deleted.
function checkMigrationsImmutable(ctx) {
  const base = baseFor(ctx, 'migrations-immutable');
  if (!base.sha) return base.skipped ?? base.failed;
  const mergeBase = git(ctx.root, 'merge-base', base.sha, 'HEAD');
  const from = mergeBase.status === 0 ? mergeBase.out.trim() : base.sha;
  const r = git(ctx.root, 'diff', '--name-status', '--no-renames', '--relative', from, '--');
  const violations = [];
  for (const line of lines(r.out)) {
    const [status, file] = line.split('\t');
    if (!isMigration(file) || status === 'A') continue;
    violations.push(issue('migrations-immutable', file, status === 'D' ? `merged migration deleted since ${ctx.opts.base}` : `merged migration modified since ${ctx.opts.base}`));
  }
  return outcome('migrations-immutable', violations);
}

// Compares with the newest migration at the base itself: a branch must sort after migrations merged meanwhile.
function checkMigrationsOrder(ctx) {
  const base = baseFor(ctx, 'migrations-order');
  if (!base.sha) return base.skipped ?? base.failed;
  const atBase = lines(git(ctx.root, 'ls-tree', '-r', '--name-only', base.sha).out).filter(isMigration);
  const newest = new Map();
  for (const file of atBase) {
    const dir = posix.dirname(file);
    if (!newest.has(dir) || migrationVersion(file) > migrationVersion(newest.get(dir))) newest.set(dir, file);
  }
  const known = new Set(atBase);
  const violations = [];
  for (const file of ctx.files().filter((f) => isMigration(f) && !known.has(f))) {
    const latest = newest.get(posix.dirname(file));
    if (latest && migrationVersion(file) <= migrationVersion(latest)) {
      violations.push(issue('migrations-order', file, `does not sort after ${posix.basename(latest)}, the newest migration at ${ctx.opts.base}`));
    }
  }
  return outcome('migrations-order', violations);
}

function checkContractsPin(ctx) {
  const data = ctx.services.data;
  if (!data) return skip('contracts-pin', 'services.json unreadable');
  if (data.layout !== 'single-service') return skip('contracts-pin', 'not single-service');
  const version = String(data.contracts_version ?? '');
  if (EXACT_VERSION.test(version)) return outcome('contracts-pin');
  return outcome('contracts-pin', [issue('contracts-pin', 'services.json', `contracts_version "${version}" is not an exact version`)]);
}

const CHECKS = {
  layout: checkLayout,
  profiles: checkProfiles,
  'file-names': checkFileNames,
  'import-rings': checkImportRings,
  environment: checkEnvironment,
  branch: checkBranch,
  commits: checkCommits,
  generated: checkGenerated,
  secrets: checkSecrets,
  'supply-chain': checkSupplyChain,
  'migrations-immutable': checkMigrationsImmutable,
  'migrations-order': checkMigrationsOrder,
  'contracts-pin': checkContractsPin,
};

// ---------- baseline and report ----------

function readBaseline(file) {
  if (!existsSync(file)) return new Set();
  const json = readJson(file, file);
  return new Set(Array.isArray(json) ? json : json.keys ?? []);
}

// Keeps the keys of checks that did not run this time, so --checks or a missing --base does not drop them.
function writeBaseline(file, old, results) {
  const ran = new Set(results.filter((r) => r.status !== 'SKIP').map((r) => r.id));
  const kept = [...old].filter((key) => !ran.has(key.split(':')[0]));
  const keys = [...new Set([...kept, ...results.flatMap((r) => r.violations.map((v) => v.key))])].sort();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`);
  return new Set(keys);
}

function markdown({ mode, results, baseline, fresh, exit }) {
  const out = [`mode: ${mode}`, ''];
  const label = { SKIP: (r) => ` (${r.reason})`, WARN: () => ' (draft)' };
  for (const r of results) {
    out.push(`- ${r.id}: ${r.status}${label[r.status]?.(r) ?? ''}`);
    for (const v of r.violations) out.push(`  - ${v.path}: ${v.message}${baseline.has(v.key) ? ' (baseline)' : ''}`);
    for (const w of r.warnings) out.push(`  - ${w.path}: ${w.message} (draft)`);
    if (r.status === 'FAIL' && r.output) out.push('    ```', ...r.output.split('\n').map((l) => `    ${l}`), '    ```');
  }
  const count = results.reduce((n, r) => n + r.violations.length, 0);
  const warnings = results.reduce((n, r) => n + r.warnings.length, 0);
  const verdict = mode === 'gate' ? `gate ${exit ? 'failed' : 'passed'}` : 'report only';
  out.push('', `${count} violations (${fresh.length} not in the baseline), ${warnings} warnings: ${verdict}.`);
  return `${out.join('\n')}\n`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.root)) die(`--root ${opts.root} does not exist.`);
  const settings = loadSettings(opts.root);
  const mode = opts.mode ?? settings.mode;
  if (!MODES.includes(mode)) die(`standard.mode must be one of ${MODES.join(', ')}, not "${mode}".`);
  if (mode === 'off') {
    const text = 'mode: off\nstandard checks off\n';
    if (opts.out) writeFileSync(opts.out, text);
    process.stdout.write(opts.json ? `${JSON.stringify({ mode, message: 'standard checks off', checks: [] })}\n` : text);
    return 0;
  }
  if (git(opts.root, 'rev-parse', '--is-inside-work-tree').status !== 0) die(`${opts.root} is not inside a git work tree.`);
  const ctx = createContext(opts, settings);
  const results = CHECK_IDS.filter((id) => !opts.checks || opts.checks.includes(id)).map((id) => CHECKS[id](ctx));
  const baselineFile = resolve(opts.root, settings.baseline);
  let baseline = readBaseline(baselineFile);
  if (opts.writeBaseline) baseline = writeBaseline(baselineFile, baseline, results);
  const fresh = results.flatMap((r) => r.violations).filter((v) => !baseline.has(v.key));
  const exit = mode === 'gate' && fresh.length ? 1 : 0;
  const report = markdown({ mode, results, baseline, fresh, exit });
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, report);
  }
  const json = { mode, root: opts.root, base: opts.base, checks: results, new: fresh.map((v) => v.key), exit };
  process.stdout.write(opts.json ? `${JSON.stringify(json, null, 2)}\n` : report);
  return exit;
}

process.exitCode = main();
