#!/usr/bin/env node
// Read-only doctor of the orca-sdlc plugin. It inspects one repository and prints facts, agents, standard, checks and questions.
// Usage: node doctor.mjs [--root <dir>] [--json] [--out <file>]. Exit 0: no check failed. Exit 1: a check failed. Exit 2: usage error.
// It installs nothing, runs no tests, starts no service and writes nothing in the repository. Only --out writes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const HERE = import.meta.dirname;
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|rb|php|cs|swift|scala|c|cc|cpp|h|hpp|vue|svelte|dart)$/;
const BASE_CANDIDATES = ['main', 'master', 'develop', 'dev', 'trunk'];
const CANNOT_FAIL = /(\|\|\s*(true|:)\s*$)|(;\s*exit\s+0\s*$)|(^\s*exit\s+0\s*$)|(&&\s*exit\s+0\s*$)/;

function usage(msg) {
  process.stderr.write(`${msg}\nUsage: node doctor.mjs [--root <dir>] [--json] [--out <file>]\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { root: process.cwd(), json: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--root' || a === '--out') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) usage(`${a} needs a value`);
      opts[a.slice(2)] = argv[++i];
    } else usage(`unknown argument ${a}`);
  }
  opts.root = resolve(opts.root);
  if (!existsSync(opts.root)) usage(`root ${opts.root} does not exist`);
  return opts;
}

function run(cmd, args, cwd, timeout = 15000) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return { ok: !r.error && r.status === 0, missing: r.error?.code === 'ENOENT', out: (r.stdout ?? '').trim(), err: r.error };
}

const has = (bin) => !run(bin, ['--version'], process.cwd(), 5000).missing;
const read = (root, rel) => { try { return readFileSync(join(root, rel), 'utf8'); } catch { return null; } };
const readJson = (root, rel) => { try { return JSON.parse(read(root, rel)); } catch { return null; } };
const exists = (root, rel) => existsSync(join(root, rel));

function listFiles(root, isGit) {
  if (isGit) {
    const r = run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], root);
    if (r.ok) return r.out.split('\n').filter(Boolean);
  }
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist', 'build', 'vendor', '.venv'].includes(e.name)) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel, depth + 1);
      else files.push(rel);
    }
  };
  try { walk('', 0); } catch { /* unreadable folder */ }
  return files;
}

function detectPackageManager(root) {
  const order = [
    ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm'],
    ['uv.lock', 'uv'], ['poetry.lock', 'poetry'], ['go.mod', 'go'], ['Cargo.toml', 'cargo'],
    ['pom.xml', 'maven'], ['build.gradle', 'gradle'], ['build.gradle.kts', 'gradle'],
  ];
  for (const [file, pm] of order) if (exists(root, file)) return pm;
  if (exists(root, 'package.json')) return 'npm';
  if (exists(root, 'requirements.txt') || exists(root, 'pyproject.toml')) return 'pip';
  if (exists(root, 'Makefile')) return 'make';
  return null;
}

function detectStacks(root) {
  const stacks = [];
  if (exists(root, 'package.json')) stacks.push(exists(root, 'tsconfig.json') ? 'typescript' : 'node');
  if (exists(root, 'pyproject.toml') || exists(root, 'requirements.txt') || exists(root, 'setup.py')) stacks.push('python');
  if (exists(root, 'go.mod')) stacks.push('go');
  if (exists(root, 'Cargo.toml')) stacks.push('rust');
  if (exists(root, 'pom.xml') || exists(root, 'build.gradle') || exists(root, 'build.gradle.kts')) stacks.push('java');
  return stacks;
}

function detectWorkspaces(root) {
  const pkg = readJson(root, 'package.json');
  const ws = pkg?.workspaces;
  if (Array.isArray(ws)) return ws;
  if (Array.isArray(ws?.packages)) return ws.packages;
  const pnpm = read(root, 'pnpm-workspace.yaml');
  if (pnpm) return [...pnpm.matchAll(/^\s*-\s*['"]?([^'"\n#]+?)['"]?\s*$/gm)].map((m) => m[1]);
  if (exists(root, 'go.work')) return ['go.work'];
  if (/^\[workspace\]/m.test(read(root, 'Cargo.toml') ?? '')) return ['Cargo workspace'];
  return [];
}

function installCommand(pm) {
  return { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --frozen-lockfile', bun: 'bun install',
    pip: 'pip install -r requirements.txt', poetry: 'poetry install', uv: 'uv sync', go: 'go mod download', cargo: 'cargo fetch',
    maven: 'mvn -q dependency:resolve', gradle: './gradlew dependencies' }[pm] ?? null;
}

function runner(pm) { return pm === 'pnpm' ? 'pnpm run' : pm === 'yarn' ? 'yarn' : pm === 'bun' ? 'bun run' : 'npm run'; }

function makeTargets(root) {
  const text = read(root, 'Makefile');
  if (!text) return {};
  const targets = {};
  let current = null;
  for (const line of text.split('\n')) {
    const t = line.match(/^([A-Za-z0-9_.-]+)\s*:(?!=)/);
    if (t) { current = t[1]; targets[current] = []; } else if (current && /^\t/.test(line)) targets[current].push(line.trim());
    else if (line.trim() === '') continue; else current = null;
  }
  return targets;
}

function ciCommands(root) {
  const files = [];
  const wf = join(root, '.github/workflows');
  if (existsSync(wf)) for (const f of readdirSync(wf)) if (/\.ya?ml$/.test(f)) files.push(`.github/workflows/${f}`);
  if (exists(root, '.gitlab-ci.yml')) files.push('.gitlab-ci.yml');
  const lines = [];
  for (const file of files) {
    for (const m of (read(root, file) ?? '').matchAll(/^\s*(?:-\s*)?(?:run:\s*)?-?\s*((?:npm|pnpm|yarn|bun|pytest|python -m pytest|go|cargo|mvn|gradle|\.\/gradlew|make|ruff|eslint|tox|uv)\b[^\n#|>]*)$/gm)) {
      lines.push({ file, command: m[1].trim() });
    }
  }
  return lines;
}

function detectCommands(root, pm) {
  const pkg = readJson(root, 'package.json');
  const scripts = pkg?.scripts ?? {};
  const targets = makeTargets(root);
  const ci = ciCommands(root);
  const found = { install: null, test_fast: null, test: null, lint: null, build: null, run: null };
  const names = {
    test_fast: ['test:fast', 'test:unit', 'test:quick'], test: ['test', 'check'], lint: ['lint'], build: ['build'], run: ['dev', 'start', 'serve', 'run'],
  };
  const ciPattern = { test: /\b(test|pytest|tox)\b/, lint: /\b(lint|eslint|ruff|flake8|golangci)\b/, build: /\bbuild\b|cargo build|go build/ };
  for (const [key, list] of Object.entries(names)) {
    const script = list.find((n) => typeof scripts[n] === 'string');
    if (script) { found[key] = { command: pm === 'npm' && script === 'test' ? 'npm test' : `${runner(pm)} ${script}`, source: `package.json scripts.${script}` }; continue; }
    const target = list.find((n) => targets[n]);
    if (target) { found[key] = { command: `make ${target}`, source: `Makefile target ${target}` }; continue; }
    if (ciPattern[key]) {
      const hit = ci.find((c) => ciPattern[key].test(c.command) && !/install|ci$/.test(c.command.split(' ')[1] ?? ''));
      if (hit) found[key] = { command: hit.command, source: hit.file };
    }
  }
  if (!found.test && exists(root, 'go.mod')) found.test = { command: 'go test ./...', source: 'go.mod (convention)' };
  if (!found.test && exists(root, 'Cargo.toml')) found.test = { command: 'cargo test', source: 'Cargo.toml (convention)' };
  if (!found.test && (exists(root, 'pytest.ini') || /pytest/.test(read(root, 'pyproject.toml') ?? ''))) found.test = { command: 'pytest', source: 'pytest configuration' };
  const inst = installCommand(pm);
  if (inst) found.install = { command: inst, source: `lockfile or manifest (${pm})` };
  return { found, scripts, targets };
}

function cannotFail(scripts, targets) {
  const hits = [];
  for (const name of ['test', 'test:fast', 'test:unit', 'lint', 'check']) {
    if (typeof scripts[name] === 'string' && CANNOT_FAIL.test(scripts[name])) hits.push(`package.json scripts.${name}: ${scripts[name]}`);
  }
  for (const name of ['test', 'lint', 'check']) {
    for (const line of targets[name] ?? []) if (CANNOT_FAIL.test(line)) hits.push(`Makefile target ${name}: ${line}`);
  }
  return hits;
}

function gitFacts(root) {
  const inside = run('git', ['rev-parse', '--is-inside-work-tree'], root).out === 'true';
  if (!inside) return { isGit: false, base: null, host: 'unknown', url: '' };
  let base = null;
  const head = run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], root);
  if (head.ok && head.out) base = head.out;
  if (!base) {
    for (const b of BASE_CANDIDATES) {
      if (run('git', ['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`], root).ok) { base = `origin/${b}`; break; }
      if (run('git', ['rev-parse', '--verify', '-q', `refs/heads/${b}`], root).ok) { base = b; break; }
    }
  }
  const url = run('git', ['remote', 'get-url', 'origin'], root).out;
  const host = /github\.com/.test(url) ? 'github' : /gitlab/.test(url) ? 'gitlab' : /bitbucket/.test(url) ? 'bitbucket'
    : /dev\.azure\.com|visualstudio\.com/.test(url) ? 'azure' : /gitea|codeberg/.test(url) ? 'gitea' : 'unknown';
  return { isGit: true, base, host, url };
}

