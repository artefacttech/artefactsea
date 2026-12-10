import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const root = join(import.meta.dirname, '..');
const script = join(root, 'templates', 'story-check.mjs');
const template = readFileSync(join(root, 'templates', 'story.md'), 'utf8');

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OTHER = 'ffffffffffffffffffffffffffffffffffffffff';

function folder() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'orca-story-')));
}

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function check(...args) {
  const r = spawnSync('node', [script, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function round(n, o = {}) {
  const lines = [`### Round ${n}`];
  if (o.head !== null) lines.push(`Head: ${o.head ?? HEAD}`);
  lines.push(`- reviewer: ${o.reviewer ?? 'PASS'}`, `- security: ${o.security ?? 'PASS'}`, `- qa: ${o.qa ?? 'PASS'}`);
  lines.push('Criteria:', '- AC1: test/export.test.js "exports a row"', `- po: ${o.po ?? 'ACCEPT'}`);
  if (o.ci !== null) lines.push(`- ci: ${o.ci ?? 'PASS'}`);
  if (o.findings?.length) lines.push('Findings:', ...o.findings);
  else lines.push('Findings: none');
  return lines.join('\n');
}

// Builds a story from the shipped template, so the tests follow the template's fields and sections.
function story(fields = {}, sections = {}) {
  const f = {
    key: 'PROJ-1',
    title: 'Export the list',
    line: 'small',
    status: 'ready',
    base: 'origin/main',
    branch: `agent/${fields.key ?? 'PROJ-1'}-export`,
    created: '2026-12-10T08:00:00Z',
    ...fields,
  };
  let text = template;
  for (const [k, v] of Object.entries(f)) {
    const re = new RegExp(`^${k}:.*$`, 'm');
    assert.match(text, re, `the template has the field ${k}`);
    text = text.replace(re, `${k}: ${v}`);
  }
  const s = {
    'Acceptance criteria': '- [ ] AC1: The export holds one row per item.\n- [ ] AC2: An empty list exports the header only.',
    'Gate results': '',
    ...sections,
  };
  for (const [name, body] of Object.entries(s)) {
    const re = new RegExp(`(^## ${name}\\n)[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm');
    assert.match(text, re, `the template has the section ${name}`);
    text = text.replace(re, (_, h) => `${h}${body}\n\n`);
  }
  return text;
}

function storyFile(fields, sections) {
  const dir = folder();
  write(dir, { 'story.md': story(fields, sections) });
  return join(dir, 'story.md');
}

function stories(map) {
  const dir = folder();
  for (const [key, fields] of Object.entries(map)) write(dir, { [`${key}/story.md`]: story({ key, ...fields }) });
  return dir;
}

const atGate = { status: 'qc-gate', pr: '12', head: HEAD };

// Rule 1: the file parses.

test('a story with valid fields is allowed', () => {
  const r = check(storyFile());
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^allowed/);
});

test('the unfilled template is refused with one reason per broken field', () => {
  const r = check(join(root, 'templates', 'story.md'));
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: line /);
  assert.match(r.out, /refused: status /);
});

test('a file without frontmatter is a parse error', () => {
  const dir = folder();
  write(dir, { 'story.md': '## Request\nno frontmatter\n' });
  const r = check(join(dir, 'story.md'));
  assert.equal(r.code, 2);
  assert.match(r.err, /frontmatter/);
});

test('a missing story file is a usage error', () => {
  assert.equal(check(join(folder(), 'none.md')).code, 2);
});

test('no story path, an unknown flag, an unknown status and an unknown action are usage errors', () => {
  const file = storyFile();
  assert.equal(check().code, 2);
  assert.equal(check(file, '--nope').code, 2);
  assert.equal(check(file, '--to', 'shipped').code, 2);
  assert.equal(check(file, '--action', 'deploy').code, 2);
  assert.equal(check(file, '--limit', 'many').code, 2);
});

test('each broken frontmatter field is refused', () => {
  const cases = [
    [{ key: '' , branch: 'agent/PROJ-1-export' }, /refused: key /],
    [{ line: 'epic' }, /refused: line /],
    [{ status: 'shipped' }, /refused: status /],
    [{ loop_count: '4' }, /refused: loop_count /],
    [{ loop_count: '-1' }, /refused: loop_count /],
    [{ loop_count: 'two' }, /refused: loop_count /],
    [{ loop_count: '1.5' }, /refused: loop_count /],
    [{ branch: 'feature/PROJ-1-export' }, /refused: branch /],
    [{ branch: 'agent/PROJ-2-export' }, /refused: branch /],
    [{ branch: 'agent/PROJ-1-' }, /refused: branch /],
  ];
  for (const [fields, reason] of cases) {
    const r = check(storyFile(fields));
    assert.equal(r.code, 1, JSON.stringify(fields));
    assert.match(r.out, reason, JSON.stringify(fields));
  }
});

test('loop_count 0 and 3 parse', () => {
  assert.equal(check(storyFile({ loop_count: '0' })).code, 0);
  assert.equal(check(storyFile({ loop_count: '3' })).code, 0);
});

// Rule 2: allowed moves.

const MOVES = {
  ready: ['running'],
  running: ['qc-gate', 'needs-human'],
  'qc-gate': ['running', 'pr-open', 'needs-human'],
  'pr-open': ['merged', 'stale', 'running', 'needs-human'],
  stale: ['running', 'qc-gate', 'needs-human', 'merged'],
  'needs-human': ['ready', 'running', 'qc-gate'],
  merged: ['done'],
  done: [],
};
const passed = { 'Gate results': round(1) };

test('every allowed move exits 0 and every other move exits 1', () => {
  for (const from of Object.keys(MOVES)) {
    const file = storyFile({ status: from, pr: '12', head: HEAD }, passed);
    for (const to of Object.keys(MOVES)) {
      const r = check(file, '--to', to);
      const allowed = from === to || MOVES[from].includes(to);
      assert.equal(r.code, allowed ? 0 : 1, `${from} to ${to}: ${r.out}`);
      if (!allowed) assert.match(r.out, new RegExp(`refused: .*${from}.*${to}`), `${from} to ${to}`);
    }
  }
});

test('ready to pr-open is refused', () => {
  const r = check(storyFile({ status: 'ready', pr: '12', head: HEAD }, passed), '--to', 'pr-open');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*ready.*pr-open/);
});

// Rule 3: gate round.

test('a gate round is allowed with pr, head, 2 criteria and loop_count below 3', () => {
  for (const n of ['0', '1', '2']) {
    const r = check(storyFile({ status: 'running', pr: '12', head: HEAD, loop_count: n }), '--action', 'gate-round', '--to', 'qc-gate');
    assert.equal(r.code, 0, r.out);
  }
});

test('round 4 is refused', () => {
  const r = check(storyFile({ status: 'running', pr: '12', head: HEAD, loop_count: '3' }), '--action', 'gate-round');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*loop_count/);
});

test('a gate round without pr or without head is refused', () => {
  const noPr = check(storyFile({ status: 'running', head: HEAD }), '--action', 'gate-round');
  assert.equal(noPr.code, 1);
  assert.match(noPr.out, /refused: pr /);
  const noHead = check(storyFile({ status: 'running', pr: '12' }), '--action', 'gate-round');
  assert.equal(noHead.code, 1);
  assert.match(noHead.out, /refused: head /);
});

test('a gate round needs 2 to 30 acceptance criteria', () => {
  const ac = (n) => Array.from({ length: n }, (_, i) => `- [ ] AC${i + 1}: Result ${i + 1} shows.`).join('\n');
  const run = (body) => check(storyFile({ status: 'running', pr: '12', head: HEAD }, { 'Acceptance criteria': body }), '--action', 'gate-round');
  assert.equal(run(ac(2)).code, 0);
  assert.equal(run(ac(5)).code, 0);
  assert.equal(run(ac(30)).code, 0);
  assert.equal(run('- [x] AC1: Done.\n- [ ] AC2: Open.').code, 0);
  for (const body of [ac(1), ac(31), ac(0), '- [ ] AC1:\n- [ ] AC2:']) {
    const r = run(body);
    assert.equal(r.code, 1, body);
    assert.match(r.out, /refused: .*criteria/);
  }
});

test('a feature gate round is refused while the Plan is the template placeholder', () => {
  const fields = { status: 'running', pr: '12', head: HEAD, line: 'feature' };
  const placeholder = check(storyFile(fields), '--action', 'gate-round');
  assert.equal(placeholder.code, 1);
  assert.match(placeholder.out, /refused: .*Plan/);
  assert.equal(check(storyFile(fields, { Plan: '' }), '--action', 'gate-round').code, 1);
  const planned = check(storyFile(fields, { Plan: '1. Add the export route. Files: src/export.js. Test: export.test.js.\nOpen decisions: none' }), '--action', 'gate-round');
  assert.equal(planned.code, 0, planned.out);
  assert.equal(check(storyFile({ ...fields, line: 'small' }), '--action', 'gate-round').code, 0);
  assert.equal(check(storyFile({ ...fields, line: 'bug' }), '--action', 'gate-round').code, 0);
});

test('a bug story passes a gate round with 1 to 30 criteria', () => {
  const ac = (n) => Array.from({ length: n }, (_, i) => `- [ ] AC${i + 1}: Result ${i + 1} shows.`).join('\n');
  const run = (line, n) => check(storyFile({ status: 'running', pr: '12', head: HEAD, line }, { 'Acceptance criteria': ac(n), Plan: '1. Do it.' }), '--action', 'gate-round');
  assert.equal(run('bug', 1).code, 0);
  assert.equal(run('bug', 30).code, 0);
  for (const n of [0, 31]) {
    const r = run('bug', n);
    assert.equal(r.code, 1, `bug ${n}`);
    assert.match(r.out, /refused: .*criteria.*1 to 30/);
  }
  for (const line of ['small', 'feature']) {
    const r = run(line, 1);
    assert.equal(r.code, 1, line);
    assert.match(r.out, /refused: .*criteria.*2 to 30/);
  }
});

test('--reset-loops lets a needs-human story at loop_count 3 return to running or qc-gate', () => {
  const file = storyFile({ status: 'needs-human', pr: '12', head: HEAD, loop_count: '3' });
  const refused = check(file, '--to', 'qc-gate', '--action', 'gate-round');
  assert.equal(refused.code, 1);
  assert.match(refused.out, /refused: .*loop_count.*--reset-loops/);
  assert.equal(check(file, '--to', 'qc-gate', '--action', 'gate-round', '--reset-loops').code, 0);
  assert.equal(check(file, '--to', 'running', '--reset-loops').code, 0);
});

test('--reset-loops is refused outside the move from needs-human to running or qc-gate', () => {
  const cases = [
    [{ status: 'running', loop_count: '3' }, ['--to', 'qc-gate', '--action', 'gate-round']],
    [{ status: 'qc-gate', loop_count: '3' }, ['--action', 'gate-round']],
    [{ status: 'needs-human', loop_count: '3' }, ['--to', 'ready']],
    [{ status: 'needs-human', loop_count: '3' }, ['--action', 'gate-round']],
  ];
  for (const [fields, args] of cases) {
    const r = check(storyFile({ pr: '12', head: HEAD, ...fields }), ...args, '--reset-loops');
    assert.equal(r.code, 1, JSON.stringify([fields, args]));
    assert.match(r.out, /refused: --reset-loops /);
  }
});

test('two full commits must be equal', () => {
  const near = `${HEAD.slice(0, 39)}9`;
  assert.equal(check(storyFile(atGate, { 'Gate results': round(1, { head: near }) }), '--action', 'merge-gate').code, 1);
  assert.equal(check(storyFile(atGate, passed), '--action', 'merge-gate', '--head', near).code, 1);
});

// Rule 4: merge gate.

test('the merge gate is allowed on a full pass that names the head', () => {
  const file = storyFile(atGate, passed);
  assert.equal(check(file, '--action', 'merge-gate').code, 0);
  assert.equal(check(file, '--action', 'merge-gate', '--head', HEAD).code, 0);
  assert.equal(check(file, '--to', 'pr-open', '--action', 'merge-gate', '--head', HEAD).code, 0);
});

test('the merge gate is refused on a FAIL round', () => {
  for (const o of [{ reviewer: 'FAIL' }, { security: 'FAIL' }, { qa: 'FAIL' }, { po: 'REJECT' }]) {
    const r = check(storyFile(atGate, { 'Gate results': round(1, o) }), '--action', 'merge-gate');
    assert.equal(r.code, 1, JSON.stringify(o));
    assert.match(r.out, new RegExp(`refused: .*${Object.keys(o)[0]}`));
  }
});

test('the merge gate is refused when the round carries the template placeholder verdicts', () => {
  const body = '### Round 1\nHead: ' + HEAD + '\n- reviewer: PASS | FAIL\n- security: PASS | FAIL\n- qa: PASS | FAIL\n- po: ACCEPT | REJECT\n- ci: PASS | FAIL | NONE\nFindings: none';
  assert.equal(check(storyFile(atGate, { 'Gate results': body }), '--action', 'merge-gate').code, 1);
});

test('the merge gate is refused when po has no verdict', () => {
  const body = `### Round 1\nHead: ${HEAD}\n- reviewer: PASS\n- security: PASS\n- qa: PASS\n- ci: PASS\nFindings: none`;
  const r = check(storyFile(atGate, { 'Gate results': body }), '--action', 'merge-gate');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*po/);
});

test('the merge gate accepts ci PASS and ci NONE and refuses ci FAIL', () => {
  assert.equal(check(storyFile(atGate, { 'Gate results': round(1, { ci: 'PASS' }) }), '--action', 'merge-gate').code, 0);
  assert.equal(check(storyFile(atGate, { 'Gate results': round(1, { ci: 'NONE' }) }), '--action', 'merge-gate').code, 0);
  const failed = check(storyFile(atGate, { 'Gate results': round(1, { ci: 'FAIL', findings: ['- [ci] blocker the check "test" failed, run npm test and fix it'] }) }), '--action', 'merge-gate');
  assert.equal(failed.code, 1);
  assert.match(failed.out, /refused: ci is "FAIL".*PASS or NONE/);
  assert.match(failed.out, /refused: .*blocker finding: - \[ci\]/);
});

test('the merge gate is refused on a round without a ci line', () => {
  const r = check(storyFile(atGate, { 'Gate results': round(1, { ci: null }) }), '--action', 'merge-gate');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: ci has no verdict/);
});

test('a SKIPPED round is a failed round, and SKIPPED is valid only with ci FAIL', () => {
  const skipped = { reviewer: 'SKIPPED', security: 'SKIPPED', qa: 'SKIPPED', po: 'SKIPPED' };
  const conflict = check(storyFile(atGate, { 'Gate results': round(1, { ...skipped, ci: 'FAIL', findings: ['- [ci] blocker the PR conflicts with origin/main, rebase on origin/main'] }) }), '--action', 'merge-gate');
  assert.equal(conflict.code, 1);
  assert.match(conflict.out, /refused: reviewer is "SKIPPED"/);
  assert.doesNotMatch(conflict.out, /only with ci FAIL/);
  for (const ci of ['PASS', 'NONE']) {
    const r = check(storyFile(atGate, { 'Gate results': round(1, { ...skipped, ci }) }), '--action', 'merge-gate');
    assert.equal(r.code, 1, ci);
    assert.match(r.out, /refused: .*SKIPPED.*only with ci FAIL/);
  }
  const one = check(storyFile(atGate, { 'Gate results': round(1, { po: 'SKIPPED' }) }), '--action', 'merge-gate');
  assert.equal(one.code, 1);
});

test('the merge gate is refused on a PASS round with a stale head', () => {
  const stale = check(storyFile(atGate, { 'Gate results': round(1, { head: OTHER }) }), '--action', 'merge-gate');
  assert.equal(stale.code, 1);
  assert.match(stale.out, /refused: .*head/i);
  const moved = check(storyFile(atGate, passed), '--action', 'merge-gate', '--head', OTHER);
  assert.equal(moved.code, 1);
  assert.match(moved.out, /refused: .*--head/);
});

test('the merge gate is refused when the round has no Head line or the story has no head', () => {
  const noLine = check(storyFile(atGate, { 'Gate results': round(1, { head: null }) }), '--action', 'merge-gate');
  assert.equal(noLine.code, 1);
  assert.match(noLine.out, /refused: .*Head:/);
  const noField = check(storyFile({ status: 'qc-gate', pr: '12' }, passed), '--action', 'merge-gate');
  assert.equal(noField.code, 1);
});

test('an abbreviated head of 7 or more characters matches the full commit', () => {
  assert.equal(check(storyFile(atGate, { 'Gate results': round(1, { head: HEAD.slice(0, 7) }) }), '--action', 'merge-gate', '--head', HEAD.slice(0, 12)).code, 0);
  assert.equal(check(storyFile(atGate, { 'Gate results': round(1, { head: HEAD.slice(0, 6) }) }), '--action', 'merge-gate').code, 1);
});

test('the merge gate is refused on a round with a major or blocker finding', () => {
  for (const severity of ['major', 'blocker']) {
    const r = check(storyFile(atGate, { 'Gate results': round(1, { findings: [`- [reviewer] ${severity} src/routes.js:31, the handler ignores the filter, apply it`] }) }), '--action', 'merge-gate');
    assert.equal(r.code, 1, severity);
    assert.match(r.out, new RegExp(`refused: .*${severity}`));
  }
  const minor = check(storyFile(atGate, { 'Gate results': round(1, { findings: ['- [reviewer] minor src/routes.js:31, a long name, shorten it'] }) }), '--action', 'merge-gate');
  assert.equal(minor.code, 0, minor.out);
});

test('the merge gate reads the last round only', () => {
  const fixed = `${round(1, { reviewer: 'FAIL', head: OTHER, findings: ['- [reviewer] major a.js:1, wrong, fix'] })}\n\n${round(2)}`;
  assert.equal(check(storyFile(atGate, { 'Gate results': fixed }), '--action', 'merge-gate').code, 0);
  const broken = `${round(1)}\n\n${round(2, { qa: 'FAIL' })}`;
  assert.equal(check(storyFile(atGate, { 'Gate results': broken }), '--action', 'merge-gate').code, 1);
});

test('the merge gate is refused without a round', () => {
  const r = check(storyFile(atGate), '--action', 'merge-gate');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*round/i);
});

test('--to pr-open runs the merge gate rules without --action', () => {
  const r = check(storyFile(atGate, { 'Gate results': round(1, { qa: 'FAIL' }) }), '--to', 'pr-open');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*qa/);
  assert.equal(check(storyFile(atGate, passed), '--to', 'pr-open').code, 0);
});

