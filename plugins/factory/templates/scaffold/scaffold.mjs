#!/usr/bin/env node
// Writes the layout of the code standard for one language profile into a repository.
// It never overwrites a file. Each file prints as `created <path>` or `kept <path>`.
// Node 18 or later, no packages.
//
// node scaffold.mjs --root <dir> --profile <typescript|python|java|go> --product <prod>
//   --package <name> --deployable <name> [--feature <name>] [--single-service] [--dry-run]

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATES = dirname(fileURLToPath(import.meta.url));
const PROFILES = ['typescript', 'python', 'java', 'go'];
const DRAFT_PROFILES = ['java', 'go'];
const USAGE =
  'usage: node scaffold.mjs --root <dir> --profile <typescript|python|java|go> --product <prod> ' +
  '--package <name> --deployable <name> [--feature <name>] [--single-service] [--dry-run]';

const PRODUCT_RE = /^[a-z][a-z0-9]{1,15}$/;
const KEBAB_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const DEPLOYABLE_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;
const DEFAULT_FEATURE = 'items';

// Top-level folders of the standard layout. A package may not take one of these names.
const RESERVED_PACKAGES = new Set([
  'contracts', 'db', 'docs', 'factory', 'frontend', 'local', 'node_modules', 'scripts', 'src', 'tests', 'vendor',
]);

// A feature becomes a Python, Java or Go package name, so it may not be a keyword of those languages.
const KEYWORDS = new Set([
  'abstract', 'and', 'as', 'assert', 'async', 'await', 'boolean', 'break', 'byte', 'case', 'catch', 'chan',
  'char', 'class', 'const', 'continue', 'def', 'default', 'defer', 'del', 'do', 'double', 'elif', 'else',
  'enum', 'except', 'extends', 'fallthrough', 'false', 'final', 'finally', 'float', 'for', 'from', 'func',
  'global', 'go', 'goto', 'if', 'implements', 'import', 'in', 'instanceof', 'int', 'interface', 'is',
  'lambda', 'long', 'map', 'native', 'new', 'none', 'nonlocal', 'not', 'null', 'or', 'package', 'pass',
  'private', 'protected', 'public', 'raise', 'range', 'return', 'select', 'short', 'static', 'strictfp',
  'struct', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'try',
  'type', 'var', 'void', 'volatile', 'while', 'with', 'yield',
]);

// Start file of the first deployable, relative to the package folder.
const ENTRYPOINTS = {
  typescript: (v) => `src/entrypoints/${v.DEPLOYABLE}/main.ts`,
  python: (v) => `src/${v.IMPORT_ROOT}/entrypoints/${v.DEPLOYABLE_SNAKE}/main.py`,
  java: (v) => `src/entrypoints/${v.DEPLOYABLE}/Main.java`,
  go: (v) => `src/entrypoints/${v.DEPLOYABLE}/main.go`,
};

// Template file names that cannot keep their real name inside the plugin.
const RENAMES = { gitignore: '.gitignore' };

// Files that read contracts/ inside the repository. A single-service repository gets its
// contracts, test vectors included, from a pinned package (section 11), so it skips them.
const MONOREPO_ONLY = [/^contracts\//, /^tests\/unit\/[^/]*vectors[^/]*$/];

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = new Set(['single-service', 'dry-run']);
  const options = new Set(['root', 'profile', 'product', 'package', 'deployable', 'feature']);
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new UsageError(`unexpected argument "${arg}"`);
    const name = arg.slice(2);
    if (flags.has(name)) {
      args[name] = true;
      continue;
    }
    if (!options.has(name)) throw new UsageError(`unknown option "${arg}"`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`option ${arg} needs a value`);
    args[name] = value;
    i += 1;
  }
  return args;
}

function deployableKind(name, prod) {
  if (name.startsWith('job-')) return 'job';
  if (name.endsWith('-stub')) return 'stub';
  if (name.startsWith(`${prod}-`)) return 'service';
  throw new UsageError(
    `deployable "${name}" has no role prefix: name a service ${prod}-<name>, ` +
      'a job job-<name>, or a stub <source>-stub',
  );
}

function snake(value) {
  return value.replaceAll('-', '_');
}

