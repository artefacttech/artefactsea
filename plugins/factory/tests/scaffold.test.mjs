import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const scaffold = join(import.meta.dirname, '..', 'templates', 'scaffold', 'scaffold.mjs');

// The file-name regexes of the contract, section 5.
const NAMES = {
  typescript: /^[a-z0-9]+(-[a-z0-9]+)*(\.int)?(\.test)?\.tsx?$/,
  python: /^[a-z0-9_]+\.py$/,
  java: /^[A-Z][A-Za-z0-9]*\.java$/,
  go: /^[a-z0-9_]+\.go$/,
  adr: /^\d{4}-[a-z0-9-]+\.md$/,
  doc: /^[a-z0-9]+(-[a-z0-9]+)*\.md$/,
  migration: /^\d{14}_[a-z0-9_]+(\.(up|down))?\.sql$/,
};
const TASKS = ['gen', 'lint', 'test', 'test-integration', 'test-contract', 'up', 'migrate', 'check-standard', 'secrets', 'deps-check'];

function run(args) {
  return spawnSync(process.execPath, [scaffold, ...args], { encoding: 'utf8' });
}

function scaffoldInto(profile, extra = [], { deployable = 'acme-api' } = {}) {
  const root = mkdtempSync(join(tmpdir(), `scaffold-${profile}-`));
  const r = run(['--root', root, '--profile', profile, '--product', 'acme', '--package', 'backend', '--deployable', deployable, ...extra]);
  assert.equal(r.status, 0, r.stderr);
  return { root, stdout: r.stdout };
}

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

function rel(root) {
  return walk(root).map((file) => relative(root, file).split('\\').join('/')).sort();
}

function assertFiles(root, paths) {
  for (const path of paths) assert.ok(existsSync(join(root, path)), `missing ${path}`);
}

function assertNoBraces(root) {
  for (const file of walk(root)) {
    assert.ok(!readFileSync(file, 'utf8').includes('{{'), `"{{" left in ${relative(root, file)}`);
    assert.ok(!relative(root, file).includes('{{'), `"{{" left in the path ${relative(root, file)}`);
  }
}

// The file-name rules of the contract, section 5, over a scaffolded repository.
function assertNames(root, profile, pkg) {
  const prefix = pkg === '.' ? '' : `${pkg}/`;
  for (const path of rel(root)) {
    const name = basename(path);
    if (name === '.gitkeep') continue;
    const inPackage = path.startsWith(prefix);
    const local = inPackage ? path.slice(prefix.length) : path;
    if (path.startsWith('docs/adr/')) {
      if (name !== 'README.md') assert.match(name, NAMES.adr, path);
    } else if (path.startsWith('docs/')) {
      assert.match(name, NAMES.doc, path);
    } else if (path.startsWith('db/migrations/')) {
      assert.match(name, NAMES.migration, path);
    } else if (profile === 'typescript' && /\.tsx?$/.test(name) && inPackage && local.startsWith('src/') && !local.startsWith('src/generated/')) {
      assert.match(name, NAMES.typescript, path);
    } else if (profile === 'python' && name.endsWith('.py') && inPackage && (local.startsWith('src/') || local.startsWith('tests/'))) {
      assert.match(name, NAMES.python, path);
    } else if (name.endsWith('.java')) {
      assert.match(name, NAMES.java, path);
    } else if (name.endsWith('.go')) {
      assert.match(name, NAMES.go, path);
    }
  }
}

// The module rule of the contract, section 3: application/ with a ports file, and infrastructure/.
function assertModules(root, srcModules, profile) {
  for (const feature of readdirSync(join(root, srcModules))) {
    const dir = join(root, srcModules, feature);
    if (!statSync(dir).isDirectory()) continue;
    assert.ok(existsSync(join(dir, 'infrastructure')), `${feature} has no infrastructure/`);
    const application = join(dir, 'application');
    if (profile === 'java') {
      assert.ok(existsSync(join(application, 'ports')), `${feature} has no application/ports/`);
    } else {
      assert.ok(readdirSync(application).some((name) => name.startsWith('ports')), `${feature} has no ports file`);
    }
  }
}

