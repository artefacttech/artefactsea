import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const plugin = join(import.meta.dirname, '..');
const render = join(plugin, 'templates', 'init', 'render.mjs');
const version = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const template = (rel) => readFileSync(join(plugin, rel), 'utf8');
const templateJson = (rel) => JSON.parse(template(rel));

const FACTS = {
  project_name: 'pilot',
  git_host: 'github',
  default_branch: 'main',
  commands: { install: 'npm ci', test: 'npx vitest run', lint: 'npm run lint', build: '' },
  stack: 'TypeScript, Node 22',
  package_manager: 'npm 10',
  folder_layout: '- `src/`: the app\n- `tests/`: the tests',
  naming_rules: '- Files: kebab-case',
  test_duration: 'about 2 seconds',
  commit_format: 'Conventional Commits: type(scope): subject',
  hot_files: '- `package-lock.json`\n- `db/migrations/`',
  web_ui: false,
  test_database: 'no database',
  test_ports: 'no ports',
  test_caches_and_files: 'none',
  test_isolation: 'unit tests on fakes',
  source_files: 42,
  assumptions: ['No CI file: the commands come from package.json.'],
};

// The B2.2 tree, without vendor/ and .mcp.json, plus the code standard copies of A4.10.
const TREE = [
  '.claude/settings.json',
  '.claude/skills/repo-conventions/SKILL.md',
  '.claude/rules/code-standard.md',
  'docs/adr/README.md',
  'docs/conventions/code-standard.md',
  'CONTEXT.md',
  'CLAUDE.md',
  '.gitignore',
  'factory/README.md',
  'factory/VERSION',
  'factory/run.sh',
  'factory/config.json',
  'factory/prices.json',
  'factory/session-settings.json',
  'factory/standard-check.mjs',
  'factory/monitor.mjs',
  'factory/launchd/factory-watch.plist',
  'factory/usage.csv',
  'factory/BOARD.md',
  'factory/memory/INDEX.md',
  'factory/integrations/board_sync.sh',
  'factory/integrations/jira.md',
  'factory/tickets/_TEMPLATE.md',
  'factory/archive/.gitkeep',
  'factory/seeds/.gitkeep',
];
const IGNORED = ['factory/tickets/T-*.md', 'factory/logs/', 'factory/.obsidian/', 'factory/.usage.lock/', 'factory/.retro.lock', 'factory/.watch.lock', 'factory/.sessions/', '.env'];
// Copies that keep run-time placeholders: run.sh fills them per ticket session, and per print of the launchd agent.
const RUNTIME_PLACEHOLDERS = new Set(['factory/run.sh', 'factory/session-settings.json', 'factory/launchd/factory-watch.plist']);

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function repo(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'factory-init-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'factory@example.com');
  git(root, 'config', 'user.name', 'factory test');
  for (const [rel, content] of Object.entries({ 'README.md': '# Pilot\n', '.gitignore': 'node_modules/\n', ...files })) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'baseline');
  return root;
}

// Runs render.mjs. The facts file lives outside the repository, so snapshots see only what render wrote.
function run(root, { facts = FACTS, args = [] } = {}) {
  const cli = ['--root', root, ...args];
  if (facts) {
    const file = join(mkdtempSync(join(tmpdir(), 'factory-facts-')), 'init-facts.json');
    writeFileSync(file, JSON.stringify(facts));
    cli.push('--facts', file);
  }
  const r = spawnSync(process.execPath, [render, ...cli], { encoding: 'utf8' });
  const lines = r.stdout.trim().split('\n');
  const verbs = Object.fromEntries(
    lines.filter((l) => !l.startsWith('render:')).map((l) => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))]),
  );
  return { ...r, lines, verbs };
}

function init(root, options) {
  const r = run(root, options);
  assert.equal(r.status, 0, r.stderr);
  return r;
}

function walk(dir, root = dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === '.git') return [];
    return statSync(path).isDirectory() ? walk(path, root) : [relative(root, path).split('\\').join('/')];
  });
}