function visibility(root, host) {
  if (host !== 'github' || !has('gh')) return 'unknown';
  const r = run('gh', ['repo', 'view', '--json', 'visibility'], root, 10000);
  if (!r.ok) return 'unknown';
  try { const v = JSON.parse(r.out).visibility; return v === 'PUBLIC' ? true : v ? false : 'unknown'; } catch { return 'unknown'; }
}

function standardFacts(root, sourceFiles, stacks) {
  const script = join(HERE, 'standard-check.mjs');
  // The doctor only reads: it leaves out the checks that run a project command (generated, secrets, supply-chain, import-rings).
  const checks = 'layout,profiles,file-names,environment,branch,commits,migrations-immutable,migrations-order,contracts-pin';
  const r = spawnSync('node', [script, '--root', root, '--mode', 'report', '--checks', checks, '--json'], { encoding: 'utf8', timeout: 60000 });
  const proposed = sourceFiles === 0 ? 'gate' : 'report';
  const services = readJson(root, 'services.json');
  const profile = services?.deployables ? [...new Set(services.deployables.map((d) => d.language).filter(Boolean))].join(',') || null : null;
  let report;
  try { report = JSON.parse(r.stdout); } catch { report = null; }
  if (!report) return { profile, proposed_mode: proposed, findings: {}, warning: `standard-check failed: ${(r.stderr || r.error?.message || 'no JSON output').trim().split('\n')[0]}` };
  const findings = {};
  for (const c of report.checks ?? []) findings[c.id] = (c.violations ?? []).length;
  return { profile, proposed_mode: proposed, findings, stacks };
}

