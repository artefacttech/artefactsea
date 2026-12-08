#!/usr/bin/env node
// Writes the factory's files into a project for /factory:init. Node 18 or later, no packages.
//
//   node render.mjs --root <repo> --facts <facts.json> [--mode init] [--dry-run]
//   node render.mjs --root <repo> --mode upgrade [--dry-run]
//
// init (section A steps 4 to 6 of skills/init/SKILL.md) writes the B2.2 tree from the confirmed facts:
//   .claude/settings.json, the repo-conventions skill, factory/ (config, run.sh, copies, README, VERSION,
//   empty state), docs/adr/ and CONTEXT.md when missing, .gitignore lines, the code standard copies,
//   .mcp.json when CodeGraph is on, and the CLAUDE.md pointer. A scaffolded repository's
//   .factory-standard.json becomes the `standard` block of factory/config.json (mode gate) and is deleted.
//   It then runs factory/standard-check.mjs once for factory/README.md, and factory/run.sh board.
// upgrade (section C steps 5 to 8) refreshes the plugin-owned files, merges new permission rules into
//   .claude/settings.json, adds missing keys to factory/config.json and appends the runtime lines .gitignore
//   lacks. It reads the commands and the default branch from factory/config.json and takes no facts.
//   It touches nothing else.
//
// It never branches, commits, pushes, runs the test command, runs the CodeGraph indexer or opens a PR.
// It never overwrites a file the project has: it merges JSON, appends missing lines, or keeps the file.
// The plugin version comes from ../../.claude-plugin/plugin.json, relative to this file.
//
// Output: one line per file, then a summary line.
//   created <path>   the file did not exist
//   updated <path>   lines appended to a project file, or a plugin-owned file refreshed by upgrade
//   merged <path>    keys or rules added to a JSON file the project has
//   kept <path>      the file stays as it was
//   deleted <path>   only .factory-standard.json, after its hand-over
// Exit: 0 done; 1 a step failed; 2 a usage or facts error, before any write.
//
// The facts file (init only). An unknown key is an error. Optional keys show their default.
// {
//   "project_name": "pilot",                       repository name
//   "git_host": "github",                          github, gitlab, bitbucket, azure or gitea
//   "git_host_url": "",                            optional; base URL of a self-hosted or enterprise host,
//                                                  for example https://gitlab.example.com
//   "default_branch": "main",
//   "commands": {                                  "" when the project has none; test is required
//     "install": "npm ci", "test": "npm test", "lint": "npm run lint", "build": ""
//   },
//   "stack": "TypeScript, Express 5, Node 22",
//   "package_manager": "npm 10",
//   "folder_layout": "- `src/`: the app\n- `tests/`: the tests",   markdown list lines
//   "naming_rules": "- Files: kebab-case",                          markdown list lines
//   "test_duration": "about 2 minutes",            measured time of one full test run
//   "commit_format": "Conventional Commits: type(scope): subject",
//   "hot_files": "- `package-lock.json`",          markdown list lines
//   "web_ui": false,
//   "test_database": "no database",
//   "test_ports": "no ports",
//   "test_caches_and_files": "none",
//   "test_isolation": "each slot gets its own port and SQLite file",   the "Tests:" line of factory/README.md
//   "source_files": 120,                           source file count from git ls-files
//   "adr_path": "docs/adr/",                       optional; its README.md is written when the folder is missing
//   "context_path": "CONTEXT.md",                  optional; written when missing
//   "existing_knowledge": "none",                  optional
//   "seed_documents": "none",                      optional
//   "codegraph": false,                            optional, default: source_files over 300
//   "vendor": false,                               optional; true in --vendor mode
//   "budgets_usd": { "feature": 5, "small": 2, "bug": 2.5 },        optional, template defaults
//   "slots": { "count": 3, "base_port": 3101 },                     optional, template defaults
//   "env_file": ".env",                            optional, template default
//   "slot_env": ["PORT={port}"],                   optional, template default; [] when the app reads none
//   "slot_setup_command": "",                      optional
//   "slot_teardown_command": "",                   optional
//   "standard_commands": { "boundaries": "make lint", "gen": "", "secrets": "", "deps": "" },
//                                                  optional, all ""; ignored when .factory-standard.json exists
//   "assumptions": ["The lint command also formats."]               optional, lines for factory/README.md
// }

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE =
  'usage: node render.mjs --root <repo> --facts <facts.json> [--mode init] [--dry-run]\n' +
  '       node render.mjs --root <repo> --mode upgrade [--dry-run]';

