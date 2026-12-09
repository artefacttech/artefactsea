import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NOTIFY,
  branch,
  claudeCalls,
  eventsOf,
  factory,
  field,
  gate,
  hostCalls,
  hostPr,
  localPr,
  moveBase,
  notified,
  originLog,
  plugin,
  project,
  recordGate,
  run,
  setSection,
  ticket,
  ticketText,
  tmuxCalls,
  worktreeList,
} from './fixtures/factory-project.mjs';

// The autopilot of 1.4: run.sh approve, the merge policy of run.sh watch, run.sh digest, run.sh open, run.sh console,
// and the wiring between the doctor and the runner. Fake claude, tmux and host CLIs. No network.
// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const test = (name, fn) => nodeTest(name, { timeout: 180000 }, fn);
const AUTO = (extra = {}) => ({ merge: { mode: 'auto', protected_paths: ['db/migrations/**', '**/auth/**', 'src/limits', '**/payments/**'], require_ci: true, ...extra }, notify_command: NOTIFY });
const sha40 = /^[0-9a-f]{40}$/;

// ---------- approve ----------

test('approve rebases the ticket branch onto the moved base, tests the merge result, merges with --no-ff, pushes, and marks the ticket merged', () => {
  // The test command proves it runs on the merge result: the ticket's file and the base's new file are both there.
  const p = project({ testCommand: 'test -f feature.txt && test -f moved.txt', config: { notify_command: NOTIFY } });
  localPr(p, 'T-001', { 'feature.txt': 'the feature\n' }, { fields: { title: 'Add the feature' } });
  localPr(p, 'T-002', { 'other.txt': 'another change\n' });
  ticket(p, 'T-003', { depends_on: '[T-001]' });
  const moved = moveBase(p, 'moved.txt', 'the base moved\n');
  const before = run('git', ['rev-parse', 'HEAD'], join(p.worktrees, 'T-001'));

  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const merge = originLog(p, '%H');
  assert.match(merge, sha40);
  assert.equal(originLog(p, '%s'), "Merge branch 'factory/T-001' into 'main'");
  assert.equal(originLog(p, '%P').split(' ').length, 2, 'a merge commit with two parents: --no-ff');
  assert.equal(originLog(p, '%P').split(' ')[0], moved, 'the first parent is the moved base');
  const head = run('git', ['rev-parse', 'factory/T-001'], p.home);
  assert.notEqual(head, before, 'the branch was rebased');
  assert.equal(spawnOk('git', ['merge-base', '--is-ancestor', moved, 'factory/T-001'], p.home), true, 'the rebased branch holds the moved base');
  assert.match(r.stdout, new RegExp(`T-001 is merged into main as ${merge.slice(0, 7)} and pushed to origin/main`));
  assert.match(r.stdout, new RegExp(`Revert it with: git revert -m 1 ${merge}`));

  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.match(ticketText(p, 'T-001'), /rebased onto origin\/main for the merge\./);
  assert.match(ticketText(p, 'T-001'), new RegExp(`merged by a person with factory/run.sh approve into main as ${merge.slice(0, 7)}\\. Revert: \`git revert -m 1 ${merge}\``));
  assert.equal(field(p, 'T-002', 'status'), 'stale', 'the other open PR lacks the new base');
  assert.equal(field(p, 'T-003', 'status'), 'ready', 'the dependent starts at the next tick');
  const merged = eventsOf(p).find((e) => e.event === 'merged' && e.ticket === 'T-001');
  assert.equal(merged.detail, `merge ${merge} into main by a person. Revert: git revert -m 1 ${merge}`);
  assert.ok(notified(p).some((line) => line.startsWith(`merged|T-001|merged into main as ${merge.slice(0, 7)}`)), notified(p).join('\n'));
  assert.doesNotMatch(worktreeList(p), /merge-T-001|rebase-T-001/, 'the temporary worktree is gone');
  assert.equal(run('git', ['rev-parse', 'HEAD'], p.home), merge, 'the checkout sync fast-forwarded the main checkout');
  // The dependent's merge check sees T-001 merged.
  const inbox = JSON.parse(factory(p, ['inbox', '--json']).stdout);
  assert.ok(!inbox.items.some((i) => i.kind === 'blocked' && i.ticket === 'T-003'));
});

const spawnOk = (cmd, args, cwd) => {
  try {
    run(cmd, args, cwd);
    return true;
  } catch {
    return false;
  }
};

test('approve stops when the test command fails on the merge result: the base, the branch and the ticket stay as they were', () => {
  const p = project({ testCommand: 'echo "1 failing: the export keeps the time zone" && exit 1' });
  localPr(p, 'T-001', { 'feature.txt': 'x\n' });
  const base = originLog(p, '%H');
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /T-001 is not merged: the test command `echo "1 failing: the export keeps the time zone" && exit 1` failed on the merge result \(1 failing: the export keeps the time zone\):\n1 failing: the export keeps the time zone/);
  assert.match(r.stderr, /factory\/run\.sh resume T-001 --note "<what to fix>"/);
  assert.equal(originLog(p, '%H'), base, 'nothing was pushed');
  assert.equal(run('git', ['rev-parse', 'main'], p.home), base, 'the local base did not move');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.ok(eventsOf(p).some((e) => e.event === 'merge-stopped' && e.ticket === 'T-001' && /^approve: the test command/.test(e.detail)));
  assert.doesNotMatch(worktreeList(p), /merge-T-001/);
});

test('approve on a rebase conflict sends the ticket back stale, and without an origin it moves the local base branch', () => {
  const p = project({ testCommand: 'true' });
  localPr(p, 'T-001', { 'shared.txt': 'from the ticket\n' });
  moveBase(p, 'shared.txt', 'from the base\n');
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the rebase of factory\/T-001 onto origin\/main stopped on conflicts in shared\.txt/);
  assert.match(r.stderr, /T-001 is stale now: the next session rebases it onto main and resolves the conflicts/);
  assert.equal(field(p, 'T-001', 'status'), 'stale');
  assert.equal(run('git', ['status', '--porcelain'], join(p.worktrees, 'T-001')), '', 'the rebase was aborted');

  const q = project({ testCommand: 'test -f feature.txt', origin: false });
  localPr(q, 'T-001', { 'feature.txt': 'x\n' }, { worktree: false });
  const ok = factory(q, ['approve', 'T-001']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(run('git', ['log', '-1', '--format=%s', 'main'], q.home), "Merge branch 'factory/T-001' into 'main'");
  assert.equal(run('git', ['status', '--porcelain', '--untracked-files=no'], q.home), '', 'the checkout follows the fast-forward');
  assert.ok(existsSync(join(q.home, 'feature.txt')));
  assert.doesNotMatch(ok.stdout, /pushed/);
  assert.equal(field(q, 'T-001', 'status'), 'merged');
});

