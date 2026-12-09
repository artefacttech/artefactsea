import { after, test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  appendPatch,
  cannotFail,
  ciFacts,
  classifyCommand,
  decideMode,
  detectStacks,
  diagnose,
  failingTests,
  lockfilePlatformGaps,
  parseArgs,
  parseYaml,
  planSteps,
  probeHost,
  satisfies,
  splitRemote,
} from '../templates/doctor.mjs';

// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const plugin = join(import.meta.dirname, '..');
const doctor = join(plugin, 'templates', 'doctor.mjs');
const test = (name, fn) => nodeTest(name, { timeout: 120000 }, fn);
const servers = [];
after(() => servers.forEach((s) => s.close()));

// npm runs offline in every fixture: the fixtures have no outside dependencies.
const NPM_ENV = { npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function write(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
  }
}

// A repository with one commit on main. origin is a URL or a local path; a local bare clone stands in by default.
function repo(files = {}, { origin = null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-doctor-test-')));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'factory@example.com');
  git(root, 'config', 'user.name', 'factory test');
  write(root, { 'README.md': '# Shop\n', ...files });
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'feat: baseline');
  if (origin) git(root, 'remote', 'add', 'origin', origin);
  return root;
}

function run(root, args = [], env = {}) {
  const r = spawnSync(process.execPath, [doctor, '--root', root, '--json', '--no-ai', ...args], { encoding: 'utf8', env: { ...process.env, ...NPM_ENV, ...env }, timeout: 110000 });
  let doc = null;
  try {
    doc = JSON.parse(r.stdout);
  } catch {}
  assert.ok(doc, `doctor printed no JSON (exit ${r.status}): ${r.stderr}`);
  return { ...r, doc };
}

const checkOf = (doc, id) => doc.checks.find((c) => c.id === id);
const stepOf = (doc, id) => doc.verify.steps.find((s) => s.id === id);

// A tree from an object of files, the shape the doctor reads the integration branch through.
function tree(files) {
  return {
    root: '/fixture',
    ref: null,
    files: Object.keys(files),
    has: (p) => p in files,
    read: (p) => (typeof files[p] === 'string' ? files[p] : p in files ? JSON.stringify(files[p]) : null),
    json: (p) => {
      try {
        return typeof files[p] === 'string' ? JSON.parse(files[p]) : (files[p] ?? null);
      } catch {
        return null;
      }
    },
  };
}

function lockfile(workspaces) {
  const packages = { '': { name: 'shop', workspaces: ['packages/*'] } };
  for (const w of workspaces) {
    packages[`node_modules/${w}`] = { resolved: `packages/${w}`, link: true };
    packages[`packages/${w}`] = { version: '1.0.0' };
  }
  return { name: 'shop', lockfileVersion: 3, requires: true, packages };
}

// ---------- stacks ----------

const NPM_WORKSPACES = {
  'package.json': { name: 'shop', private: true, workspaces: ['packages/*'], scripts: { test: 'npm run test:unit -w packages/api' } },
  'package-lock.json': lockfile(['api', 'web']),
  'packages/api/package.json': {
    name: 'api',
    version: '1.0.0',
    scripts: { 'test:unit': 'node -e "console.log(\'unit ok\')"', test: 'node -e "console.log(\'all ok\')"', lint: 'eslint . || true', typecheck: 'node -e "process.exit(0)"' },
  },
  'packages/web/package.json': {
    name: 'web',
    version: '1.0.0',
    scripts: { test: 'node -e "console.log(\' FAIL  src/cart.test.ts > cart > adds an item\'); console.log(\'Tests  1 failed | 4 passed\'); process.exit(1)"', lint: 'node -e "process.exit(0)"' },
  },
};