function services(root) {
  return JSON.parse(readFileSync(join(root, 'services.json'), 'utf8'));
}

test('typescript: writes the monorepo layout with every placeholder replaced', () => {
  const { root, stdout } = scaffoldInto('typescript');
  assertFiles(root, [
    'services.json', 'Makefile', 'CONTRIBUTING.md', 'CODEOWNERS', '.editorconfig', '.gitignore', '.nvmrc',
    '.factory-standard.json', 'contracts/openapi.yaml', 'contracts/schemas/.gitkeep', 'contracts/test-vectors/example.json',
    'db/migrations/.gitkeep', 'db/seeds/.gitkeep', 'local/README.md', 'tests/contract/README.md', 'scripts/.gitkeep',
    'docs/architecture.md', 'docs/patterns.md', 'docs/glossary.md', 'docs/developer-guide.md',
    'docs/adr/0001-clean-architecture.md', 'docs/components/acme-api.md', 'docs/conventions/naming.md',
    'docs/conventions/typescript.md',
    'backend/package.json', 'backend/tsconfig.json', 'backend/eslint.config.mjs', 'backend/tasks.mk',
    'backend/src/modules/items/application/ports.ts', 'backend/src/modules/items/application/register-item.ts',
    'backend/src/modules/items/infrastructure/memory-item-store.ts', 'backend/src/modules/items/domain/item.ts',
    'backend/src/modules/items/index.ts', 'backend/src/shared/config/config.ts',
    'backend/src/entrypoints/acme-api/main.ts', 'backend/src/entrypoints/acme-api/composition.ts',
    'backend/src/generated/.gitkeep', 'backend/tests/unit/register-item.test.ts',
  ]);
  assertNoBraces(root);
  assertNames(root, 'typescript', 'backend');
  assertModules(root, 'backend/src/modules', 'typescript');
  assert.equal(readFileSync(join(root, '.nvmrc'), 'utf8').trim(), '24');
  assert.match(readFileSync(join(root, 'backend/eslint.config.mjs'), 'utf8'), /boundaries/);
  assert.match(readFileSync(join(root, 'backend/src/shared/config/config.ts'), 'utf8'), /process\.env\.ACME_LOG_LEVEL/);
  const lines = stdout.trim().split('\n');
  assert.ok(lines.slice(0, -1).every((line) => line.startsWith('created ')), stdout);
  assert.match(lines.at(-1), /^scaffold: \d+ created, 0 kept$/);
});

test('python: writes the monorepo layout under the import root', () => {
  const { root } = scaffoldInto('python', ['--feature', 'data-requests']);
  const src = 'backend/src/acme_backend';
  assertFiles(root, [
    '.python-version', 'docs/conventions/python.md', 'backend/pyproject.toml', 'backend/tasks.mk',
    `${src}/__init__.py`, `${src}/modules/data_requests/__init__.py`,
    `${src}/modules/data_requests/application/ports.py`, `${src}/modules/data_requests/application/register_item.py`,
    `${src}/modules/data_requests/infrastructure/memory_item_store.py`, `${src}/shared/config/config.py`,
    `${src}/entrypoints/acme_api/main.py`, `${src}/entrypoints/acme_api/composition.py`, `${src}/generated/__init__.py`,
    'backend/tests/unit/test_register_item.py', 'backend/tests/unit/test_item_name_vectors.py',
  ]);
  assertNoBraces(root);
  assertNames(root, 'python', 'backend');
  assertModules(root, `${src}/modules`, 'python');
  for (const file of walk(join(root, src))) {
    const dir = join(file, '..');
    assert.ok(existsSync(join(dir, '__init__.py')), `no __init__.py in ${relative(root, dir)}`);
  }
  assert.equal(readFileSync(join(root, '.python-version'), 'utf8').trim(), '3.12');
  const pyproject = readFileSync(join(root, 'backend/pyproject.toml'), 'utf8');
  assert.match(pyproject, /\[tool\.importlinter\]\nroot_package = "acme_backend"/);
  assert.match(readFileSync(join(root, `${src}/shared/config/config.py`), 'utf8'), /os\.environ\.get\("ACME_TIME_ZONE"\)/);
});

