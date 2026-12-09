import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const doctor = join(import.meta.dirname, '..', 'templates', 'doctor.mjs');
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'orca test',
  GIT_AUTHOR_EMAIL: 'orca@example.com',
  GIT_COMMITTER_NAME: 'orca test',
  GIT_COMMITTER_EMAIL: 'orca@example.com',
};

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: ENV });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function folder() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'orca-doctor-')));
}

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
  }
}

function repo(files) {
  const root = folder();
  git(root, 'init', '-q', '-b', 'main');
  write(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init');
  return root;
}

function run(root, args = []) {
  return spawnSync('node', [doctor, '--root', root, '--json', ...args], { encoding: 'utf8', env: ENV });
}

const listing = (root) => readdirSync(root, { recursive: true }).filter((f) => !String(f).startsWith('.git/') && f !== '.git').sort();

const NODE_REPO = {
  'package.json': { name: 'demo', scripts: { test: 'node --test', lint: 'eslint .', build: 'tsc', dev: 'node src/index.js', 'test:fast': 'node --test src' } },
  'package-lock.json': { lockfileVersion: 3 },
  'src/index.js': 'console.log(1);\n',
};

test('a Node repository yields its commands with their sources', () => {
  const root = repo(NODE_REPO);
  const r = run(root);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['facts', 'agents', 'standard', 'checks', 'questions']);
  assert.equal(out.facts.package_manager, 'npm');
  assert.deepEqual(out.facts.commands.test, { command: 'npm test', source: 'package.json scripts.test' });
  assert.deepEqual(out.facts.commands.test_fast, { command: 'npm run test:fast', source: 'package.json scripts.test:fast' });
  assert.deepEqual(out.facts.commands.lint, { command: 'npm run lint', source: 'package.json scripts.lint' });
  assert.deepEqual(out.facts.commands.build, { command: 'npm run build', source: 'package.json scripts.build' });
  assert.deepEqual(out.facts.commands.run, { command: 'npm run dev', source: 'package.json scripts.dev' });
  assert.equal(out.facts.integration_branch, 'main');
  assert.equal(out.facts.host, 'unknown');
  assert.equal(out.facts.public, 'unknown');
  assert.equal(out.facts.source_files, 1);
  assert.equal(out.checks.find((c) => c.id === 'commands.test').status, 'ok');
  assert.equal(out.checks.find((c) => c.id === 'git.base').status, 'ok');
  assert.equal(out.standard.proposed_mode, 'report');
});

test('commands come from Makefile targets and CI files when package scripts are absent', () => {
  const root = repo({
    Makefile: 'test:\n\tgo test ./...\n\nlint:\n\tgolangci-lint run\n',
    'go.mod': 'module demo\n',
    '.github/workflows/ci.yml': 'jobs:\n  b:\n    steps:\n      - run: go build ./...\n',
    'main.go': 'package main\n',
  });
  const out = JSON.parse(run(root).stdout);
  assert.deepEqual(out.facts.commands.test, { command: 'make test', source: 'Makefile target test' });
  assert.deepEqual(out.facts.commands.build, { command: 'go build ./...', source: '.github/workflows/ci.yml' });
  assert.equal(out.facts.package_manager, 'go');
});

test('a repository with no test script gets the warning and a question', () => {
  const root = repo({ 'package.json': { name: 'demo', scripts: { build: 'tsc' } }, 'src/a.ts': 'export {};\n' });
  const r = run(root);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.checks.find((c) => c.id === 'commands.test').status, 'warn');
  assert.ok(out.questions.some((q) => /test/i.test(q)));
});

test('a test script that ends in || true raises the cannot-fail warning', () => {
  const root = repo({ 'package.json': { name: 'demo', scripts: { test: 'jest || true' } } });
  const out = JSON.parse(run(root).stdout);
  assert.equal(out.checks.find((c) => c.id === 'cannot-fail').status, 'warn');
});

test('an empty repository proposes mode gate', () => {
  const root = repo({ 'README.md': '# demo\n' });
  assert.equal(JSON.parse(run(root).stdout).standard.proposed_mode, 'gate');
});

test('a folder that is not a git repository exits 1 with git.repo failed', () => {
  const root = folder();
  write(root, { 'package.json': { name: 'demo' } });
  const r = run(root);
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).checks.find((c) => c.id === 'git.repo').status, 'fail');
});

test('a usage error exits 2', () => {
  const root = repo({ 'a.txt': 'a\n' });
  assert.equal(run(root, ['--nope']).status, 2);
  assert.equal(spawnSync('node', [doctor, '--root'], { encoding: 'utf8' }).status, 2);
});

test('the doctor writes nothing in the repository', () => {
  const root = repo(NODE_REPO);
  const before = { status: git(root, 'status', '--porcelain'), files: listing(root) };
  for (const args of [[], ['--json']]) {
    const r = spawnSync('node', [doctor, '--root', root, ...args], { encoding: 'utf8', env: ENV });
    assert.equal(r.status, 0, r.stderr);
  }
  assert.deepEqual({ status: git(root, 'status', '--porcelain'), files: listing(root) }, before);
});

test('--out writes valid JSON and nothing else', () => {
  const root = repo(NODE_REPO);
  const out = join(folder(), 'nested', 'doctor.json');
  const r = run(root, ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(out));
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), JSON.parse(r.stdout));
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('the text report lists facts, checks and questions', () => {
  const root = repo({ 'package.json': { name: 'demo' } });
  const r = spawnSync('node', [doctor, '--root', root], { encoding: 'utf8', env: ENV });
  assert.match(r.stdout, /^Facts$/m);
  assert.match(r.stdout, /^Checks$/m);
  assert.match(r.stdout, /\[warn\] commands\.test/);
  assert.match(r.stdout, /^Questions$/m);
});

test('the doctor runs no project command from standard.json', () => {
  const cmds = Object.fromEntries(['gen', 'deps', 'secrets', 'boundaries', 'test', 'lint', 'build'].map((k) => [k, `touch marker-${k}`]));
  const root = repo({ ...NODE_REPO, '.orca-sdlc/standard.json': { mode: 'report', commands: cmds } });
  const before = git(root, 'status', '--porcelain');
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(root).filter((f) => f.startsWith('marker-')), []);
  assert.equal(git(root, 'status', '--porcelain'), before);
});