const MARKETPLACE = 'artefactsea';
const VENDOR_SOURCE = { source: 'directory', path: './vendor/claude-plugins' };
const CODEGRAPH_OVER = 300;
const COMMANDS = ['install', 'test', 'lint', 'build'];
const STANDARD_COMMANDS = ['boundaries', 'gen', 'secrets', 'deps'];
const GIT_HOSTS = {
  github: 'GitHub, with `gh`',
  gitlab: 'GitLab, with `glab`',
  bitbucket: 'Bitbucket, through its REST API',
  azure: 'Azure DevOps, with `az` and the azure-devops extension',
  gitea: 'Gitea or Forgejo, through its REST API',
};
const SCAFFOLD_STANDARD = '.factory-standard.json';
const IGNORE_LINES = ['factory/tickets/T-*.md', 'factory/logs/', 'factory/.obsidian/', 'factory/.usage.lock/', 'factory/.retro.lock', 'factory/.watch.lock', 'factory/.sessions/'];
// Runtime files that later versions added. Upgrade appends the lines an older project's .gitignore lacks.
const UPGRADE_IGNORE_LINES = ['factory/.retro.lock', 'factory/.watch.lock', 'factory/.sessions/'];
const USAGE_HEADER =
  'ticket_id,session_id,agent,model,input,output,cache_read,cache_create,started,finished,agent_id,cache_create_1h,cost_usd\n';
const POINTER = ['## Factory', 'This project uses the factory plugin. Read factory/README.md before any factory work.'];
const ADR_README = '# Architecture decisions\n\nOne file per decision: NNNN-title.md.\n';
const CONTEXT = '# Context\n\nThe domain language of this product. One term per line: the term and its meaning.\n';
// The 1.0.0 placeholder carries this phrase. Upgrade refreshes board_sync.sh only while it does.
const BOARD_SYNC_PLACEHOLDER = 'Jira placeholder';

// Plain copies of plugin files. Upgrade refreshes every one of them.
const COPIES = [
  ['templates/ticket.md', 'factory/tickets/_TEMPLATE.md'],
  ['templates/prices.json', 'factory/prices.json'],
  ['templates/session-settings.json', 'factory/session-settings.json'],
  ['templates/standard-check.mjs', 'factory/standard-check.mjs'],
  ['templates/monitor.mjs', 'factory/monitor.mjs'],
  ['templates/launchd/factory-watch.plist', 'factory/launchd/factory-watch.plist'],
  ['standards/code-standard.md', 'docs/conventions/code-standard.md'],
  ['templates/rules/code-standard.md', '.claude/rules/code-standard.md'],
];

class InputError extends Error {}
class UsageError extends InputError {}

// ---------- reading ----------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isString = (v) => typeof v === 'string';
const isText = (v) => isString(v) && v.trim() !== '';
const isBool = (v) => typeof v === 'boolean';
const isInt = (v, min, max = Infinity) => Number.isInteger(v) && v >= min && v <= max;
const isPath = (v) => isText(v) && !isAbsolute(v) && !v.split(/[\\/]/).includes('..');
const record = (keys, ok) => (v) => isObject(v) && Object.entries(v).every(([k, x]) => keys.includes(k) && ok(x, k));

const pluginText = (rel) => readFileSync(join(PLUGIN, rel), 'utf8');
const pluginJson = (rel) => JSON.parse(pluginText(rel));

function parseJson(text, where, ErrorType = Error) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ErrorType(`${where} is not valid JSON: ${error.message}`);
  }
}

// ---------- facts ----------