// Rule 5: batch start.

test('a start is allowed for a ready story and refused for any other status', () => {
  assert.equal(check(storyFile(), '--action', 'start').code, 0);
  const r = check(storyFile({ status: 'running' }), '--action', 'start');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*ready/);
});

test('a start is refused for an unmerged dependency and allowed once it is merged or done', () => {
  for (const [status, code] of [['running', 1], ['pr-open', 1], ['ready', 1], ['merged', 0], ['done', 0]]) {
    const dir = stories({ 'PROJ-1': { depends_on: '[PROJ-2]' }, 'PROJ-2': { status } });
    const r = check(join(dir, 'PROJ-1', 'story.md'), '--action', 'start', '--stories-dir', dir);
    assert.equal(r.code, code, `${status}: ${r.out}`);
    if (code) assert.match(r.out, /refused: .*PROJ-2/);
  }
});

test('a start is refused when a dependency has no story file', () => {
  const dir = stories({ 'PROJ-1': { depends_on: '[PROJ-2, PROJ-9]' }, 'PROJ-2': { status: 'done' } });
  const r = check(join(dir, 'PROJ-1', 'story.md'), '--action', 'start', '--stories-dir', dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*PROJ-9\/story\.md/);
});

test('a start is refused for file overlap with a running or qc-gate story', () => {
  const cases = [
    [{ files_expected: '[src/a.js, src/b.js]' }, { status: 'running', files_expected: '[src/b.js]' }, 1],
    [{ files_expected: '[src/a.js]' }, { status: 'qc-gate', files_changed: '[src/a.js, src/c.js]' }, 1],
    [{ files_expected: '[src/a.js]' }, { status: 'running', files_expected: '[src/c.js]' }, 0],
    [{ files_expected: '[src/a.js]' }, { status: 'pr-open', files_expected: '[src/a.js]' }, 0],
    [{ files_expected: '[src/a.js]' }, { status: 'ready', files_expected: '[src/a.js]' }, 0],
  ];
  for (const [mine, theirs, code] of cases) {
    const dir = stories({ 'PROJ-1': mine, 'PROJ-2': theirs });
    const r = check(join(dir, 'PROJ-1', 'story.md'), '--action', 'start', '--stories-dir', dir);
    assert.equal(r.code, code, `${JSON.stringify(theirs)}: ${r.out}`);
    if (code) assert.match(r.out, /refused: .*PROJ-2.*src\//);
  }
});

test('an exclusive story is refused while another exclusive story runs', () => {
  const run = (mine, theirs) => {
    const dir = stories({ 'PROJ-1': mine, 'PROJ-2': theirs });
    return check(join(dir, 'PROJ-1', 'story.md'), '--action', 'start', '--stories-dir', dir);
  };
  const r = run({ exclusive: 'true' }, { status: 'running', exclusive: 'true' });
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*exclusive.*PROJ-2/);
  assert.equal(run({ exclusive: 'true' }, { status: 'running', exclusive: 'false' }).code, 0);
  assert.equal(run({ exclusive: 'false' }, { status: 'running', exclusive: 'true' }).code, 0);
  assert.equal(run({ exclusive: 'true' }, { status: 'pr-open', exclusive: 'true' }).code, 0);
});

