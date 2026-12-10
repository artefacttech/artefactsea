import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const script = join(import.meta.dirname, '..', 'templates', 'standard-check.mjs');

// Fixture repositories ignore the user's git config, so global hooks or signing cannot change a commit.
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'orca test',
  GIT_AUTHOR_EMAIL: 'orca@example.com',
  GIT_COMMITTER_NAME: 'orca test',
  GIT_COMMITTER_EMAIL: 'orca@example.com',
};

const PASSING_COMMANDS = { boundaries: 'true', gen: 'true', secrets: 'true', deps: 'true' };

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: ENV });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// Writes files; a null value deletes the file.
function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    if (text === null) {
      rmSync(file, { force: true });
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
  }
}

function commit(root, title, files = {}) {
  write(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', title);
}

const standard = (overrides = {}) => ({
  mode: 'report',
  branch_exempt: ['agent/*', 'promote/*', 'dependabot/*', 'renovate/*'],
  commands: PASSING_COMMANDS,
  baseline: '.orca-sdlc/standard-baseline.json',
  ...overrides,
});

const services = (deployables, extra = {}) => ({ product: 'acme', layout: 'monorepo', contracts_version: '', deployables, ...extra });

const TS_API = {
  name: 'acme-api',
  description: 'Public HTTP API',
  language: 'typescript',
  package: 'backend',
  path: 'backend',
  kind: 'service',
  entrypoints: ['backend/src/entrypoints/acme-api/main.ts'],
};

const TYPESCRIPT = {
  'services.json': services([TS_API]),
  '.orca-sdlc/standard.json': { standard: standard() },
  'package.json': { private: true, workspaces: ['backend'] },
  'package-lock.json': { lockfileVersion: 3 },
  'backend/package.json': { name: 'backend' },
  'backend/eslint.config.mjs': "import boundaries from 'eslint-plugin-boundaries';\nexport default [{ plugins: { boundaries } }];\n",
  'backend/src/modules/reports/application/ports.ts': 'export interface ReportStore {}\n',
  'backend/src/modules/reports/application/list-reports.ts': 'export const listReports = () => [];\n',
  'backend/src/modules/reports/application/list-reports.test.ts': "import { listReports } from './list-reports';\n",
  'backend/src/modules/reports/domain/report.ts': 'export type Report = { id: string };\n',
  'backend/src/modules/reports/infrastructure/sql-report-store.ts': 'export class SqlReportStore {}\n',
  'backend/src/modules/reports/infrastructure/sql-report-store.int.test.ts': '',
  'backend/src/shared/config/config.ts': "export const config = { db: process.env.ACME_DATABASE_URL, otel: process.env['OTEL_SERVICE_NAME'] };\n",
  'backend/src/shared/ui/components/ReportTable.tsx': 'export const ReportTable = () => null;\n',
  'backend/src/entrypoints/acme-api/main.ts': "import { config } from '../../shared/config/config';\n",
  'backend/src/generated/OpenApiTypes.ts': 'export type Paths = {};\n',
  'docs/conventions/typescript.md': '# TypeScript profile\n',
  'docs/conventions/naming.md': '| Variable | Use |\n|---|---|\n| `ACME_DATABASE_URL` | database |\n| `OTEL_SERVICE_NAME` | tracing |\n',
  'docs/components/acme-api.md': '# acme-api\n',
  'docs/adr/README.md': '# Decisions\n',
  'docs/adr/0001-hexagonal-modules.md': '# 1. Hexagonal modules\n',
  'db/migrations/20250101120000_create_reports.sql': 'create table reports (id text primary key);\n',
};

// A repository whose main branch holds the files, checked out on a work branch.
function repo(files, { overrides = {}, branch = 'feat/add-reports' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'standard-check-')));
  git(root, 'init', '-q', '-b', 'main');
  commit(root, 'chore: start the repository', { ...files, ...overrides });
  git(root, 'checkout', '-q', '-b', branch);
  return root;
}

function check(root, args = [], options = {}) {
  return spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8', env: ENV, ...options });
}

function checkJson(root, args = []) {
  const r = check(root, ['--json', ...args]);
  assert.ok(r.stdout, `no output: ${r.stderr}`);
  return { status: r.status, report: JSON.parse(r.stdout) };
}

const result = (report, id) => report.checks.find((c) => c.id === id);
const paths = (checkResult) => checkResult.violations.map((v) => v.path);
const messages = (checkResult) => checkResult.violations.map((v) => v.message);