const TEXT = { need: 'a non-empty string', ok: isText };
const FACTS = {
  project_name: TEXT,
  git_host: { need: `one of ${Object.keys(GIT_HOSTS).map((h) => `"${h}"`).join(', ')}`, ok: (v) => Object.hasOwn(GIT_HOSTS, v) },
  git_host_url: { need: 'an http or https URL, or ""', ok: (v) => v === '' || (isString(v) && /^https?:\/\/[^\s/]+(\/\S*)?$/.test(v)), default: () => '' },
  default_branch: { need: 'a branch name', ok: (v) => isText(v) && !/\s/.test(v) },
  commands: {
    need: 'an object with the strings install, test, lint and build, where test is not empty',
    ok: (v) => record(COMMANDS, isString)(v) && COMMANDS.every((k) => k in v) && isText(v.test),
  },
  stack: TEXT,
  package_manager: TEXT,
  folder_layout: TEXT,
  naming_rules: TEXT,
  test_duration: TEXT,
  commit_format: TEXT,
  hot_files: TEXT,
  web_ui: { need: 'true or false', ok: isBool },
  test_database: TEXT,
  test_ports: TEXT,
  test_caches_and_files: TEXT,
  test_isolation: TEXT,
  source_files: { need: 'a whole number', ok: (v) => isInt(v, 0) },
  adr_path: { need: 'a relative path inside the repository', ok: isPath, default: () => 'docs/adr/' },
  context_path: { need: 'a relative path inside the repository', ok: isPath, default: () => 'CONTEXT.md' },
  existing_knowledge: { ...TEXT, default: () => 'none' },
  seed_documents: { ...TEXT, default: () => 'none' },
  codegraph: { need: 'true or false', ok: isBool, default: (f) => f.source_files > CODEGRAPH_OVER },
  vendor: { need: 'true or false', ok: isBool, default: () => false },
  budgets_usd: {
    need: 'an object with feature, small and bug in USD, each above 0',
    ok: record(['feature', 'small', 'bug'], (n) => typeof n === 'number' && n > 0),
    default: () => ({}),
  },
  slots: {
    need: 'an object with count (1 or more) and base_port (1024 to 65535)',
    ok: record(['count', 'base_port'], (n, k) => (k === 'count' ? isInt(n, 1) : isInt(n, 1024, 65535))),
    default: () => ({}),
  },
  env_file: { need: 'a relative path inside the repository', ok: isPath, default: (f, config) => config.env_file },
  slot_env: {
    need: 'a list of NAME=value lines',
    ok: (v) => Array.isArray(v) && v.every((l) => isString(l) && /^[A-Za-z_][A-Za-z0-9_]*=/.test(l)),
    default: (f, config) => config.slot_env,
  },
  slot_setup_command: { need: 'a string', ok: isString, default: () => '' },
  slot_teardown_command: { need: 'a string', ok: isString, default: () => '' },
  standard_commands: {
    need: 'an object with the strings boundaries, gen, secrets and deps',
    ok: record(STANDARD_COMMANDS, isString),
    default: () => ({}),
  },
  assumptions: { need: 'a list of non-empty strings', ok: (v) => Array.isArray(v) && v.every(isText), default: () => [] },
};

function strings(value) {
  if (isString(value)) return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (isObject(value)) return Object.values(value).flatMap(strings);
  return [];
}

// Returns the facts with every default filled, or throws an InputError that lists every problem.
function readFacts(file, templateConfig) {
  if (!existsSync(file)) throw new InputError(`facts file ${file} does not exist`);
  const raw = parseJson(readFileSync(file, 'utf8'), `facts file ${file}`, InputError);
  if (!isObject(raw)) throw new InputError(`facts file ${file} must hold one JSON object`);
  const problems = Object.keys(raw)
    .filter((key) => !(key in FACTS))
    .map((key) => `unknown key "${key}"`);
  const facts = {};
  for (const [key, spec] of Object.entries(FACTS)) {
    if (!(key in raw)) {
      if (spec.default) continue;
      problems.push(`"${key}" is missing: it must be ${spec.need}`);
    } else if (!spec.ok(raw[key])) {
      problems.push(`"${key}" must be ${spec.need}`);
    } else if (strings(raw[key]).some((s) => s.includes('{{'))) {
      problems.push(`"${key}" must not contain "{{"`);
    } else {
      facts[key] = raw[key];
    }
  }
  if (problems.length) throw new InputError(problems.map((p) => `facts: ${p}`).join('\n'));
  for (const [key, spec] of Object.entries(FACTS)) {
    if (!(key in facts)) facts[key] = spec.default(facts, templateConfig);
  }
  return facts;
}

// ---------- rendering ----------

function fill(text, values, where) {
  const out = text.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (!(key in values)) throw new Error(`unknown placeholder ${match} in ${where}`);
    return values[key];
  });
  if (out.includes('{{')) throw new Error(`"{{" left in ${where}`);
  return out;
}

function fillJson(value, values, where) {
  if (isString(value)) return fill(value, values, where);
  if (Array.isArray(value)) return value.map((v) => fillJson(v, values, where));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillJson(v, values, where)]));
  return value;
}

const commandValues = (commands) => ({
  INSTALL_COMMAND: commands.install,
  TEST_COMMAND: commands.test,
  LINT_COMMAND: commands.lint,
  BUILD_COMMAND: commands.build,
});