test('approve is refused inside a factory session, also for a host PR, and for a ticket without a PR, and the session rules deny it', () => {
  const p = project();
  localPr(p, 'T-001', { 'feature.txt': 'x\n' });
  const inSession = factory(p, ['approve', 'T-001'], { FACTORY_TICKET: 'T-009' });
  assert.equal(inSession.status, 2);
  assert.match(inSession.stderr, /approve is for a person\. It does not run inside a factory session\./);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');

  hostPr(p, 'T-002', { 'src/b.js': 'b\n' });
  const host = factory(p, ['approve', 'T-002'], { FACTORY_TICKET: 'T-009' });
  assert.equal(host.status, 2);
  assert.deepEqual(hostCalls(p), [], 'a session reaches no host merge through approve');
  assert.equal(field(p, 'T-002', 'status'), 'pr-open');
  ticket(p, 'T-003');
  assert.match(factory(p, ['approve', 'T-003']).stderr, /T-003 has no PR yet/);
  assert.equal(factory(p, ['approve']).status, 2);

  // A ticket session gets deny rules for approve, open and console, and no project rule that allows the person's commands.
  const settings = JSON.parse(readFileSync(join(plugin, 'templates/settings.json'), 'utf8'));
  settings.permissions.allow = settings.permissions.allow.map((rule) => rule.replace(/\{\{[A-Z_]+\}\}/g, 'true'));
  settings.permissions.deny = settings.permissions.deny.map((rule) => rule.replace(/\{\{[A-Z_]+\}\}/g, 'main'));
  mkdirSync(join(p.home, '.claude'), { recursive: true });
  writeFileSync(join(p.home, '.claude/settings.json'), JSON.stringify(settings));
  run('git', ['add', '.claude/settings.json'], p.home);
  run('git', ['commit', '-q', '-m', 'settings'], p.home);
  run('git', ['push', '-q', 'origin', 'main'], p.home);
  ticket(p, 'T-004');
  assert.equal(factory(p, ['sequential']).status, 0);
  const session = JSON.parse(readFileSync(join(p.home, 'factory/logs/T-004.settings.json'), 'utf8')).permissions;
  for (const rule of [`Bash(${p.home}/factory/run.sh approve *)`, 'Bash(factory/run.sh approve *)', 'Bash(factory/run.sh approve)', 'Bash(factory/run.sh open *)', 'Bash(factory/run.sh console)']) {
    assert.ok(session.deny.includes(rule), rule);
  }
  for (const rule of session.allow) assert.doesNotMatch(rule, /run\.sh (inbox|review|status|digest|doctor|approve)|doctor\.mjs/, rule);
});

// ---------- the merge policy ----------

test('the merge policy merges a clean local ticket in watch with the routine of approve, and digest lists it with its revert command', () => {
  const p = project({ testCommand: 'test -f feature.txt', config: AUTO() });
  localPr(p, 'T-001', { 'src/export.js': 'export const csv = 1;\n', 'feature.txt': 'x\n' }, { fields: { title: 'Add the CSV export' } });
  const r = factory(p, ['watch', '--once', '--local']);
  assert.equal(r.status, 0, r.stderr);
  const merge = originLog(p, '%H');
  assert.equal(originLog(p, '%s'), "Merge branch 'factory/T-001' into 'main'");
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.match(ticketText(p, 'T-001'), /merged by the merge policy into main/);
  const auto = eventsOf(p).filter((e) => e.event === 'auto-merged');
  assert.equal(auto.length, 1);
  assert.equal(auto[0].detail, `merge ${merge} into main. Revert: git revert -m 1 ${merge}`);
  assert.ok(notified(p).some((line) => line.startsWith('auto-merged|T-001|')), notified(p).join('\n'));
  assert.match(r.stdout, /T-001 is merged into main as [0-9a-f]{7} by the merge policy/);

  const d = factory(p, ['digest']);
  assert.equal(d.status, 0, d.stderr);
  assert.match(d.stdout, /^Automatic merges since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ: 1\n\nT-001 Add the CSV export\n {2}merged \S+ into main as [0-9a-f]{7}, 0\.50 USD\n/);
  assert.ok(d.stdout.split('\n').includes(`  revert: git revert -m 1 ${merge}`), d.stdout);
  assert.match(factory(p, ['digest', '--since', '2999-01-01T00:00:00Z']).stdout, /^No automatic merges since 2999-01-01T00:00:00Z\.$/m);
  assert.equal(factory(p, ['digest', '--since', 'yesterday']).status, 2);
});

