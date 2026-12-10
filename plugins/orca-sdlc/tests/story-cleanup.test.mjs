import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const root = join(import.meta.dirname, '..');
const script = join(root, 'templates', 'story-cleanup.mjs');
const template = readFileSync(join(root, 'templates', 'story.md'), 'utf8');
const HELD_OUT = 'test("export", () => {});\n';

function folder() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-')));
}

function write(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// A bare origin, a main checkout with one pushed commit and the story folder, and a helper that adds story worktrees.
function project(status = 'done') {
  const dir = folder();
  const origin = join(dir, 'origin.git');
  const main = join(dir, 'main');
  mkdirSync(origin);
  git(origin, 'init', '--bare', '-q', '-b', 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  write(join(main, '.gitignore'), '.agent-out/\n');
  write(join(main, 'a.txt'), 'a\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'remote', 'add', 'origin', origin);
  git(main, 'push', '-q', '-u', 'origin', 'main');
  const story = join(main, '.agent-out', 'PROJ-1', 'story.md');
  write(story, template.replace(/^key:.*$/m, 'key: PROJ-1').replace(/^status:.*$/m, `status: ${status}`).replace(/^branch:.*$/m, 'branch: agent/PROJ-1-export'));
  write(join(main, '.agent-out', 'PROJ-1', 'acceptance.test.js'), HELD_OUT);
  const rows = [{ path: main, isMainWorktree: true }];
  const add = (name) => {
    const path = join(dir, 'workspaces', name);
    git(main, 'worktree', 'add', '-q', '-b', `wt/${name}`, path, 'origin/main');
    rows.push({ path, isMainWorktree: false });
    return path;
  };
  const view = (...args) => {
    const list = join(dir, 'worktrees.json');
    writeFileSync(list, JSON.stringify({ ok: true, result: { worktrees: rows } }));
    const r = spawnSync('node', [script, story, '--worktrees', list, ...args], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
  };
  return { dir, main, story, add, view, rows };
}

test('a clean, pushed worktree of the story gets its orca worktree rm command, without --force', () => {
  const p = project();
  const path = p.add('design-PROJ-1');
  const r = p.view('--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json().kept, []);
  assert.deepEqual(r.json().remove.map((w) => w.command), [`orca worktree rm --worktree "path:${path}" --json`]);
});

test('every worker name of the story is listed, and no other worktree is', () => {
  const p = project();
  const mine = ['design-PROJ-1', 'qa-PROJ-1-write', 'agent-PROJ-1', 'agent-PROJ-1-fix-2', 'gate-PROJ-1-1', 'gate-PROJ-1-3', 'retro-PROJ-1', 'story-PROJ-1'];
  const others = ['design-PROJ-12', 'gate-PROJ-12-1', 'agent-PROJ-10', 'feature-x', 'agent-PROJ-1-notes', 'retro-PROJ-11'];
  for (const name of [...mine, ...others]) p.add(name);
  const j = p.view('--json').json();
  assert.deepEqual(j.remove.map((w) => w.name).sort(), [...mine].sort());
  assert.deepEqual(j.kept, []);
});

test('the main checkout is never listed, even under a story worker name', () => {
  const p = project();
  p.rows[0].path = p.main;
  p.rows.push({ path: join(p.dir, 'story-PROJ-1'), isMainWorktree: true });
  assert.deepEqual(p.view('--json').json(), { key: 'PROJ-1', remove: [], kept: [] });
  assert.match(p.view().out, /no worktree of this story is on disk/);
});

test('a worktree with an uncommitted file is kept and printed', () => {
  const p = project();
  const path = p.add('agent-PROJ-1');
  write(join(path, 'src', 'new.js'), 'x\n');
  const j = p.view('--json').json();
  assert.deepEqual(j.remove, []);
  assert.equal(j.kept[0].name, 'agent-PROJ-1');
  assert.match(j.kept[0].reason, /1 uncommitted file \(src\/new\.js\)/);
  assert.match(p.view().out, /kept:\n- agent-PROJ-1 at .*: 1 uncommitted file/);
});

test('a worktree with a changed tracked file is kept', () => {
  const p = project();
  const path = p.add('retro-PROJ-1');
  write(join(path, 'a.txt'), 'changed\n');
  assert.match(p.view('--json').json().kept[0].reason, /uncommitted/);
});

test('a worktree with an unpushed commit is kept, and removed once the commit is pushed', () => {
  const p = project();
  const path = p.add('agent-PROJ-1');
  write(join(path, 'b.txt'), 'b\n');
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'work');
  assert.match(p.view('--json').json().kept[0].reason, /1 unpushed commit/);
  git(path, 'push', '-q', 'origin', 'HEAD:refs/heads/agent/PROJ-1-export');
  const j = p.view('--json').json();
  assert.deepEqual(j.kept, []);
  assert.equal(j.remove[0].name, 'agent-PROJ-1');
});

test('a qa or gate worktree whose only untracked files are saved copies of the held-out tests is removed with --force', () => {
  const p = project();
  const qa = p.add('qa-PROJ-1-write');
  const gate = p.add('gate-PROJ-1-1');
  write(join(qa, 'qa', 'PROJ-1', 'export.test.js'), HELD_OUT);
  write(join(gate, 'qa', 'PROJ-1', 'export.test.js'), HELD_OUT);
  const j = p.view('--json').json();
  assert.deepEqual(j.kept, []);
  for (const w of j.remove) assert.match(w.command, /^orca worktree rm --worktree "path:[^"]+" --force --json$/);
  assert.match(p.view().out, /copies of the held-out tests saved in \.agent-out\/PROJ-1\//);
});

test('a held-out test that differs from the saved copy keeps the worktree', () => {
  const p = project();
  const qa = p.add('qa-PROJ-1-write');
  write(join(qa, 'qa', 'PROJ-1', 'export.test.js'), 'test("other", () => {});\n');
  assert.match(p.view('--json').json().kept[0].reason, /uncommitted/);
});

test('the copy rule holds for qa and gate worktrees only, and only under qa/<KEY>/', () => {
  const p = project();
  const coder = p.add('agent-PROJ-1');
  const gate = p.add('gate-PROJ-1-2');
  write(join(coder, 'qa', 'PROJ-1', 'export.test.js'), HELD_OUT);
  write(join(gate, 'notes', 'export.test.js'), HELD_OUT);
  assert.deepEqual(p.view('--json').json().kept.map((w) => w.name).sort(), ['agent-PROJ-1', 'gate-PROJ-1-2']);
});

test('a listed worktree whose folder is missing is kept', () => {
  const p = project();
  p.rows.push({ path: join(p.dir, 'workspaces', 'design-PROJ-1'), isMainWorktree: false });
  assert.match(p.view('--json').json().kept[0].reason, /no folder/);
});

test('a story that is not done is refused with exit 1', () => {
  for (const status of ['merged', 'pr-open', 'running']) {
    const p = project(status);
    p.add('design-PROJ-1');
    const r = p.view();
    assert.equal(r.code, 1);
    assert.match(r.out, new RegExp(`refused: status is ${status}`));
    assert.doesNotMatch(r.out, /orca worktree rm/);
  }
});

test('the script changes nothing: the worktrees stay on disk', () => {
  const p = project();
  p.add('design-PROJ-1');
  const before = git(p.main, 'worktree', 'list');
  p.view();
  assert.equal(git(p.main, 'worktree', 'list'), before);
});

test('usage errors exit 2', () => {
  const p = project();
  const run = (...args) => spawnSync('node', [script, ...args], { encoding: 'utf8' }).status;
  assert.equal(run(), 2);
  assert.equal(run(p.story), 2);
  assert.equal(run(p.story, '--worktrees', join(p.dir, 'none.json')), 2);
  assert.equal(run(p.story, '--worktrees', p.story), 2);
  assert.equal(run(p.story, '--worktrees', '-', '--nope'), 2);
});

test('the worktree list is read from stdin with --worktrees -', () => {
  const p = project();
  const path = p.add('design-PROJ-1');
  const r = spawnSync('node', [script, p.story, '--worktrees', '-', '--json'], { encoding: 'utf8', input: JSON.stringify({ result: { worktrees: [{ path, isMainWorktree: false }] } }) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).remove.length, 1);
});