test('a start is refused at the limit', () => {
  const others = { 'PROJ-2': { status: 'running' }, 'PROJ-3': { status: 'qc-gate' }, 'PROJ-4': { status: 'running' }, 'PROJ-5': { status: 'pr-open' } };
  const dir = stories({ 'PROJ-1': {}, ...others });
  const file = join(dir, 'PROJ-1', 'story.md');
  const r = check(file, '--action', 'start', '--stories-dir', dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*3 .*limit/);
  assert.equal(check(file, '--action', 'start', '--stories-dir', dir, '--limit', '4').code, 0);
  assert.equal(check(file, '--action', 'start', '--stories-dir', dir, '--limit', '2').code, 1);
});

test('a start under the limit is allowed', () => {
  const dir = stories({ 'PROJ-1': {}, 'PROJ-2': { status: 'running' }, 'PROJ-3': { status: 'qc-gate' } });
  const r = check(join(dir, 'PROJ-1', 'story.md'), '--action', 'start', '--stories-dir', dir);
  assert.equal(r.code, 0, r.out);
});

// Rule 6: --json.

test('--json prints allowed, reasons and the story fields', () => {
  const ok = check(storyFile({ ...atGate, loop_count: '1' }, passed), '--action', 'merge-gate', '--json');
  assert.equal(ok.code, 0);
  assert.deepEqual(JSON.parse(ok.out), { allowed: true, reasons: [], story: { key: 'PROJ-1', status: 'qc-gate', line: 'small', loop_count: 1, head: HEAD } });
  const no = check(storyFile({ status: 'ready' }), '--to', 'pr-open', '--json');
  assert.equal(no.code, 1);
  const body = JSON.parse(no.out);
  assert.equal(body.allowed, false);
  assert.ok(body.reasons.length >= 2, 'one reason per broken rule');
  assert.equal(body.story.status, 'ready');
});