// Adds every key of source that target lacks, at any depth. Never changes a value target has.
function addMissing(target, source) {
  if (target === undefined) return structuredClone(source);
  if (!isObject(target) || !isObject(source)) return target;
  const out = { ...target };
  for (const [key, value] of Object.entries(source)) out[key] = addMissing(target[key], value);
  return out;
}

const globRegex = (pattern) =>
  new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

// The project command a deny rule would block, or null. A compound command counts by each part too.
function blockedCommand(rule, commands) {
  const match = /^Bash\((.*)\)$/.exec(rule);
  if (!match) return null;
  const re = globRegex(match[1]);
  for (const name of COMMANDS) {
    const command = commands[name];
    if (!command) continue;
    const parts = [command, ...command.split(/&&|\|\||;|\|/)].map((p) => p.trim());
    if (parts.some((p) => re.test(p))) return { name, command };
  }
  return null;
}

// templates/settings.json with this project's commands. A rule whose command is empty is dropped,
// and so is a deny rule that would block one of the project's own commands.
function renderSettings(commands, defaultBranch) {
  const template = pluginJson('templates/settings.json');
  const values = { ...commandValues(commands), DEFAULT_BRANCH: defaultBranch };
  const dropped = [];
  const permissions = { ...template.permissions };
  for (const list of ['allow', 'deny']) {
    permissions[list] = [];
    for (const rule of template.permissions[list]) {
      let empty = false;
      const filled = rule.replace(/\{\{([A-Z_]+)\}\}/g, (placeholder, key) => {
        if (!(key in values)) throw new Error(`unknown placeholder ${placeholder} in templates/settings.json`);
        if (values[key] === '') empty = true;
        return values[key];
      });
      if (empty) continue;
      const hit = list === 'deny' ? blockedCommand(filled, commands) : null;
      if (hit) dropped.push(`Dropped the deny rule \`${filled}\`: it would block the ${hit.name} command \`${hit.command}\`.`);
      else if (!permissions[list].includes(filled)) permissions[list].push(filled);
    }
  }
  return { settings: { ...template, permissions }, dropped };
}

// Unions the permission lists, keeps every other key, and adds the keys the project lacks.
function mergeSettings(existing, rendered, { vendor = false } = {}) {
  const out = addMissing(existing, rendered);
  if (!isObject(out.permissions)) throw new Error('.claude/settings.json: "permissions" is not an object');
  for (const list of ['allow', 'deny']) {
    const have = Array.isArray(existing.permissions?.[list]) ? existing.permissions[list] : [];
    out.permissions[list] = [...have, ...rendered.permissions[list].filter((rule) => !have.includes(rule))];
  }
  if (vendor) {
    const markets = { ...out.extraKnownMarketplaces };
    markets[MARKETPLACE] = { ...markets[MARKETPLACE], source: VENDOR_SOURCE };
    out.extraKnownMarketplaces = markets;
  }
  return out;
}

function renderConventions(facts) {
  let text = pluginText('templates/repo-conventions.md');
  text = text.replace(/<!--\n[\s\S]*?\n-->\n+/, '');
  if (!facts.codegraph) text = text.replace(/\n*<!-- codegraph:start -->[\s\S]*?<!-- codegraph:end -->\n*/, '\n');
  for (const name of COMMANDS) {
    if (!facts.commands[name]) text = text.replaceAll(`\`{{${name.toUpperCase()}_COMMAND}}\``, 'none');
  }
  return fill(
    text,
    {
      PROJECT_NAME: facts.project_name,
      STACK: facts.stack,
      PACKAGE_MANAGER: facts.package_manager,
      FOLDER_LAYOUT: facts.folder_layout,
      NAMING_RULES: facts.naming_rules,
      ...commandValues(facts.commands),
      TEST_DURATION: facts.test_duration,
      COMMIT_FORMAT: facts.commit_format,
      DEFAULT_BRANCH: facts.default_branch,
      HOT_FILES: facts.hot_files,
      WEB_UI: facts.web_ui ? 'yes' : 'no',
      TEST_DATABASE: facts.test_database,
      TEST_PORTS: facts.test_ports,
      TEST_CACHES_AND_FILES: facts.test_caches_and_files,
      ADR_PATH: facts.adr_path,
      CONTEXT_PATH: facts.context_path,
    },
    'templates/repo-conventions.md',
  );
}

const code = (value) => (value ? `\`${value}\`` : 'none');
const usd = (n) => n.toFixed(2);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// One table cell: list lines joined with "; ", pipes escaped.
const cell = (text) =>
  String(text)
    .split('\n')
    .map((line) => line.trim().replace(/^[-*] /, ''))
    .filter(Boolean)
    .join('; ')
    .replaceAll('|', '\\|');

