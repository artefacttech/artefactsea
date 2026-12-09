import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventsOf, factory, localPr, project } from './fixtures/factory-project.mjs';

// run.sh autonomy: how many tickets merged without a person, why tickets stopped for one, and how long an answer took,
// from the event log alone.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const test = (name, fn) => nodeTest(name, { timeout: 180000 }, fn);
const SINCE = '2026-12-01T00:00:00Z';

const entry = ([time, event, ticket, detail = '', cost_usd = null]) => ({ time: `2026-${time}:00Z`, event, ticket, status: '', cost_usd, detail });

const HISTORY = [
  // T-007 merged before the window, so it is not counted.
  ['11-30T00:00', 'needs-human', 'T-007', 'Question: the coder is blocked: no access.'],
  ['11-30T01:00', 'auto-merged', 'T-007', 'merge old into main. Revert: git revert -m 1 old', 9],
  // T-001: the policy merged it and nobody was asked.
  ['12-02T10:00', 'pr-opened', 'T-001'],
  ['12-02T10:05', 'auto-merged', 'T-001', 'merge aaa into main. Revert: git revert -m 1 aaa', 1],
  // T-002: stopped on the budget, which run.sh and the session end both log, answered after 2 hours, merged by the policy.
  ['12-02T11:00', 'needs-human', 'T-002', 'Question: budget reached before the gate. Should the ticket get more budget?'],
  ['12-02T11:00', 'needs-human', 'T-002', 'Question: budget reached before the gate. Should the ticket get more budget?'],
  ['12-02T13:00', 'resumed', 'T-002', 'by a person: budget_usd 4.00'],
  ['12-02T14:00', 'auto-merged', 'T-002', 'merge bbb into main. Revert: git revert -m 1 bbb', 3],
  // T-003: held for assumptions, approved by a person after 30 minutes.
  ['12-03T09:00', 'merge-held', 'T-003', '2 assumptions wait for your confirmation: A1 page size; A2 label'],
  ['12-03T09:30', 'merged', 'T-003', 'merge ccc into main by a person. Revert: git revert -m 1 ccc', 2],
  // T-004: held while CI ran, then the policy merged it. No person answered, so it is no stop.
  ['12-03T10:00', 'merge-held', 'T-004', 'CI is pending, and require_ci needs green or none'],
  ['12-03T10:20', 'auto-merged', 'T-004', 'merge ddd into main. Revert: git revert -m 1 ddd', 1],
  // T-005 waits now, for a reason no rule names. T-006 is in work. A retro is no ticket.
  ['12-04T08:00', 'needs-human', 'T-005', 'Question: which of the two tax tables applies?'],
  ['12-04T09:00', 'session-end', 'T-006'],
  ['12-04T10:00', 'needs-human', 'retro-T-001', 'Question: budget'],
];

test('autonomy counts hands-off merges, stops by reason, each stop once, and the median wait for a person', () => {
  const p = project();
  mkdirSync(join(p.home, 'factory/logs'), { recursive: true });
  writeFileSync(join(p.home, 'factory/logs/events.jsonl'), `${HISTORY.map((line) => JSON.stringify(entry(line))).join('\n')}\n`);

  const r = factory(p, ['autonomy', '--since', SINCE, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const n = JSON.parse(r.stdout);
  assert.deepEqual(n.merged, [
    { id: 'T-001', by: 'policy', handsOff: true, stops: 0, cost: 1 },
    { id: 'T-002', by: 'policy', handsOff: false, stops: 1, cost: 3 },
    { id: 'T-003', by: 'person', handsOff: false, stops: 1, cost: 2 },
    { id: 'T-004', by: 'policy', handsOff: true, stops: 0, cost: 1 },
  ]);
  assert.deepEqual(n.open, [{ id: 'T-005', waiting: true }, { id: 'T-006', waiting: false }]);
  assert.deepEqual(n.reasons, [['budget', 1], ['assumptions to confirm', 1], ['other question', 1]]);
  assert.deepEqual(n.stops.map((s) => [s.ticket, s.by_person]), [['T-002', true], ['T-003', true], ['T-005', false]]);
  assert.equal(n.medianWaitMs, (120 + 30) / 2 * 60000, 'the median of 2 hours and 30 minutes');

  const text = factory(p, ['autonomy', '--since', SINCE]).stdout;
  assert.match(text, /^Autonomy since 2026-12-01T00:00:00Z$/m);
  assert.match(text, /^Merged tickets: 4, of them 2 without a person \(50%\)\.$/m);
  assert.match(text, /^  merged by the merge policy, no person involved: +2, average cost 1\.00 USD$/m);
  assert.match(text, /^  merged by the merge policy after a person answered: +1, average cost 3\.00 USD$/m);
  assert.match(text, /^  merged by a person, with approve or on the host: +1, average cost 2\.00 USD$/m);
  assert.match(text, /^Open tickets: 2, of them 1 wait for a person now: T-005\.$/m);
  assert.match(text, /^Stops for a person: 3, 0\.5 per merged ticket\.$/m);
  assert.match(text, /^  budget +1$/m);
  assert.match(text, /^A person answered 2 of them, after 1\.3 h in the median\.$/m);
});

test('autonomy reads what a real policy merge and a real hold write, and says so when nothing happened', () => {
  const empty = project();
  const none = factory(empty, ['autonomy']);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /^No ticket merged in this time\.$/m);
  assert.match(none.stdout, /^No ticket stopped for a person\.$/m);

  const p = project({ config: { merge: { mode: 'auto', protected_paths: ['db/**'], require_ci: true } } });
  localPr(p, 'T-001', { 'src/a.js': 'export const a = 1;\n' });
  localPr(p, 'T-002', { 'db/schema.sql': 'create table t (id int);\n' });
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.ok(eventsOf(p).some((e) => e.event === 'auto-merged' && e.ticket === 'T-001'));
  const n = JSON.parse(factory(p, ['autonomy', '--json']).stdout);
  assert.deepEqual(n.merged.map((m) => [m.id, m.handsOff]), [['T-001', true]]);
  assert.deepEqual(n.open, [{ id: 'T-002', waiting: true }]);
  assert.deepEqual(n.reasons, [['protected path', 1]]);

  assert.equal(factory(p, ['approve', 'T-002']).status, 0);
  const after = JSON.parse(factory(p, ['autonomy', '--json']).stdout);
  assert.deepEqual(after.merged.map((m) => [m.id, m.by, m.handsOff]), [['T-001', 'policy', true], ['T-002', 'person', false]]);
  assert.equal(after.stops[0].by_person, true);

  const bad = factory(p, ['autonomy', '--since', 'yesterday']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--since takes an ISO time/);
});