// --record: the only file the script writes.

test('--record appends one JSON line per check and the story file stays unchanged', () => {
  const file = storyFile();
  const before = readFileSync(file, 'utf8');
  const log = join(folder(), 'checks.jsonl');
  check(file, '--to', 'running', '--record', log);
  check(file, '--to', 'pr-open', '--record', log);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].allowed, true);
  assert.equal(lines[0].to, 'running');
  assert.equal(lines[1].allowed, false);
  assert.equal(lines[1].key, 'PROJ-1');
  assert.ok(lines[1].reasons.length > 0);
  assert.equal(readFileSync(file, 'utf8'), before);
});

// memcheck: project memory.

const NOTE = (topic, lines, sources = '[PROJ-102]') => `---\ntype: memory\ntopic: ${topic}\nupdated: 2026-12-08\nsources: ${sources}\n---\n# ${topic}\n\n${lines.join('\n')}\n`;

function memory(files) {
  const dir = folder();
  write(dir, files);
  return dir;
}

test('memcheck passes on notes that INDEX.md lists and whose rule lines end with a story key', () => {
  const dir = memory({
    'INDEX.md': '# Agent memory\n\n- [[currency]]: conversion rules\n- [[decisions]]: answers to questions stories met\n',
    'currency.md': NOTE('currency', ['- Convert SGD receipts to IDR at the receipt date. Learned in PROJ-102.', '- Store the original currency. Learned in PROJ-102 and PROJ-107.'], '[PROJ-102, PROJ-107]'),
    'decisions.md': NOTE('decisions', ['- Export page size: 20 rows. Unreviewed: follow it, and flag it again. Assumed in PROJ-102.']),
  });
  const r = check('--action', 'memcheck', '--memory-dir', dir);
  assert.equal(r.code, 0, r.out + r.err);
});