function snapshot(root) {
  return Object.fromEntries(walk(root).sort().map((rel) => [rel, readFileSync(join(root, rel), 'utf8')]));
}

const read = (root, rel) => readFileSync(join(root, rel), 'utf8');
const readJson = (root, rel) => JSON.parse(read(root, rel));
const executable = (root, rel) => (statSync(join(root, rel)).mode & 0o111) !== 0;

test('init writes the B2.2 tree with the plugin version, the ignore lines and the CLAUDE.md pointer', () => {
  const root = repo({ 'AGENTS.md': '# Agents\n' });
  const r = init(root);
  for (const rel of TREE) assert.ok(existsSync(join(root, rel)), `missing ${rel}`);
  assert.equal(r.verbs['.gitignore'], 'updated');
  for (const rel of TREE.filter((p) => p !== '.gitignore')) assert.equal(r.verbs[rel], 'created', rel);
  assert.ok(!existsSync(join(root, '.mcp.json')), 'no CodeGraph server under 300 source files');
  assert.equal(read(root, 'factory/VERSION'), `${version}\n`);
  assert.ok(executable(root, 'factory/run.sh'));
  assert.ok(executable(root, 'factory/integrations/board_sync.sh'));
  assert.match(read(root, 'factory/run.sh').split('\n')[1], new RegExp(`plugin ${version.replaceAll('.', '\\.')}\\.`));
  assert.equal(read(root, 'factory/usage.csv').split('\n')[0].split(',')[0], 'ticket_id');
  assert.equal(read(root, 'factory/memory/INDEX.md'), '');
  assert.equal(read(root, 'factory/standard-check.mjs'), template('templates/standard-check.mjs'));
  assert.equal(read(root, 'factory/monitor.mjs'), template('templates/monitor.mjs'));
  assert.equal(read(root, 'docs/conventions/code-standard.md'), template('standards/code-standard.md'));
  const ignore = read(root, '.gitignore').split('\n');
  assert.equal(ignore[0], 'node_modules/', 'the project line stays first');
  for (const line of IGNORED) assert.ok(ignore.includes(line), line);
  assert.deepEqual(read(root, 'CLAUDE.md').trim().split('\n'), [
    '## Factory',
    'This project uses the factory plugin. Read factory/README.md before any factory work.',
    '@AGENTS.md',
  ]);
  const config = readJson(root, 'factory/config.json');
  assert.equal(config.default_branch, 'main');
  assert.equal(config.git_host, 'github');
  assert.equal(config.git_host_url, '', 'github.com needs no base URL');
  assert.deepEqual(config.commands, FACTS.commands);
  assert.equal(config.standard.mode, 'report');
  assert.equal(config.codegraph, false);
  assert.deepEqual(
    { watch_interval_seconds: config.watch_interval_seconds, auto_retro: config.auto_retro, retro_budget_usd: config.retro_budget_usd, notify_command: config.notify_command },
    { watch_interval_seconds: 300, auto_retro: true, retro_budget_usd: 1, notify_command: '' },
    'the unattended mode keys with their defaults',
  );
  const settings = readJson(root, '.claude/settings.json');
  assert.ok(settings.permissions.allow.includes('Bash(factory/run.sh watch *)'), 'the person may start the watcher from claude');
  assert.match(read(root, 'factory/BOARD.md'), /^# Factory board/);
  const readme = read(root, 'factory/README.md');
  assert.match(readme, /\| Test command \| `npx vitest run` \|/);
  assert.match(readme, /- No CI file: the commands come from package\.json\./);
  assert.match(readme, /First check at install, `node factory\/standard-check\.mjs`:\n\n- layout: /);
  assert.match(readme, /CodeGraph skipped: 42 source files, under 300\./);
});

test('no "{{" is left in a rendered file', () => {
  const root = repo();
  init(root);
  for (const rel of walk(root)) {
    const text = read(root, rel);
    if (RUNTIME_PLACEHOLDERS.has(rel)) assert.ok(!text.includes('{{VERSION}}'), rel);
    else assert.ok(!text.includes('{{'), `"{{" left in ${rel}`);
  }
  assert.equal(read(root, 'factory/session-settings.json'), template('templates/session-settings.json'));
  const conventions = read(root, '.claude/skills/repo-conventions/SKILL.md');
  assert.ok(!conventions.includes('<!--'), 'the placeholder comment is gone');
  assert.match(conventions, /\| Build \| none \|/);
});

test('the settings merge keeps the project rules and keys and adds the factory rules and keys', () => {
  const root = repo({
    '.claude/settings.json': {
      permissions: { allow: ['Bash(make deploy-preview)'], deny: ['Bash(rm -rf *)'], defaultMode: 'acceptEdits' },
      env: { FOO: '1' },
      enabledPlugins: { 'other@market': true },
    },
  });
  const r = init(root);
  assert.equal(r.verbs['.claude/settings.json'], 'merged');
  const settings = readJson(root, '.claude/settings.json');
  assert.equal(settings.permissions.allow[0], 'Bash(make deploy-preview)');
  assert.ok(settings.permissions.allow.includes('Bash(npx vitest run)'));
  assert.ok(settings.permissions.allow.includes('Bash(git commit *)'));
  assert.ok(settings.permissions.deny.includes('Bash(rm -rf *)'));
  assert.ok(settings.permissions.deny.includes('Bash(gh pr merge *)'));
  assert.ok(settings.permissions.deny.includes('Bash(git push * main)'));
  assert.equal(settings.permissions.defaultMode, 'acceptEdits');
  assert.deepEqual(settings.env, { FOO: '1' });
  assert.deepEqual(settings.enabledPlugins, { 'other@market': true, 'factory@artefactsea': true });
  assert.deepEqual(settings.extraKnownMarketplaces, templateJson('templates/settings.json').extraKnownMarketplaces);
  assert.deepEqual(settings.attribution, { commit: '', pr: '' });
  const rules = [...settings.permissions.allow, ...settings.permissions.deny];
  assert.equal(new Set(rules).size, rules.length, 'no duplicate rule');
  assert.ok(!rules.some((rule) => rule === 'Bash()' || rule.startsWith('Bash( ')), 'the empty build command has no rule');
  assert.ok(!settings.permissions.deny.includes('Bash(npx *)'), 'the test command runs through npx');
  assert.match(read(root, 'factory/README.md'), /Dropped the deny rule `Bash\(npx \*\)`/);
});

test('a second run keeps every file', () => {
  const root = repo({ 'AGENTS.md': '# Agents\n' });
  init(root);
  const before = snapshot(root);
  const r = init(root);
  assert.deepEqual(new Set(Object.values(r.verbs)), new Set(['kept']));
  assert.deepEqual(snapshot(root), before);
});

test('--dry-run writes nothing', () => {
  const root = repo({ '.factory-standard.json': template('templates/scaffold/common/.factory-standard.json') });
  const before = snapshot(root);
  const r = init(root, { args: ['--dry-run'] });
  assert.deepEqual(snapshot(root), before);
  assert.equal(r.verbs['factory/config.json'], 'created');
  assert.equal(r.verbs['.factory-standard.json'], 'deleted');
  assert.match(r.lines.at(-1), /dry run: nothing written/);
});

test('a scaffolded repository hands .factory-standard.json over to the config in gate mode', () => {
  const scaffolded = template('templates/scaffold/common/.factory-standard.json');
  const root = repo({ '.factory-standard.json': scaffolded, 'docs/glossary.md': '# Glossary\n' });
  const r = init(root, {
    facts: { ...FACTS, context_path: 'docs/glossary.md', standard_commands: { boundaries: 'ignored' } },
  });
  assert.equal(r.verbs['.factory-standard.json'], 'deleted');
  assert.ok(!existsSync(join(root, '.factory-standard.json')));
  assert.deepEqual(readJson(root, 'factory/config.json').standard, { ...JSON.parse(scaffolded).standard, mode: 'gate' });
  assert.equal(r.verbs['docs/glossary.md'], 'kept');
  assert.equal(read(root, 'docs/glossary.md'), '# Glossary\n');
  assert.ok(!existsSync(join(root, 'CONTEXT.md')), 'context_path names the domain language file');
  const readme = read(root, 'factory/README.md');
  assert.match(readme, /Mode: gate\. The `standard` block came from `\.factory-standard\.json`/);
  assert.match(readme, /\| Code standard \| mode gate, from `\.factory-standard\.json`/);
});

test('CodeGraph on adds its server, the ignore line and the conventions section', () => {
  const root = repo({ '.mcp.json': { mcpServers: { other: { command: 'other-server' } } } });
  const r = init(root, { facts: { ...FACTS, source_files: 450 } });
  assert.equal(r.verbs['.mcp.json'], 'merged');
  const servers = readJson(root, '.mcp.json').mcpServers;
  assert.deepEqual(servers.other, { command: 'other-server' });
  assert.deepEqual(servers.codegraph, templateJson('templates/mcp.json').mcpServers.codegraph);
  assert.equal(readJson(root, 'factory/config.json').codegraph, true);
  assert.ok(read(root, '.gitignore').split('\n').includes('.codegraph/'));
  assert.match(read(root, '.claude/skills/repo-conventions/SKILL.md'), /<!-- codegraph:start -->\n## CodeGraph\n/);
  assert.match(read(root, 'factory/README.md'), /CodeGraph installed: 450 source files\./);
});

test('CodeGraph off writes no server, no ignore line and no conventions section', () => {
  const root = repo();
  const r = init(root, { facts: { ...FACTS, source_files: 450, codegraph: false } });
  assert.equal(r.verbs['.mcp.json'], undefined);
  assert.ok(!existsSync(join(root, '.mcp.json')));
  assert.equal(readJson(root, 'factory/config.json').codegraph, false);
  assert.ok(!read(root, '.gitignore').includes('.codegraph/'));
  const conventions = read(root, '.claude/skills/repo-conventions/SKILL.md');
  assert.ok(!/codegraph/i.test(conventions), 'neither the section nor its markers');
  assert.ok(conventions.endsWith('section.\n'), 'the file ends on the Knowledge section');
  assert.match(read(root, 'factory/README.md'), /CodeGraph skipped by choice: 450 source files\./);
});

test('vendor mode points the marketplace at vendor/ and records the source commit', () => {
  const root = repo();
  init(root, { facts: { ...FACTS, vendor: true } });
  const settings = readJson(root, '.claude/settings.json');
  assert.deepEqual(settings.extraKnownMarketplaces.artefactsea.source, { source: 'directory', path: './vendor/claude-plugins' });
  assert.match(read(root, 'factory/VERSION'), new RegExp(`^${version.replaceAll('.', '\\.')} vendored from (\\w+)\\n$`));
});

test('--mode upgrade refreshes run.sh and the plugin copies and leaves memory, tickets and usage untouched', () => {
  const root = repo();
  init(root);
  // An older project: an old run.sh, no standard-check.mjs, a team rule, a removed template rule,
  // no standard block, a changed budget, a custom board_sync.sh, and runtime state.
  writeFileSync(join(root, 'factory/run.sh'), '#!/bin/sh\n# factory/run.sh from the factory plugin 1.0.0.\n');
  rmSync(join(root, 'factory/standard-check.mjs'));
  rmSync(join(root, 'factory/monitor.mjs'));
  rmSync(join(root, 'factory/launchd'), { recursive: true });
  const settings = readJson(root, '.claude/settings.json');
  settings.permissions.allow.push('Bash(make deploy-preview)');
  settings.permissions.deny = settings.permissions.deny.filter((rule) => rule !== 'Bash(gh api *)');
  writeFileSync(join(root, '.claude/settings.json'), JSON.stringify(settings, null, 2));
  const config = readJson(root, 'factory/config.json');
  delete config.standard;
  delete config.codegraph_update_command;
  delete config.git_host_url;
  for (const key of ['watch_interval_seconds', 'auto_retro', 'retro_budget_usd', 'notify_command']) delete config[key];
  config.budgets_usd.small = 9;
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(root, 'factory/integrations/board_sync.sh'), '#!/bin/sh\ncurl https://jira.example.com\n');
  writeFileSync(join(root, 'factory/memory/money.md'), '# Money\n\n- Store cents. Learned in [[T-001]].\n');
  writeFileSync(join(root, 'factory/memory/INDEX.md'), '- [[money]]: amounts\n');
  writeFileSync(join(root, 'factory/memory.md'), '# Memory\n\n- An old lesson.\n');
  writeFileSync(join(root, 'factory/tickets/T-001.md'), '---\nid: T-001\nstatus: merged\n---\n');
  writeFileSync(join(root, 'factory/archive/T-000.md'), '---\nid: T-000\nstatus: done\n---\n');
  writeFileSync(join(root, 'factory/usage.csv'), `${read(root, 'factory/usage.csv')}T-001,s1,coder,opus,1,2,3,4,a,b,c,0,0.25\n`);
  writeFileSync(join(root, 'factory/README.md'), `${read(root, 'factory/README.md')}\nA team note.\n`);
  const untouched = Object.fromEntries(
    Object.entries(snapshot(root)).filter(([rel]) =>
      /^factory\/(memory\/|memory\.md|tickets\/T-|archive\/|usage\.csv|BOARD\.md|README\.md|VERSION|integrations\/)|^\.claude\/skills\/|^CLAUDE\.md|^\.gitignore/.test(rel),
    ),
  );

  const r = run(root, { facts: null, args: ['--mode', 'upgrade'] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.verbs['factory/run.sh'], 'updated');
  assert.equal(read(root, 'factory/run.sh'), template('templates/run.sh').replace('{{VERSION}}', version));
  assert.ok(executable(root, 'factory/run.sh'));
  assert.equal(r.verbs['factory/standard-check.mjs'], 'created');
  assert.equal(r.verbs['factory/tickets/_TEMPLATE.md'], 'kept');
  assert.equal(r.verbs['factory/integrations/board_sync.sh'], 'kept', 'a connected board_sync.sh is no placeholder');
  assert.equal(r.verbs['.claude/settings.json'], 'merged');
  const merged = readJson(root, '.claude/settings.json');
  assert.ok(merged.permissions.allow.includes('Bash(make deploy-preview)'), 'the team rule stays');
  assert.ok(merged.permissions.deny.includes('Bash(gh api *)'), 'the template rule comes back');
  assert.ok(!merged.permissions.deny.includes('Bash(npx *)'), 'the test command still runs through npx');
  assert.equal(r.verbs['factory/config.json'], 'merged');
  const upgraded = readJson(root, 'factory/config.json');
  assert.deepEqual(upgraded.standard, templateJson('templates/config.json').standard);
  assert.equal(upgraded.codegraph_update_command, templateJson('templates/config.json').codegraph_update_command);
  assert.equal(upgraded.budgets_usd.small, 9, 'an existing value stays');
  assert.equal(upgraded.git_host_url, '', 'a 1.1 project gets the git_host_url key');
  assert.equal(upgraded.git_host, 'github', 'and keeps its git_host');
  assert.deepEqual(
    [upgraded.watch_interval_seconds, upgraded.auto_retro, upgraded.retro_budget_usd, upgraded.notify_command],
    [300, true, 1, ''],
    'a 1.2 project gets the unattended mode keys with their defaults',
  );
  assert.equal(r.verbs['factory/launchd/factory-watch.plist'], 'created', 'and the launchd template');
  assert.equal(r.verbs['factory/monitor.mjs'], 'created', 'a 1.3 project gets the monitor');
  assert.match(r.stdout, /factory\/memory\.md exists: split it into topic notes/);
  for (const [rel, content] of Object.entries(untouched)) assert.equal(read(root, rel), content, `${rel} changed`);

  const again = run(root, { facts: null, args: ['--mode', 'upgrade'] });
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(new Set(Object.values(again.verbs)), new Set(['kept']));
});

test('--mode upgrade appends the runtime lines an older .gitignore lacks and adds the 1.3 config keys', () => {
  const root = repo();
  init(root);
  const config = readJson(root, 'factory/config.json');
  delete config.daily_budget_usd;
  delete config.telemetry;
  config.notify_command = 'printf kept';
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify(config, null, 2));
  // A 1.2 project: no watch lock, no session records. factory/logs/ is ignored, so the event log needs no own line.
  const old = 'node_modules/\n# factory\nfactory/tickets/T-*.md\nfactory/logs/\nfactory/.retro.lock\n';
  writeFileSync(join(root, '.gitignore'), old);
  const r = run(root, { facts: null, args: ['--mode', 'upgrade'] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.verbs['.gitignore'], 'updated');
  assert.equal(read(root, '.gitignore'), `${old}\nfactory/.watch.lock\nfactory/.sessions/\n`);
  const upgraded = readJson(root, 'factory/config.json');
  assert.equal(upgraded.daily_budget_usd, 25);
  assert.deepEqual(upgraded.telemetry, templateJson('templates/config.json').telemetry);
  assert.equal(upgraded.telemetry.enabled, false, 'telemetry stays off until a person turns it on');
  assert.equal(upgraded.notify_command, 'printf kept', 'an existing value stays');
  assert.equal(run(root, { facts: null, args: ['--mode', 'upgrade'] }).verbs['.gitignore'], 'kept', 'a second upgrade appends nothing');

  // Without factory/logs/ in .gitignore, the event log gets its own line.
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  run(root, { facts: null, args: ['--mode', 'upgrade'] });
  assert.equal(read(root, '.gitignore'), 'node_modules/\n\n# factory\nfactory/.retro.lock\nfactory/.watch.lock\nfactory/.sessions/\nfactory/logs/events.jsonl\n');
});

test('init records a self-hosted git host and its base URL', () => {
  const root = repo();
  init(root, { facts: { ...FACTS, git_host: 'gitlab', git_host_url: 'https://gitlab.example.com' } });
  const config = readJson(root, 'factory/config.json');
  assert.equal(config.git_host, 'gitlab');
  assert.equal(config.git_host_url, 'https://gitlab.example.com');
  assert.match(read(root, 'factory/README.md'), /\| Git host \| GitLab, with `glab`, at https:\/\/gitlab\.example\.com \|/);
  const settings = readJson(root, '.claude/settings.json');
  for (const rule of ['Bash(glab mr merge *)', 'Bash(az repos pr update *)', 'Bash(tea pr *)', 'Bash(gh pr merge *)']) assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.ok(settings.permissions.allow.includes('Bash(factory/run.sh pr *)'));
  assert.ok(!settings.permissions.allow.includes('Bash(gh pr create *)'), 'PRs open through run.sh pr');
});

test('bad facts stop with exit 2 and a line per problem, before any write', () => {
  const root = repo();
  const before = snapshot(root);
  const { stack, ...rest } = FACTS;
  const r = run(root, { facts: { ...rest, git_host: 'sourcehut', git_host_url: 'gitlab.example.com', readme: {} } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /facts: unknown key "readme"/);
  assert.match(r.stderr, /facts: "git_host" must be one of "github", "gitlab", "bitbucket", "azure", "gitea"/);
  assert.match(r.stderr, /facts: "git_host_url" must be an http or https URL, or ""/);
  assert.match(r.stderr, /facts: "stack" is missing/);
  assert.deepEqual(snapshot(root), before);
  assert.equal(run(root, { facts: null }).status, 2, 'init needs --facts');
});