test('npm workspaces: detects the workspaces, verifies each in a fresh worktree, names the red baseline and the lint that cannot fail', () => {
  const root = repo(NPM_WORKSPACES);
  const { doc, status } = run(root);
  assert.equal(status, 1, 'a red baseline and a lint that cannot fail are failed checks');
  const [stack] = doc.facts.stacks;
  assert.equal(stack.manager, 'npm');
  assert.equal(stack.install, 'npm ci');
  assert.deepEqual(stack.workspaces, ['packages/api', 'packages/web']);
  const api = stack.units.find((u) => u.dir === 'packages/api');
  assert.equal(api.commands.test_fast, 'npm run test:unit -w packages/api');
  assert.equal(api.commands.test, 'npm test -w packages/api');
  assert.equal(stepOf(doc, 'install').status, 'pass');
  assert.equal(typeof stepOf(doc, 'install').seconds, 'number');
  assert.equal(stepOf(doc, 'test_fast:packages/api').status, 'pass');
  const web = stepOf(doc, 'test:packages/web');
  assert.equal(web.status, 'fail');
  assert.equal(web.red, true);
  assert.deepEqual(web.failing_tests, ['src/cart.test.ts > cart > adds an item']);
  assert.match(stepOf(doc, 'lint:packages/api').cannot_fail, /\|\| true/);
  assert.equal(checkOf(doc, 'cannot-fail.lint:packages/api').status, 'fail');
  const c = doc.proposals.commands;
  assert.equal(c.install, 'npm ci');
  assert.ok(c.test_fast.includes('npm run test:unit -w packages/api'));
  assert.ok(!c.test.includes('packages/web'), 'the red suite is quarantined');
  assert.ok(!c.lint.includes('packages/api'), 'the lint that cannot fail is left out');
  assert.ok(c.lint.includes('npm run lint -w packages/web'));
  assert.deepEqual(doc.proposals.quarantine.map((q) => q.unit), ['packages/web']);
  assert.ok(doc.questions.some((q) => q.id === 'quarantine:packages/web'));
  assert.ok(doc.proposals.targeted_tests.includes('npm run test:unit -w packages/api'));
  const change = doc.repo_changes.find((r) => r.file === 'packages/api/package.json');
  assert.match(change.change, /`eslint \. \|\| true` becomes `eslint \.`/);
  writeFileSync(join(root, 'change.patch'), change.patch);
  git(root, 'apply', '--check', 'change.patch');
  assert.equal(git(root, 'worktree', 'list').split('\n').length, 1, 'the doctor removed its worktree');
});

test('a Python project: uv, pytest with markers, ruff, mypy and the wanted Python version', () => {
  const stacks = detectStacks(
    tree({
      'pyproject.toml': '[project]\nname = "svc"\nrequires-python = ">=3.11"\n\n[tool.pytest.ini_options]\nmarkers = ["slow: slow tests"]\n\n[tool.ruff]\nline-length = 100\n\n[tool.mypy]\nstrict = true\n',
      'uv.lock': 'version = 1\n',
      '.python-version': '3.12\n',
      'tests/test_app.py': 'def test_ok():\n    assert True\n',
    }),
    { commands: [], components: [] },
  );
  const [s] = stacks;
  assert.equal(s.ecosystem, 'python');
  assert.equal(s.manager, 'uv');
  assert.equal(s.install, 'uv sync --frozen');
  assert.deepEqual(s.units[0].commands, {
    test: 'uv run pytest -q',
    test_fast: 'uv run pytest -q -m "not slow and not integration"',
    lint: 'uv run ruff check .',
    typecheck: 'uv run mypy .',
  });
  const pip = detectStacks(tree({ 'requirements.txt': 'flask\npytest\n', 'app.py': '' }), { commands: [], components: [] })[0];
  assert.equal(pip.manager, 'pip');
  assert.equal(pip.install, 'python3 -m venv .venv && .venv/bin/pip install -r requirements.txt');
  assert.equal(pip.units[0].commands.test, '.venv/bin/pytest -q');
});

test('a Go module: go test, the short run as the fast suite, golangci-lint and the go directive', () => {
  const root = repo({ 'go.mod': 'module example.com/svc\n\ngo 1.22\n', '.golangci.yml': 'linters:\n  enable: [govet]\n', 'main.go': 'package main\n\nfunc main() {}\n' });
  const { doc } = run(root, ['--no-verify']);
  const [s] = doc.facts.stacks;
  assert.equal(s.ecosystem, 'go');
  assert.equal(s.install, 'go mod download');
  assert.deepEqual(s.units[0].commands, { typecheck: 'go vet ./...', lint: 'golangci-lint run', test_fast: 'go test -short ./...', test: 'go test ./...', build: 'go build ./...' });
  assert.deepEqual(doc.facts.versions.go.wanted, [{ source: 'go.mod go', value: '>=1.22', kind: 'range' }]);
  assert.equal(checkOf(doc, 'verify').status, 'unknown');
  assert.equal(doc.proposals.commands.test, 'go test ./...');
});