test('memcheck passes on an empty memory folder with its INDEX.md', () => {
  assert.equal(check('--action', 'memcheck', '--memory-dir', memory({ 'INDEX.md': '# Agent memory\n' })).code, 0);
});

test('memcheck fails when a note is missing from INDEX.md', () => {
  const dir = memory({ 'INDEX.md': '# Agent memory\n', 'currency.md': NOTE('currency', ['- Convert at the receipt date. Learned in PROJ-102.']) });
  const r = check('--action', 'memcheck', '--memory-dir', dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*currency.*INDEX\.md/);
});

test('memcheck fails when INDEX.md lists a missing note', () => {
  const dir = memory({ 'INDEX.md': '- [[currency]]: conversion rules\n' });
  const r = check('--action', 'memcheck', '--memory-dir', dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: .*INDEX\.md.*currency/);
});

test('memcheck fails when a rule line has no source key', () => {
  const dir = memory({
    'INDEX.md': '- [[currency]]: conversion rules\n',
    'currency.md': NOTE('currency', ['- Convert at the receipt date. Learned in PROJ-102.', '- Store the original currency.']),
  });
  const r = check('--action', 'memcheck', '--memory-dir', dir, '--json');
  assert.equal(r.code, 1);
  const body = JSON.parse(r.out);
  assert.equal(body.reasons.length, 1);
  assert.match(body.reasons[0], /currency\.md:10.*source/);
});