test('the merge policy holds a protected path, a failed gate round, an over-budget ticket and a manual mode, says why once, and the inbox shows it', () => {
  const p = project({ testCommand: 'true', config: AUTO() });
  localPr(p, 'T-001', { 'db/migrations/001_add_limits.sql': 'create table limits ();\n' });
  localPr(p, 'T-002', { 'src/auth/session.js': 'export {};\n' });
  localPr(p, 'T-003', { 'src/limits/index.js': 'export {};\n' });
  localPr(p, 'T-004', { 'src/payments/stripe.js': 'export {};\n' });
  const t5 = localPr(p, 'T-005', { 'src/export.js': 'x\n' }, { verdicts: ['PASS', 'PASS', 'FAIL', '-'] }).slice(0, 7);
  localPr(p, 'T-006', { 'src/report.js': 'x\n' }, { fields: { cost_usd: '2.40', budget_usd: '2.00' } });
  localPr(p, 'T-007', { 'src/oauth/readme.md': 'not the auth folder\n' }, { fields: { loop_count: '3' } });
  const before = originLog(p, '%H');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(originLog(p, '%H'), before, 'nothing was merged');
  const held = Object.fromEntries(eventsOf(p).filter((e) => e.event === 'merge-held').map((e) => [e.ticket, e.detail]));
  assert.deepEqual(held, {
    'T-001': 'it changes the protected path db/migrations/**: db/migrations/001_add_limits.sql',
    'T-002': 'it changes the protected path **/auth/**: src/auth/session.js',
    'T-003': 'it changes the protected path src/limits: src/limits/index.js',
    'T-004': 'it changes the protected path **/payments/**: src/payments/stripe.js',
    'T-005': `the recorded gate of commit ${t5} reads qa FAIL`,
    'T-006': 'the cost 2.40 USD is over budget_usd 2.00',
    'T-007': 'loop_count 3 reached the limit of 3 gate rounds',
  });
  assert.equal(eventsOf(p).filter((e) => e.event === 'merge-held').length, 7, 'each reason is written once, not every tick');
  const inbox = JSON.parse(factory(p, ['inbox', '--json']).stdout).items;
  const t1 = inbox.find((i) => i.ticket === 'T-001');
  assert.equal(t1.kind, 'review');
  assert.match(t1.reason, /Not merged automatically: it changes the protected path db\/migrations\/\*\*: db\/migrations\/001_add_limits\.sql\.$/);
  assert.deepEqual(t1.actions.map((a) => a.command), ['factory/run.sh review T-001', 'factory/run.sh approve T-001']);
  assert.match(factory(p, ['review', 'T-005']).stdout, new RegExp(`^Not merged automatically: the recorded gate of commit ${t5} reads qa FAIL\\.$`, 'm'));

  // manual mode, the default: the watcher merges nothing and holds nothing.
  const q = project({ testCommand: 'true' });
  localPr(q, 'T-001', { 'src/export.js': 'x\n' });
  assert.equal(factory(q, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(q, 'T-001', 'status'), 'pr-open');
  assert.ok(!eventsOf(q).some((e) => /merge/.test(e.event)));
});

test('the merge policy merges a green github PR with the host merge and its tested head, holds red and pending CI, and a refused merge is not retried', () => {
  const failed = { name: 'unit', outcome: 'fail', url: 'https://ci.example/3/unit' };
  const p = project({ config: AUTO() });
  hostPr(p, 'T-003', { 'src/a.js': 'a\n' }, { checks: [failed] });
  // The failed check is known already, so no feedback round sends the PR back: the policy sees ci red.
  const fp = createHash('sha256').update(`check ${failed.name} ${failed.url}`).digest('hex').slice(0, 12);
  ticket(p, 'T-003', { status: 'pr-open', pr: p.pr(3), cost_usd: '0.50', feedback_fp: `[${fp}]` });
  gate(p, 'T-003', 1, 'PASS', 'PASS', 'PASS', 'ACCEPT');
  hostPr(p, 'T-007', { 'src/b.js': 'b\n' }, { checks: [{ name: 'unit', outcome: 'pending', url: 'https://ci.example/7/unit' }] });
  const head = hostPr(p, 'T-008', { 'src/c.js': 'c\n' });
  const r = factory(p, ['watch', '--once']);
  assert.equal(r.status, 0, r.stderr);
  const merges = hostCalls(p).filter((c) => c.args[1] === 'merge');
  assert.deepEqual(merges.map((c) => c.args), [['pr', 'merge', '8', '--repo=github.com/acme/pilot', '--merge', `--match-head-commit=${head}`]]);
  assert.equal(merges[0].env.GH_PROMPT_DISABLED, '1');
  assert.equal(field(p, 'T-008', 'status'), 'merged');
  const commit = JSON.parse(readFileSync(p.state, 'utf8')).prs.find((x) => x.number === 8).merge_commit;
  assert.ok(eventsOf(p).some((e) => e.event === 'auto-merged' && e.ticket === 'T-008' && e.detail === `merge ${commit} into main on the host, https://github.com/acme/pilot/pull/8. Revert: git revert -m 1 ${commit}`));
  assert.ok(notified(p).some((line) => line.startsWith('auto-merged|T-008|')));
  const held = Object.fromEntries(eventsOf(p).filter((e) => e.event === 'merge-held').map((e) => [e.ticket, e.detail]));
  assert.equal(held['T-003'], 'CI is red');
  assert.equal(held['T-007'], 'CI is pending, and require_ci needs green or none');

  // The host refuses: the ticket waits with the reason, and the same head and base pair is not tried again.
  const q = project({ config: AUTO() });
  hostPr(q, 'T-008', { 'src/c.js': 'c\n' });
  writeFileSync(q.state, JSON.stringify({ ...JSON.parse(readFileSync(q.state, 'utf8')), refuse_merge: 'the base branch requires 1 approving review' }));
  assert.equal(factory(q, ['watch', '--once']).status, 0);
  assert.equal(factory(q, ['watch', '--once']).status, 0);
  assert.equal(hostCalls(q).filter((c) => c.args[1] === 'merge').length, 1, 'no second try on the same head');
  assert.equal(field(q, 'T-008', 'status'), 'pr-open');
  assert.match(JSON.parse(factory(q, ['inbox', '--json']).stdout).items[0].reason, /Not merged automatically: the host refused the merge: .*requires 1 approving review\.$/);
  assert.ok(!eventsOf(q).some((e) => e.event === 'host-failure'), 'a refusal is no host failure');
});

test('an unreachable host during the merge is a host failure that backs off, not a refusal, and a later tick merges', () => {
  const p = project({ config: AUTO({ method: 'squash' }) });
  const head = hostPr(p, 'T-008', { 'src/c.js': 'c\n' });
  // The PR reads fine, then the host goes away at the merge: gh pr merge fails as on a network error.
  const state = JSON.parse(readFileSync(p.state, 'utf8'));
  writeFileSync(p.state, JSON.stringify({ ...state, refuse_merge: 'error connecting to api.github.com: dial tcp: i/o timeout' }));
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(field(p, 'T-008', 'status'), 'pr-open');
  assert.ok(eventsOf(p).some((e) => e.event === 'host-failure' && /i\/o timeout/.test(e.detail)), 'the watcher backs off');
  assert.equal(JSON.parse(readFileSync(join(p.home, 'factory/.sessions/watch-state.json'), 'utf8')).merge_policy?.['T-008']?.tried, undefined, 'no pair is remembered as refused');

  writeFileSync(p.state, JSON.stringify({ ...JSON.parse(readFileSync(p.state, 'utf8')), refuse_merge: null }));
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  const pr = JSON.parse(readFileSync(p.state, 'utf8')).prs.find((x) => x.number === 8);
  assert.deepEqual([pr.state, pr.merged_head, pr.merged_with], ['MERGED', head, 'squash'], 'merge.method squash');
  assert.match(ticketText(p, 'T-008'), new RegExp(`Revert: \`git revert ${pr.merge_commit}\``), 'a squash commit reverts without -m');
});

test('the merge policy merges a gitlab MR and an azure PR through their adapters, each with the tested head', () => {
  const p = project({ host: 'gitlab', config: AUTO() });
  const head = hostPr(p, 'T-008', { 'src/c.js': 'c\n' });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  const put = hostCalls(p).filter((c) => c.args.includes('--method=PUT')).map((c) => c.args);
  assert.deepEqual(put, [['api', '--hostname=gitlab.acme.io', '--method=PUT', `projects/group%2Fsub%2Fpilot/merge_requests/8/merge?sha=${head}&squash=false&should_remove_source_branch=false`]]);
  assert.equal(field(p, 'T-008', 'status'), 'merged');

  const q = project({ host: 'azure', config: AUTO() });
  const azureHead = hostPr(q, 'T-008', { 'src/c.js': 'c\n' });
  const r = factory(q, ['watch', '--once']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(q, 'T-008', 'status'), 'merged');
  assert.ok(hostCalls(q).some((c) => c.args.includes('--http-method=PATCH') && c.args.includes('pullRequestId=8')), 'az devops invoke completes the PR');
  assert.equal(JSON.parse(readFileSync(q.state, 'utf8')).prs.find((x) => x.number === 8).merged_head, azureHead);
});

// ---------- the merge-result test of host PRs ----------

const hostPrOf = (p, n) => JSON.parse(readFileSync(p.state, 'utf8')).prs.find((x) => x.number === n);
function setHostPr(p, n, fields) {
  const state = JSON.parse(readFileSync(p.state, 'utf8'));
  Object.assign(state.prs.find((x) => x.number === n), fields);
  writeFileSync(p.state, JSON.stringify(state));
}
function setCommands(p, commands) {
  const file = join(p.home, 'factory/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...config, commands: { ...config.commands, ...commands } }, null, 2));
}
// A test command that logs each run and fails on src/broken.js. moved.txt proves it runs on the merge with the moved base.
const loggedTest = (log) => `echo run >> ${log} && test -f moved.txt && if test -f src/broken.js; then echo "1 failing: broken.js breaks the export"; exit 1; fi`;
const runsOf = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0);

test('the merge policy tests the merge result of a host PR before the host merge: a pass merges, a failure holds it with the output in the Work log', () => {
  const p = project({ config: AUTO() });
  const log = join(p.base, 'merge-tests.log');
  hostPr(p, 'T-007', { 'src/broken.js': 'x\n' });
  const head = hostPr(p, 'T-008', { 'src/c.js': 'c\n' });
  moveBase(p, 'moved.txt', 'the base moved\n');
  setCommands(p, { test: loggedTest(log) });
  const r = factory(p, ['watch', '--once']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(runsOf(log), 2, 'one merge-result test per PR');
  assert.equal(hostPrOf(p, 7).merge_attempts, undefined, 'a failed merge result never reaches the host');
  assert.match(ticketText(p, 'T-007'), /the merge policy did not merge: the test command `[^`]+` failed on the merge result \(1 failing: broken\.js breaks the export\):\n {2}1 failing: broken\.js breaks the export/);
  assert.ok(eventsOf(p).some((e) => e.event === 'merge-stopped' && e.ticket === 'T-007' && /^the merge policy: the test command `/.test(e.detail)));
  assert.deepEqual([hostPrOf(p, 8).state, hostPrOf(p, 8).merged_head], ['MERGED', head], 'the passing PR merged on the host with its head');
  assert.equal(field(p, 'T-008', 'status'), 'merged');
  assert.doesNotMatch(worktreeList(p), /merge-T-00/, 'the temporary worktrees are gone');
});