// ---------- CI files ----------

const GITLAB = `spec:
  inputs:
    components_version:
      default: "1.0.0"
---
default:
  image: node:20-slim

include:
  - local: ci/api.yml
  - component: $CI_SERVER_FQDN/acme/ci/node-workspace@1.0.0
    inputs:
      workspace: packages/web
      test_script: "test:unit"   # the unit suite
      node_version: "20"
  - project: acme/shared
    file: /templates/security.yml

stages: [build, verify]
`;
const GITLAB_API = `.node: &node
  image: node:22-slim
  before_script:
    - npm ci

verify:api:
  <<: *node
  stage: verify
  services:
    - postgres:16-alpine
    - name: redis:7
      alias: cache
  variables:
    DATABASE_URL: "postgresql://postgres:postgres@postgres:5432/app"
  script:
    - cd packages/api
    - npm run db:migrate
    - npm test          # the full suite
    - |
      npm run lint
      echo done

lint:root:
  extends: .node
  script: ["npm run check:ports"]
`;

test('GitLab CI: includes, components, extends, services, versions and the commands with their folder', () => {
  const ci = ciFacts(tree({ '.gitlab-ci.yml': GITLAB, 'ci/api.yml': GITLAB_API }));
  assert.deepEqual(ci.files, ['.gitlab-ci.yml', 'ci/api.yml']);
  assert.deepEqual(ci.unread, ['acme/shared: /templates/security.yml']);
  const job = ci.jobs.find((j) => j.name === 'verify:api');
  assert.equal(job.image, 'node:22-slim', 'the anchor merge gives the image');
  assert.deepEqual(job.services.map((s) => s.image), ['postgres:16-alpine', 'redis:7']);
  assert.equal(job.services[1].alias, 'cache');
  assert.equal(job.variables.DATABASE_URL, 'postgresql://postgres:postgres@postgres:5432/app');
  assert.deepEqual(job.steps.map((s) => [s.cmd, s.cwd]), [
    ['npm ci', '.'],
    ['npm run db:migrate', 'packages/api'],
    ['npm test', 'packages/api'],
    ['npm run lint', 'packages/api'],
    ['echo done', 'packages/api'],
  ]);
  assert.ok(ci.jobs.find((j) => j.name === 'lint:root').steps.some((s) => s.cmd === 'npm ci'), 'extends brings the hidden job');
  assert.deepEqual(ci.versions.node.sort(), ['20', '22']);
  const kinds = Object.fromEntries(ci.commands.filter((c) => c.job === 'verify:api').map((c) => [c.cmd, c.kind]));
  assert.deepEqual(kinds, { 'npm ci': 'install', 'npm run db:migrate': 'setup', 'npm test': 'test', 'npm run lint': 'lint' });
  assert.deepEqual(ci.components[0].scripts, { test_script: 'test:unit' });
  assert.equal(ci.components[0].workspace, 'packages/web');
  // The component names the web workspace's test script, which then wins over the fast-script guesses.
  const stacks = detectStacks(
    tree({
      '.gitlab-ci.yml': GITLAB,
      'ci/api.yml': GITLAB_API,
      'package.json': { name: 'shop', workspaces: ['packages/*'] },
      'package-lock.json': {},
      'packages/web/package.json': { name: 'web', scripts: { 'test:unit': 'vitest run', 'test:pure': 'vitest run pure' } },
    }),
    ci,
  );
  assert.equal(stacks[0].units.find((u) => u.dir === 'packages/web').commands.test, 'npm run test:unit -w packages/web');
});