test('memcheck fails when INDEX.md is missing or a note lacks its frontmatter', () => {
  const noIndex = check('--action', 'memcheck', '--memory-dir', memory({ 'currency.md': NOTE('currency', ['- Convert. Learned in PROJ-102.']) }));
  assert.equal(noIndex.code, 1);
  assert.match(noIndex.out, /refused: .*INDEX\.md/);
  const bare = check('--action', 'memcheck', '--memory-dir', memory({ 'INDEX.md': '- [[currency]]: rules\n', 'currency.md': '# Currency\n\n- Convert. Learned in PROJ-102.\n' }));
  assert.equal(bare.code, 1);
  assert.match(bare.out, /refused: .*currency\.md.*frontmatter/);
});

test('memcheck without --memory-dir or with a missing folder is a usage error', () => {
  assert.equal(check('--action', 'memcheck').code, 2);
  assert.equal(check('--action', 'memcheck', '--memory-dir', join(folder(), 'none')).code, 2);
});

test('the limit counts only the stories named in --among', () => {
  const dir = stories({ 'PROJ-1': {}, 'PROJ-2': { status: 'running' }, 'PROJ-3': { status: 'qc-gate' }, 'PROJ-4': { status: 'running' } });
  const file = join(dir, 'PROJ-1', 'story.md');
  assert.equal(check(file, '--action', 'start', '--stories-dir', dir, '--limit', '2').code, 1);
  assert.equal(check(file, '--action', 'start', '--stories-dir', dir, '--limit', '2', '--among', 'PROJ-1,PROJ-4').code, 0);
  assert.equal(check(file, '--action', 'start', '--stories-dir', dir, '--limit', '2', '--among', 'PROJ-1,PROJ-2,PROJ-4').code, 1);
});

