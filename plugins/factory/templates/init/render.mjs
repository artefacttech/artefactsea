#!/usr/bin/env node
// Writes the factory's files into a project for /factory:init. Node 18 or later, no packages.
//
//   node render.mjs --root <repo> --facts <facts.json> [--mode init] [--dry-run]
//   node render.mjs --root <repo> --doctor <doctor.json> [--facts <answers.json>] [--mode init] [--dry-run]
//   node render.mjs --root <repo> --mode upgrade [--dry-run]
//
// --doctor takes the output of `doctor.mjs --json`. Its proposals fill every fact it measured, the options the person
// chose in "answers" (question id to option number; a question left out takes its default) come next, and the facts
// file wins over both. Only the judgement facts (naming_rules, and any correction) must come from the facts file.
//
// init (section A steps 4 to 6 of skills/init/SKILL.md) writes the B2.2 tree from the confirmed facts:
//   .claude/settings.json, the repo-conventions skill, factory/ (config, run.sh, copies, README, VERSION,
//   empty state), docs/adr/ and CONTEXT.md when missing, .gitignore lines, the code standard copies,
//   .mcp.json when CodeGraph or Context7 is on, the CLAUDE.md pointer, factory/.machine.json with this machine's
//   fixes, the code standard baseline on an existing repository, and factory/logs/doctor-proposed.patch with the
//   repository changes the doctor proposed and the person did not accept. A scaffolded repository's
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
//   proposed <path>  the patch of repository changes that were not applied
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
//     "install": "npm ci", "test": "npm test", "lint": "npm run lint", "build": "",
//     "test_fast": "npm run test:unit",            optional; the fast suites for commits and coding
//     "typecheck": ["npm run typecheck -w web"]    optional; a command or a list, allowed alone and with arguments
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
//   "test_timeout_seconds": 600,                   optional, template default
//   "targeted_tests": ["npm run test:unit -w web"], optional; each command is allowed alone and with arguments
//   "add_to_test": ["npm test -w api"],            optional; commands appended to commands.test
//   "secrets": { "fixtures": ["test/tls/localhost.key"], "deny": ["Read(**/certs/dev.key)"] },
//                                                  optional; deny adds rules for untracked secret files. A template
//                                                  deny rule that matches a tracked file is dropped in every case
//   "gitignore_negations": ["!/.claude/"],          optional; the doctor's lines that re-include the factory's paths
//   "apply_repo_changes": false,                   optional; true appends gitignore_negations to .gitignore
//   "machine": { "platform": "darwin-arm64", "after_install": ["npm install --no-save x@1.0.0"] },
//                                                  optional; written to factory/.machine.json, never committed
//   "mode": { "value": "local", "reason": "..." }, optional; the doctor's mode decision
//   "quarantine": [{ "unit": "api", "command": "npm test -w api", "failing_tests": ["a > b"] }],   optional
//   "context7": { "enabled": false, "api_key_env": "" },   optional, template default
//   "standard_baseline": true,                     optional, default: source_files over 0
//   "answers": { "gitignore": 0 }                  optional, only with --doctor
// }

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE =
  'usage: node render.mjs --root <repo> --facts <facts.json> [--mode init] [--dry-run]\n' +
  '       node render.mjs --root <repo> --doctor <doctor.json> [--facts <answers.json>] [--mode init] [--dry-run]\n' +
  '       node render.mjs --root <repo> --mode upgrade [--dry-run]';

