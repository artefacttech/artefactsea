import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const hook = join(import.meta.dirname, '..', 'hooks', 'orca-readonly.sh');

function run(dir, command) {
  const r = spawnSync(hook, [], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const DENY = '"permissionDecision":"deny"';
const readOnly = ['/x/orca/workspaces/r/gate-K-1', '/x/orca/workspaces/r/design-K', '/x/orca/workspaces/r/qa-K-write'];

for (const dir of readOnly) {
  test(`denies git push, git commit and a wrapped commit in ${dir}`, () => {
    assert.ok(run(dir, 'git push').includes(DENY));
    assert.ok(run(dir, 'git commit -m x').includes(DENY));
    assert.ok(run(dir, 'bash -c "git commit -m x"').includes(DENY));
  });

  test(`allows git status in ${dir}`, () => {
    assert.equal(run(dir, 'git status'), '');
  });
}

test('allows git push in the coder and retro worktrees', () => {
  assert.equal(run('/x/orca/workspaces/r/agent-K', 'git push'), '');
  assert.equal(run('/x/orca/workspaces/r/retro-K', 'git push'), '');
});

test('allows git commit outside an Orca workspace, even in a folder named gate-*', () => {
  assert.equal(run('/x/code/gate-tool', 'git commit -m x'), '');
});

test('matches the git subcommand only', () => {
  const dir = '/x/orca/workspaces/r/gate-K-1';
  assert.equal(run(dir, 'git stash push'), '');
  assert.equal(run(dir, 'git log --grep commit'), '');
  assert.ok(run(dir, 'git -C /x commit -m a').includes(DENY));
  assert.ok(run(dir, 'cd x && git push').includes(DENY));
  assert.ok(run(dir, 'git -c a=b push').includes(DENY));
});

const attributionHook = join(import.meta.dirname, '..', 'hooks', 'orca-no-attribution.sh');

function runAttribution(dir, command) {
  const r = spawnSync(attributionHook, [], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const trailer = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';
const generated = 'Generated with [Claude Code](https://claude.com/claude-code)';

test('denies a commit with a Co-Authored-By trailer in the coder and retro worktrees', () => {
  for (const dir of ['/x/orca/workspaces/r/agent-K', '/x/orca/workspaces/r/retro-K']) {
    assert.ok(runAttribution(dir, `git commit -m "feat: x\n\n${trailer}"`).includes(DENY), dir);
    assert.ok(runAttribution(dir, `git commit -m "$(cat <<'EOF'\nfeat: x\n\n${trailer.toLowerCase()}\nEOF\n)"`).includes(DENY), dir);
  }
});

test('denies a pull request whose body carries the Generated with line', () => {
  assert.ok(runAttribution('/x/orca/workspaces/r/agent-K', `gh pr create --title t --body "x\n\n${generated}"`).includes(DENY));
  assert.ok(runAttribution('/x/orca/workspaces/r/agent-K', `gh pr edit 3 --body "x ${generated}"`).includes(DENY));
});

test('reads message and body files named with -F and --body-file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-workspaces-'));
  const ws = join(dir, 'orca', 'workspaces', 'r', 'agent-K');
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, 'msg.txt'), `feat: x\n\n${trailer}\n`);
  writeFileSync(join(ws, 'body.md'), `Body\n\n${generated}\n`);
  writeFileSync(join(ws, 'clean.md'), 'Body\n');
  assert.ok(runAttribution(ws, 'git commit -F msg.txt').includes(DENY));
  assert.ok(runAttribution(ws, 'gh pr create --title t --body-file body.md').includes(DENY));
  assert.equal(runAttribution(ws, 'gh pr create --title t --body-file clean.md'), '');
  rmSync(dir, { recursive: true, force: true });
});

test('allows a clean commit and pull request, and other commands', () => {
  assert.equal(runAttribution('/x/orca/workspaces/r/agent-K', 'git commit -m "feat: x"'), '');
  assert.equal(runAttribution('/x/orca/workspaces/r/agent-K', 'gh pr create --title t --body "x"'), '');
  assert.equal(runAttribution('/x/orca/workspaces/r/agent-K', `echo "${trailer}"`), '');
});

test('changes nothing outside an Orca workspace', () => {
  assert.equal(runAttribution('/x/code/app', `git commit -m "feat: x\n\n${trailer}"`), '');
});

const mergeGuard = join(import.meta.dirname, '..', 'hooks', 'orca-merge-guard.sh');

function runGuard(dir, command) {
  const r = spawnSync(mergeGuard, [], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('merge guard: every Orca worker worktree is denied gh pr merge', () => {
  for (const dir of ['/x/orca/workspaces/r/agent-K', '/x/orca/workspaces/r/retro-K', '/x/orca/workspaces/r/gate-K-1']) {
    assert.ok(runGuard(dir, 'gh pr merge 12 --squash').includes(DENY), dir);
    assert.equal(runGuard(dir, 'gh pr view 12'), '', dir);
  }
});

test('merge guard: the main checkout of an orca-sdlc repo may merge, but never with --admin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-repo-'));
  mkdirSync(join(dir, '.orca-sdlc'));
  assert.equal(runGuard(dir, 'gh pr merge 12 --squash --match-head-commit abc1234'), '');
  assert.ok(runGuard(dir, 'gh pr merge 12 --squash --admin').includes(DENY));
  rmSync(dir, { recursive: true, force: true });
});

test('merge guard: changes nothing in a repository without .orca-sdlc', () => {
  assert.equal(runGuard('/x/code/app', 'gh pr merge 12 --admin'), '');
});