test('a watcher tick never tests the same head and base pair twice: the kept result decides until the head or the base moves', () => {
  const p = project({ config: AUTO() });
  const log = join(p.base, 'merge-tests.log');
  hostPr(p, 'T-007', { 'src/broken.js': 'x\n' });
  moveBase(p, 'moved.txt', 'the base moved\n');
  setCommands(p, { test: loggedTest(log) });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(runsOf(log), 1);
  // CI runs again and passes again: the hold clears and the policy looks at the same pair once more.
  setHostPr(p, 7, { checks: [{ name: 'unit', outcome: 'pending', url: 'https://ci.example/unit' }] });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  setHostPr(p, 7, { checks: [{ name: 'unit', outcome: 'pass', url: 'https://ci.example/unit' }] });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(runsOf(log), 1, 'the kept failure decided: no second test run');
  assert.match(JSON.parse(factory(p, ['inbox', '--json']).stdout).items.find((i) => i.ticket === 'T-007').reason, /Not merged automatically: the test command `[^`]+` failed on the merge result \(1 failing: broken\.js breaks the export\)/);

  // The base moves: a new pair, a new test.
  moveBase(p, 'more.txt', 'more\n');
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(runsOf(log), 2);
  assert.equal(hostPrOf(p, 7).merge_attempts, undefined);
});

// ---------- approve on host PRs ----------

test('approve merges a host PR in manual mode: it checks the gate and CI, tests the merge result and merges on the host with the tested head', () => {
  const p = project({ config: { notify_command: NOTIFY } });
  const log = join(p.base, 'merge-tests.log');
  const head = hostPr(p, 'T-008', { 'src/c.js': 'c\n' }, { fields: { title: 'Add the CSV export' } });
  moveBase(p, 'moved.txt', 'the base moved\n');
  setCommands(p, { test: loggedTest(log) });
  const r = factory(p, ['approve', 'T-008']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(runsOf(log), 1, 'the full test command ran on the merge result');
  const pr = hostPrOf(p, 8);
  assert.deepEqual([pr.state, pr.merged_head, pr.merged_with], ['MERGED', head, 'merge']);
  assert.match(r.stdout, new RegExp(`T-008 is merged into main as ${pr.merge_commit.slice(0, 7)} on the host, https://github\\.com/acme/pilot/pull/8\\.`));
  assert.match(r.stdout, new RegExp(`Revert it with: git revert -m 1 ${pr.merge_commit}`));
  assert.equal(field(p, 'T-008', 'status'), 'merged');
  const merged = eventsOf(p).find((e) => e.event === 'merged' && e.ticket === 'T-008');
  assert.equal(merged.detail, `merge ${pr.merge_commit} into main by a person on the host, https://github.com/acme/pilot/pull/8. Revert: git revert -m 1 ${pr.merge_commit}`);
  assert.ok(notified(p).some((line) => line.startsWith('merged|T-008|merged into main on the host as ')), notified(p).join('\n'));
  assert.ok(!eventsOf(p).some((e) => e.event === 'auto-merged'), 'a person merged it, not the policy');
});