test('GitHub Actions: the matrix versions, job services with ports, run blocks and working directories', () => {
  const ci = ciFacts(
    tree({
      '.github/workflows/ci.yml': `name: ci
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [18, 20]
    services:
      postgres:
        image: postgres:15
        ports: ["5432:5432"]
    defaults:
      run:
        working-directory: api
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node }}
      - run: npm ci
      - name: tests
        run: |
          npm test -- --coverage
          npm run typecheck
      - run: go test ./...
        working-directory: tools
`,
    }),
  );
  const [job] = ci.jobs;
  assert.deepEqual(ci.versions.node, ['18', '20']);
  assert.deepEqual(job.services, [{ image: 'postgres:15', alias: 'postgres', ports: ['5432:5432'] }]);
  assert.deepEqual(job.steps.map((s) => [s.cmd, s.cwd]), [
    ['npm ci', 'api'],
    ['npm test -- --coverage', 'api'],
    ['npm run typecheck', 'api'],
    ['go test ./...', 'tools'],
  ]);
  assert.deepEqual(ci.commands.map((c) => c.kind), ['install', 'test', 'typecheck', 'test']);
});

test('the YAML reader: anchors, merge keys, flow collections, block scalars and comments', () => {
  const [doc] = parseYaml(`base: &b {image: "node:20", tags: [a, 'b c']}
job:
  <<: *b
  tags: [x]
  script:
    - echo "a # not a comment" # a comment
    - >
      folded
      text
  'quoted key': yes
version: 3.10
`);
  assert.deepEqual(doc.job, { image: 'node:20', tags: ['x'], script: ['echo "a # not a comment"', 'folded text'], 'quoted key': 'yes' });
  assert.equal(doc.version, '3.10', 'scalars stay strings, so 3.10 keeps its zero');
  assert.equal(classifyCommand('npm run test:unit -w web'), 'test');
  assert.equal(classifyCommand('apt-get install -y xsltproc'), 'other');
});

// ---------- the failure table ----------

test('the failure table: platform binary, refused port, database, env, docker, lockfile; failing tests by runner', () => {
  const lock = { packages: { 'node_modules/typescript': { version: '7.0.2', optionalDependencies: { '@typescript/typescript-darwin-arm64': '7.0.2', '@typescript/typescript-linux-x64': '7.0.2' } } } };
  const platform = diagnose('Error: Unable to resolve @typescript/typescript-darwin-arm64. Either your platform is unsupported, or you are missing the package on disk.', { lock });
  assert.equal(platform.pattern, 'platform-binary');
  assert.equal(platform.kind, 'safe');
  assert.equal(platform.fix, 'npm install --no-save @typescript/typescript-darwin-arm64@7.0.2');
  assert.deepEqual(platform.machine.after_install, ['npm install --no-save @typescript/typescript-darwin-arm64@7.0.2']);
  assert.deepEqual(lockfilePlatformGaps(lock, 'darwin-arm64'), [{ parent: 'typescript', package: '@typescript/typescript-darwin-arm64', version: '7.0.2' }]);
  const linuxLock = structuredClone(lock);
  linuxLock.packages['node_modules/@typescript/typescript-linux-x64'] = { version: '7.0.2', optional: true };
  assert.deepEqual(lockfilePlatformGaps(linuxLock, 'linux-x64'), [], 'a lockfile made on this platform lists its package');
  assert.deepEqual(lockfilePlatformGaps(linuxLock, 'darwin-arm64').map((g) => g.package), ['@typescript/typescript-darwin-arm64']);

  const compose = [{ file: 'backend/docker-compose.dev.yml', name: 'postgres', image: 'postgres:16-alpine', kind: 'postgres', ports: [{ host: 55432, container: 5432 }], environment: {} }];
  const refused = diagnose('Error: connect ECONNREFUSED 127.0.0.1:55432\n    at TCPConnectWrap', { compose });
  assert.equal(refused.pattern, 'refused-port');
  assert.equal(refused.kind, 'safe');
  assert.equal(refused.fix, 'docker compose -f backend/docker-compose.dev.yml up -d postgres');
  assert.match(refused.cause, /port 55432.*postgres/);
  const bare = diagnose('connect ECONNREFUSED ::1:5432');
  assert.equal(bare.kind, 'manual');
  assert.match(bare.cause, /postgres server/);

  assert.equal(diagnose('error: database "app_test" does not exist').pattern, 'database-missing');
  assert.equal(diagnose('Error: Missing required environment variable: DATABASE_URL').env, 'DATABASE_URL');
  assert.equal(diagnose('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?').pattern, 'docker-down');
  assert.equal(diagnose('npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync.').pattern, 'lockfile-sync');
  assert.equal(diagnose('sh: xsltproc: command not found').pattern, 'missing-tool');
  assert.equal(diagnose('all good'), null);

  assert.deepEqual(failingTests(' FAIL  src/a.test.ts > cart > adds\n ✓ other'), ['src/a.test.ts > cart > adds']);
  assert.deepEqual(failingTests('  ● Cart › adds an item\n\n    expect(received)'), ['Cart › adds an item']);
  assert.deepEqual(failingTests('FAILED tests/test_cart.py::test_add - assert 1 == 2'), ['tests/test_cart.py::test_add']);
  assert.deepEqual(failingTests('--- FAIL: TestAdd (0.00s)\nFAIL\texample.com/cart'), ['TestAdd']);
  assert.deepEqual(failingTests('not ok 3 - adds an item'), ['adds an item']);
});