test('java and go: write the draft layouts with their boundary linter config', () => {
  const java = scaffoldInto('java');
  assert.match(java.stdout, /java is a draft profile/);
  assertNoBraces(java.root);
  assertNames(java.root, 'java', 'backend');
  assertModules(java.root, 'backend/src/modules', 'java');
  assertFiles(java.root, ['docs/conventions/java.md', 'backend/build.gradle.kts', 'backend/src/entrypoints/acme-api/Main.java']);
  const tests = walk(join(java.root, 'backend/src/test')).map((file) => readFileSync(file, 'utf8'));
  assert.ok(tests.some((text) => text.includes('ArchRule')), 'no ArchRule under backend/src/test/');
  assert.match(readFileSync(join(java.root, 'docs/conventions/java.md'), 'utf8'), /\(draft\)/);

  const go = scaffoldInto('go');
  assert.match(go.stdout, /go is a draft profile/);
  assertNoBraces(go.root);
  assertNames(go.root, 'go', 'backend');
  assertModules(go.root, 'backend/src/modules', 'go');
  assertFiles(go.root, ['docs/conventions/go.md', 'backend/go.mod', 'backend/.go-arch-lint.yml', 'backend/src/entrypoints/acme-api/main.go']);
  assert.match(readFileSync(join(go.root, 'docs/conventions/go.md'), 'utf8'), /\(draft\)/);
});

test('services.json follows contract section 2', () => {
  for (const [profile, entry] of [
    ['typescript', 'backend/src/entrypoints/acme-api/main.ts'],
    ['python', 'backend/src/acme_backend/entrypoints/acme_api/main.py'],
    ['java', 'backend/src/entrypoints/acme-api/Main.java'],
    ['go', 'backend/src/entrypoints/acme-api/main.go'],
  ]) {
    const { root } = scaffoldInto(profile);
    const s = services(root);
    assert.deepEqual(Object.keys(s), ['product', 'layout', 'contracts_version', 'deployables']);
    assert.equal(s.product, 'acme');
    assert.match(s.product, /^[a-z][a-z0-9]{1,15}$/);
    assert.equal(s.layout, 'monorepo');
    assert.equal(s.contracts_version, '');
    assert.equal(s.deployables.length, 1);
    const d = s.deployables[0];
    assert.deepEqual(Object.keys(d), ['name', 'description', 'language', 'package', 'path', 'kind', 'entrypoints']);
    assert.deepEqual({ ...d, description: undefined }, {
      name: 'acme-api', description: undefined, language: profile, package: 'backend', path: 'backend', kind: 'service', entrypoints: [entry],
    });
    assert.ok(d.description.length > 0);
    assert.ok(existsSync(join(root, entry)), `entrypoint ${entry} is missing`);
    assert.ok(existsSync(join(root, 'docs/components/acme-api.md')));
  }
});

test('the deployable name sets the kind', () => {
  const job = scaffoldInto('typescript', [], { deployable: 'job-load-day' });
  assert.equal(services(job.root).deployables[0].kind, 'job');
  assert.ok(existsSync(join(job.root, 'backend/src/entrypoints/job-load-day/main.ts')));
  const stub = scaffoldInto('python', [], { deployable: 'bank-stub' });
  assert.equal(services(stub.root).deployables[0].kind, 'stub');
  assert.ok(existsSync(join(stub.root, 'backend/src/acme_backend/entrypoints/bank_stub/main.py')));
});