function inspect(root) {
  const g = gitFacts(root);
  const files = listFiles(root, g.isGit);
  const sourceFiles = files.filter((f) => SOURCE_EXT.test(f) && !/(^|\/)(node_modules|vendor|dist)\//.test(f)).length;
  const pm = detectPackageManager(root);
  const stacks = detectStacks(root);
  const { found, scripts, targets } = detectCommands(root, pm);
  const facts = {
    stacks, package_manager: pm, workspaces: detectWorkspaces(root), commands: found,
    integration_branch: g.base, host: g.host, source_files: sourceFiles, public: visibility(root, g.host),
  };
  const ignored = g.isGit && run('git', ['check-ignore', '-q', '.agent-out/story.md'], root).ok;
  const agents = {
    'AGENTS.md': exists(root, 'AGENTS.md'), 'CLAUDE.md': exists(root, 'CLAUDE.md'), agent_out_ignored: ignored,
    standard_json: exists(root, '.orca-sdlc/standard.json'), orca_skills: exists(root, '.claude/skills/orchestration'),
  };
  const standard = standardFacts(root, sourceFiles, stacks);
  const checks = [];
  const add = (id, status, detail) => checks.push({ id, status, detail });
  add('git.repo', g.isGit ? 'ok' : 'fail', g.isGit ? 'git repository' : 'not a git repository');
  add('git.base', g.base ? 'ok' : 'fail', g.base ? `integration branch ${g.base}` : 'no origin/HEAD and none of main, master, develop, dev, trunk exists');
  add('tools.git', has('git') ? 'ok' : 'fail', has('git') ? 'git found' : 'git missing');
  const major = Number(process.versions.node.split('.')[0]);
  add('tools.node', major >= 18 ? 'ok' : 'fail', `node ${process.versions.node}`);
  add('tools.orca', has('orca') ? 'ok' : 'warn', has('orca') ? 'orca CLI found' : 'orca CLI missing: install Orca before running stories');
  const hostTool = { github: 'gh', gitlab: 'glab' }[g.host];
  if (hostTool) add('tools.host', has(hostTool) ? 'ok' : 'warn', has(hostTool) ? `${hostTool} found` : `${hostTool} missing for host ${g.host}`);
  else add('tools.host', 'warn', `no CLI known for host ${g.host}`);
  add('commands.test', found.test ? 'ok' : 'warn', found.test ? `${found.test.command} (${found.test.source})` : 'no test command found');
  const cf = cannotFail(scripts, targets);
  add('cannot-fail', cf.length ? 'warn' : 'ok', cf.length ? `a test or lint command cannot fail: ${cf.join('; ')}` : 'no test or lint command ends in a constant success');
  const questions = [];
  if (!found.test) questions.push('Which command runs the tests?');
  if (!found.lint) questions.push('Which command runs the linter?');
  if (!found.build) questions.push('Which command builds the project?');
  if (g.host === 'unknown') questions.push('Which code host does this repository use (github, gitlab, other)?');
  if (!g.base) questions.push('Which branch do stories merge into?');
  if (!stacks.length) questions.push('Which language and package manager does this project use?');
  if (cf.length) questions.push('Should the test or lint script that always succeeds be fixed so that a failure is reported?');
  return { facts, agents, standard, checks, questions };
}

function render(r) {
  const out = [];
  const f = r.facts;
  out.push('Facts', `  stacks: ${f.stacks.join(', ') || 'none found'}`, `  package manager: ${f.package_manager ?? 'none'}`,
    `  workspaces: ${f.workspaces.join(', ') || 'none'}`, `  integration branch: ${f.integration_branch ?? 'none'}`,
    `  host: ${f.host}   public: ${f.public}   source files: ${f.source_files}`);
  for (const [k, v] of Object.entries(f.commands)) out.push(`  ${k}: ${v ? `${v.command}  [${v.source}]` : '-'}`);
  out.push('Agents', ...Object.entries(r.agents).map(([k, v]) => `  ${k}: ${v ? 'yes' : 'no'}`));
  out.push('Standard', `  profile: ${r.standard.profile ?? 'none'}   proposed mode: ${r.standard.proposed_mode}`);
  if (r.standard.warning) out.push(`  warning: ${r.standard.warning}`);
  for (const [k, v] of Object.entries(r.standard.findings)) out.push(`  ${k}: ${v}`);
  out.push('Checks', ...r.checks.map((c) => `  [${c.status}] ${c.id}: ${c.detail}`));
  if (r.questions.length) out.push('Questions', ...r.questions.map((q) => `  - ${q}`));
  return `${out.join('\n')}\n`;
}

const opts = parseArgs(process.argv.slice(2));
const report = inspect(opts.root);
if (opts.out) {
  mkdirSync(dirname(resolve(opts.out)), { recursive: true });
  writeFileSync(resolve(opts.out), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : render(report));
process.exit(report.checks.some((c) => c.status === 'fail') ? 1 : 0);