test('a compliant TypeScript monorepo passes every check', () => {
  const root = repo(TYPESCRIPT);
  commit(root, 'feat(api): add pagination', { 'db/migrations/20250301090000_add_report_owner.sql': 'alter table reports add owner text;\n' });
  const { status, report } = checkJson(root, ['--base', 'main', '--mode', 'gate']);
  assert.equal(status, 0);
  assert.deepEqual(
    report.checks.map((c) => c.id),
    ['layout', 'profiles', 'file-names', 'import-rings', 'environment', 'branch', 'commits', 'generated', 'secrets', 'supply-chain', 'migrations-immutable', 'migrations-order', 'contracts-pin'],
  );
  for (const c of report.checks) {
    if (c.id === 'contracts-pin') assert.equal(c.status, 'SKIP', 'a monorepo has no contracts pin');
    else assert.equal(c.status, 'PASS', `${c.id}: ${JSON.stringify(c.violations)}`);
    assert.deepEqual(c.warnings, []);
  }
});

test('every violation carries check, path, message and a key built from them', () => {
  const root = repo(TYPESCRIPT, { overrides: { 'docs/components/acme-api.md': null } });
  const first = result(checkJson(root).report, 'layout').violations;
  assert.deepEqual(first, [
    { check: 'layout', path: 'docs/components/acme-api.md', message: 'component doc missing', key: 'layout:docs/components/acme-api.md:component doc missing' },
  ]);
  assert.deepEqual(result(checkJson(root).report, 'layout').violations, first, 'keys stay stable between runs');
});

test('a module without application/ports* fails layout', () => {
  const root = repo(TYPESCRIPT, {
    overrides: {
      'backend/src/modules/billing/application/charge-customer.ts': 'export const chargeCustomer = () => {};\n',
      'backend/src/modules/billing/infrastructure/stripe-gateway.ts': 'export class StripeGateway {}\n',
    },
  });
  const layout = result(checkJson(root, ['--checks', 'layout']).report, 'layout');
  assert.equal(layout.status, 'FAIL');
  assert.deepEqual(paths(layout), ['backend/src/modules/billing']);
  assert.match(messages(layout)[0], /application\/ports/);
});

test('a module without infrastructure/ or a deployable without its entrypoint folder fails layout', () => {
  const root = repo(TYPESCRIPT, {
    overrides: { 'backend/src/modules/billing/application/ports.ts': '', 'backend/src/entrypoints/acme-api/main.ts': null },
  });
  const layout = result(checkJson(root, ['--checks', 'layout']).report, 'layout');
  assert.deepEqual(paths(layout).sort(), ['backend/src/entrypoints/acme-api', 'backend/src/modules/billing']);
});

test('a missing profile doc fails profiles', () => {
  const root = repo(TYPESCRIPT, { overrides: { 'docs/conventions/typescript.md': null } });
  const profiles = result(checkJson(root, ['--checks', 'profiles']).report, 'profiles');
  assert.equal(profiles.status, 'FAIL');
  assert.deepEqual(paths(profiles), ['docs/conventions/typescript.md']);
});

test('a boundary linter config without boundaries fails profiles', () => {
  const root = repo(TYPESCRIPT, { overrides: { 'backend/eslint.config.mjs': 'export default [];\n' } });
  const profiles = result(checkJson(root, ['--checks', 'profiles']).report, 'profiles');
  assert.equal(profiles.status, 'FAIL');
  assert.deepEqual(paths(profiles), ['backend']);
  assert.match(messages(profiles)[0], /eslint\.config/);
});

test('a bad file name and a bad migration name fail file-names', () => {
  const root = repo(TYPESCRIPT, {
    overrides: {
      'backend/src/modules/reports/application/ListReports.ts': '',
      'db/migrations/2025_add_index.sql': '',
      'docs/Architecture.md': '',
      'docs/adr/first-decision.md': '',
    },
  });
  const names = result(checkJson(root, ['--checks', 'file-names']).report, 'file-names');
  assert.equal(names.status, 'FAIL');
  assert.deepEqual(paths(names).sort(), [
    'backend/src/modules/reports/application/ListReports.ts',
    'db/migrations/2025_add_index.sql',
    'docs/Architecture.md',
    'docs/adr/first-decision.md',
  ]);
});

test('file-names skips generated code, non-markdown docs and denylist.txt, and accepts components, .int and .test names', () => {
  const root = repo(TYPESCRIPT, {
    overrides: {
      'backend/src/generated/Bad_Name.ts': '',
      'backend/src/shared/ui/components/use-table.ts': '',
      'db/migrations/20250102000000_seed.up.sql': '',
      'docs/conventions/denylist.txt': 'Jane Example\n',
      'docs/images/System_Context.png': '',
    },
  });
  assert.equal(result(checkJson(root, ['--checks', 'file-names']).report, 'file-names').status, 'PASS');
});