function factsTable(facts, config, standardSource, marketplaceRepo) {
  const b = config.budgets_usd;
  const rows = [
    ['Git host', `${GIT_HOSTS[facts.git_host]}${facts.git_host_url ? `, at ${facts.git_host_url}` : ''}`],
    ['Default branch', code(facts.default_branch)],
    ['Stack', facts.stack],
    ['Package manager', facts.package_manager],
    ...COMMANDS.map((name) => [`${name[0].toUpperCase()}${name.slice(1)} command`, code(facts.commands[name])]),
    ['One full test run', facts.test_duration],
    ['Test database', facts.test_database],
    ['Test ports', facts.test_ports],
    ['Test caches and files', facts.test_caches_and_files],
    ['Slot environment', facts.slot_env.length ? facts.slot_env.map(code).join(', ') : 'none'],
    ['Hot files', facts.hot_files],
    ['Source files', String(facts.source_files)],
    ['Existing knowledge', facts.existing_knowledge],
    ['Web UI', facts.web_ui ? 'yes' : 'no'],
    ['Budget per line', `feature ${usd(b.feature)}, small ${usd(b.small)}, bug ${usd(b.bug)} USD`],
    ['Documents to seed', facts.seed_documents],
    ['Plugin source', facts.vendor ? 'vendored in `vendor/claude-plugins/`' : `marketplace \`${marketplaceRepo}\``],
    ['Code standard', `mode ${config.standard.mode}, ${standardSource}`],
  ];
  return ['| Fact | Value |', '|---|---|', ...rows.map(([fact, value]) => `| ${fact} | ${cell(value)} |`)].join('\n');
}

function codegraphLine(facts) {
  const n = facts.source_files;
  if (facts.codegraph) {
    return `CodeGraph installed: ${plural(n, 'source file')}. \`.mcp.json\` holds the \`codegraph\` server. \`codegraph_index_command\` in \`factory/config.json\` builds the index.`;
  }
  return n > CODEGRAPH_OVER ? `CodeGraph skipped by choice: ${plural(n, 'source file')}.` : `CodeGraph skipped: ${plural(n, 'source file')}, under 300.`;
}