test('a script that cannot fail, directly or through the script it runs', () => {
  assert.match(cannotFail('eslint . || true'), /\|\| true/);
  assert.match(cannotFail('vitest run; exit 0'), /exit 0/);
  assert.match(cannotFail('echo "no linter yet"'), /only prints/);
  assert.match(cannotFail('npm run lint:all', { 'lint:all': 'eslint src || :' }), /lint:all cannot fail/);
  assert.equal(cannotFail('eslint . && tsc --noEmit'), null);
  assert.equal(cannotFail('vitest run --passWithNoTests'), null);
});

test('version ranges: engines, exact pins and x-ranges', () => {
  assert.equal(satisfies('v24.1.0', '>=20'), true);
  assert.equal(satisfies('18.19.0', '^20.10.0 || >=22'), false);
  assert.equal(satisfies('22.11.0', '22.x'), true);
  assert.equal(satisfies('3.12.1', '>=3.11'), true);
  assert.equal(satisfies('20.0.0', 'lts/*'), true);
});

// ---------- .gitignore ----------

test('.gitignore: names every factory path it ignores, and the proposed negation lines re-include them', () => {
  const root = repo({ '.gitignore': 'node_modules\n.claude/\ndocs/\n*.md\n!README.md\n', 'package.json': { name: 'shop', scripts: { test: 'node -e ""' } } });
  const { doc } = run(root, ['--no-verify']);
  const ignored = doc.facts.gitignore.ignored.map((i) => i.path);
  for (const p of ['.claude/settings.json', 'CLAUDE.md', 'docs/adr/README.md', 'factory/memory/INDEX.md']) assert.ok(ignored.includes(p), p);
  assert.ok(!ignored.includes('factory/run.sh'));
  assert.equal(checkOf(doc, 'gitignore').status, 'fail');
  const lines = doc.facts.gitignore.negations;
  assert.ok(lines.indexOf('!/.claude/') < lines.indexOf('!/.claude/settings.json'), 'the folder comes back before its file');
  assert.deepEqual(doc.facts.gitignore.unresolved, []);
  writeFileSync(join(root, 'p.patch'), doc.facts.gitignore.patch);
  git(root, 'apply', 'p.patch');
  const check = spawnSync('git', ['check-ignore', '--no-index', '.claude/settings.json', 'CLAUDE.md', 'docs/adr/0001-x.md', 'factory/memory/money.md', '.claude/launch.json', 'docs/notes.md'], { cwd: root, encoding: 'utf8' });
  assert.deepEqual(check.stdout.trim().split('\n'), ['.claude/launch.json', 'docs/notes.md'], 'only what the team ignored for itself stays ignored');
  assert.ok(doc.questions.some((q) => q.id === 'gitignore'));
});

test('appendPatch writes a patch git applies, with and without a final newline', () => {
  for (const text of ['a\nb\nc\nd\n', 'a\nb', '']) {
    const root = repo(text ? { 'x.txt': text } : {});
    writeFileSync(join(root, 'p.patch'), appendPatch('x.txt', text || null, ['!/y', '/z']));
    git(root, 'apply', 'p.patch');
    assert.equal(readFileSync(join(root, 'x.txt'), 'utf8'), `${text}${text && !text.endsWith('\n') ? '\n' : ''}!/y\n/z\n`);
  }
});