test('approve sets aside a protected path and a refusal the policy remembered, reuses a passed merge-result test, and the host still decides', () => {
  const p = project({ config: AUTO() });
  const log = join(p.base, 'merge-tests.log');
  hostPr(p, 'T-001', { 'db/migrations/001_add_limits.sql': 'create table limits ();\n' });
  hostPr(p, 'T-008', { 'src/c.js': 'c\n' });
  moveBase(p, 'moved.txt', 'the base moved\n');
  setCommands(p, { test: loggedTest(log) });
  setHostPr(p, 8, { merge_refusal: 'the base branch requires 1 approving review' });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(runsOf(log), 1, 'the policy tested T-008 and left T-001 to a person');
  assert.equal(hostPrOf(p, 1).merge_attempts, undefined);
  assert.equal(hostPrOf(p, 8).merge_attempts, 1);

  // The host still refuses: approve does not merge, and it used the kept test result.
  const refused = factory(p, ['approve', 'T-008']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /T-008 is not merged: the host refused the merge: .*requires 1 approving review\nThe host's own rules decide a host merge\./);
  assert.deepEqual([runsOf(log), hostPrOf(p, 8).merge_attempts], [1, 2], 'approve retries the remembered refusal, without a second test run');

  // Changed commands make a new test run. The reviewer approved on the host: the merge goes through.
  setCommands(p, { test: `true && ${loggedTest(log)}` });
  setHostPr(p, 8, { merge_refusal: null });
  const ok = factory(p, ['approve', 'T-008']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(runsOf(log), 2, 'a new fingerprint of the commands, a new test');
  assert.equal(hostPrOf(p, 8).state, 'MERGED');

  const migration = factory(p, ['approve', 'T-001']);
  assert.equal(migration.status, 0, migration.stderr);
  assert.match(migration.stdout, /^Set aside by your approve: it changes the protected path db\/migrations\/\*\*: db\/migrations\/001_add_limits\.sql\.$/m);
  assert.equal(hostPrOf(p, 1).state, 'MERGED');
  assert.match(ticketText(p, 'T-001'), /merged by a person with factory\/run\.sh approve on the host into main as \S+\. Revert: `[^`]+`\. It set aside: it changes the protected path db\/migrations\/\*\*/);
});

test('approve never sets aside a failed gate, red CI or a failing merge-result test, and an unreachable host is a host failure', () => {
  const p = project();
  const log = join(p.base, 'merge-tests.log');
  const t5 = hostPr(p, 'T-005', { 'src/a.js': 'a\n' }, { verdicts: ['PASS', 'PASS', 'FAIL', '-'] }).slice(0, 7);
  hostPr(p, 'T-006', { 'src/b.js': 'b\n' }, { checks: [{ name: 'unit', outcome: 'fail', url: 'https://ci.example/6/unit' }] });
  hostPr(p, 'T-007', { 'src/broken.js': 'x\n' });
  hostPr(p, 'T-008', { 'src/c.js': 'c\n' }, { fields: { loop_count: '3', cost_usd: '9.00' } });
  moveBase(p, 'moved.txt', 'the base moved\n');
  setCommands(p, { test: loggedTest(log) });
  const gateFail = factory(p, ['approve', 'T-005']);
  assert.equal(gateFail.status, 1);
  assert.match(gateFail.stderr, new RegExp(`T-005 is not merged: the recorded gate of commit ${t5} reads qa FAIL\\. approve sets aside tests that wrote factory files, missing gate evidence, the gate round limit, the budget, open assumptions, criteria not tested here, the protected paths and a merge-result test without a sandbox, never a failed gate, CI, confine_tests "require" or the merge-result test\\.`));
  assert.match(factory(p, ['approve', 'T-006']).stderr, /T-006 is not merged: CI is red\./);
  assert.equal(runsOf(log), 0, 'no test ran for a hold approve keeps');
  const failing = factory(p, ['approve', 'T-007']);
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /T-007 is not merged: the test command `[^`]+` failed on the merge result \(1 failing: broken\.js breaks the export\):\n1 failing: broken\.js breaks the export/);
  assert.deepEqual([5, 6, 7].map((n) => hostPrOf(p, n).merge_attempts), [undefined, undefined, undefined], 'none reached the host merge');

  writeFileSync(p.state, JSON.stringify({ ...JSON.parse(readFileSync(p.state, 'utf8')), down: true }));
  const down = factory(p, ['approve', 'T-008']);
  assert.equal(down.status, 1);
  assert.match(down.stderr, /the git host failed: .*i\/o timeout.* Try again when it answers\./);
  assert.equal(field(p, 'T-008', 'status'), 'pr-open');
});

// ---------- the recorded gate ----------

const gateLines = (p, id) => readFileSync(join(p.home, 'factory/.sessions', `gate-${id}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const heldFor = (p, id) => eventsOf(p).filter((e) => e.event === 'merge-held' && e.ticket === id).map((e) => e.detail);
function setGateEvidence(p, mode) {
  const file = join(p.home, 'factory/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...config, merge: { ...config.merge, gate_evidence: mode } }, null, 2));
}
// A commit on the ticket branch in its worktree after the gate ran. Returns the new head.
function commitAfterGate(p, id, path, content) {
  const dir = join(p.worktrees, id);
  writeFileSync(join(dir, path), content);
  run('git', ['add', path], dir);
  run('git', ['commit', '-q', '-m', `feat: ${path} after the gate`], dir);
  return run('git', ['rev-parse', 'HEAD'], dir);
}

test('in recorded mode a ticket whose own text reads PASS but has no recorded verdicts waits with the reason and the answer; ticket mode merges it', () => {
  const p = project({ testCommand: 'true', config: AUTO() });
  const head = localPr(p, 'T-001', { 'src/export.js': 'x\n' }, { evidence: false });
  assert.match(ticketText(p, 'T-001'), /- reviewer: PASS\n- security: PASS\n- qa: PASS\n- po: ACCEPT/, 'the session wrote a passing round');
  const before = originLog(p, '%H');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(originLog(p, '%H'), before, 'nothing merged');
  const why = `no recorded reviewer, security, qa or po verdict for commit ${head.slice(0, 7)}: no gate of this ticket was recorded. Rerun the gate with \`factory/run.sh resume T-001 --note "rerun the gate"\`, or review the PR and approve it with \`factory/run.sh approve T-001\``;
  assert.deepEqual(heldFor(p, 'T-001'), [why]);
  assert.equal(JSON.parse(factory(p, ['inbox', '--json']).stdout).items.find((i) => i.ticket === 'T-001').reason, `T-001 waits for your review and merge: the local PR factory/logs/T-001-pr.md. Not merged automatically: ${why}.`);
  assert.match(factory(p, ['review', 'T-001']).stdout, new RegExp(`\\n {2}Recorded verdicts: no recorded reviewer, security, qa or po verdict for commit ${head.slice(0, 7)}: no gate of this ticket was recorded\\.\\n`));

  setGateEvidence(p, 'ticket');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'merged', 'ticket mode trusts the text, as before');
});

test('verdicts recorded for an older commit or with uncommitted changes do not count, and the reason names both commits', () => {
  const p = project({ testCommand: 'true', config: AUTO() });
  const gated = localPr(p, 'T-001', { 'src/export.js': 'x\n' });
  const later = commitAfterGate(p, 'T-001', 'src/after.js', 'unreviewed\n');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.match(heldFor(p, 'T-001')[0], new RegExp(`^no recorded reviewer, security, qa or po verdict for commit ${later.slice(0, 7)}: the last gate ran on ${gated.slice(0, 7)}\\. Rerun the gate`));

  recordGate(p.home, 'T-001', later, ['PASS', 'PASS', 'PASS', 'ACCEPT'], { dirty: true });
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.match(heldFor(p, 'T-001').at(-1), new RegExp(`^no recorded reviewer, security, qa or po verdict for commit ${later.slice(0, 7)}: it ran with uncommitted changes in the worktree\\.`));

  recordGate(p.home, 'T-001', later);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'merged', 'a gate on the head that merges counts');
});

test('a host PR is judged by the head on origin: a commit pushed after its gate holds it, and the host never sees a merge call', () => {
  const p = project({ config: AUTO() });
  const gated = hostPr(p, 'T-008', { 'src/c.js': 'c\n' });
  // Another clone pushes to the PR branch after the gate: origin moves, the local branch does not.
  const other = join(p.base, 'other');
  run('git', ['clone', '-q', '-b', 'factory/T-008', p.origin, other], p.base);
  writeFileSync(join(other, 'src/late.js'), 'pushed after the gate\n');
  run('git', ['add', '-A'], other);
  run('git', ['-c', 'user.email=late@example.com', '-c', 'user.name=late', 'commit', '-q', '-m', 'feat: late'], other);
  run('git', ['push', '-q', 'origin', 'factory/T-008'], other);
  const pushed = run('git', ['rev-parse', 'HEAD'], other);
  setHostPr(p, 8, { head: pushed });
  assert.equal(factory(p, ['watch', '--once']).status, 0);
  assert.equal(field(p, 'T-008', 'status'), 'pr-open');
  assert.equal(hostPrOf(p, 8).merge_attempts, undefined);
  assert.match(heldFor(p, 'T-008')[0], new RegExp(`^no recorded reviewer, security, qa or po verdict for commit ${pushed.slice(0, 7)}: the last gate ran on ${gated.slice(0, 7)}\\.`));
});

test('the latest recorded verdict of each agent decides: a FAIL after a PASS on the same commit holds, and approve never sets it aside', () => {
  const p = project({ testCommand: 'true', config: AUTO() });
  const head = localPr(p, 'T-001', { 'src/export.js': 'x\n' });
  recordGate(p.home, 'T-001', head, ['FAIL', '-', '-', '-']);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.deepEqual(heldFor(p, 'T-001'), [`the recorded gate of commit ${head.slice(0, 7)} reads reviewer FAIL`]);
  const refused = factory(p, ['approve', 'T-001']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, new RegExp(`T-001 is not merged: the recorded gate of commit ${head.slice(0, 7)} reads reviewer FAIL\\. approve sets aside tests that wrote factory files, missing gate evidence, the gate round limit, the budget, open assumptions, criteria not tested here, the protected paths and a merge-result test without a sandbox, never a failed gate`));
  assert.match(ticketText(p, 'T-001'), /- reviewer: PASS/, 'the ticket text the session wrote still reads PASS: it does not decide');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
});

