import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOTIFY, claudeCalls, eventsOf, factory, field, localPr, notified, originLog, plugin, project, run, setSection, ticket, ticketText } from './fixtures/factory-project.mjs';

// Assume and flag: the "## Assumptions" lines a session writes, the merge policy's hold on open ones, approve's
// confirmation, the merge mode's unreviewed merge and the digest, review and the inbox, and the mode a session gets.
// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const test = (name, fn) => nodeTest(name, { timeout: 180000 }, fn);
const AUTO = (assumptions) => ({ merge: { mode: 'auto', protected_paths: [], require_ci: true }, notify_command: NOTIFY, assumptions });
const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/.source;
const LONG = 'Which of the two date helpers does the export reuse, formatDate in src/dates.js or toIsoDay in src/report/days.js';

const A1 = '- A1 2026-12-09T10:00:00Z: Which page size does the export list use? The ticket names none. Assumed: 20 rows. Why: the other lists use 20. If wrong: change PAGE_SIZE in src/export.js. State: open';
const A2 = `- A2 2026-12-09T10:05:00Z: ${LONG}. Assumed: formatDate. Why: the export already imports it. If wrong: swap the import in src/export.js. State: open`;
const A3 = '- A3 2026-12-09T10:07:00Z: The label of the export button. Assumed: "Export CSV". Why: the menu says so. If wrong: one string in src/ui.js. State: rejected 2026-12-09T11:00:00Z: use "Download CSV"';
const PLACEHOLDER = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').match(/\n## Assumptions\n(<.*>)\n/)[1];
const MALFORMED = '- A4 2026-12-09T10:09:00Z: The sort order of the rows. Assume: newest first. State: open';

const assumptions = (p, id, ...lines) => setSection(p, id, 'Assumptions', lines.join('\n'));
const heldOf = (p, id) => eventsOf(p).filter((e) => e.event === 'merge-held' && e.ticket === id).map((e) => e.detail);

test('in mode hold an open assumption holds the merge with its question, says so once, and a rejected one never holds', () => {
  const p = project({ config: AUTO('hold') });
  localPr(p, 'T-001', { 'src/export.js': 'export const PAGE_SIZE = 20;\n' });
  // A session may leave the template's placeholder above its lines: it is no assumption.
  assumptions(p, 'T-001', PLACEHOLDER, A1, A2, A3);
  const before = originLog(p, '%H');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);

  assert.equal(originLog(p, '%H'), before, 'nothing was merged');
  assert.equal(field(p, 'T-001', 'status'), 'pr-open');
  const why =
    '2 assumptions wait for your confirmation: A1 Which page size does the export list use? The ticket names none; ' +
    `A2 ${LONG.slice(0, 79)}…. Read them with \`factory/run.sh review T-001\`, then approve with \`factory/run.sh approve T-001\`, ` +
    'or correct one with `factory/run.sh resume T-001 --note "A<n>: <the right choice>"`';
  assert.deepEqual(heldOf(p, 'T-001'), [why], 'one merge-held event, not one per tick, and A3 is rejected, so it is not named');
  assert.deepEqual(notified(p).filter((line) => line.startsWith('merge-held|T-001|')), [`merge-held|T-001|${why}`], 'one notification');
});

test('approve confirms every open assumption in the git user\'s name, prints each, writes one Work log line, and merges', () => {
  const p = project({ config: AUTO('hold') });
  localPr(p, 'T-001', { 'src/export.js': 'export const PAGE_SIZE = 20;\n' });
  assumptions(p, 'T-001', A1, A2, A3);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);

  const r = factory(p, ['approve', 'T-001']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^Set aside by your approve: 2 assumptions wait for your confirmation: A1 Which page size/m);
  assert.match(r.stdout, /^Confirmed by your approve: A1 Which page size does the export list use\? The ticket names none\. Assumed: 20 rows\.$/m);
  assert.match(r.stdout, new RegExp(`^Confirmed by your approve: A2 ${LONG}\\. Assumed: formatDate\\.$`, 'm'));
  assert.doesNotMatch(r.stdout, /Confirmed by your approve: A3/, 'a rejected assumption stays the person\'s answer');
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.match(originLog(p, '%s'), /Merge branch 'factory\/T-001'/);

  const text = ticketText(p, 'T-001');
  assert.match(text, new RegExp(`^- A1 .* If wrong: change PAGE_SIZE in src/export\\.js\\. State: confirmed factory test ${TIME}$`, 'm'));
  assert.match(text, new RegExp(`^- A2 .* State: confirmed factory test ${TIME}$`, 'm'));
  assert.ok(text.includes(A3), 'A3 is unchanged');
  assert.equal((text.match(/A1, A2 confirmed by factory test with factory\/run\.sh approve\./g) ?? []).length, 1);
  assert.match(text, /It set aside: 2 assumptions wait for your confirmation/, 'the merge line names the waived hold');
});

