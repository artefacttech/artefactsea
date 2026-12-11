import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const script = join(import.meta.dirname, '..', 'templates', 'waves.mjs');

function tickets(map) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-waves-')));
  for (const [key, f] of Object.entries(map)) {
    const lines = ['---', `key: ${key}`, `depends_on: [${(f.deps ?? []).join(', ')}]`, `files_expected: [${(f.files ?? []).join(', ')}]`];
    if (f.exclusive) lines.push('exclusive: true');
    if (f.status) lines.push(`status: ${f.status}`);
    lines.push('---', '', '## Request', 'x');
    writeFileSync(join(dir, `${key}.md`), lines.join('\n'));
  }
  return dir;
}

function run(...args) {
  const r = spawnSync('node', [script, ...args, '--json'], { encoding: 'utf8' });
  return { code: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}

test('independent tickets with distinct files share a wave', () => {
  const r = run(tickets({ 'T-1': { files: ['a.py'] }, 'T-2': { files: ['b.py'] }, 'T-3': { deps: ['T-1', 'T-2'], files: ['c.py'] } }));
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.waves, [['T-1', 'T-2'], ['T-3']]);
});

test('a shared file holds the later ticket back, with the reason', () => {
  const r = run(tickets({ 'T-1': { files: ['main.py', 'a.py'] }, 'T-2': { files: ['main.py', 'b.py'] } }));
  assert.deepEqual(r.json.waves, [['T-1'], ['T-2']]);
  assert.deepEqual(r.json.held, [{ key: 'T-2', wave: 1, reason: 'shares main.py with T-1' }]);
});

test('a file named by 3 or more tickets is reported as hot', () => {
  const r = run(tickets({ 'T-1': { files: ['page.html'] }, 'T-2': { deps: ['T-1'], files: ['page.html'] }, 'T-3': { deps: ['T-2'], files: ['page.html'] } }));
  assert.deepEqual(r.json.hot, [{ file: 'page.html', tickets: ['T-1', 'T-2', 'T-3'] }]);
});

test('exclusive tickets and the limit split a wave', () => {
  const excl = run(tickets({ 'T-1': { files: ['a'], exclusive: true }, 'T-2': { files: ['b'], exclusive: true }, 'T-3': { files: ['c'] } }));
  assert.deepEqual(excl.json.waves, [['T-1', 'T-3'], ['T-2']]);
  const capped = spawnSync('node', [script, tickets({ 'T-1': {}, 'T-2': {}, 'T-3': {} }), '--limit', '2', '--json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(capped.stdout).waves, [['T-1', 'T-2'], ['T-3']]);
});

test('finished stories and keys outside the set count as done', () => {
  const r = run(tickets({ 'T-1': { status: 'done' }, 'T-2': { deps: ['T-1', 'X-9'] } }));
  assert.deepEqual(r.json.waves, [['T-2']]);
  assert.match(r.json.outside[0], /T-2 depends on X-9, which is not in this set/);
});

test('a dependency cycle exits 1 and names the tickets', () => {
  const r = run(tickets({ 'T-1': { deps: ['T-2'] }, 'T-2': { deps: ['T-1'] } }));
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.cycle, ['T-1', 'T-2']);
});

test('reads story files one folder down, as in .agent-out', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-waves-')));
  for (const k of ['P-1', 'P-2']) {
    mkdirSync(join(dir, k));
    writeFileSync(join(dir, k, 'story.md'), `---\nkey: ${k}\ndepends_on: []\nfiles_expected: [${k}.js]\n---\n`);
  }
  assert.deepEqual(run(dir).json.waves, [['P-1', 'P-2']]);
});

test('text output names the waves, the held tickets and the hot files', () => {
  const dir = tickets({ 'T-1': { files: ['x'] }, 'T-2': { files: ['x'] }, 'T-3': { files: ['x'] } });
  const r = spawnSync('node', [script, dir], { encoding: 'utf8' });
  assert.match(r.stdout, /waves: 3 for 3 tickets/);
  assert.match(r.stdout, /T-2 from wave 1: shares x with T-1/);
  assert.match(r.stdout, /hot files \(named by 3 or more tickets\):\n {2}x: T-1, T-2, T-3/);
});