test('an env read without the product prefix, and one missing from naming.md, fail environment', () => {
  const root = repo(TYPESCRIPT, {
    overrides: {
      'backend/src/shared/config/config.ts': [
        'export const config = {',
        '  db: process.env.DATABASE_URL,',
        "  key: process.env['ACME_SIGNING_KEY'],",
        '  otel: process.env.OTEL_SERVICE_NAME,',
        '};',
        '',
      ].join('\n'),
      'docs/conventions/naming.md': '`DATABASE_URL` `OTEL_SERVICE_NAME`\n',
    },
  });
  const environment = result(checkJson(root, ['--checks', 'environment']).report, 'environment');
  assert.equal(environment.status, 'FAIL');
  assert.deepEqual(
    environment.violations.map((v) => `${v.path} ${v.message}`).sort(),
    [
      'backend/src/shared/config/config.ts:2 DATABASE_URL does not start with ACME_ or OTEL_',
      'backend/src/shared/config/config.ts:3 ACME_SIGNING_KEY is not listed in docs/conventions/naming.md',
    ],
  );
});

test('environment reads Python config modules', () => {
  const root = repo(TYPESCRIPT, {
    overrides: { 'tools/settings.py': "import os\nA = os.environ['ACME_A']\nB = os.environ.get('ACME_B')\nC = os.getenv(\"HOME\")\n" },
  });
  const environment = result(checkJson(root, ['--checks', 'environment']).report, 'environment');
  assert.deepEqual(messages(environment).sort(), [
    'ACME_A is not listed in docs/conventions/naming.md',
    'ACME_B is not listed in docs/conventions/naming.md',
    'HOME does not start with ACME_ or OTEL_',
    'HOME is not listed in docs/conventions/naming.md',
  ]);
});

test('branch agent/KEY-1 passes through the exempt list and Feature/x fails', () => {
  const exempt = repo(TYPESCRIPT, { branch: 'agent/KEY-1' });
  assert.equal(result(checkJson(exempt, ['--checks', 'branch']).report, 'branch').status, 'PASS');

  const bad = repo(TYPESCRIPT, { branch: 'Feature/x' });
  const branch = result(checkJson(bad, ['--checks', 'branch']).report, 'branch');
  assert.equal(branch.status, 'FAIL');
  assert.deepEqual(paths(branch), ['Feature/x']);

  const nested = repo(TYPESCRIPT, { branch: 'dependabot/npm_and_yarn/lodash-4.17.21' });
  assert.equal(result(checkJson(nested, ['--checks', 'branch']).report, 'branch').status, 'PASS');
});

test('the default branch itself passes the branch check', () => {
  const onMain = repo(TYPESCRIPT);
  git(onMain, 'checkout', '-q', 'main');
  assert.equal(result(checkJson(onMain, ['--checks', 'branch']).report, 'branch').status, 'PASS', 'main without a settings file');

  const trunk = repo(TYPESCRIPT, { branch: 'trunk' });
  assert.equal(result(checkJson(trunk, ['--checks', 'branch']).report, 'branch').status, 'FAIL', 'trunk is not a default branch yet');
  mkdirSync(join(trunk, '.orca-sdlc'), { recursive: true });
  writeFileSync(join(trunk, '.orca-sdlc/standard.json'), JSON.stringify({ default_branch: 'trunk', standard: { mode: 'report' } }));
  assert.equal(result(checkJson(trunk, ['--checks', 'branch']).report, 'branch').status, 'PASS', 'trunk once config names it');
});

test('commit titles follow the commit rule', () => {
  const passing = ['feat(api): add pagination', 'test(red): reproduce the rounding bug', `fix: ${'b'.repeat(67)}`, 'refactor!: drop the v1 routes'];
  const failing = ['feat: GET /reports', `feat: ${'a'.repeat(67)}`, 'style: x', 'fix: done.', 'feat(API): add paging', 'chore:'];
  assert.equal(passing[2].length, 72);
  assert.equal(failing[1].length, 73);
  const root = repo(TYPESCRIPT);
  for (const title of [...passing, ...failing]) commit(root, title);
  const commits = result(checkJson(root, ['--checks', 'commits', '--base', 'main']).report, 'commits');
  assert.equal(commits.status, 'FAIL');
  const flagged = (title) => commits.violations.filter((v) => v.message.startsWith(`"${title}"`));
  for (const title of passing) assert.deepEqual(flagged(title), [], title);
  for (const title of failing) assert.ok(flagged(title).length, `not flagged: ${title}`);
  assert.match(flagged(failing[0])[0].message, /upper-case/);
  assert.match(flagged(failing[1])[0].message, /72 characters/);
  assert.match(flagged(failing[3])[0].message, /ends with "\."/);
});