const MARKETPLACE = 'artefactsea';
const VENDOR_SOURCE = { source: 'directory', path: './vendor/claude-plugins' };
const CODEGRAPH_OVER = 300;
const COMMANDS = ['install', 'test', 'lint', 'build'];
const COMMAND_KEYS = [...COMMANDS, 'test_fast'];
const COMMAND_LABELS = { install: 'Install command', test: 'Test command', test_fast: 'Fast test command', lint: 'Lint command', build: 'Build command' };
const STANDARD_COMMANDS = ['boundaries', 'gen', 'secrets', 'deps'];
const GIT_HOSTS = {
  github: 'GitHub, with `gh`',
  gitlab: 'GitLab, with `glab`',
  bitbucket: 'Bitbucket, through its REST API',
  azure: 'Azure DevOps, with `az` and the azure-devops extension',
  gitea: 'Gitea or Forgejo, through its REST API',
};
const SCAFFOLD_STANDARD = '.factory-standard.json';
const IGNORE_LINES = ['factory/tickets/T-*.md', 'factory/logs/', 'factory/.obsidian/', 'factory/.usage.lock/', 'factory/.retro.lock', 'factory/.watch.lock', 'factory/.sessions/', 'factory/.machine.json'];
// Runtime files that later versions added. Upgrade appends the lines an older project's .gitignore lacks.
const UPGRADE_IGNORE_LINES = ['factory/.retro.lock', 'factory/.watch.lock', 'factory/.sessions/', 'factory/.machine.json'];
// Upgrade adds "session_bash": "sandbox" to a sandboxed project, which changes how its sessions run Bash.
const SESSION_BASH_NOTE =
  'factory/config.json got "session_bash": "sandbox": a sandboxed session now runs any Bash command the sandbox holds without an allow rule. The deny rules, the guard hook, the write list and the network allowlist still hold. Set it to "allowlist" to keep one allow rule per command.';
const GATE_EVIDENCE_NOTE =
  'factory/config.json got "merge": {"gate_evidence": "ticket"}: the merge policy and approve still read the gate from the "Gate results" the ticket\'s own session writes. Set it to "recorded" to trust only the verdicts the hooks record for the commit that merges, once the open PRs have merged or rerun their gate.';
const ASSUMPTIONS_NOTE =
  'factory/config.json got "assumptions": "ask": a session still stops for a person at every open question. Set it to "hold" to let a session assume a small reversible choice, flag it, and leave the merge to you until you confirm it, or to "merge" to let the merge policy merge flagged choices unreviewed.';
// Upgrade adds "confine_tests": "prefer", which moves the tests of ticket branches into a sandbox.
const CONFINE_NOTE =
  'factory/config.json got "confine_tests": "prefer": the commit guard and run.sh now run the install and tests of ticket branches in a sandbox (sandbox-exec on macOS, bwrap on Linux), and without one they run as before, except that merge mode "auto" holds the merge for a person. Set it to "require" to refuse unsandboxed runs, or "off" to run them as before.';
const PROPOSED_PATCH = 'factory/logs/doctor-proposed.patch';
const MACHINE_FILE = 'factory/.machine.json';
const BASELINE_FILE = 'factory/standard-baseline.json';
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
  ['templates/doctor.mjs', 'factory/doctor.mjs'],
  ['templates/confine.mjs', 'factory/confine.mjs'],
  ['templates/services.mjs', 'factory/services.mjs'],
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
const isTextList = (v) => Array.isArray(v) && v.every(isText);
const keysIn = (v, keys) => isObject(v) && Object.keys(v).every((k) => keys.includes(k));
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
    need: 'an object with the strings install, test, lint and build, optionally test_fast, and optionally typecheck (a command or a list of commands), where test is not empty',
    ok: (v) => record([...COMMAND_KEYS, 'typecheck'], (x, k) => (k === 'typecheck' ? isString(x) || isTextList(x) : isString(x)))(v) && COMMANDS.every((k) => k in v) && isText(v.test),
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
  test_timeout_seconds: { need: 'a whole number of seconds from 60 to 7200', ok: (v) => isInt(v, 60, 7200), default: (f, config) => config.test_timeout_seconds },
  targeted_tests: { need: 'a list of commands', ok: isTextList, default: () => [] },
  add_to_test: { need: 'a list of commands', ok: isTextList, default: () => [] },
  secrets: {
    need: 'an object with the lists fixtures (tracked paths) and deny (permission rules)',
    ok: (v) => keysIn(v, ['fixtures', 'deny']) && Object.values(v).every(isTextList),
    default: () => ({}),
  },
  gitignore_negations: { need: 'a list of .gitignore lines', ok: (v) => Array.isArray(v) && v.every(isString), default: () => [] },
  apply_repo_changes: { need: 'true or false', ok: isBool, default: () => false },
  machine: {
    need: 'null, or an object with platform and after_install (a list of commands)',
    ok: (v) => v === null || (keysIn(v, ['platform', 'after_install']) && (v.platform === undefined || isString(v.platform)) && (v.after_install === undefined || isTextList(v.after_install))),
    default: () => null,
  },
  mode: {
    need: 'null, or an object with value "host" or "local" and a reason',
    ok: (v) => v === null || (keysIn(v, ['value', 'reason']) && ['host', 'local'].includes(v.value) && (v.reason === undefined || isString(v.reason))),
    default: () => null,
  },
  quarantine: {
    need: 'a list of objects with unit, command and failing_tests',
    ok: (v) => Array.isArray(v) && v.every((q) => keysIn(q, ['unit', 'command', 'failing_tests']) && isText(q.unit) && (q.command === undefined || isString(q.command)) && (q.failing_tests === undefined || isTextList(q.failing_tests))),
    default: () => [],
  },
  context7: {
    need: 'an object with enabled (true or false) and api_key_env (an environment variable name or "")',
    ok: (v) => keysIn(v, ['enabled', 'api_key_env']) && (v.enabled === undefined || isBool(v.enabled)) && (v.api_key_env === undefined || v.api_key_env === '' || /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.api_key_env)),
    default: () => ({}),
  },
  standard_baseline: { need: 'true or false', ok: isBool, default: (f) => f.source_files > 0 },
  answers: { need: 'an object of question id to option number', ok: (v) => isObject(v) && Object.values(v).every((n) => isInt(n, 0)), default: () => ({}) },
};