test('a sibling note without frontmatter is no story and blocks no start', () => {
  const dir = stories({ 'PROJ-1': {} });
  mkdirSync(join(dir, 'OLD-1'));
  writeFileSync(join(dir, 'OLD-1', 'story.md'), '# OLD-1: an older note\n\nNo frontmatter here.\n');
  assert.equal(check(join(dir, 'PROJ-1', 'story.md'), '--action', 'start', '--stories-dir', dir).code, 0);
});

// The base branch and the story branch on origin.

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// A main checkout with origin/main and a second branch origin/dev-ana, and a story file under .agent-out/.
function checkout(fields = {}, sections = {}) {
  const dir = folder();
  const origin = join(dir, 'origin.git');
  const main = join(dir, 'main');
  mkdirSync(origin);
  mkdirSync(main);
  git(origin, 'init', '--bare', '-q', '-b', 'main');
  git(main, 'init', '-q', '-b', 'main');
  write(main, { 'a.txt': 'a\n', '.gitignore': '.agent-out/\n' });
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'remote', 'add', 'origin', origin);
  git(main, 'push', '-q', 'origin', 'main', 'main:dev-ana');
  write(main, { '.agent-out/PROJ-1/story.md': story(fields, sections) });
  const push = (branch, from = 'origin/main') => {
    git(main, 'checkout', '-q', '-B', 'tmp', from);
    write(main, { [`${branch.replace(/\W/g, '-')}.txt`]: 'x\n' });
    git(main, 'add', '.');
    git(main, 'commit', '-q', '-m', 'work');
    git(main, 'push', '-q', 'origin', `tmp:${branch}`);
    git(main, 'checkout', '-q', 'main');
  };
  return { main, file: join(main, '.agent-out', 'PROJ-1', 'story.md'), push };
}