test('commits, migrations-immutable and migrations-order skip without --base', () => {
  const report = checkJson(repo(TYPESCRIPT)).report;
  for (const id of ['commits', 'migrations-immutable', 'migrations-order']) {
    assert.equal(result(report, id).status, 'SKIP', id);
    assert.equal(result(report, id).reason, 'no --base');
  }
});

test('a modified or deleted merged migration fails migrations-immutable', () => {
  const root = repo(TYPESCRIPT, { overrides: { 'db/migrations/20250102000000_add_index.sql': 'create index a on reports (id);\n' } });
  commit(root, 'fix(db): change a merged migration', {
    'db/migrations/20250101120000_create_reports.sql': 'create table reports (id text primary key, owner text);\n',
    'db/migrations/20250102000000_add_index.sql': null,
  });
  const immutable = result(checkJson(root, ['--checks', 'migrations-immutable', '--base', 'main']).report, 'migrations-immutable');
  assert.equal(immutable.status, 'FAIL');
  assert.deepEqual(paths(immutable).sort(), ['db/migrations/20250101120000_create_reports.sql', 'db/migrations/20250102000000_add_index.sql']);
});

test('a new migration older than the newest at the base fails migrations-order', () => {
  const root = repo(TYPESCRIPT);
  commit(root, 'feat(db): add an old migration', { 'db/migrations/20240101000000_add_owner.sql': 'alter table reports add owner text;\n' });
  const order = result(checkJson(root, ['--checks', 'migrations-order', '--base', 'main']).report, 'migrations-order');
  assert.equal(order.status, 'FAIL');
  assert.deepEqual(paths(order), ['db/migrations/20240101000000_add_owner.sql']);
});

test('migrations merged into the base after the branch started count for order and not for immutability', () => {
  const root = repo(TYPESCRIPT);
  commit(root, 'feat(db): add owner', { 'db/migrations/20250301000000_add_owner.sql': 'alter table reports add owner text;\n' });
  git(root, 'checkout', '-q', 'main');
  commit(root, 'feat(db): add tags', { 'db/migrations/20250601000000_add_tags.sql': 'alter table reports add tags text;\n' });
  git(root, 'checkout', '-q', 'feat/add-reports');
  const { report } = checkJson(root, ['--checks', 'migrations-immutable,migrations-order', '--base', 'main']);
  assert.equal(result(report, 'migrations-immutable').status, 'PASS');
  assert.deepEqual(paths(result(report, 'migrations-order')), ['db/migrations/20250301000000_add_owner.sql']);
});

test('mode off exits 0 and prints "standard checks off"', () => {
  const root = repo(TYPESCRIPT, { overrides: { '.orca-sdlc/standard.json': { standard: standard({ mode: 'off' }) }, 'docs/conventions/typescript.md': null } });
  const r = check(root);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'mode: off\nstandard checks off\n');
  assert.equal(check(root, ['--mode', 'gate']).status, 1, '--mode overrides the config');
});

test('mode report exits 0 and lists the failures', () => {
  const root = repo(TYPESCRIPT, { overrides: { 'docs/conventions/typescript.md': null }, branch: 'Feature/x' });
  const r = check(root, ['--mode', 'report']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'mode: report');
  assert.match(r.stdout, /^- layout: PASS$/m);
  assert.match(r.stdout, /^- profiles: FAIL$/m);
  assert.match(r.stdout, /^ {2}- docs\/conventions\/typescript\.md: profile doc missing$/m);
  assert.match(r.stdout, /^- branch: FAIL$/m);
  assert.match(r.stdout, /^ {2}- Feature\/x: /m);
  assert.match(r.stdout, /^- commits: SKIP \(no --base\)$/m);
});