function strings(value) {
  if (isString(value)) return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (isObject(value)) return Object.values(value).flatMap(strings);
  return [];
}

function readDoctor(file) {
  if (!existsSync(file)) throw new InputError(`doctor file ${file} does not exist`);
  const doc = parseJson(readFileSync(file, 'utf8'), `doctor file ${file}`, InputError);
  if (!isObject(doc) || doc.schema !== 1 || !isObject(doc.proposals?.facts)) throw new InputError(`doctor file ${file} is not the output of doctor.mjs --json (schema 1)`);
  return doc;
}

// Lists that add up when an option adds to them; objects that merge one level deep.
const UNION = new Set(['assumptions', 'add_to_test', 'slot_env']);
const SHALLOW = new Set(['commands', 'slots', 'budgets_usd', 'standard_commands', 'secrets', 'context7']);
function mergeFacts(target, add, union) {
  for (const [key, value] of Object.entries(add)) {
    if (union.has(key) && Array.isArray(value) && Array.isArray(target[key])) target[key] = [...new Set([...target[key], ...value])];
    else if (SHALLOW.has(key) && isObject(value) && isObject(target[key])) target[key] = { ...target[key], ...value };
    else target[key] = value;
  }
  return target;
}

// The doctor's proposals, then the option the person chose for each question, then the person's own facts.
function withDoctor(doc, given) {
  const facts = structuredClone(doc.proposals.facts);
  const answers = isObject(given.answers) ? given.answers : {};
  const questions = Array.isArray(doc.questions) ? doc.questions : [];
  for (const id of Object.keys(answers)) if (!questions.some((q) => q.id === id)) throw new InputError(`answers: the doctor asked no question "${id}"`);
  for (const q of questions) {
    const index = q.id in answers ? answers[q.id] : (q.default ?? 0);
    const option = q.options?.[index];
    if (!option) throw new InputError(`answers: question "${q.id}" has no option ${index}`);
    if (option.stop) throw new InputError(`answers: the person chose "${option.label}" for "${q.id}": nothing is written`);
    mergeFacts(facts, option.facts ?? {}, UNION);
  }
  return mergeFacts(facts, given, new Set(['assumptions']));
}