test('in mode merge the policy merges, marks the open assumptions unreviewed, names them in the event and the digest, and a malformed line still holds', () => {
  const p = project({ config: AUTO('merge') });
  localPr(p, 'T-001', { 'src/export.js': 'export const PAGE_SIZE = 20;\n' }, { fields: { title: 'Page the export' } });
  assumptions(p, 'T-001', A1, A3);
  localPr(p, 'T-002', { 'src/sort.js': 'export const order = "desc";\n' });
  assumptions(p, 'T-002', MALFORMED);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);

  assert.equal(field(p, 'T-001', 'status'), 'merged');
  const merge = originLog(p, '%H');
  const text = ticketText(p, 'T-001');
  assert.match(text, new RegExp(`^- A1 .* State: unreviewed ${TIME}$`, 'm'));
  assert.ok(text.includes(A3));
  assert.match(text, /- run\.sh \S+: A1 merged unreviewed by the merge policy\./);
  const auto = eventsOf(p).find((e) => e.event === 'auto-merged' && e.ticket === 'T-001');
  assert.equal(auto.detail, `merge ${merge} into main. Revert: git revert -m 1 ${merge}. Unreviewed assumptions: A1 Which page size does the export list use? The ticket names none`);

  const d = factory(p, ['digest']);
  assert.equal(d.status, 0, d.stderr);
  const lines = d.stdout.split('\n');
  assert.ok(lines.includes(`  revert: git revert -m 1 ${merge}`), 'the revert command stops before the assumptions');
  assert.ok(lines.includes('  unreviewed assumptions: A1 Which page size does the export list use? The ticket names none'), d.stdout);
  assert.match(d.stdout, /Unreviewed assumptions merged without your check\./);

  // A line the policy cannot read waits for a person in every mode.
  assert.equal(field(p, 'T-002', 'status'), 'pr-open');
  assert.match(heldOf(p, 'T-002')[0], /^1 assumption waits for your confirmation: A4 does not follow the assumption format: 2026-12-09T10:09:00Z: The sort order of the rows\. Assume: newest first\. State: …\. Read them/, 'cut at 80 characters');
});

test('in mode ask a ticket without assumptions merges and prints exactly as before, and an open assumption from an earlier mode still holds', () => {
  const p = project({ config: AUTO('ask') });
  localPr(p, 'T-001', { 'src/export.js': 'x\n' });
  assert.doesNotMatch(factory(p, ['review', 'T-001']).stdout, /Assumptions|A<n>/);
  const item = JSON.parse(factory(p, ['inbox', '--json']).stdout).items.find((i) => i.ticket === 'T-001');
  assert.deepEqual(item.actions.map((a) => a.command), ['factory/run.sh review T-001', 'factory/run.sh approve T-001']);
  assert.equal(item.reason, 'T-001 waits for your review and merge: the local PR factory/logs/T-001-pr.md.');
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  const merge = originLog(p, '%H');
  assert.equal(eventsOf(p).find((e) => e.event === 'auto-merged').detail, `merge ${merge} into main. Revert: git revert -m 1 ${merge}`);
  assert.doesNotMatch(factory(p, ['digest']).stdout, /unreviewed/i);

  localPr(p, 'T-002', { 'src/other.js': 'x\n' });
  assumptions(p, 'T-002', A1);
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  assert.equal(field(p, 'T-002', 'status'), 'pr-open');
  assert.match(heldOf(p, 'T-002')[0], /^1 assumption waits for your confirmation: A1 Which page size/);
});