test('mode gate exits 1 on a new violation and 0 once --write-baseline recorded it', () => {
  const root = repo(TYPESCRIPT, { overrides: { '.orca-sdlc/standard.json': { standard: standard({ mode: 'gate' }) } } });
  assert.equal(check(root).status, 0);
  write(root, { 'backend/src/modules/billing/infrastructure/stripe-gateway.ts': '' });
  const failed = check(root);
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout.split('\n')[0], 'mode: gate');
  assert.match(failed.stdout, /gate failed/);

  const written = check(root, ['--write-baseline']);
  assert.equal(written.status, 0, written.stdout);
  const baseline = JSON.parse(readFileSync(join(root, '.orca-sdlc/standard-baseline.json'), 'utf8'));
  assert.deepEqual(baseline, ['layout:backend/src/modules/billing:has no application/ports* file']);

  const passed = check(root);
  assert.equal(passed.status, 0, passed.stdout);
  assert.match(passed.stdout, /^ {2}- backend\/src\/modules\/billing: has no application\/ports\* file \(baseline\)$/m);

  write(root, { 'docs/conventions/typescript.md': null });
  assert.equal(check(root).status, 1, 'a second violation is new');
});

test('--write-baseline keeps the keys of checks that did not run', () => {
  const root = repo(TYPESCRIPT, { overrides: { '.orca-sdlc/standard.json': { standard: standard({ mode: 'gate' }) }, 'docs/conventions/typescript.md': null }, branch: 'Feature/x' });
  check(root, ['--write-baseline']);
  check(root, ['--write-baseline', '--checks', 'branch']);
  const baseline = JSON.parse(readFileSync(join(root, '.orca-sdlc/standard-baseline.json'), 'utf8'));
  assert.equal(baseline.length, 2);
  assert.ok(baseline.some((key) => key.startsWith('profiles:')));
});

test('a secrets command whose tool is missing fails with "command not available"', () => {
  const root = repo(TYPESCRIPT, {
    overrides: { '.orca-sdlc/standard.json': { standard: standard({ mode: 'gate', commands: { ...PASSING_COMMANDS, secrets: 'no-such-secret-scanner --all' } }) } },
  });
  const r = checkJson(root, ['--checks', 'secrets']);
  assert.equal(r.status, 1);
  const secrets = result(r.report, 'secrets');
  assert.equal(secrets.status, 'FAIL');
  assert.deepEqual(messages(secrets), ['command not available']);
  assert.match(secrets.output, /no-such-secret-scanner/);
});

test('an empty or absent command skips its check as not configured, and a skip never fails the gate', () => {
  const root = repo(TYPESCRIPT, {
    overrides: { '.orca-sdlc/standard.json': { standard: standard({ mode: 'gate', commands: { boundaries: '', gen: '   ' } }) } },
  });
  const { status, report } = checkJson(root);
  assert.equal(status, 0);
  for (const id of ['import-rings', 'generated', 'secrets']) {
    assert.equal(result(report, id).status, 'SKIP', id);
    assert.equal(result(report, id).reason, 'not configured');
  }
  assert.equal(result(report, 'supply-chain').status, 'SKIP');
  assert.match(result(report, 'supply-chain').reason, /^not configured/);
});

test('a failing command fails its check and reports the last 20 lines of output', () => {
  const noisy = 'for i in $(seq 1 30); do echo "line $i"; done; exit 3';
  const root = repo(TYPESCRIPT, { overrides: { '.orca-sdlc/standard.json': { standard: standard({ commands: { ...PASSING_COMMANDS, boundaries: 'false', deps: noisy } }) } } });
  const { status, report } = checkJson(root, ['--checks', 'import-rings,supply-chain']);
  assert.equal(status, 0, 'report mode never fails');
  assert.equal(result(report, 'import-rings').status, 'FAIL');
  assert.deepEqual(messages(result(report, 'import-rings')), ['`false` exited with status 1']);
  const output = result(report, 'supply-chain').output.split('\n');
  assert.equal(output.length, 21, 'the command line and 20 output lines');
  assert.equal(output[1], 'line 11');
  assert.equal(output.at(-1), 'line 30');
});

test('generated fails when the gen command changes committed generated code', () => {
  const gen = "echo 'export type Paths = { reports: string };' > backend/src/generated/OpenApiTypes.ts";
  const root = repo(TYPESCRIPT, { overrides: { '.orca-sdlc/standard.json': { standard: standard({ commands: { ...PASSING_COMMANDS, gen } }) } } });
  const generated = result(checkJson(root, ['--checks', 'generated']).report, 'generated');
  assert.equal(generated.status, 'FAIL');
  assert.deepEqual(paths(generated), ['backend/src/generated/OpenApiTypes.ts']);
});

test('a package manifest without a committed lockfile fails supply-chain', () => {
  const root = repo(TYPESCRIPT, { overrides: { 'package-lock.json': null } });
  const supply = result(checkJson(root, ['--checks', 'supply-chain']).report, 'supply-chain');
  assert.equal(supply.status, 'FAIL');
  assert.deepEqual(paths(supply).sort(), ['backend/package.json', 'package.json']);
});