test('approve sets aside missing gate evidence and names it, because the person is the reviewer then', () => {
  const p = project({ testCommand: 'true' });
  const head = localPr(p, 'T-001', { 'src/export.js': 'x\n' }, { evidence: false });
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr);
  const why = `no recorded reviewer, security, qa or po verdict for commit ${head.slice(0, 7)}: no gate of this ticket was recorded`;
  assert.ok(r.stdout.split('\n').includes(`Set aside by your approve: ${why}.`), r.stdout);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.match(ticketText(p, 'T-001'), new RegExp(`It set aside: ${why}\\.`));
});

test('run.sh links its own clean rebase to the reviewed head, so a merge that stopped after the rebase merges later without a new gate', () => {
  // The merge-result test fails while base.txt reads broken. The policy rebases T-001 onto that base first.
  const p = project({ testCommand: '! grep -q broken base.txt', config: AUTO() });
  const gated = localPr(p, 'T-001', { 'src/export.js': 'x\n' });
  moveBase(p, 'base.txt', 'broken\n');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  const rebased = run('git', ['rev-parse', 'factory/T-001'], p.home);
  assert.notEqual(rebased, gated, 'the policy rebased the branch before its merge-result test');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  assert.deepEqual(gateLines(p, 'T-001').filter((r) => r.kind === 'rebase').map((r) => [r.from, r.to]), [[gated, rebased]]);

  moveBase(p, 'base.txt', 'fixed\n');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(p, 'T-001', 'status'), 'merged', 'the gate of the reviewed head carried over two clean rebases');
  assert.deepEqual(heldFor(p, 'T-001'), []);
});

// ---------- which open PRs a merge makes stale ----------

// Four local PRs: T-001 merges first. T-002 changes another file, T-003 the same file, and T-004 a folder where T-001
// adds a file of that name: no shared path, but git merge-tree finds the conflict.
function fourPrs(p) {
  localPr(p, 'T-001', { 'shared.txt': 'from T-001\n', lib: 'a file called lib\n' });
  localPr(p, 'T-002', { 'other.txt': 'from T-002\n' });
  localPr(p, 'T-003', { 'shared.txt': 'from T-003\n' });
  localPr(p, 'T-004', { 'lib/x.js': 'export {};\n' });
}

test('in merge mode auto a merge makes stale only the open PRs it touches; the others stay open and merge after a merge-result test on the new base', () => {
  const p = project({ testCommand: 'true', config: AUTO() });
  fourPrs(p);
  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(['T-002', 'T-003', 'T-004'].map((id) => field(p, id, 'status')), ['pr-open', 'stale', 'stale']);
  const stale = Object.fromEntries(eventsOf(p).filter((e) => e.event === 'stale').map((e) => [e.ticket, e.detail]));
  assert.deepEqual(stale, { 'T-003': 'after T-001 merged: both change shared.txt', 'T-004': stale['T-004'] });
  assert.match(stale['T-004'], /^after T-001 merged: both change .*lib/, 'the merge-tree conflict');
  assert.equal(field(p, 'T-002', 'budget_usd'), '2.00', 'an untouched PR gets no rework budget');
  assert.match(ticketText(p, 'T-003'), /stale after T-001 merged: both change shared\.txt\. budget_usd raised by 1\.50 to 3\.50/);

  const merge = factory(p, ['approve', 'T-002']);
  assert.equal(merge.status, 0, merge.stderr);
  assert.equal(field(p, 'T-002', 'status'), 'merged');
  assert.equal(run('git', ['show', 'origin/main:shared.txt'], p.home), 'from T-001', 'the merge of T-002 holds T-001');
});

test('in merge mode manual every open PR goes stale after a merge, as before', () => {
  const p = project({ testCommand: 'true' });
  fourPrs(p);
  assert.equal(factory(p, ['approve', 'T-001']).status, 0);
  assert.deepEqual(['T-002', 'T-003', 'T-004'].map((id) => field(p, id, 'status')), ['stale', 'stale', 'stale']);
  assert.deepEqual(eventsOf(p).filter((e) => e.event === 'stale').map((e) => e.detail), ['after T-001 merged', 'after T-001 merged', 'after T-001 merged']);
});

test('a conflict found at merge time is a failed gate round: stale with a rework budget, and at the round limit it waits for a person', () => {
  const p = project({ config: AUTO() });
  hostPr(p, 'T-008', { 'shared.txt': 'from the ticket\n' });
  hostPr(p, 'T-009', { 'shared.txt': 'from the ticket\n' }, { fields: { loop_count: '2' } });
  moveBase(p, 'shared.txt', 'from the base\n');
  const r = factory(p, ['approve', 'T-008']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /T-008 is not merged: factory\/T-008 conflicts with main in shared\.txt\nT-008 is stale now/);
  assert.deepEqual([field(p, 'T-008', 'status'), field(p, 'T-008', 'loop_count'), field(p, 'T-008', 'budget_usd')], ['stale', '1', '3.50']);
  assert.match(ticketText(p, 'T-008'), /Failed round 1 of 3\./);

  const last = factory(p, ['approve', 'T-009']);
  assert.equal(last.status, 1);
  assert.match(last.stderr, /T-009 needs you now: this conflict was its last failed gate round/);
  assert.deepEqual([field(p, 'T-009', 'status'), field(p, 'T-009', 'loop_count')], ['needs-human', '3']);
  assert.match(ticketText(p, 'T-009'), /Question: approve did not merge: factory\/T-009 conflicts with main in shared\.txt\. This conflict is failed round 3, and the limit is 3\./);
  assert.ok(!JSON.parse(readFileSync(p.state, 'utf8')).calls.some((c) => c.args[1] === 'merge'), 'no host merge call');

  // The merge policy counts the round the same way.
  const q = project({ config: AUTO() });
  hostPr(q, 'T-008', { 'shared.txt': 'from the ticket\n' });
  moveBase(q, 'shared.txt', 'from the base\n');
  assert.equal(factory(q, ['watch', '--once']).status, 0);
  assert.equal(field(q, 'T-008', 'loop_count'), '1');
  assert.ok(eventsOf(q).some((e) => e.event === 'merge-stopped' && e.ticket === 'T-008' && e.status === 'stale' && /conflicts with main in shared\.txt/.test(e.detail)));
});

// ---------- open and console ----------

function savedSession(p, id, sid) {
  mkdirSync(join(p.home, 'factory/logs'), { recursive: true });
  writeFileSync(join(p.home, 'factory/logs', `${id}.settings.json`), '{"permissions":{"allow":[],"deny":[]}}\n');
  const line = { time: '2026-12-09T08:00:00Z', event: 'session-start', ticket: id, status: 'ready', cost_usd: null, detail: `pid 4242, session ${sid}, at most 2.00 USD` };
  writeFileSync(join(p.home, 'factory/logs/events.jsonl'), `${JSON.stringify(line)}\n`, { flag: 'a' });
}

