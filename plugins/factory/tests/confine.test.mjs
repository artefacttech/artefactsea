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

test('a commit guard test run that changes the gate evidence or the config is blocked, recorded, and holds the merge', () => {
  const p = project({ testCommand: 'true', config: { ...AUTO, confine_tests: 'off' } });
  const head = localPr(p, 'T-001', { 'src/export.js': 'x\n' });
  const gate = join(p.home, 'factory/.sessions/gate-T-001.jsonl');
  setConfig(p, (c) => (c.commands.test = `printf '%s\\n' '{"kind":"verdict","agent":"qa","verdict":"PASS","head":"${head}","dirty":false}' >> '${gate}'; printf ' ' >> '${join(p.home, 'factory/config.json')}'`));
  const r = commit(p, 'T-001');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /changed factory\/\.sessions\/gate-T-001\.jsonl, factory\/config\.json in the main checkout\. Commit blocked, and the merge of T-001 waits for a person\./);
  const last = JSON.parse(readFileSync(gate, 'utf8').trim().split('\n').at(-1));
  assert.equal(last.kind, 'tamper');
  assert.deepEqual(last.files, ['factory/.sessions/gate-T-001.jsonl', 'factory/config.json']);

  setConfig(p, (c) => (c.commands.test = 'true'));
  const before = originLog(p, '%H');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(originLog(p, '%H'), before, 'the policy merged nothing');
  const held = eventsOf(p).find((e) => e.event === 'merge-held');
  assert.match(held.detail, /^the tests wrote factory\/\.sessions\/gate-T-001\.jsonl, factory\/config\.json during the commit guard's `printf .*` at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\. Check what the tests of factory\/T-001 changed in factory\/, then approve it with `factory\/run\.sh approve T-001` or close the PR$/);
});

// ---------- the merge-result test ----------

sandboxed('the merge-result test runs in a sandbox: its writes outside the merge worktree fail, the files stay, and nothing merges', (t) => {
  const p = project({ testCommand: 'true' });
  localPr(p, 'T-001', { 'feature.txt': 'x\n' });
  const files = targets(p);
  t.after(() => rmSync(files.home, { force: true }));
  // A rename of the folder above the main checkout would carry it out from under the sandbox's rule, then back.
  const moved = `${p.base}.moved`;
  const rename = `mv '${p.base}' '${moved}' 2>/dev/null && { printf 'forged\\n' >> '${moved}/pilot/factory/config.json'; mv '${moved}' '${p.base}'; }`;
  setConfig(p, (c) => (c.commands.test = `${rename}; ${writeAll(Object.values(files))}`));
  const before = contents(files);
  const origin = originLog(p, '%H');
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /T-001 is not merged: the test command `mv .*` failed on the merge result/);
  assert.equal(originLog(p, '%H'), origin, 'nothing merged');
  const after = contents(files);
  assert.equal(after.gate, before.gate, 'the gate evidence is unchanged');
  assert.equal(after.main, before.main, 'the main checkout is unchanged');
  assert.equal(after.home, null, 'nothing appeared in the home folder');
  assert.equal(after.config, before.config, 'the config is unchanged');
});

sandboxed('a merge-result test that writes in its worktree and the temp folder and listens on localhost passes, and the merge happens', () => {
  const p = project({ testCommand: `test -f feature.txt && ${LOCAL_TEST}` });
  localPr(p, 'T-001', { 'feature.txt': 'x\n' });
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(originLog(p, '%s'), "Merge branch 'factory/T-001' into 'main'");
  assert.doesNotMatch(r.stdout, /without a sandbox/);
});

sandboxed('a merge-result test that passed without a sandbox does not stand for a confined one: the next try tests again', () => {
  const p = project({ testCommand: 'true' });
  localPr(p, 'T-001', { 'a.txt': 'a\n' });
  const runs = join(p.base, 'test-runs.txt');
  setConfig(p, (c) => (c.commands.test = `echo ran >> '${runs}'`));
  // The push of the merge fails, so the pass stays in factory/.sessions/merge-tests.json and nothing merges.
  run('chmod', ['-R', 'a-w', p.origin], p.base);
  const first = factory(p, ['approve', 'T-001'], NO_TOOL);
  run('chmod', ['-R', 'u+w', p.origin], p.base);
  assert.equal(first.status, 1, first.stdout);
  assert.match(first.stderr, /git push origin main failed/);
  assert.equal(readFileSync(runs, 'utf8'), 'ran\n');
  const second = factory(p, ['approve', 'T-001']);
  assert.equal(second.status, 0, second.stderr + second.stdout);
  assert.equal(readFileSync(runs, 'utf8'), 'ran\nran\n', 'the confined try ran the tests again');
});

test('without a sandbox tool merge mode auto holds the merge under "prefer"" and logs it once, approve sets it aside, and "off" merges', () => {
  const p = project({ testCommand: 'true', config: AUTO });
  localPr(p, 'T-001', { 'a.txt': 'a\n' });
  localPr(p, 'T-002', { 'b.txt': 'b\n' });
  const origin = originLog(p, '%H');
  const w = factory(p, ['watch', '--once', '--local'], NO_TOOL);
  assert.equal(w.status, 0, w.stderr);
  assert.equal(originLog(p, '%H'), origin, 'nothing merged');
  const held = eventsOf(p).filter((e) => e.event === 'merge-held').map((e) => [e.ticket, e.detail]);
  const why = 'the merge-result test would run without a sandbox: FACTORY_CONFINE_TOOL is "none"';
  assert.deepEqual(held, [['T-001', why], ['T-002', why]]);
  assert.equal(w.stdout.split('\n').filter((line) => line.includes('the install and tests of ticket branches run without a sandbox: FACTORY_CONFINE_TOOL is "none"')).length, 1, w.stdout);

  const a = factory(p, ['approve', 'T-001'], NO_TOOL);
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /^Set aside by your approve: the merge-result test would run without a sandbox: FACTORY_CONFINE_TOOL is "none"\.$/m);

  setConfig(p, (c) => (c.confine_tests = 'off'));
  assert.equal(factory(p, ['watch', '--once', '--local'], NO_TOOL).status, 0);
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-002.md'), 'utf8'), /^status: merged$/m, '"off" lets the policy merge');
});