test('contracts-pin requires an exact version in a single-service repository', () => {
  const single = (version) =>
    repo({
      'services.json': services([{ ...TS_API, path: '.', package: 'api' }], { layout: 'single-service', contracts_version: version }),
      '.orca-sdlc/standard.json': { standard: standard() },
    });
  assert.equal(result(checkJson(single('1.4.2'), ['--checks', 'contracts-pin']).report, 'contracts-pin').status, 'PASS');
  const loose = result(checkJson(single('^1.4.2'), ['--checks', 'contracts-pin']).report, 'contracts-pin');
  assert.equal(loose.status, 'FAIL');
  assert.deepEqual(paths(loose), ['services.json']);
});

test('a java-only repository with violations prints warnings and does not fail the gate', () => {
  const root = repo({
    'services.json': services([{ name: 'acme-billing', language: 'java', package: 'billing', path: 'billing', kind: 'service', entrypoints: [] }]),
    '.orca-sdlc/standard.json': { standard: standard({ mode: 'gate' }) },
    'billing/src/modules/invoices/application/InvoiceService.java': 'class InvoiceService {}\n',
    'billing/src/modules/invoices/infrastructure/invoice_repo.java': 'class InvoiceRepo {}\n',
  });
  const { status, report } = checkJson(root);
  assert.equal(status, 0);
  assert.deepEqual(report.new, []);
  for (const id of ['layout', 'profiles', 'file-names']) assert.equal(result(report, id).status, 'WARN', id);
  const warned = (id) => result(report, id).warnings.map((w) => w.path);
  assert.ok(warned('layout').includes('billing/src/modules/invoices'));
  assert.ok(warned('layout').includes('docs/components/acme-billing.md'));
  assert.ok(warned('profiles').includes('docs/conventions/java.md'));
  assert.ok(warned('file-names').includes('billing/src/modules/invoices/infrastructure/invoice_repo.java'));
  const markdown = check(root).stdout;
  assert.match(markdown, /^- layout: WARN \(draft\)$/m);
  assert.match(markdown, /^ {2}- billing\/src\/modules\/invoices\/infrastructure\/invoice_repo\.java: file name does not match .* \(draft\)$/m);
  assert.match(markdown, /gate passed/);
});

test('a Java ports folder satisfies the ports rule', () => {
  const root = repo({
    'services.json': services([{ name: 'acme-billing', language: 'java', package: 'billing', path: 'billing', kind: 'service', entrypoints: [] }]),
    '.orca-sdlc/standard.json': { standard: standard() },
    'billing/src/modules/invoices/application/ports/InvoiceStore.java': 'interface InvoiceStore {}\n',
    'billing/src/modules/invoices/infrastructure/SqlInvoiceStore.java': 'class SqlInvoiceStore {}\n',
    'billing/src/modules/refunds/application/RefundPayment.java': 'class RefundPayment {}\n',
    'billing/src/modules/refunds/infrastructure/SqlRefundStore.java': 'class SqlRefundStore {}\n',
  });
  const layout = result(checkJson(root, ['--checks', 'layout']).report, 'layout');
  const modules = layout.warnings.filter((w) => w.message.includes('ports')).map((w) => w.path);
  assert.deepEqual(modules, ['billing/src/modules/refunds']);
});