// The first standard check, summarised for factory/README.md: one line per check, then the verdict.
function standardSummary(root) {
  const r = spawnSync(process.execPath, [join(root, 'factory/standard-check.mjs'), '--root', root, '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    const why = `${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().split('\n')[0] || `exit ${r.status}`;
    return `The first check at install stopped: ${why}`;
  }
  if (report.mode === 'off') return 'Standard checks are off.';
  const lines = report.checks.map((c) => {
    const notes = [];
    if (c.status === 'SKIP') notes.push(c.reason);
    if (c.violations.length) notes.push(plural(c.violations.length, 'violation'));
    if (c.warnings.length) notes.push(plural(c.warnings.length, 'warning'));
    return `- ${c.id}: ${c.status}${notes.length ? ` (${notes.join(', ')})` : ''}`;
  });
  const violations = report.checks.reduce((n, c) => n + c.violations.length, 0);
  const warnings = report.checks.reduce((n, c) => n + c.warnings.length, 0);
  const verdict = report.mode === 'gate' ? `gate ${report.exit ? 'failed' : 'passed'}` : 'report only';
  return [
    'First check at install, `node factory/standard-check.mjs`:',
    '',
    ...lines,
    '',
    `${plural(violations, 'violation')}, ${plural(warnings, 'warning')}: ${verdict}.`,
  ].join('\n');
}

function vendorCommit() {
  const r = spawnSync('git', ['-C', PLUGIN, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'unknown';
}

// ---------- operations ----------
// Each operation is { verb, rel, apply? }. Plans compute every operation before any write.

function project(root) {
  const path = (rel) => join(root, rel);
  return {
    root,
    exists: (rel) => existsSync(path(rel)),
    read: (rel) => readFileSync(path(rel), 'utf8'),
    write(rel, content, executable = false) {
      mkdirSync(dirname(path(rel)), { recursive: true });
      writeFileSync(path(rel), content);
      if (executable) chmodSync(path(rel), 0o755);
    },
  };
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

// Runs apply only when rel is missing.
function whenMissing(p, rel, apply) {
  return p.exists(rel) ? { verb: 'kept', rel } : { verb: 'created', rel, apply };
}

const create = (p, rel, content, executable = false) => whenMissing(p, rel, () => p.write(rel, content, executable));

function refresh(p, rel, content, executable = false) {
  if (!p.exists(rel)) return create(p, rel, content, executable);
  if (p.read(rel) === content) return { verb: 'kept', rel };
  return { verb: 'updated', rel, apply: () => p.write(rel, content, executable) };
}

function mergeJson(p, rel, merge) {
  if (!p.exists(rel)) return { verb: 'created', rel, apply: () => p.write(rel, json(merge({}))) };
  const before = parseJson(p.read(rel), rel);
  if (!isObject(before)) throw new Error(`${rel} must hold one JSON object`);
  const after = merge(before);
  if (JSON.stringify(after) === JSON.stringify(before)) return { verb: 'kept', rel };
  return { verb: 'merged', rel, apply: () => p.write(rel, json(after)) };
}

// Appends lines to a text file. extra(text) returns the block to append, or '' when nothing is missing.
function append(p, rel, extra) {
  const text = p.exists(rel) ? p.read(rel) : null;
  const block = extra(text ?? '');
  if (!block) return { verb: 'kept', rel };
  if (text === null) return { verb: 'created', rel, apply: () => p.write(rel, block) };
  const glue = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return { verb: 'updated', rel, apply: () => p.write(rel, `${text}${glue}${block}`) };
}

function gitignoreBlock(wanted) {
  return (text) => {
    const have = new Set(text.split(/\r?\n/).map((line) => line.trim()));
    const missing = [...new Set(wanted)].filter((line) => !have.has(line));
    if (!missing.length) return '';
    return `${have.has('# factory') ? '' : '# factory\n'}${missing.join('\n')}\n`;
  };
}

function claudeBlock(hasAgents) {
  return (text) => {
    const lines = [];
    if (!text.includes('factory/README.md')) lines.push(...POINTER);
    if (hasAgents && !/^@(\.\/)?AGENTS\.md\s*$/m.test(text)) lines.push('@AGENTS.md');
    return lines.length ? `${lines.join('\n')}\n` : '';
  };
}

const runSh = (version) => {
  const text = pluginText('templates/run.sh').replace('{{VERSION}}', version);
  if (text.includes('{{VERSION}}')) throw new Error('"{{VERSION}}" left in templates/run.sh');
  return text;
};

const folder = (rel) => rel.replace(/^\.\//, '').replace(/\/?$/, '/');

// ---------- init ----------

function planInit(p, facts, version) {
  const templateConfig = pluginJson('templates/config.json');
  const templateSettings = pluginJson('templates/settings.json');
  const ops = [];

  // A4.1 settings.
  const { settings, dropped } = renderSettings(facts.commands, facts.default_branch);
  ops.push(mergeJson(p, '.claude/settings.json', (existing) => mergeSettings(existing, settings, { vendor: facts.vendor })));

  // A4.2 repo-conventions.
  ops.push(create(p, '.claude/skills/repo-conventions/SKILL.md', renderConventions(facts)));

  // A4.3 and A4.10 config, with the standard block a scaffolded repository hands over.
  const handOver = !p.exists('factory/config.json') && p.exists(SCAFFOLD_STANDARD);
  let standard = {
    ...templateConfig.standard,
    commands: { ...templateConfig.standard.commands, ...facts.standard_commands },
  };
  if (handOver) {
    const scaffolded = parseJson(p.read(SCAFFOLD_STANDARD), SCAFFOLD_STANDARD);
    const block = isObject(scaffolded.standard) ? scaffolded.standard : scaffolded;
    standard = { ...templateConfig.standard, ...block, mode: 'gate' };
  }
  const config = fillJson(
    templateConfig,
    { GIT_HOST: facts.git_host, GIT_HOST_URL: facts.git_host_url, DEFAULT_BRANCH: facts.default_branch, ...commandValues(facts.commands) },
    'templates/config.json',
  );
  Object.assign(config, {
    budgets_usd: { ...config.budgets_usd, ...facts.budgets_usd },
    slots: { ...config.slots, ...facts.slots },
    env_file: facts.env_file,
    slot_env: facts.slot_env,
    slot_setup_command: facts.slot_setup_command,
    slot_teardown_command: facts.slot_teardown_command,
    standard,
    codegraph: facts.codegraph,
  });
  ops.push(create(p, 'factory/config.json', json(config)));

  // A4.4 and A4.10 copies.
  ops.push(create(p, 'factory/run.sh', runSh(version), true));
  for (const [from, to] of COPIES) ops.push(create(p, to, pluginText(from)));
  ops.push(create(p, 'factory/integrations/board_sync.sh', pluginText('templates/integrations/board_sync.sh'), true));
  ops.push(create(p, 'factory/integrations/jira.md', pluginText('templates/integrations/jira.md')));

  // A4.6 VERSION, with the source commit in vendor mode (section D step 4).
  ops.push(create(p, 'factory/VERSION', facts.vendor ? `${version} vendored from ${vendorCommit()}\n` : `${version}\n`));

  // A4.7 empty state.
  ops.push(create(p, 'factory/memory/INDEX.md', ''));
  ops.push(create(p, 'factory/archive/.gitkeep', ''));
  ops.push(create(p, 'factory/seeds/.gitkeep', ''));
  ops.push(create(p, 'factory/usage.csv', USAGE_HEADER));

  // A4.8 decisions folder and domain language, only when missing.
  const adr = folder(facts.adr_path);
  ops.push(p.exists(adr) ? { verb: 'kept', rel: adr } : create(p, `${adr}README.md`, ADR_README));
  ops.push(create(p, facts.context_path, CONTEXT));

  // A4.9 .gitignore.
  const ignore = [...IGNORE_LINES, facts.env_file, ...(facts.codegraph ? ['.codegraph/'] : [])];
  ops.push(append(p, '.gitignore', gitignoreBlock(ignore)));

  // A4.10 hand-over: the block now lives in factory/config.json.
  if (handOver) ops.push({ verb: 'deleted', rel: SCAFFOLD_STANDARD, apply: () => rmSync(join(p.root, SCAFFOLD_STANDARD)) });
  else if (p.exists(SCAFFOLD_STANDARD)) ops.push({ verb: 'kept', rel: SCAFFOLD_STANDARD });

  // A5 CodeGraph: the server only. The skill runs the indexer.
  if (facts.codegraph) {
    const mcp = pluginJson('templates/mcp.json');
    ops.push(mergeJson(p, '.mcp.json', (existing) => addMissing(existing, mcp)));
  }

  // A6 CLAUDE.md pointer and AGENTS.md import.
  ops.push(append(p, 'CLAUDE.md', claudeBlock(p.exists('AGENTS.md'))));

  // A4.5 README, written after the first standard check. The marker stands in for its summary.
  const marker = '\u0000STANDARD\u0000';
  const standardSource = handOver ? 'from `.factory-standard.json`, written by `/factory:scaffold`' : 'set at install';
  const configured = STANDARD_COMMANDS.filter((k) => standard.commands?.[k]).map((k) => `${k} \`${standard.commands[k]}\``);
  const standardIntro = handOver
    ? 'Mode: gate. The `standard` block came from `.factory-standard.json`, which `/factory:scaffold` wrote.'
    : `Mode: ${standard.mode}. ${configured.length ? `Configured commands: ${configured.join(', ')}.` : 'No standard command is configured.'} An empty command is reported as "not configured".`;
  const assumptions = [...facts.assumptions, ...dropped];
  const readme = fill(
    pluginText('templates/factory-README.md'),
    {
      VERSION: version,
      BASE_PORT: String(config.slots.base_port),
      ENV_FILE: facts.env_file,
      SLOT_ENV: facts.slot_env.length ? facts.slot_env.map(code).join(', ') : 'none',
      TEST_ISOLATION: facts.test_isolation,
      BUDGET_FEATURE: usd(config.budgets_usd.feature),
      BUDGET_SMALL: usd(config.budgets_usd.small),
      BUDGET_BUG: usd(config.budgets_usd.bug),
      STANDARD: marker,
      FACTS: factsTable(facts, config, standardSource, templateSettings.extraKnownMarketplaces[MARKETPLACE].source.repo),
      ASSUMPTIONS: assumptions.length ? assumptions.map((a) => `- ${a}`).join('\n') : 'None.',
      CODEGRAPH: codegraphLine(facts),
      PROOF_RUNS: 'Not run yet.',
    },
    'templates/factory-README.md',
  );
  ops.push(
    whenMissing(p, 'factory/README.md', () =>
      p.write('factory/README.md', readme.replace(marker, `${standardIntro}\n\n${standardSummary(p.root)}`)),
    ),
  );

  // A4.11 the board.
  ops.push(
    whenMissing(p, 'factory/BOARD.md', () => {
      const r = spawnSync(join(p.root, 'factory/run.sh'), ['board'], { cwd: p.root, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`factory/run.sh board failed: ${(r.stderr || r.error?.message || '').trim()}`);
    }),
  );
  return { ops, notes: [] };
}

// ---------- upgrade ----------

function planUpgrade(p, version) {
  if (!p.exists('factory/config.json')) throw new InputError('factory/config.json is missing: run /factory:init first');
  const config = parseJson(p.read('factory/config.json'), 'factory/config.json');
  if (!isText(config.default_branch)) throw new InputError('factory/config.json has no default_branch');
  const commands = Object.fromEntries(COMMANDS.map((k) => [k, isString(config.commands?.[k]) ? config.commands[k] : '']));
  const ops = [];

  // C5 refresh the plugin-owned files.
  ops.push(refresh(p, 'factory/run.sh', runSh(version), true));
  for (const [from, to] of COPIES) ops.push(refresh(p, to, pluginText(from)));
  const sync = 'factory/integrations/board_sync.sh';
  if (!p.exists(sync) || p.read(sync).includes(BOARD_SYNC_PLACEHOLDER)) {
    ops.push(refresh(p, sync, pluginText('templates/integrations/board_sync.sh'), true));
  } else {
    ops.push({ verb: 'kept', rel: sync });
  }

  // C6 new permission rules.
  const { settings } = renderSettings(commands, config.default_branch);
  ops.push(mergeJson(p, '.claude/settings.json', (existing) => mergeSettings(existing, settings)));

  // C7 missing config keys. A key the project has keeps its value.
  const template = fillJson(
    pluginJson('templates/config.json'),
    { GIT_HOST: config.git_host ?? '', GIT_HOST_URL: '', DEFAULT_BRANCH: config.default_branch, ...commandValues(commands) },
    'templates/config.json',
  );
  ops.push(mergeJson(p, 'factory/config.json', (existing) => addMissing(existing, template)));

  // C7 .gitignore lines for the runtime files of newer versions. The event log sits in factory/logs/, so it needs its
  // own line only where factory/logs/ is not ignored.
  ops.push(
    append(p, '.gitignore', (text) => {
      const have = new Set(text.split(/\r?\n/).map((line) => line.trim()));
      const logsIgnored = ['factory/logs/', 'factory/logs', '/factory/logs/', '/factory/logs'].some((line) => have.has(line));
      return gitignoreBlock([...UPGRADE_IGNORE_LINES, ...(logsIgnored ? [] : ['factory/logs/events.jsonl'])])(text);
    }),
  );

  // C9 needs judgement, so the skill does it.
  const notes = p.exists('factory/memory.md') ? ['factory/memory.md exists: split it into topic notes (section C step 9).'] : [];
  return { ops, notes };
}

// ---------- main ----------

function parseArgs(argv) {
  const args = { mode: 'init', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (['--root', '--facts', '--mode'].includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`option ${arg} needs a value`);
      args[arg.slice(2)] = value;
      i += 1;
    } else throw new UsageError(`unknown argument "${arg}"`);
  }
  if (args.help) return args;
  if (!args.root) throw new UsageError('missing --root');
  if (!['init', 'upgrade'].includes(args.mode)) throw new UsageError(`--mode must be init or upgrade, not "${args.mode}"`);
  if (args.mode === 'init' && !args.facts) throw new UsageError('missing --facts: init needs the confirmed facts');
  if (args.mode === 'upgrade' && args.facts) throw new UsageError('upgrade takes no --facts: it reads factory/config.json');
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const root = resolve(args.root);
  const inside = spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') throw new InputError(`${root} is not inside a git work tree`);
  const version = pluginJson('.claude-plugin/plugin.json').version;
  const p = project(root);
  const { ops, notes } =
    args.mode === 'init'
      ? planInit(p, readFacts(resolve(args.facts), pluginJson('templates/config.json')), version)
      : planUpgrade(p, version);
  const counts = {};
  for (const op of ops) {
    if (op.apply && !args.dryRun) op.apply();
    console.log(`${op.verb} ${op.rel}`);
    counts[op.verb] = (counts[op.verb] ?? 0) + 1;
  }
  for (const note of notes) console.log(`render: ${note}`);
  const summary = ['created', 'updated', 'merged', 'kept', 'deleted'].filter((v) => counts[v]).map((v) => `${counts[v]} ${v}`);
  console.log(`render: ${args.mode} ${version}, ${summary.join(', ')}${args.dryRun ? ' (dry run: nothing written)' : ''}`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  for (const line of error.message.split('\n')) console.error(`render: ${line}`);
  if (error instanceof UsageError) console.error(USAGE);
  process.exitCode = error instanceof InputError ? 2 : 1;
}