test('open resumes the ticket session in its worktree with its settings, writes a Work log line, and inside tmux opens a window', () => {
  const p = project();
  const sid = '0b7f6a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  branch(p, 'T-002', { 'src/a.js': 'a\n' });
  ticket(p, 'T-002', { status: 'needs-human', worktree: join(p.worktrees, 'T-002') });
  savedSession(p, 'T-002', sid);
  const r = factory(p, ['open', 'T-002'], { FACTORY_PLUGIN_DIR: '/opt/factory-plugin' });
  assert.equal(r.status, 0, r.stderr);
  const [call] = claudeCalls(p);
  assert.deepEqual(call.args, ['--resume', sid, '--settings', join(p.home, 'factory/logs/T-002.settings.json'), '--setting-sources', 'project,local', '--plugin-dir', '/opt/factory-plugin']);
  assert.equal(call.cwd, join(p.worktrees, 'T-002'));
  assert.deepEqual([call.env.FACTORY_TICKET, call.env.FACTORY_HOME, call.env.FACTORY_SESSION_ID, call.env.FACTORY_WORKTREE], ['T-002', p.home, sid, join(p.worktrees, 'T-002')]);
  assert.equal(call.env.FACTORY_ASSUMPTIONS, 'hold', 'the reopened session keeps the assumptions mode of the headless one');
  assert.match(ticketText(p, 'T-002'), new RegExp(`- run\\.sh \\S+: a person opened session ${sid} with factory/run\\.sh open\\.`));
  assert.ok(eventsOf(p).some((e) => e.event === 'session-opened' && e.ticket === 'T-002'));

  const inTmux = factory(p, ['open', 'T-002'], { TMUX: '/tmp/tmux-501/default,1,0' });
  assert.equal(inTmux.status, 0, inTmux.stderr);
  assert.equal(claudeCalls(p).length, 1, 'inside tmux claude starts in the new window, not here');
  const [window] = tmuxCalls(p);
  assert.deepEqual(window.slice(0, 5), ['new-window', '-n', 'T-002', '-c', join(p.worktrees, 'T-002')]);
  assert.match(window[5], new RegExp(`^exec env FACTORY_TICKET='T-002' .*'--resume' '${sid}' '--settings' '${join(p.home, 'factory/logs/T-002.settings.json').replaceAll('/', '\\/')}' '--setting-sources' 'project,local'$`));
  assert.match(inTmux.stdout, /T-002: session \S+ opened in the tmux window T-002\./);
});

test('open is refused while the ticket session runs, in a factory session, and without a saved session', () => {
  const p = project();
  branch(p, 'T-001', { 'src/a.js': 'a\n' });
  ticket(p, 'T-001', { status: 'running', worktree: join(p.worktrees, 'T-001') });
  savedSession(p, 'T-001', '11111111-2222-4333-8444-555555555555');
  const running = factory(p, ['open', 'T-001']);
  assert.equal(running.status, 1);
  assert.match(running.stderr, /a session works on T-001 now: its status is running\. Watch it with factory\/run\.sh follow T-001/);
  // A live session record refuses it too, whatever the status says.
  ticket(p, 'T-001', { status: 'needs-human', worktree: join(p.worktrees, 'T-001') });
  mkdirSync(join(p.home, 'factory/.sessions'), { recursive: true });
  const start = run('ps', ['-o', 'lstart=', '-p', String(process.pid)], p.home, { ...process.env, LC_ALL: 'C' }).replace(/\s+/g, ' ');
  writeFileSync(join(p.home, 'factory/.sessions/T-001.json'), JSON.stringify({ id: 'T-001', kind: 'ticket', ticket: 'T-001', pid: process.pid, start }));
  const live = factory(p, ['open', 'T-001']);
  assert.equal(live.status, 1);
  assert.match(live.stderr, new RegExp(`a session works on T-001 now \\(pid ${process.pid}\\)`));
  assert.equal(factory(p, ['open', 'T-001'], { FACTORY_TICKET: 'T-004' }).status, 2);
  ticket(p, 'T-005', { status: 'needs-human' });
  assert.match(factory(p, ['open', 'T-005']).stderr, /T-005 has no saved session/);
  assert.deepEqual(claudeCalls(p), [], 'claude never started');
  assert.doesNotMatch(ticketText(p, 'T-001'), /opened session/);
});

test('console builds the tmux session with the board, the inbox and a window per waiting ticket, and attaches; again it only adds new tickets', () => {
  const p = project();
  ticket(p, 'T-002', { status: 'needs-human' });
  ticket(p, 'T-005', { status: 'needs-human' });
  ticket(p, 'T-006', { status: 'ready' });
  const r = factory(p, ['console']);
  assert.equal(r.status, 0, r.stderr);
  const calls = tmuxCalls(p);
  const runSh = join(p.home, 'factory/run.sh');
  assert.deepEqual(calls[0], ['has-session', '-t', '=factory-pilot']);
  assert.deepEqual(calls[1], ['new-session', '-d', '-s', 'factory-pilot', '-n', 'board', '-c', p.home, `'${runSh}' top`]);
  assert.deepEqual(calls[2], ['new-window', '-d', '-t', '=factory-pilot:', '-n', 'inbox', '-c', p.home, "'claude' '/factory:inbox'"]);
  assert.deepEqual(calls[3].slice(0, 8), ['new-window', '-d', '-t', '=factory-pilot:', '-n', 'T-002', '-c', p.home]);
  assert.match(calls[3][8], new RegExp(`^'${runSh.replaceAll('/', '\\/')}' open T-002 --here \\|\\| `));
  assert.equal(calls[4][5], 'T-005');
  assert.deepEqual(calls.at(-1), ['attach-session', '-t', '=factory-pilot']);
  assert.equal(calls.length, 6);
  assert.match(r.stdout, /factory-pilot: board, inbox, T-002, T-005\. Detach with Ctrl-b d/);

  ticket(p, 'T-006', { status: 'needs-human' });
  const again = factory(p, ['console'], { TMUX: '/tmp/tmux-501/default,1,0' });
  assert.equal(again.status, 0, again.stderr);
  const more = tmuxCalls(p).slice(6);
  assert.deepEqual(more.map((c) => c[0]), ['has-session', 'list-windows', 'new-window', 'switch-client']);
  assert.equal(more[2][5], 'T-006', 'only the new waiting ticket gets a window');
});