// ---------- secrets ----------

test('secrets: tracked matches are fixtures, untracked secret files and folders get deny rules', () => {
  const root = repo({ 'test/tls/localhost.key': 'fixture\n', '.env.example': 'DATABASE_URL=\n', '.gitignore': '.env\ncerts/\n' });
  write(root, { '.env': 'DATABASE_URL=postgres://secret\n', 'certs/dev.key': 'secret\n', 'secrets/token.txt': 'secret\n' });
  const { doc } = run(root, ['--no-verify']);
  const s = doc.facts.secrets;
  assert.deepEqual(s.tracked.map((x) => x.path), ['test/tls/localhost.key']);
  assert.deepEqual(s.untracked.map((x) => x.path).sort(), ['.env', 'certs/dev.key']);
  assert.ok(s.deny.includes('Read(**/certs/dev.key)'));
  assert.ok(s.deny.includes('Read(**/.env)'));
  assert.ok(s.deny.includes('Read(**/secrets/**)'));
  assert.ok(!s.deny.some((rule) => rule.includes('localhost.key')), 'a committed fixture is never denied');
  assert.deepEqual(doc.proposals.secrets.fixtures, ['test/tls/localhost.key']);
  assert.ok(!JSON.stringify(doc).includes('postgres://secret'), 'the doctor never reads a secret value');
});

// ---------- mode ----------

