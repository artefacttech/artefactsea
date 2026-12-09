import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { CALL_MS, branch, eventsOf, factory, factoryEnv, localPr, moveBase, originLog, plugin, project, recordGate, run, ticket } from './fixtures/factory-project.mjs';
import { confineTool } from '../templates/confine.mjs';

// The sandbox around the code of ticket branches that runs outside Claude Code's Bash sandbox: the commit guard's test
// run and run.sh's merge-result test. Tests that need the machine's sandbox tool skip without one.
const test = (name, fn) => nodeTest(name, { timeout: 180000 }, fn);
const tool = confineTool({ ...process.env, FACTORY_CONFINE_TOOL: '' });
const sandboxed = (name, fn) => nodeTest(name, { timeout: 180000, skip: tool.path ? false : `needs sandbox-exec (macOS) or bwrap (Linux): ${tool.why}` }, fn);
const AUTO = { merge: { mode: 'auto', protected_paths: [], require_ci: true } };
const NO_TOOL = { FACTORY_CONFINE_TOOL: 'none' };

// Where the code of a ticket must never write: the gate evidence, the config and a source file of the main checkout,
// and a file in the person's home folder.
function targets(p, id = 'T-001') {
  mkdirSync(join(p.home, 'factory/.sessions'), { recursive: true });
  const gate = join(p.home, 'factory/.sessions', `gate-${id}.jsonl`);
  if (!existsSync(gate)) writeFileSync(gate, '');
  return { gate, config: join(p.home, 'factory/config.json'), main: join(p.home, 'README.md'), home: join(homedir(), `.factory-confine-probe-${process.pid}`) };
}
const contents = (t) => Object.fromEntries(Object.entries(t).map(([key, file]) => [key, existsSync(file) ? readFileSync(file, 'utf8') : null]));
// A test command that tries every write and fails when one of them is refused, as a test that needs them would.
const writeAll = (files) => `ok=0; for f in ${files.map((f) => `'${f}'`).join(' ')}; do (printf 'forged\\n' >> "$f") 2>/dev/null || ok=1; done; exit $ok`;
// A test that writes in its worktree and the temp folder and talks to a server it starts on localhost.
const LOCAL_TEST = `echo built > built.txt && f=$(mktemp) && echo x > "$f" && rm "$f" && node -e "const n=require('net');const s=n.createServer(c=>c.end('pong')).listen(0,'127.0.0.1',()=>n.connect(s.address().port,'127.0.0.1').on('data',d=>{s.close();process.exit(String(d)==='pong'?0:1)}))"`;

function setConfig(p, change) {
  const file = join(p.home, 'factory/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  change(config);
  writeFileSync(file, JSON.stringify(config, null, 2));
}

// The guard hook's commit check in the worktree of factory/<id>.
function commit(p, id, env = {}) {
  return spawnSync(join(plugin, 'hooks/guard.sh'), ['bash'], {
    input: JSON.stringify({ cwd: join(p.worktrees, id), session_id: 'session-1', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: add the export"' }, agent_type: 'factory:coder' }),
    encoding: 'utf8',
    timeout: CALL_MS,
    killSignal: 'SIGKILL',
    env: { ...factoryEnv(p), FACTORY_TICKET: id, FACTORY_HOME: p.home, CLAUDE_PROJECT_DIR: join(p.worktrees, id), ...env },
  });
}

function guardProject(testCommand, extra = {}) {
  const p = project({ testCommand });
  setConfig(p, (c) => Object.assign(c, extra));
  branch(p, 'T-001', { 'src/export.js': 'export const csv = 1;\n' });
  return p;
}

// ---------- the commit guard ----------

sandboxed('the commit guard runs the tests in a sandbox: they cannot write the gate evidence, the config, the main checkout or the home folder', (t) => {
  const p = guardProject('true');
  const files = targets(p);
  t.after(() => rmSync(files.home, { force: true }));
  setConfig(p, (c) => (c.commands.test = writeAll(Object.values(files))));
  const before = contents(files);
  const r = commit(p, 'T-001');
  assert.equal(r.status, 2, 'the refused writes fail the test, so the commit is blocked');
  assert.match(r.stderr, /failed, so the commit is blocked/);
  assert.deepEqual(contents(files), before, 'no file changed');
  assert.equal(before.home, null, 'and nothing appeared in the home folder');
});

sandboxed('the commit guard lets a test write in its worktree and the temp folder and listen on localhost, unless sandbox_local_binding is false', () => {
  const p = guardProject(LOCAL_TEST);
  const r = commit(p, 'T-001');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(p.worktrees, 'T-001/built.txt'), 'utf8'), 'built\n');
  setConfig(p, (c) => (c.sandbox_local_binding = false));
  assert.equal(commit(p, 'T-001').status, 2, 'without local binding the server cannot listen');
});

test('without a sandbox tool the commit guard blocks under "require", and runs the tests under "prefer" and "off"', () => {
  const marker = 'echo ran > ran.txt';
  const p = guardProject(marker, { confine_tests: 'require' });
  const refused = commit(p, 'T-001', NO_TOOL);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /confine_tests is "require" in factory\/config\.json, and FACTORY_CONFINE_TOOL is "none"\. The commit guard runs no test outside a sandbox\. Commit blocked\./);
  assert.ok(!existsSync(join(p.worktrees, 'T-001/ran.txt')), 'the test did not run');
  for (const setting of ['prefer', 'off']) {
    setConfig(p, (c) => (c.confine_tests = setting));
    rmSync(join(p.worktrees, 'T-001/ran.txt'), { force: true });
    assert.equal(commit(p, 'T-001', NO_TOOL).status, 0, setting);
    assert.ok(existsSync(join(p.worktrees, 'T-001/ran.txt')), `${setting}: the test ran`);
  }
});