test('the Makefile has every task of contract section 6 and real recipes', () => {
  const { root } = scaffoldInto('typescript');
  const makefile = readFileSync(join(root, 'Makefile'), 'utf8');
  const targets = new Set(
    makefile.split('\n').filter((line) => /^[a-z][a-z -]*:/.test(line)).flatMap((line) => line.split(':')[0].split(' ')),
  );
  for (const task of TASKS) assert.ok(targets.has(task), `no ${task} target`);
  assert.match(makefile, /\n\tnode factory\/standard-check\.mjs\n/);
  assert.match(makefile, /command -v gitleaks .*exit 1/);
  assert.match(makefile, /command -v osv-scanner .*exit 1/);
  for (const line of makefile.split('\n')) assert.ok(!/^ {2,}\S/.test(line), `recipe line without a tab: ${line}`);
  const tasks = readFileSync(join(root, 'backend/tasks.mk'), 'utf8');
  for (const task of ['gen', 'lint', 'test', 'test-integration']) assert.match(tasks, new RegExp(`^${task}:`, 'm'));
});

test('.factory-standard.json holds the standard block of contract section 7 in gate mode', () => {
  const { root } = scaffoldInto('python');
  const config = JSON.parse(readFileSync(join(root, '.factory-standard.json'), 'utf8'));
  assert.deepEqual(config, {
    standard: {
      mode: 'gate',
      branch_exempt: ['factory/*', 'promote/*', 'dependabot/*', 'renovate/*'],
      commands: { boundaries: 'make lint', gen: 'make gen', secrets: 'make secrets', deps: 'make deps-check' },
      baseline: 'factory/standard-baseline.json',
    },
  });
});

test('--single-service puts the package at the root and pins the contracts', () => {
  const ts = scaffoldInto('typescript', ['--single-service']);
  assertFiles(ts.root, ['package.json', 'tasks.mk', 'eslint.config.mjs', 'src/entrypoints/acme-api/main.ts', 'src/modules/items/application/ports.ts', 'tests/unit/register-item.test.ts', 'docs/components/acme-api.md', 'Makefile']);
  assert.ok(!existsSync(join(ts.root, 'backend')), 'a backend/ folder exists');
  assert.ok(!existsSync(join(ts.root, 'contracts')), 'contracts/ exists in a single-service repository');
  assert.ok(!existsSync(join(ts.root, 'tests/unit/item-name-vectors.test.ts')), 'the vector test reads contracts/');
  assertNoBraces(ts.root);
  assertNames(ts.root, 'typescript', '.');
  const s = services(ts.root);
  assert.equal(s.layout, 'single-service');
  assert.match(s.contracts_version, /^\d+\.\d+\.\d+$/);
  assert.equal(s.deployables[0].path, '.');
  assert.equal(s.deployables[0].package, 'backend');
  assert.deepEqual(s.deployables[0].entrypoints, ['src/entrypoints/acme-api/main.ts']);
  assert.match(readFileSync(join(ts.root, 'Makefile'), 'utf8'), /^PACKAGES := \.$/m);

  const py = scaffoldInto('python', ['--single-service']);
  assertFiles(py.root, ['pyproject.toml', 'src/acme_backend/__init__.py', 'src/acme_backend/entrypoints/acme_api/main.py', 'tests/unit/test_register_item.py']);
  assert.ok(!existsSync(join(py.root, 'tests/unit/test_item_name_vectors.py')));
  assertNames(py.root, 'python', '.');
  assert.deepEqual(services(py.root).deployables[0].entrypoints, ['src/acme_backend/entrypoints/acme_api/main.py']);
});