test('mode: host only when the adapter reads the remote and the CLI is signed in, else local with the reason', async () => {
  const github = { kind: 'github', host: 'github.com', reason: '' };
  assert.equal(decideMode({ host: { kind: null, reason: 'the origin remote /srv/x.git is a local path, not a code host' }, adapter: { ok: false } }).value, 'local');
  assert.match(decideMode({ host: { kind: null, reason: 'the origin remote /srv/x.git is a local path, not a code host' }, adapter: { ok: false } }).reason, /local path/);
  assert.match(decideMode({ host: github, adapter: { ok: false, how: 'the origin remote', error: 'no owner' } }).reason, /cannot read the remote/);
  const signedOut = decideMode({ host: github, adapter: { ok: true, how: 'x', repo: { host: 'github.com' } }, login: { ok: false, what: 'gh', detail: 'not logged in', fix: 'gh auth login' } });
  assert.deepEqual([signedOut.value, /gh auth login/.test(signedOut.reason)], ['local', true]);
  assert.equal(decideMode({ host: github, adapter: { ok: true, how: 'x', repo: { host: 'github.com' } }, login: { ok: true, what: 'gh', detail: 'gh is signed in' } }).value, 'host');

  // End to end with a fake gh on PATH.
  const bin = mkdtempSync(join(tmpdir(), 'factory-doctor-bin-'));
  const gh = join(bin, 'gh');
  writeFileSync(gh, '#!/bin/sh\n[ "$1 $2" = "auth status" ] && exit "${FAKE_GH_EXIT:-0}"\necho "gh version 2.0.0"\n');
  chmodSync(gh, 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const root = repo({ 'package.json': { name: 'shop' } }, { origin: 'git@github.com:acme/shop.git' });
  const host = run(root, ['--no-verify'], env).doc;
  assert.equal(host.facts.host.kind, 'github');
  assert.equal(host.facts.mode.value, 'host');
  const out = run(root, ['--no-verify'], { ...env, FAKE_GH_EXIT: '1' }).doc;
  assert.equal(out.facts.mode.value, 'local');
  assert.equal(checkOf(out, 'host.login').status, 'fail');
  const local = run(repo({}, { origin: '/srv/git/shop.git' }), ['--no-verify', '--quick'], env).doc;
  assert.equal(local.facts.mode.value, 'local');
  assert.match(local.facts.mode.reason, /local path/);
  assert.equal(splitRemote('/srv/git/shop.git'), null);
  assert.deepEqual(splitRemote('ssh://git@git.example.com:2222/team/shop.git').segments, ['team', 'shop']);
});

test('an unknown host is named by its unauthenticated version endpoint', async () => {
  const answer = (routes) =>
    new Promise((ok) => {
      const server = createServer((req, res) => {
        const route = routes[req.url];
        if (!route) {
          res.writeHead(404);
          return res.end('not found');
        }
        res.writeHead(route[0], { 'content-type': 'application/json', ...(route[2] ?? {}) });
        res.end(route[1]);
      });
      servers.push(server);
      server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${server.address().port}`));
    });
  assert.equal((await probeHost(await answer({ '/api/v1/version': [200, '{"version":"1.22.0"}'] }), 15000))?.kind, 'gitea');
  assert.equal((await probeHost(await answer({ '/api/v4/version': [401, '{"message":"401 Unauthorized"}'] }), 15000))?.kind, 'gitlab');
  assert.equal((await probeHost(await answer({ '/rest/api/1.0/application-properties': [200, '{"version":"8.9","displayName":"Bitbucket"}'] }), 15000))?.kind, 'bitbucket');
  assert.equal((await probeHost(await answer({ '/api/v3/meta': [200, '{}', { 'x-github-enterprise-version': '3.12' }] }), 15000))?.kind, 'github');
  assert.equal(await probeHost(await answer({}), 15000), null);
});

// ---------- --fix ----------

test('--fix applies only safe local fixes, writes repository changes as a patch, and leaves uncommitted work alone', () => {
  const marker = join(mkdtempSync(join(tmpdir(), 'factory-doctor-marker-')), 'postgres-up');
  const root = repo({
    '.gitignore': '.claude/\n',
    'factory/config.json': { git_host: 'github', default_branch: 'main', commands: {} },
    'docker-compose.yml': 'services:\n  postgres:\n    image: postgres:16-alpine\n    environment:\n      POSTGRES_PASSWORD: postgres\n    ports:\n      - "55432:5432"\n',
    'package.json': {
      name: 'shop',
      scripts: {
        test: `node -e "if (!require('fs').existsSync(process.env.MARKER)) { console.error('Error: connect ECONNREFUSED 127.0.0.1:55432'); process.exit(1) }"`,
        lint: 'eslint . || true',
      },
    },
    'package-lock.json': { name: 'shop', lockfileVersion: 3, requires: true, packages: { '': { name: 'shop' } } },
  });
  writeFileSync(join(root, 'README.md'), '# Shop\n\nwork in progress\n');
  const bin = mkdtempSync(join(tmpdir(), 'factory-doctor-docker-'));
  const docker = join(bin, 'docker');
  const calls = join(bin, 'calls.log');
  writeFileSync(docker, `#!/bin/sh\necho "$*" >> ${calls}\ncase "$1" in\n  info) echo 27.0.0 ;;\n  compose) touch "$MARKER" ;;\nesac\nexit 0\n`);
  chmodSync(docker, 0o755);
  const before = { gitignore: readFileSync(join(root, '.gitignore'), 'utf8'), pkg: readFileSync(join(root, 'package.json'), 'utf8') };

  const { doc } = run(root, ['--fix'], { FACTORY_DOCTOR_DOCKER: docker, MARKER: marker });
  const step = stepOf(doc, 'test:(root)');
  assert.equal(step.first_attempt.status, 'fail');
  assert.equal(step.first_attempt.diagnosis.pattern, 'refused-port');
  assert.equal(step.status, 'pass', 'the step passes once the compose service runs');
  assert.deepEqual(doc.fixes.map((f) => [f.fix, f.applied]), [['docker compose -f docker-compose.yml up -d postgres', true]]);
  assert.match(readFileSync(calls, 'utf8'), /compose -f docker-compose\.yml up -d postgres/);

  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), before.gitignore, '.gitignore is a repository change: proposed, never applied');
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), before.pkg, 'the lint script is a repository change too');
  const patch = readFileSync(join(root, 'factory/logs/doctor-proposed.patch'), 'utf8');
  assert.match(patch, /\+!\/\.claude\//);
  assert.match(patch, /\+\s*"lint": "eslint \."/);
  assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), '# Shop\n\nwork in progress\n', 'uncommitted work stays');
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), 'M README.md');
  assert.ok(existsSync(join(root, 'factory/logs/doctor.json')), 'the JSON is saved when factory/ exists');
});