test('review and the inbox list each assumption with its state and name the command that corrects one', () => {
  const p = project();
  localPr(p, 'T-001', { 'src/export.js': 'x\n' });
  assumptions(p, 'T-001', A1, A3, MALFORMED);
  const correct = 'factory/run.sh resume T-001 --note "A<n>: <the right choice>"';

  const r = factory(p, ['review', 'T-001']);
  assert.equal(r.status, 0, r.stderr);
  const block = [
    'Assumptions the session made:',
    '  A1 open: Which page size does the export list use? The ticket names none. Assumed: 20 rows. Why: the other lists use 20. If wrong: change PAGE_SIZE in src/export.js.',
    '  A3 rejected 2026-12-09T11:00:00Z: use "Download CSV": The label of the export button. Assumed: "Export CSV". Why: the menu says so. If wrong: one string in src/ui.js.',
    '  A4 open, not in the assumption format: 2026-12-09T10:09:00Z: The sort order of the rows. Assume: newest first. State: open',
    'Correct one:',
    `  ${correct}`,
  ].join('\n');
  assert.ok(r.stdout.includes(block), r.stdout);

  const item = JSON.parse(factory(p, ['inbox', '--json']).stdout).items.find((i) => i.ticket === 'T-001');
  assert.deepEqual(item.reason.split('\n').slice(1), [
    'Assumptions:',
    '- A1 open: Which page size does the export list use? The ticket names none. Assumed: 20 rows.',
    '- A3 rejected 2026-12-09T11:00:00Z: use "Download CSV": The label of the export button. Assumed: "Export CSV".',
    '- A4 open, not in the assumption format: 2026-12-09T10:09:00Z: The sort order of the rows. Assume: newest first. State: open',
  ]);
  assert.deepEqual(item.actions.at(-1), { label: 'Correct an assumption', command: correct });
  const text = factory(p, ['inbox']).stdout;
  assert.ok(text.includes('   - A1 open: Which page size does the export list use?'), text);
  assert.ok(text.includes(`   - Correct an assumption: ${correct}`), text);

  // Nothing is open: the lines stay, and nothing offers a correction.
  localPr(p, 'T-002', { 'src/ui.js': 'x\n' });
  assumptions(p, 'T-002', A3);
  assert.doesNotMatch(factory(p, ['review', 'T-002']).stdout, /Correct one/);
  const done = JSON.parse(factory(p, ['inbox', '--json']).stdout).items.find((i) => i.ticket === 'T-002');
  assert.match(done.reason, /\n- A3 rejected /);
  assert.deepEqual(done.actions.map((a) => a.command), ['factory/run.sh review T-002', 'factory/run.sh approve T-002']);
});

test('a ticket session gets the assumptions mode as FACTORY_ASSUMPTIONS, and a missing or unknown key means ask', () => {
  for (const [value, expected] of [['hold', 'hold'], ['merge', 'merge'], ['ask', 'ask'], [undefined, 'ask'], ['sometimes', 'ask']]) {
    const p = project();
    const file = join(p.home, 'factory/config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    if (value === undefined) delete config.assumptions;
    else config.assumptions = value;
    writeFileSync(file, JSON.stringify(config, null, 2));
    run('git', ['commit', '-q', '--allow-empty', '-am', 'config'], p.home);
    run('git', ['push', '-q', 'origin', 'main'], p.home);
    ticket(p, 'T-001');
    assert.equal(factory(p, ['sequential']).status, 0);
    assert.equal(claudeCalls(p)[0].env.FACTORY_ASSUMPTIONS, expected, `assumptions ${value}`);
  }
});

test('memcheck passes with a decisions note that links the archived tickets it came from', () => {
  const p = project();
  ticket(p, 'T-007', { status: 'done' });
  writeFileSync(join(p.home, 'factory/archive/T-007.md'), ticketText(p, 'T-007'));
  writeFileSync(
    join(p.home, 'factory/memory/decisions.md'),
    [
      '---',
      'type: memory',
      'topic: decisions',
      'updated: 2026-12-09',
      'sources: [T-007]',
      '---',
      '# Decisions',
      '',
      '- Page size of the export list: 20 rows. Confirmed in [[T-007]].',
      '- Label of the export button: "Download CSV", not "Export CSV". Decided by a person in [[T-007]].',
      '- Date helper of the export: formatDate. Unreviewed: follow it, and flag it again. Assumed in [[T-007]].',
      '',
    ].join('\n'),
  );
  writeFileSync(join(p.home, 'factory/memory/INDEX.md'), '- [[decisions]]: answers to questions tickets met, confirmed, decided or unreviewed\n');
  const r = factory(p, ['memcheck']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /memcheck: 1 notes, \d+ files, all links resolve/);
});