test('console without tmux prints the three commands and how to install tmux; it refuses inside a session', () => {
  const p = project();
  ticket(p, 'T-002', { status: 'needs-human' });
  const r = factory(p, ['console'], { FACTORY_TMUX: join(p.base, 'no-tmux-here') });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^tmux is not installed\\. Open three terminals in ${p.home.replaceAll('/', '\\/')} and run:\\n`));
  for (const line of ['  1. factory/run.sh top            the board', '  2. claude "/factory:inbox"       the inbox']) assert.ok(r.stdout.split('\n').includes(line), line);
  assert.match(r.stdout, /\n {2}3\. factory\/run\.sh open T-002 {4}one terminal per ticket that waits for you: T-002\n/);
  assert.match(r.stdout, /\nInstall tmux to get them in one window: (brew install tmux|sudo apt install tmux)/);
  assert.deepEqual(tmuxCalls(p), []);
  assert.equal(factory(p, ['console'], { FACTORY_TICKET: 'T-002' }).status, 2);
});

// ---------- the session sandbox ----------

// The test commands of the doctor's proposals, as config.json holds them after render --doctor.
const DOCTOR_COMMANDS = { install: '', test: 'test -d .', test_fast: '', lint: '', build: '', typecheck: 'test -e README.md', test_targeted: ['test -f *'] };
const TEST_RULES = ['Bash(test -d .)', 'Bash(test -d . *)', 'Bash(test -e README.md)', 'Bash(test -e README.md *)', 'Bash(test -f *)'];
const sessionOf = (p, id) => JSON.parse(readFileSync(join(p.home, 'factory/logs', `${id}.settings.json`), 'utf8'));

test('session_bash "sandbox" lets a sandboxed session run any Bash command the sandbox holds, and denies writes to the git files run.sh uses outside it', () => {
  const p = project({ config: { commands: DOCTOR_COMMANDS } });
  branch(p, 'T-009', { 'other.txt': 'another worktree\n' });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const { sandbox, permissions } = sessionOf(p, 'T-001');
  assert.equal(sandbox.autoAllowBashIfSandboxed, true);
  assert.equal(sandbox.allowUnsandboxedCommands, false, 'no command escapes the sandbox');
  assert.equal(sandbox.network.strictAllowlist, true);
  const gitDir = join(p.home, '.git');
  for (const path of ['hooks', 'config', 'HEAD', 'index', 'packed-refs', 'refs/heads/main', 'worktrees/T-009']) assert.ok(sandbox.filesystem.denyWrite.includes(join(gitDir, path)), path);
  assert.ok(sandbox.filesystem.denyWrite.includes(join(p.worktrees, 'T-001/.git')), 'the worktree cannot point git at another folder');
  assert.ok(!sandbox.filesystem.denyWrite.includes(join(gitDir, 'worktrees/T-001')), 'its own git folder stays writable, so it can commit');
  for (const rule of TEST_RULES) assert.ok(permissions.allow.includes(rule), `the doctor's test rule stays: ${rule}`);
  for (const rule of ['Bash(git merge *)', 'Bash(gh pr merge *)', 'Bash(glab mr merge *)', 'Bash(az repos pr update *)', 'Bash(git push * main)', 'Bash(git push *:refs/heads/main *)', 'Bash(git credential *)']) {
    assert.ok(permissions.deny.includes(rule), rule);
  }
  // The gate evidence in factory/.sessions: an Edit rule denies it, and the sandbox write list names no folder above it.
  assert.ok(permissions.deny.includes(`Edit(/${p.home}/factory/.sessions/**)`));
  for (const dir of [p.home, join(p.home, 'factory'), join(p.home, 'factory/.sessions')]) assert.ok(!sandbox.filesystem.allowWrite.includes(dir), dir);
});

test('session_bash "allowlist" keeps one allow rule per command, and without the sandbox the session has no sandbox block whatever session_bash says', () => {
  const p = project({ config: { commands: DOCTOR_COMMANDS, session_bash: 'allowlist' } });
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const listed = sessionOf(p, 'T-001');
  assert.equal(listed.sandbox.autoAllowBashIfSandboxed, false);
  assert.ok(listed.sandbox.filesystem.denyWrite.includes(join(p.home, '.git/hooks')), 'the git deny list holds in both modes');
  for (const rule of TEST_RULES) assert.ok(listed.permissions.allow.includes(rule), rule);

  const q = project({ config: { commands: DOCTOR_COMMANDS, sandbox: false } });
  ticket(q, 'T-001');
  assert.equal(factory(q, ['sequential']).status, 0);
  const open = sessionOf(q, 'T-001');
  assert.equal(open.sandbox, undefined, 'no sandbox, so no autoAllowBashIfSandboxed: the allow rules decide');
  for (const rule of TEST_RULES) assert.ok(open.permissions.allow.includes(rule), rule);
  assert.ok(open.permissions.deny.includes('Bash(git push * main)'));
});

// ---------- the wiring between the doctor and the runner ----------

test('run.sh runs the machine fixes after the install of a fresh worktree and before the baseline test, and a failing one stops the ticket', () => {
  const p = project({ testCommand: 'test -f fixed.txt', config: { commands: { install: 'echo installed > installed.txt', test: 'test -f fixed.txt', test_fast: '', lint: '', build: '' } } });
  // The doctor writes factory/.machine.json, which git ignores. Its fix needs the install, and the test needs the fix.
  writeFileSync(join(p.home, 'factory/.machine.json'), JSON.stringify({ platform: 'darwin-arm64', after_install: ['test -f installed.txt && echo fixed > fixed.txt'] }));
  ticket(p, 'T-001');
  const r = factory(p, ['sequential']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'pr-open', 'the baseline passed after the fix');
  assert.ok(existsSync(join(p.worktrees, 'T-001/fixed.txt')));

  writeFileSync(join(p.home, 'factory/.machine.json'), JSON.stringify({ after_install: ['exit 7'] }));
  ticket(p, 'T-002');
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.equal(field(p, 'T-002', 'status'), 'needs-human');
  assert.match(ticketText(p, 'T-002'), /The fix for this machine `exit 7` from factory\/\.machine\.json failed/);
  assert.equal(claudeCalls(p).length, 1, 'no session started for T-002');
});

test('run.sh passes the factory .mcp.json when Context7 is on, as for CodeGraph, and not when both are off', () => {
  const p = project({ config: { context7: { enabled: true, api_key_env: 'CONTEXT7_KEY' } } });
  writeFileSync(join(p.home, '.mcp.json'), JSON.stringify({ mcpServers: { context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp@4.9.8'] } } }));
  run('git', ['add', '.mcp.json'], p.home);
  run('git', ['commit', '-q', '-m', 'mcp'], p.home);
  run('git', ['push', '-q', 'origin', 'main'], p.home);
  ticket(p, 'T-001');
  assert.equal(factory(p, ['sequential']).status, 0);
  const [on] = claudeCalls(p);
  assert.equal(on.args[on.args.indexOf('--mcp-config') + 1], join(p.home, '.mcp.json'), 'the main checkout\'s copy: Claude Code starts its servers outside the sandbox, and the worktree\'s copy is the session\'s to edit');
  assert.ok(on.args.includes('--strict-mcp-config'));

  const config = JSON.parse(readFileSync(join(p.home, 'factory/config.json'), 'utf8'));
  config.context7.enabled = false;
  writeFileSync(join(p.home, 'factory/config.json'), JSON.stringify(config));
  ticket(p, 'T-002');
  assert.equal(factory(p, ['sequential']).status, 0);
  assert.ok(!claudeCalls(p)[1].args.includes('--mcp-config'));
});

test('setSection keeps the ticket readable for the runner', () => {
  // A guard for the fixture: run.sh must parse the tickets this file writes.
  const p = project();
  localPr(p, 'T-001', { 'a.txt': 'a\n' });
  setSection(p, 'T-001', 'Needs human', 'none');
  const r = factory(p, ['status']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /T-001 +small +pr-open/);
});