test('a start and a gate round are refused while base is empty or a placeholder', () => {
  for (const base of ['', '<base>']) {
    const start = check(storyFile({ base }), '--action', 'start');
    assert.equal(start.code, 1);
    assert.match(start.out, /refused: base is ".*": set it to the base branch the user named, else to the upstream .*@\{upstream\}.*doctor/);
    const gate = check(storyFile({ base, status: 'running', pr: '12', head: HEAD }), '--to', 'qc-gate', '--action', 'gate-round');
    assert.equal(gate.code, 1);
    assert.match(gate.out, /refused: base is /);
  }
  assert.equal(check(storyFile({ base: 'origin/dev-ana' }), '--action', 'start').code, 0);
});

test('the template leaves base empty, so no story starts on a default branch', () => {
  assert.match(template, /^base:$/m);
});

test('a start is refused when origin has the story branch with commits from another run', () => {
  const c = checkout();
  assert.equal(check(c.file, '--action', 'start').code, 0);
  c.push('agent/PROJ-1-export');
  const r = check(c.file, '--action', 'start');
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: branch origin\/agent\/PROJ-1-export already exists with 1 commit ahead of origin\/main from another story run: pick another key prefix/);
});

test('the branch rule compares with the story base, and a branch level with the base passes', () => {
  const c = checkout({ base: 'origin/dev-ana' });
  git(c.main, 'push', '-q', 'origin', 'origin/dev-ana:refs/heads/agent/PROJ-1-export');
  git(c.main, 'fetch', '-q', 'origin');
  assert.equal(check(c.file, '--action', 'start').code, 0);
  c.push('agent/PROJ-1-export', 'origin/dev-ana');
  assert.match(check(c.file, '--action', 'start').out, /1 commit ahead of origin\/dev-ana/);
});

test('the branch rule passes for another branch name, and for a base git cannot resolve it refuses', () => {
  const c = checkout();
  c.push('agent/PROJ-12-export');
  c.push('agent/PROJ-1-other');
  assert.equal(check(c.file, '--action', 'start').code, 0);
  const d = checkout({ base: 'origin/gone' });
  d.push('agent/PROJ-1-export');
  assert.match(check(d.file, '--action', 'start').out, /cannot be compared with the base origin\/gone/);
});

test('a story that already started its coder keeps its own branch', () => {
  for (const [fields, sections] of [
    [{ dispatches: '{agent-PROJ-1: ctx_3}' }, {}],
    [{ pr: '12', head: HEAD }, {}],
    [{}, { Steps: '- code started 2026-12-10T08:00:00Z dispatch ctx_3' }],
  ]) {
    const c = checkout(fields, sections);
    c.push('agent/PROJ-1-export');
    assert.equal(check(c.file, '--action', 'start').code, 0, JSON.stringify(fields));
  }
  const other = checkout({ dispatches: '{design-PROJ-1: ctx_1, agent-PROJ-12: ctx_2}' });
  other.push('agent/PROJ-1-export');
  assert.equal(check(other.file, '--action', 'start').code, 1);
});

test('the branch rule reads local refs only: it changes nothing in the checkout', () => {
  const c = checkout();
  c.push('agent/PROJ-1-export');
  const before = git(c.main, 'for-each-ref');
  check(c.file, '--action', 'start');
  assert.equal(git(c.main, 'for-each-ref'), before);
  assert.equal(git(c.main, 'status', '--porcelain', '--untracked-files=no'), '');
});