// Returns the facts with every default filled, or throws an InputError that lists every problem.
function readFacts(file, templateConfig, doctor = null) {
  if (file && !existsSync(file)) throw new InputError(`facts file ${file} does not exist`);
  let raw = file ? parseJson(readFileSync(file, 'utf8'), `facts file ${file}`, InputError) : {};
  if (!isObject(raw)) throw new InputError(`facts file ${file} must hold one JSON object`);
  if (doctor) raw = withDoctor(doctor, raw);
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
  const commands = { test_fast: '', typecheck: '', ...facts.commands };
  const extra = facts.add_to_test.filter((c) => !commands.test.includes(c));
  if (extra.length) commands.test = [commands.test, ...extra].join(' && ');
  facts.commands = commands;
  facts.context7 = { ...templateConfig.context7, ...facts.context7 };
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
  TEST_FAST_COMMAND: commands.test_fast ?? '',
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

// A command or a list of commands, as commands.typecheck holds them.
const commandList = (value) => (Array.isArray(value) ? value : [value]).map((v) => String(v ?? '').trim()).filter(Boolean);
// commands.test_targeted holds permission patterns: "npm test -w api *", or a whole Bash(...) rule. run.sh reads them the same way.
const patternRule = (pattern) => (/^Bash\([^]*\)$/.test(pattern) ? pattern : `Bash(${pattern})`);
// The targeted test commands the doctor found, as test_targeted patterns. A trailing " *" also matches the bare command.
const targetedPatterns = (commands) => [...new Set(commands.filter(Boolean).map((c) => `${c} *`))];

const globRegex = (pattern) =>
  new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

// The project command a deny rule would block, or null. A compound command counts by each part too.
function blockedCommand(rule, commands) {
  const match = /^Bash\((.*)\)$/.exec(rule);
  if (!match) return null;
  const re = globRegex(match[1]);
  for (const name of COMMAND_KEYS) {
    const command = commands[name];
    if (!command) continue;
    const parts = [command, ...command.split(/&&|\|\||;|\|/)].map((p) => p.trim());
    if (parts.some((p) => re.test(p))) return { name, command };
  }
  return null;
}

// A Read or Edit rule's path pattern as a regex, with gitignore-style globs: ** crosses folders, * does not.
function pathRule(rule) {
  const m = /^(?:Read|Edit)\((.*)\)$/.exec(rule);
  if (!m || /^(~|\/\/)/.test(m[1])) return null;
  let re = '';
  const glob = m[1].replace(/^\.?\//, '');
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (glob[i] === '*') re += '[^/]*';
    else if (glob[i] === '?') re += '[^/]';
    else re += glob[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// The first tracked file a deny rule would hide, or null. Tracked files that look like secrets are test fixtures.
function fixtureHit(rule, tracked) {
  const re = pathRule(rule);
  return re ? (tracked.find((file) => re.test(file)) ?? null) : null;
}

function trackedFiles(root) {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : [];
}

// templates/settings.json with this project's commands. A rule whose command is empty is dropped, so is a deny
// rule that would block one of the project's own commands, and so is a Read or Edit deny rule that would hide a
// tracked file. The fast test command, the targeted test commands and the doctor's rules for untracked secret
// files are added.
function renderSettings(commands, defaultBranch, { targeted = [], patterns = [], tracked = [], deny = [], context7 = false } = {}) {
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
      const fixture = list === 'deny' ? fixtureHit(filled, tracked) : null;
      if (hit) dropped.push(`Dropped the deny rule \`${filled}\`: it would block the ${hit.name} command \`${hit.command}\`.`);
      else if (fixture) dropped.push(`Dropped the deny rule \`${filled}\`: the tracked file \`${fixture}\` matches it. Tracked files are fixtures; untracked secret files get their own rules.`);
      else if (!permissions[list].includes(filled)) permissions[list].push(filled);
    }
  }
  const allow = [commands.test_fast, ...commandList(commands.typecheck), ...targeted].filter(Boolean).flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);
  allow.push(...patterns.map(patternRule));
  if (context7) allow.push('mcp__context7__*');
  permissions.allow = [...new Set([...permissions.allow, ...allow])];
  permissions.deny = [...new Set([...permissions.deny, ...deny.filter((rule) => !fixtureHit(rule, tracked))])];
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
    ...COMMAND_KEYS.map((name) => [COMMAND_LABELS[name], code(facts.commands[name])]),
    ['One full test run', facts.test_duration],
    ['Test timeout', `${config.test_timeout_seconds} s`],
    ['Typecheck commands', commandList(facts.commands.typecheck).length ? commandList(facts.commands.typecheck).map(code).join(', ') : 'none'],
    ['Targeted test commands', facts.targeted_tests.length ? facts.targeted_tests.map(code).join(', ') : 'none'],
    ['Mode', facts.mode ? `${facts.mode.value}: ${facts.mode.reason ?? ''}` : 'not checked: no doctor run'],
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
    ['Context7', config.context7?.enabled ? `on${config.context7.api_key_env ? `, key from $${config.context7.api_key_env}` : ', no key'}: each docs query sends its text to context7.com` : 'off'],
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

// The factory's ignore lines, after the doctor's negations when the person accepted them: a negation must come
// before the lines that ignore the runtime files again.
function gitignoreBlock(wanted, negations = []) {
  return (text) => {
    const have = new Set(text.split(/\r?\n/).map((line) => line.trim()));
    const fresh = negations.filter((line) => line.trim() && !line.startsWith('#') && !have.has(line.trim()));
    const lead = fresh.length ? [...negations.filter((line) => line.startsWith('#') && !have.has(line.trim())), ...fresh] : [];
    const missing = [...new Set(wanted)].filter((line) => !have.has(line));
    if (!missing.length && !lead.length) return '';
    return `${[...lead, ...(missing.length && !have.has('# factory') ? ['# factory'] : []), ...missing].join('\n')}\n`;
  };
}

// node factory/standard-check.mjs --write-baseline: on an existing repository only new violations count.
function writeBaseline(root) {
  const r = spawnSync(process.execPath, [join(root, 'factory/standard-check.mjs'), '--root', root, '--json', '--write-baseline'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (!existsSync(join(root, BASELINE_FILE))) throw new Error(`the code standard baseline was not written: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]}`);
}

function mcpServers(facts) {
  const template = pluginJson('templates/mcp.json').mcpServers;
  const servers = {};
  if (facts.codegraph) servers.codegraph = template.codegraph;
  if (facts.context7.enabled) {
    const key = facts.context7.api_key_env;
    // The key comes only from the named environment variable: Claude Code expands ${NAME} when it starts the server.
    servers.context7 = { ...template.context7, args: [...template.context7.args, ...(key ? ['--api-key', `\${${key}}`] : [])] };
  }
  return servers;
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

function planInit(p, facts, version, doctor = null) {
  const templateConfig = pluginJson('templates/config.json');
  const templateSettings = pluginJson('templates/settings.json');
  const ops = [];
  const notes = [];

  // A4.1 settings.
  const { settings, dropped } = renderSettings(facts.commands, facts.default_branch, {
    targeted: facts.targeted_tests,
    tracked: [...new Set([...trackedFiles(p.root), ...(facts.secrets.fixtures ?? [])])],
    deny: facts.secrets.deny ?? [],
    context7: facts.context7.enabled,
  });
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
    test_timeout_seconds: facts.test_timeout_seconds,
    standard,
    codegraph: facts.codegraph,
    context7: facts.context7,
  });
  // The runner's keys from the doctor's proposals: the targeted test commands as permission patterns, and typecheck.
  config.commands.test_targeted = targetedPatterns(facts.targeted_tests);
  config.commands.typecheck = Array.isArray(facts.commands.typecheck) ? [...facts.commands.typecheck] : facts.commands.typecheck ?? '';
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

  // A4.9 .gitignore, with the doctor's negations first when the person accepted them.
  const ignore = [...IGNORE_LINES, facts.env_file, ...(facts.codegraph ? ['.codegraph/'] : [])];
  const negations = facts.apply_repo_changes ? facts.gitignore_negations : [];
  ops.push(append(p, '.gitignore', gitignoreBlock(ignore, negations)));
  const negationCount = negations.filter((l) => l.trim() && !l.startsWith('#')).length;
  if (negationCount) notes.push(`applied ${negationCount} .gitignore negation lines from the doctor`);

  // Repository changes the doctor proposed and nobody accepted stay a patch for the person to read.
  const proposed = (doctor?.repo_changes ?? []).filter((r) => r.patch && !(r.file === '.gitignore' && facts.apply_repo_changes));
  if (proposed.length) ops.push({ verb: 'proposed', rel: PROPOSED_PATCH, apply: () => p.write(PROPOSED_PATCH, proposed.map((r) => r.patch).join('')) });

  // This machine's fixes, such as a platform package the lockfile lacks. Never in the shared config.
  if (facts.machine?.after_install?.length) {
    ops.push(create(p, MACHINE_FILE, json({ platform: facts.machine.platform ?? '', after_install: facts.machine.after_install, written_by: `render ${version}` })));
  }

  // A4.10 hand-over: the block now lives in factory/config.json.
  if (handOver) ops.push({ verb: 'deleted', rel: SCAFFOLD_STANDARD, apply: () => rmSync(join(p.root, SCAFFOLD_STANDARD)) });
  else if (p.exists(SCAFFOLD_STANDARD)) ops.push({ verb: 'kept', rel: SCAFFOLD_STANDARD });

  // A5 CodeGraph and Context7: the servers only. The skill runs the CodeGraph indexer.
  const servers = mcpServers(facts);
  if (Object.keys(servers).length) ops.push(mergeJson(p, '.mcp.json', (existing) => addMissing(existing, { mcpServers: servers })));

  // A6 CLAUDE.md pointer and AGENTS.md import.
  ops.push(append(p, 'CLAUDE.md', claudeBlock(p.exists('AGENTS.md'))));

  // On an existing repository the first check writes the baseline, so only new violations count.
  if (facts.standard_baseline && !handOver) ops.push(whenMissing(p, BASELINE_FILE, () => writeBaseline(p.root)));

  // A4.5 README, written after the first standard check. The marker stands in for its summary.
  const marker = '\u0000STANDARD\u0000';
  const standardSource = handOver ? 'from `.factory-standard.json`, written by `/factory:scaffold`' : 'set at install';
  const configured = STANDARD_COMMANDS.filter((k) => standard.commands?.[k]).map((k) => `${k} \`${standard.commands[k]}\``);
  const standardIntro = handOver
    ? 'Mode: gate. The `standard` block came from `.factory-standard.json`, which `/factory:scaffold` wrote.'
    : `Mode: ${standard.mode}. ${configured.length ? `Configured commands: ${configured.join(', ')}.` : 'No standard command is configured.'} An empty command is reported as "not configured".`;
  const assumptions = [...facts.assumptions, ...dropped, ...doctorNotes(facts, proposed, negationCount)];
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
  return { ops, notes };
}

// The README lines for what the doctor decided: mode, quarantined suites, this machine's fixes, repository changes.
function doctorNotes(facts, proposed, negationCount) {
  const lines = [];
  if (facts.mode) lines.push(`Mode: ${facts.mode.value}. ${facts.mode.reason ?? ''}${facts.mode.value === 'local' ? ' Start runs with --local.' : ''}`.trim());
  for (const q of facts.quarantine) {
    const tests = q.failing_tests?.length ? `: ${q.failing_tests.slice(0, 5).join('; ')}` : '';
    lines.push(`Quarantined: \`${q.command ?? q.unit}\` fails on ${facts.default_branch} before any ticket${tests}. It is left out of commands.test until it is fixed.`);
  }
  if (facts.machine?.after_install?.length) lines.push(`This machine (${facts.machine.platform || 'unknown platform'}) runs \`${facts.machine.after_install.join(' && ')}\` after each install. It lives in factory/.machine.json, which git ignores.`);
  if (negationCount) lines.push(`Applied to .gitignore: ${negationCount} negation lines from the doctor, so the factory's own files can be committed.`);
  for (const r of proposed) lines.push(`Proposed, not applied: ${r.file}: ${r.change}. The patch is ${PROPOSED_PATCH}.`);
  if (facts.secrets.fixtures?.length) lines.push(`Tracked files that look like secrets stay readable as fixtures: ${facts.secrets.fixtures.map((f) => `\`${f}\``).join(', ')}.`);
  if (facts.context7.enabled) lines.push('Context7 is on: each documentation query sends its text to context7.com. Never put code or secrets in a query.');
  return lines;
}

// ---------- upgrade ----------

function planUpgrade(p, version) {
  if (!p.exists('factory/config.json')) throw new InputError('factory/config.json is missing: run /factory:init first');
  const config = parseJson(p.read('factory/config.json'), 'factory/config.json');
  if (!isText(config.default_branch)) throw new InputError('factory/config.json has no default_branch');
  const commands = Object.fromEntries(COMMAND_KEYS.map((k) => [k, isString(config.commands?.[k]) ? config.commands[k] : '']));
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

  // C6 new permission rules. A template deny rule that would hide a tracked file stays out here too.
  const runner = { typecheck: config.commands?.typecheck ?? '' };
  const patterns = commandList(config.commands?.test_targeted);
  const { settings } = renderSettings({ ...commands, ...runner }, config.default_branch, { patterns, tracked: trackedFiles(p.root), context7: config.context7?.enabled === true });
  ops.push(mergeJson(p, '.claude/settings.json', (existing) => mergeSettings(existing, settings)));

  // C7 missing config keys. A key the project has keeps its value.
  const template = fillJson(
    pluginJson('templates/config.json'),
    { GIT_HOST: config.git_host ?? '', GIT_HOST_URL: '', DEFAULT_BRANCH: config.default_branch, ...commandValues(commands) },
    'templates/config.json',
  );
  // A project from before the gate evidence records has PRs whose gate no hook recorded, so it keeps the ticket's text.
  const keepTicketGate = config.merge?.gate_evidence === undefined;
  if (keepTicketGate) template.merge = { ...template.merge, gate_evidence: 'ticket' };
  // A project from before assume-and-flag keeps its sessions asking until a person picks a mode.
  const keepAsking = !('assumptions' in config);
  if (keepAsking) template.assumptions = 'ask';
  ops.push(mergeJson(p, 'factory/config.json', (existing) => addMissing(existing, template)));
  const notes = [];
  if (!('session_bash' in config) && config.sandbox !== false) notes.push(SESSION_BASH_NOTE);
  if (keepTicketGate) notes.push(GATE_EVIDENCE_NOTE);
  if (keepAsking) notes.push(ASSUMPTIONS_NOTE);
  if (!('confine_tests' in config)) notes.push(CONFINE_NOTE);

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
  if (p.exists('factory/memory.md')) notes.push('factory/memory.md exists: split it into topic notes (section C step 9).');
  return { ops, notes };
}

// ---------- main ----------

function parseArgs(argv) {
  const args = { mode: 'init', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (['--root', '--facts', '--mode', '--doctor'].includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`option ${arg} needs a value`);
      args[arg.slice(2)] = value;
      i += 1;
    } else throw new UsageError(`unknown argument "${arg}"`);
  }
  if (args.help) return args;
  if (!args.root) throw new UsageError('missing --root');
  if (!['init', 'upgrade'].includes(args.mode)) throw new UsageError(`--mode must be init or upgrade, not "${args.mode}"`);
  if (args.mode === 'init' && !args.facts && !args.doctor) throw new UsageError('missing --facts: init needs the confirmed facts, or --doctor with the doctor output');
  if (args.mode === 'upgrade' && (args.facts || args.doctor)) throw new UsageError('upgrade takes no --facts and no --doctor: it reads factory/config.json');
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
  const doctor = args.doctor ? readDoctor(resolve(args.doctor)) : null;
  const { ops, notes } =
    args.mode === 'init'
      ? planInit(p, readFacts(args.facts ? resolve(args.facts) : null, pluginJson('templates/config.json'), doctor), version, doctor)
      : planUpgrade(p, version);
  const counts = {};
  for (const op of ops) {
    if (op.apply && !args.dryRun) op.apply();
    console.log(`${op.verb} ${op.rel}`);
    counts[op.verb] = (counts[op.verb] ?? 0) + 1;
  }
  for (const note of notes) console.log(`render: ${note}`);
  const summary = ['created', 'updated', 'merged', 'kept', 'deleted', 'proposed'].filter((v) => counts[v]).map((v) => `${counts[v]} ${v}`);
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