test('a compliant Python package passes layout, profiles, file-names, environment and supply-chain', () => {
  const worker = { name: 'acme-worker', language: 'python', package: 'worker', path: 'worker', kind: 'service', entrypoints: ['worker/src/acme_worker/entrypoints/acme_worker/main.py'] };
  const pkg = 'worker/src/acme_worker';
  const files = {
    'services.json': services([worker]),
    '.orca-sdlc/standard.json': { standard: standard() },
    'worker/pyproject.toml': '[project]\nname = "worker"\n\n[tool.importlinter]\nroot_package = "acme_worker"\n',
    'worker/uv.lock': 'version = 1\n',
    [`${pkg}/__init__.py`]: '',
    [`${pkg}/modules/__init__.py`]: '',
    [`${pkg}/modules/billing/__init__.py`]: '',
    [`${pkg}/modules/billing/application/__init__.py`]: '',
    [`${pkg}/modules/billing/application/ports.py`]: 'class InvoiceStore: ...\n',
    [`${pkg}/modules/billing/infrastructure/__init__.py`]: '',
    [`${pkg}/modules/billing/infrastructure/sql_invoice_store.py`]: '',
    [`${pkg}/shared/__init__.py`]: '',
    [`${pkg}/shared/config/__init__.py`]: '',
    [`${pkg}/shared/config/settings.py`]: "import os\nQUEUE = os.environ.get('ACME_QUEUE_URL')\nOTEL = os.getenv(\"OTEL_EXPORTER_OTLP_ENDPOINT\")\n",
    [`${pkg}/entrypoints/__init__.py`]: '',
    [`${pkg}/entrypoints/acme_worker/__init__.py`]: '',
    [`${pkg}/entrypoints/acme_worker/main.py`]: '',
    'worker/tests/unit/test_billing.py': '',
    'docs/conventions/python.md': '# Python profile\n',
    'docs/conventions/naming.md': 'ACME_QUEUE_URL, OTEL_EXPORTER_OTLP_ENDPOINT\n',
    'docs/components/acme-worker.md': '# acme-worker\n',
  };
  const root = repo(files);
  const ids = 'layout,profiles,file-names,environment,supply-chain';
  for (const c of checkJson(root, ['--checks', ids]).report.checks) assert.equal(c.status, 'PASS', `${c.id}: ${JSON.stringify(c.violations)}`);

  write(root, { [`${pkg}/shared/__init__.py`]: null, 'worker/tests/unit/TestBilling.py': '' });
  const { report } = checkJson(root, ['--checks', ids]);
  assert.deepEqual(paths(result(report, 'layout')), [`${pkg}/shared`]);
  assert.deepEqual(paths(result(report, 'file-names')), ['worker/tests/unit/TestBilling.py']);
});

const JS_API = {
  name: 'acme-api',
  description: 'Public HTTP API',
  language: 'javascript',
  package: 'api',
  path: '.',
  kind: 'service',
  entrypoints: ['src/entrypoints/acme-api/main.js'],
};

const JAVASCRIPT = {
  'services.json': services([JS_API], { layout: 'single-service', contracts_version: '1.0.0' }),
  '.orca-sdlc/standard.json': { standard: standard() },
  'package.json': { name: 'acme-api', type: 'module' },
  'package-lock.json': { lockfileVersion: 3 },
  'eslint.config.js': "import boundaries from 'eslint-plugin-boundaries';\nexport default [{ plugins: { boundaries } }];\n",
  'src/modules/receipts/index.js': "export { recordReceipt } from './application/record-receipt.js';\n",
  'src/modules/receipts/application/ports.js': '/** @typedef {{ save(receipt: object): Promise<void> }} ReceiptStore */\nexport {};\n',
  'src/modules/receipts/application/record-receipt.js': 'export const recordReceipt = () => {};\n',
  'src/modules/receipts/application/record-receipt.test.js': '',
  'src/modules/receipts/infrastructure/sql-receipt-store.js': 'export class SqlReceiptStore {}\n',
  'src/modules/receipts/infrastructure/sql-receipt-store.int.test.js': '',
  'src/shared/config/config.js': 'export const config = { db: process.env.ACME_DB_PATH };\n',
  'src/shared/logging/legacy-logger.cjs': 'module.exports = {};\n',
  'src/entrypoints/acme-api/main.js': '',
  'src/entrypoints/acme-api/composition.mjs': '',
  'src/generated/OpenApiTypes.js': '',
  'docs/conventions/javascript.md': '# JavaScript profile\n',
  'docs/conventions/naming.md': '`ACME_DB_PATH` `OTEL_SERVICE_NAME`\n',
  'docs/components/acme-api.md': '# acme-api\n',
};
const JS_CHECKS = 'layout,profiles,file-names,environment,supply-chain,contracts-pin';

test('a compliant JavaScript single-service repository passes the file checks and the gate', () => {
  const root = repo(JAVASCRIPT, { overrides: { '.orca-sdlc/standard.json': { standard: standard({ mode: 'gate' }) } } });
  const { status, report } = checkJson(root, ['--checks', JS_CHECKS]);
  assert.equal(status, 0);
  for (const c of report.checks) {
    assert.equal(c.status, 'PASS', `${c.id}: ${JSON.stringify(c.violations)}`);
    assert.deepEqual(c.warnings, [], `${c.id}: javascript is a full profile, not a draft`);
  }
});

test('services.json accepts javascript and still rejects an unknown language', () => {
  const root = repo(JAVASCRIPT, { overrides: { 'services.json': services([{ ...JS_API, language: 'ruby' }], { layout: 'single-service', contracts_version: '1.0.0' }) } });
  const layout = result(checkJson(root, ['--checks', 'layout']).report, 'layout');
  assert.equal(layout.status, 'FAIL');
  assert.deepEqual(paths(layout), ['services.json']);
  assert.match(messages(layout)[0], /"ruby", expected one of typescript, javascript, python, java, go/);
});