test('--quick runs only the cheap checks; the CLI takes the run.sh verb and rejects unknown options', () => {
  const root = repo({ 'package.json': { name: 'shop', scripts: { test: 'node -e ""' } }, 'package-lock.json': { lockfileVersion: 3, packages: {} } }, { origin: '/srv/git/shop.git' });
  const { doc } = run(root, ['--quick']);
  assert.equal(doc.verify, null);
  assert.ok(checkOf(doc, 'tools.git'));
  assert.ok(checkOf(doc, 'git.factory'));
  assert.ok(!doc.checks.some((c) => c.id.startsWith('verify.')));
  assert.deepEqual(parseArgs(['doctor', '--quick', '--json']).quick, true);
  const bad = spawnSync(process.execPath, [doctor, '--nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown argument "--nope"/);
  assert.equal(planSteps([{ id: 'node', install: 'npm ci', units: [{ label: '(root)', commands: { test: 'npm test', test_fast: 'npm test' }, scripts: {}, raw: {} }] }]).length, 2, 'a fast suite equal to the full one runs once');
});

// ---------- the AI fallback ----------

test('only a failure no pattern explains goes to claude -p, with Sonnet and the 0.30 USD cap', () => {
  const root = repo({
    'package.json': { name: 'shop', scripts: { test: 'node -e "console.log(\'segfault in the frobnicator\'); process.exit(3)"', lint: 'node -e "console.error(\'Error: connect ECONNREFUSED 127.0.0.1:6390\'); process.exit(1)"' } },
    'package-lock.json': { name: 'shop', lockfileVersion: 3, requires: true, packages: { '': { name: 'shop' } } },
  });
  const bin = mkdtempSync(join(tmpdir(), 'factory-doctor-claude-'));
  const claude = join(bin, 'claude');
  const calls = join(bin, 'calls.log');
  const answer = JSON.stringify({ result: JSON.stringify({ cause: 'the frobnicator needs libfrob', fix: 'brew install libfrob', safe: false }), total_cost_usd: 0.04 });
  writeFileSync(join(bin, 'answer.json'), answer);
  writeFileSync(claude, `#!/bin/sh\nprintf '%s\\n' "$@" >> ${calls}\ncat ${join(bin, 'answer.json')}\n`);
  chmodSync(claude, 0o755);
  const r = spawnSync(process.execPath, [doctor, '--root', root, '--json'], { encoding: 'utf8', env: { ...process.env, ...NPM_ENV, FACTORY_CLAUDE: claude } });
  const doc = JSON.parse(r.stdout);
  const step = stepOf(doc, 'test:(root)');
  assert.equal(step.diagnosis.source, 'ai');
  assert.equal(step.diagnosis.cause, 'the frobnicator needs libfrob');
  assert.equal(stepOf(doc, 'lint:(root)').diagnosis.source, 'table', 'a known pattern never goes to the model');
  const args = readFileSync(calls, 'utf8').split('\n');
  assert.equal(args.filter((a) => a === '-p').length, 1, 'one call, for the one unmatched failure');
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '0.3');
  assert.equal(args[args.indexOf('--tools') + 1], '', 'the model gets no tools');
  assert.match(readFileSync(calls, 'utf8'), /Last lines of the output:[\s\S]*\nsegfault in the frobnicator\nRelevant files:\n--- package\.json/, 'the prompt carries the output tail');
});

test('a deny rule in the project settings that hides a tracked fixture is a failed check', () => {
  const root = repo({ 'test/tls/localhost.key': 'fixture\n', '.claude/settings.json': { permissions: { deny: ['Read(**/*.key)', 'Read(**/.env)'] } } });
  const { doc } = run(root, ['--no-verify']);
  const hit = checkOf(doc, 'settings.deny.Read(**/*.key)');
  assert.equal(hit.status, 'fail');
  assert.match(hit.title, /hides the tracked file test\/tls\/localhost\.key/);
  assert.equal(checkOf(doc, 'settings.deny.Read(**/.env)'), undefined);
});
