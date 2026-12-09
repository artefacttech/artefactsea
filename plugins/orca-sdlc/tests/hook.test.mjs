import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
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