test('a JavaScript package needs its profile doc and an eslint.config.{js,mjs,cjs} that uses boundaries', () => {
  const root = repo(JAVASCRIPT, { overrides: { 'docs/conventions/javascript.md': null, 'eslint.config.js': 'export default [];\n' } });
  const profiles = () => result(checkJson(root, ['--checks', 'profiles']).report, 'profiles');
  const failed = profiles();
  assert.equal(failed.status, 'FAIL');
  assert.deepEqual(paths(failed), ['docs/conventions/javascript.md', '.']);
  assert.match(messages(failed)[1], /eslint\.config\.\{js,mjs,cjs\} that uses boundaries/);

  write(root, { 'docs/conventions/javascript.md': '# JavaScript profile\n', 'eslint.config.js': null, 'eslint.config.cjs': "module.exports = [{ plugins: { boundaries: require('eslint-plugin-boundaries') } }];\n" });
  assert.equal(profiles().status, 'PASS', 'eslint.config.cjs counts');

  write(root, { 'eslint.config.cjs': null, 'eslint.config.ts': "import boundaries from 'eslint-plugin-boundaries';\n" });
  assert.deepEqual(paths(profiles()), ['.'], 'eslint.config.ts is a TypeScript config, not a JavaScript one');
});

test('file-names checks .js, .mjs and .cjs under src/ and skips generated/, node_modules/ and files outside src/', () => {
  const root = repo(JAVASCRIPT, {
    overrides: {
      'src/modules/receipts/application/RecordReceipt.js': '',
      'src/shared/config/load_config.mjs': '',
      'src/entrypoints/acme-api/Main.cjs': '',
      'src/generated/Bad_Name.js': '',
      'src/node_modules/left-pad/LeftPad.js': '',
      'test/ApiTest.js': '',
      'scripts/Seed_Data.mjs': '',
    },
  });
  const names = result(checkJson(root, ['--checks', 'file-names']).report, 'file-names');
  assert.equal(names.status, 'FAIL');
  assert.deepEqual(paths(names).sort(), [
    'src/entrypoints/acme-api/Main.cjs',
    'src/modules/receipts/application/RecordReceipt.js',
    'src/shared/config/load_config.mjs',
  ]);
  assert.match(messages(names)[0], /\(js\|mjs\|cjs\)/);
});

test('environment reads config.js, config.mjs and config.cjs, and files under shared/config', () => {
  const root = repo(JAVASCRIPT, {
    overrides: {
      'src/shared/config/config.js': 'export const config = { db: process.env.ACME_DB_PATH, port: process.env.PORT };\n',
      'tools/config.mjs': "export const key = process.env['ACME_SIGNING_KEY'];\n",
      'scripts/config.cjs': 'module.exports = { otel: process.env.OTEL_SERVICE_NAME };\n',
      'src/server.js': 'const port = process.env.PORT;\n',
    },
  });
  const environment = result(checkJson(root, ['--checks', 'environment']).report, 'environment');
  assert.equal(environment.status, 'FAIL');
  assert.deepEqual(environment.violations.map((v) => `${v.path} ${v.message}`).sort(), [
    'src/shared/config/config.js:1 PORT does not start with ACME_ or OTEL_',
    'src/shared/config/config.js:1 PORT is not listed in docs/conventions/naming.md',
    'tools/config.mjs:1 ACME_SIGNING_KEY is not listed in docs/conventions/naming.md',
  ]);
});

test('.orca-sdlc/standard.json may hold the settings block bare, without a "standard" key', () => {
  const root = repo(TYPESCRIPT, {
    overrides: { '.orca-sdlc/standard.json': { mode: 'gate', commands: PASSING_COMMANDS }, 'docs/conventions/typescript.md': null },
  });
  const r = check(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /^mode: gate$/m);
});

test('--out writes the markdown report and --json prints JSON', () => {
  const root = repo(TYPESCRIPT);
  const out = join(root, 'reports/standard.md');
  const r = check(root, ['--json', '--out', out]);
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).mode, 'report');
  assert.ok(existsSync(out));
  assert.match(readFileSync(out, 'utf8'), /^- file-names: PASS$/m);
});

test('an unknown check id or flag is a usage error', () => {
  const root = repo(TYPESCRIPT);
  assert.equal(check(root, ['--checks', 'layout,nope']).status, 2);
  assert.equal(check(root, ['--fast']).status, 2);
});