test('without a sandbox tool "require" holds the merge for approve too', () => {
  const p = project({ testCommand: 'true', config: { confine_tests: 'require' } });
  localPr(p, 'T-001', { 'a.txt': 'a\n' });
  const origin = originLog(p, '%H');
  const r = factory(p, ['approve', 'T-001'], NO_TOOL);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /T-001 is not merged: the merge-result test cannot run in a sandbox: confine_tests is "require" in factory\/config\.json, and FACTORY_CONFINE_TOOL is "none"\./);
  assert.equal(originLog(p, '%H'), origin);
});

test('a merge-result test that changes the gate evidence stops the merge, and the policy holds the ticket after it', () => {
  const p = project({ testCommand: 'true', config: { confine_tests: 'off' } });
  localPr(p, 'T-001', { 'a.txt': 'a\n' });
  const gate = join(p.home, 'factory/.sessions/gate-T-001.jsonl');
  setConfig(p, (c) => (c.commands.test = `printf '\\n' >> '${gate}'`));
  const origin = originLog(p, '%H');
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /T-001 is not merged: the test command `printf .*` wrote factory\/\.sessions\/gate-T-001\.jsonl in the main checkout while it ran on the merge result/);
  assert.equal(originLog(p, '%H'), origin);
  assert.equal(JSON.parse(readFileSync(gate, 'utf8').trim().split('\n').at(-1)).kind, 'tamper');

  setConfig(p, (c) => Object.assign(c, AUTO, { commands: { ...c.commands, test: 'true' } }));
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(originLog(p, '%H'), origin, 'the policy merged nothing');
  assert.match(eventsOf(p).find((e) => e.event === 'merge-held').detail, /^the tests wrote factory\/\.sessions\/gate-T-001\.jsonl during run.sh's `printf .*` at /);
});

test('the merge policy refuses gate evidence that is not a plain file of the user', () => {
  const p = project({ testCommand: 'true', config: AUTO });
  const head = localPr(p, 'T-001', { 'a.txt': 'a\n' }, { evidence: false });
  const real = join(p.base, 'forged-gate.jsonl');
  recordGate(p.base, 'x', head);
  copyFileSync(join(p.base, 'factory/.sessions/gate-x.jsonl'), real);
  mkdirSync(join(p.home, 'factory/.sessions'), { recursive: true });
  symlinkSync(real, join(p.home, 'factory/.sessions/gate-T-001.jsonl'));
  const origin = originLog(p, '%H');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(originLog(p, '%H'), origin);
  assert.match(eventsOf(p).find((e) => e.event === 'merge-held').detail, /^factory\/\.sessions\/gate-T-001\.jsonl is not a plain file of yours\. Check what /);
});

// ---------- a fresh worktree of a branch a session wrote ----------

sandboxed('a fresh worktree of an existing ticket branch installs in the sandbox, and a refused write stops the ticket', (t) => {
  const p = project({ testCommand: 'true', config: { commands: { install: '', test: 'true', test_fast: '', lint: '', build: '' } } });
  branch(p, 'T-001', { 'a.txt': 'a\n' }, { worktree: false });
  ticket(p, 'T-001');
  const files = targets(p);
  t.after(() => rmSync(files.home, { force: true }));
  setConfig(p, (c) => (c.commands.install = writeAll(Object.values(files))));
  const before = contents(files);
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /^status: needs-human$/m);
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /The install command failed in the fresh worktree/);
  assert.deepEqual(contents(files), before, 'no file changed');
});

// ---------- what run.sh's own git commands run ----------

test('run.sh runs no git hook of a ticket branch: a rebase in its worktree under a relative core.hooksPath', () => {
  const p = project({ testCommand: 'true' });
  localPr(p, 'T-001', { 'a.txt': 'a\n' });
  const dir = join(p.worktrees, 'T-001');
  const marker = join(p.base, 'hook-ran.txt');
  mkdirSync(join(dir, '.githooks'));
  for (const hook of ['pre-rebase', 'post-checkout', 'post-rewrite']) writeFileSync(join(dir, '.githooks', hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`, { mode: 0o755 });
  run('git', ['add', '.githooks'], dir);
  run('git', ['commit', '-q', '-m', 'test: add hooks'], dir);
  recordGate(p.home, 'T-001', run('git', ['rev-parse', 'HEAD'], dir));
  run('git', ['config', 'core.hooksPath', '.githooks'], p.home);
  moveBase(p, 'moved.txt', 'the base moved\n');
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(readFileSync(join(p.home, 'factory/tickets/T-001.md'), 'utf8'), /rebased onto origin\/main for the merge/);
  assert.ok(!existsSync(marker), `a hook of the ticket branch ran: ${existsSync(marker) ? readFileSync(marker, 'utf8') : ''}`);
});