test('a second run keeps every file and creates none', () => {
  const { root, stdout } = scaffoldInto('python');
  const created = stdout.split('\n').filter((line) => line.startsWith('created ')).map((line) => line.slice(8));
  const before = new Map(rel(root).map((path) => [path, readFileSync(join(root, path), 'utf8')]));
  writeFileSync(join(root, 'Makefile'), 'custom: ;\n');
  const second = run(['--root', root, '--profile', 'python', '--product', 'acme', '--package', 'backend', '--deployable', 'acme-api']);
  assert.equal(second.status, 0, second.stderr);
  const lines = second.stdout.trim().split('\n');
  assert.deepEqual(lines.slice(0, -1), created.map((path) => `kept ${path}`));
  assert.equal(lines.at(-1), `scaffold: 0 created, ${created.length} kept`);
  assert.equal(readFileSync(join(root, 'Makefile'), 'utf8'), 'custom: ;\n');
  for (const [path, text] of before) {
    if (path !== 'Makefile') assert.equal(readFileSync(join(root, path), 'utf8'), text, path);
  }
  assert.deepEqual(rel(root), [...before.keys()]);
});

test('a run in an existing repository creates only the missing files', () => {
  const { root } = scaffoldInto('typescript');
  const removed = ['docs/glossary.md', 'backend/src/shared/config/config.ts'];
  for (const path of removed) writeFileSync(join(root, path), 'mine\n');
  const r = run(['--root', root, '--profile', 'go', '--product', 'acme', '--package', 'worker', '--deployable', 'job-sync']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^kept docs\/glossary\.md$/m);
  assert.match(r.stdout, /^created worker\/go\.mod$/m);
  assert.equal(readFileSync(join(root, 'docs/glossary.md'), 'utf8'), 'mine\n');
});

test('--dry-run prints the plan and writes nothing', () => {
  const parent = mkdtempSync(join(tmpdir(), 'scaffold-dry-'));
  const root = join(parent, 'repo');
  const r = run(['--root', root, '--profile', 'typescript', '--product', 'acme', '--package', 'backend', '--deployable', 'acme-api', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^created services\.json$/m);
  assert.match(r.stdout, /^created backend\/src\/entrypoints\/acme-api\/main\.ts$/m);
  assert.match(r.stdout, /\(dry run: nothing written\)$/m);
  assert.ok(!existsSync(root), 'the dry run created the root folder');
  assert.deepEqual(readdirSync(parent), []);
});

test('bad values exit non-zero with a clear message and write nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'scaffold-bad-'));
  const base = { '--root': root, '--profile': 'typescript', '--product': 'acme', '--package': 'backend', '--deployable': 'acme-api' };
  const cases = [
    [{ '--product': 'Acme' }, /product code "Acme" is invalid/],
    [{ '--product': 'a' }, /product code "a" is invalid/],
    [{ '--product': 'acme-corp' }, /product code "acme-corp" is invalid/],
    [{ '--product': 'abcdefghijklmnopq' }, /product code "abcdefghijklmnopq" is invalid/],
    [{ '--profile': 'rust' }, /profile "rust" is not one of/],
    [{ '--package': 'docs' }, /package "docs" is a top-level folder/],
    [{ '--package': 'Back_End' }, /package "Back_End" is invalid/],
    [{ '--deployable': 'api' }, /deployable "api" is invalid/],
    [{ '--deployable': 'billing-api' }, /deployable "billing-api" has no role prefix/],
    [{ '--feature': 'Orders' }, /feature "Orders" is invalid/],
    [{ '--feature': 'class' }, /feature "class" is a keyword/],
    [{ '--product': undefined }, /missing --product/],
  ];
  for (const [change, message] of cases) {
    const options = { ...base, ...change };
    const args = Object.entries(options).filter(([, value]) => value !== undefined).flat();
    const r = run(args);
    assert.notEqual(r.status, 0, `accepted ${JSON.stringify(change)}`);
    assert.match(r.stderr, message);
  }
  assert.deepEqual(readdirSync(root), []);
});