function resolveValues(args) {
  for (const name of ['root', 'profile', 'product', 'package', 'deployable']) {
    if (!args[name]) throw new UsageError(`missing --${name}`);
  }
  const profile = args.profile;
  if (!PROFILES.includes(profile)) {
    throw new UsageError(`profile "${profile}" is not one of ${PROFILES.join(', ')}`);
  }
  const prod = args.product;
  if (!PRODUCT_RE.test(prod)) {
    throw new UsageError(
      `product code "${prod}" is invalid: use 2 to 16 lowercase letters or digits, starting with a letter (${PRODUCT_RE.source})`,
    );
  }
  const pkg = args.package;
  if (!KEBAB_RE.test(pkg) || pkg.length > 32) {
    throw new UsageError(
      `package "${pkg}" is invalid: use lowercase kebab-case of at most 32 characters, named by role, such as backend`,
    );
  }
  if (RESERVED_PACKAGES.has(pkg)) {
    throw new UsageError(`package "${pkg}" is a top-level folder of the layout: name the package by role, such as backend`);
  }
  const deployable = args.deployable;
  if (!DEPLOYABLE_RE.test(deployable)) {
    throw new UsageError(
      `deployable "${deployable}" is invalid: use kebab-case with two words or more, such as ${prod}-api`,
    );
  }
  const kind = deployableKind(deployable, prod);
  const featureArg = args.feature ?? DEFAULT_FEATURE;
  if (!KEBAB_RE.test(featureArg)) {
    throw new UsageError(`feature "${featureArg}" is invalid: use lowercase kebab-case, such as data-requests`);
  }
  // TypeScript folders are kebab-case. Python, Java and Go need importable names: snake_case.
  const feature = profile === 'typescript' ? featureArg : snake(featureArg);
  if (KEYWORDS.has(feature)) {
    throw new UsageError(`feature "${featureArg}" is a keyword in Python, Java or Go: pick another name`);
  }
  const single = Boolean(args['single-service']);
  const values = {
    PROD: prod,
    PROD_UPPER: prod.toUpperCase(),
    PACKAGE: pkg,
    DEPLOYABLE: deployable,
    DEPLOYABLE_SNAKE: snake(deployable),
    FEATURE: feature,
    IMPORT_ROOT: `${prod}_${snake(pkg)}`,
    PACKAGE_PATH: single ? '.' : pkg,
    LANGUAGE: profile,
    LAYOUT: single ? 'single-service' : 'monorepo',
    KIND: kind,
    CONTRACTS_VERSION: single ? '0.1.0' : '',
  };
  const entry = ENTRYPOINTS[profile](values);
  values.ENTRYPOINT = single ? entry : `${pkg}/${entry}`;
  return { root: resolve(args.root), profile, single, dryRun: Boolean(args['dry-run']), values };
}

function listFiles(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(join(dir, entry.name), rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

function render(text, values, where) {
  const out = text.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (!(key in values)) throw new Error(`unknown placeholder ${match} in ${where}`);
    return values[key];
  });
  if (out.includes('{{')) throw new Error(`unreplaced "{{" in ${where}`);
  return out;
}

function renderPath(rel, values) {
  const parts = render(rel, values, `the path ${rel}`).split('/');
  const last = parts.length - 1;
  parts[last] = RENAMES[parts[last]] ?? parts[last];
  return parts.join('/');
}

// Every file the scaffold writes: { target, source }, sorted by target.
function plan({ profile, single, values }) {
  const sources = [
    { dir: join(TEMPLATES, 'common'), base: '' },
    { dir: join(TEMPLATES, profile, 'root'), base: '' },
    { dir: join(TEMPLATES, profile, 'package'), base: single ? '' : values.PACKAGE },
  ];
  const files = new Map();
  for (const { dir, base } of sources) {
    for (const rel of listFiles(dir)) {
      if (single && MONOREPO_ONLY.some((re) => re.test(rel))) continue;
      const path = renderPath(rel, values);
      const target = base ? `${base}/${path}` : path;
      if (files.has(target)) throw new Error(`two templates write ${target}`);
      files.set(target, join(dir, rel));
    }
  }
  return [...files.entries()]
    .map(([target, source]) => ({ target, source }))
    .sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
}

function main(argv) {
  let options;
  try {
    const args = parseArgs(argv);
    if (args.help) {
      console.log(USAGE);
      return 0;
    }
    options = resolveValues(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`scaffold: ${error.message}`);
    console.error(USAGE);
    return 2;
  }
  const { root, profile, dryRun, values } = options;
  // Render every missing file before writing any, so a template error writes nothing.
  const files = plan(options).map(({ target, source }) => {
    const dest = join(root, target);
    if (existsSync(dest)) return { target, dest, content: null };
    return { target, dest, content: render(readFileSync(source, 'utf8'), values, source) };
  });
  let created = 0;
  let kept = 0;
  for (const { target, dest, content } of files) {
    if (content === null) {
      console.log(`kept ${target}`);
      kept += 1;
      continue;
    }
    if (!dryRun) {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, { flag: 'wx' });
    }
    console.log(`created ${target}`);
    created += 1;
  }
  const note = dryRun ? ' (dry run: nothing written)' : '';
  console.log(`scaffold: ${created} created, ${kept} kept${note}`);
  if (DRAFT_PROFILES.includes(profile)) {
    console.log(`scaffold: ${profile} is a draft profile. Its standard checks print warnings and never fail a gate.`);
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`scaffold: ${error.message}`);
  process.exitCode = 1;
}
