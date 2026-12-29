import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const root = join(import.meta.dirname, '..');
const script = join(root, 'templates', 'story-next.mjs');
const template = readFileSync(join(root, 'templates', 'story.md'), 'utf8');

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OTHER = 'ffffffffffffffffffffffffffffffffffffffff';
const T = '2026-12-10T08:00:00Z';

function folder() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'orca-next-')));
}

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function run(...args) {
  const r = spawnSync('node', [script, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function next(file, ...args) {
  const r = run(file, '--json', ...args);
  assert.equal(r.code, 0, r.out + r.err);
  const j = JSON.parse(r.out);
  return { ...j, ids: j.run.map((s) => s.id), busy: j.running.map((s) => s.id), waiting: j.waits.map((s) => s.id) };
}

function round(n, o = {}) {
  const lines = [`### Round ${n}`, `Head: ${o.head ?? HEAD}`];
  lines.push(`- reviewer: ${o.reviewer ?? 'PASS'}`, '- security: PASS', `- qa: ${o.qa ?? 'PASS'}`, `- po: ${o.po ?? 'ACCEPT'}`, `- ci: ${o.ci ?? 'PASS'}`);
  lines.push(...(o.findings?.length ? ['Findings:', ...o.findings] : ['Findings: none']));
  return lines.join('\n');
}

const failed = (n, o = {}) => round(n, { reviewer: 'FAIL', po: 'REJECT', findings: ['- [reviewer] major src/a.js:3, wrong filter, apply it'], ...o });

// Builds a story from the shipped template, so the tests follow the template's fields and sections.
function story(fields = {}, sections = {}) {
  const f = { key: 'PROJ-1', title: 'Export the list', line: 'small', status: 'running', branch: `agent/${fields.key ?? 'PROJ-1'}-export`, created: T, run: 'run_1', ...fields };
  let text = template;
  for (const [k, v] of Object.entries(f)) {
    const re = new RegExp(`^${k}:.*$`, 'm');
    assert.match(text, re, `the template has the field ${k}`);
    text = text.replace(re, `${k}: ${v}`);
  }
  const s = {
    'Acceptance criteria': '- [ ] AC1: The export holds one row per item.\n- [ ] AC2: An empty list exports the header only.',
    'Gate results': '',
    Steps: '',
    ...sections,
  };
  for (const [name, body] of Object.entries(s)) {
    const re = new RegExp(`(^## ${name}\\n)[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm');
    assert.match(text, re, `the template has the section ${name}`);
    text = text.replace(re, (_, h) => `${h}${Array.isArray(body) ? body.join('\n') : body}\n\n`);
  }
  return text;
}

function storyFile(fields, sections) {
  const dir = folder();
  write(dir, { 'PROJ-1/story.md': story(fields, sections) });
  return join(dir, 'PROJ-1', 'story.md');
}

const PLAN = 'Step 1: add the export.\n\nOpen decisions: none';
const OPEN_PLAN = 'Step 1: add the export.\n\nOpen decisions:\n- CSV or JSON?';
const TESTS = 'File: /repo/.agent-out/PROJ-1/acceptance.test.js';
const designed = { Plan: PLAN, 'Acceptance tests': TESTS };
const withPr = { pr: '12', head: HEAD };
const still = ['--base-moved', 'false'];

// The template

test('the template carries the Steps section as its last section', () => {
  assert.match(template, /\n## Steps\n[^\n]*started[^\n]*completed[^\n]*\n$/);
});

// run

test('run: offered while the run id is empty, with the run-create command', () => {
  const r = next(storyFile({ status: 'ready', run: '' }));
  assert.deepEqual(r.ids, ['run']);
  assert.match(r.run[0].action, /orca orchestration run-create --objective "PROJ-1: Export the list" --json/);
  assert.match(r.run[0].action, /story-check --to running/);
});

test('run: not offered once the run id is recorded', () => {
  assert.ok(!next(storyFile()).ids.includes('run'));
});

// The three lines

test('feature line: design and qa-write are offered together, and code waits', () => {
  const r = next(storyFile({ line: 'feature' }));
  assert.deepEqual(r.ids, ['design', 'qa-write']);
  assert.match(r.run[0].action, /--name design-PROJ-1 /);
  assert.match(r.run[0].action, /orca-sdlc:planner/);
  assert.match(r.run[1].action, /--name qa-PROJ-1-write /);
  assert.match(r.run[1].action, /orca-sdlc:criteria-testing/);
  assert.match(r.run[0].log, /^- design started <UTC time> dispatch <id>$/);
  assert.deepEqual(r.waiting, ['code']);
});

test('feature line: the architect is named only when architecture is true', () => {
  assert.match(next(storyFile({ line: 'feature', architecture: 'true' })).run[0].action, /orca-sdlc:architect/);
  assert.doesNotMatch(next(storyFile({ line: 'feature' })).run[0].action, /orca-sdlc:architect/);
});

test('small line: code is offered right after the run, with no design step', () => {
  const r = next(storyFile({ line: 'small' }));
  assert.deepEqual(r.ids, ['code']);
  assert.match(r.run[0].action, /--name agent-PROJ-1 /);
  assert.match(r.run[0].action, /orca-sdlc:test-first-coding/);
  assert.match(r.run[0].action, /orca-sdlc:ponytail/);
});

test('bug line: code is offered right after the run, and the graph has no extra step', () => {
  const r = next(storyFile({ line: 'bug' }, { 'Acceptance criteria': '- [ ] AC1: The export keeps the last row.' }));
  assert.deepEqual(r.ids, ['code']);
  assert.deepEqual(r.waiting, []);
});

test('a story with ui true gets the UI lines in the code action', () => {
  assert.match(next(storyFile({ ui: 'true' })).run[0].action, /orca-sdlc:ui-ux-pro-max/);
  assert.doesNotMatch(next(storyFile()).run[0].action, /ui-ux-pro-max/);
});

// design, qa-write

test('qa-write: waits while the story has no criteria', () => {
  const r = next(storyFile({ line: 'feature', status: 'ready', run: '' }, { 'Acceptance criteria': '- [ ] AC1:\n- [ ] AC2:' }));
  assert.deepEqual(r.ids, ['run']);
  const s = next(storyFile({ line: 'feature' }, { 'Acceptance criteria': '- [ ] AC1:\n- [ ] AC2:' }));
  assert.ok(!s.ids.includes('qa-write'));
  assert.ok(s.waiting.includes('qa-write'));
});

test('a started step is running and is not offered again', () => {
  const r = next(storyFile({ line: 'feature' }, { Steps: [`- design started ${T} dispatch ctx_1`] }));
  assert.deepEqual(r.ids, ['qa-write']);
  assert.deepEqual(r.busy, ['design']);
  assert.equal(r.running[0].worker, 'design-PROJ-1');
  assert.equal(r.running[0].since, T);
});

test('a worker in the dispatches map counts as started', () => {
  const r = next(storyFile({ line: 'feature', dispatches: '{design-PROJ-1: ctx_1, qa-PROJ-1-write: ctx_2}' }));
  assert.deepEqual(r.ids, []);
  assert.deepEqual(r.busy, ['design', 'qa-write']);
});

test('a completed step never appears again', () => {
  const steps = [`- design started ${T} dispatch ctx_1`, `- qa-write started ${T} dispatch ctx_2`, `- design completed ${T} /w/.agent-out/PROJ-1/design-PROJ-1.md`, `- qa-write completed ${T} /w/.agent-out/PROJ-1/qa-PROJ-1-write.md`];
  const r = next(storyFile({ line: 'feature' }, { ...designed, Steps: steps }));
  assert.deepEqual(r.ids, ['code']);
  assert.deepEqual(r.busy, []);
  assert.deepEqual(r.stalled, []);
});

test('code: waits on the feature line until design and qa-write are completed', () => {
  const r = next(storyFile({ line: 'feature' }, { Plan: PLAN, Steps: [`- design completed ${T}`, `- qa-write started ${T} dispatch ctx_2`] }));
  assert.deepEqual(r.ids, []);
  assert.deepEqual(r.busy, ['qa-write']);
  assert.match(r.waits.find((w) => w.id === 'code').reasons.join(' '), /qa-write/);
});

// plan-gate

test('plan-gate: offered when the Plan ends with open decisions, and code waits', () => {
  const r = next(storyFile({ line: 'feature' }, { ...designed, Plan: OPEN_PLAN }));
  assert.deepEqual(r.ids, ['plan-gate']);
  assert.match(r.run[0].action, /gate-create --question "Approve the plan for PROJ-1\?" --options '\["approve","revise"\]'/);
  assert.ok(r.waiting.includes('code'));
});

test('plan-gate: skipped when the Plan ends with Open decisions: none', () => {
  const r = next(storyFile({ line: 'feature' }, designed));
  assert.deepEqual(r.ids, ['code']);
});

test('plan-gate: a started gate waits for the user, and approve opens code', () => {
  const asked = next(storyFile({ line: 'feature' }, { ...designed, Plan: OPEN_PLAN, Steps: [`- plan-gate started ${T}`] }));
  assert.deepEqual(asked.ids, []);
  assert.equal(asked.user.length, 1);
  assert.match(asked.user[0], /plan/);
  const approved = next(storyFile({ line: 'feature' }, { ...designed, Plan: OPEN_PLAN, Steps: [`- plan-gate started ${T}`, `- plan-gate completed ${T} approve`] }));
  assert.deepEqual(approved.ids, ['code']);
});

test('plan-gate: revise offers design again, and the new plan gets a new gate', () => {
  const steps = [`- design completed ${T}`, `- plan-gate started ${T}`, `- plan-gate completed ${T} revise`];
  const revise = next(storyFile({ line: 'feature' }, { ...designed, Plan: OPEN_PLAN, Steps: steps }));
  assert.deepEqual(revise.ids, ['design']);
  const again = next(storyFile({ line: 'feature' }, { ...designed, Plan: OPEN_PLAN, Steps: [...steps, `- design started ${T} dispatch ctx_9`] }));
  assert.deepEqual(again.ids, []);
  assert.deepEqual(again.busy, ['design']);
  const redone = next(storyFile({ line: 'feature' }, { ...designed, Plan: OPEN_PLAN, Steps: [...steps, `- design started ${T} dispatch ctx_9`, `- design completed ${T}`] }));
  assert.deepEqual(redone.ids, ['plan-gate']);
});

// code and the early gate round

test('code: a started coder with no PR is running, and no gate round is offered', () => {
  const r = next(storyFile({}, { Steps: [`- code started ${T} dispatch ctx_3`] }), ...still);
  assert.deepEqual(r.ids, []);
  assert.deepEqual(r.busy, ['code']);
  assert.match(r.running[0].on_report, /gate-1\.md/);
});

test('gate-round 1: offered as soon as pr and head are recorded, before the code step has its completed line', () => {
  const r = next(storyFile(withPr, { Steps: [`- code started ${T} dispatch ctx_3`] }), ...still);
  assert.deepEqual(r.ids, ['gate-round-1']);
  const a = r.run[0].action;
  assert.match(a, /story-check --to qc-gate --action gate-round/);
  assert.match(a, /round1\.diff/);
  assert.match(a, /--name gate-PROJ-1-1 --base-branch origin\/agent\/PROJ-1-export/);
  assert.match(a, /orca-sdlc:reviewer/);
  assert.match(r.run[0].log, /^- gate-round-1 started <UTC time> dispatch <id>$/);
});

test('gate-round: waits for the --base-moved fact', () => {
  const r = next(storyFile(withPr));
  assert.deepEqual(r.ids, []);
  assert.match(r.waits.find((w) => w.id === 'gate-round-1').reasons.join(' '), /--base-moved/);
});

test('gate-round: refused by the story-check rules, with its reasons', () => {
  const r = next(storyFile(withPr, { 'Acceptance criteria': '- [ ] AC1: One row per item.' }), ...still);
  assert.deepEqual(r.ids, []);
  assert.match(r.waits.find((w) => w.id === 'gate-round-1').reasons.join(' '), /acceptance criteria/);
});

test('gate-round: a started round is running, and a recorded round is not offered again', () => {
  const started = next(storyFile({ ...withPr, status: 'qc-gate' }, { Steps: [`- gate-round-1 started ${T} dispatch ctx_4`] }), ...still);
  assert.deepEqual(started.ids, []);
  assert.deepEqual(started.busy, ['gate-round-1']);
  assert.equal(started.running[0].worker, 'gate-PROJ-1-1');
  const recorded = next(storyFile({ ...withPr, status: 'qc-gate' }, { 'Gate results': round(1), Steps: [`- gate-round-1 started ${T} dispatch ctx_4`, `- gate-round-1 completed ${T}`] }), ...still, '--pr-head', HEAD);
  assert.ok(!recorded.ids.includes('gate-round-1'));
});

// rebase

test('rebase: offered before the round when the base moved', () => {
  const r = next(storyFile(withPr), '--base-moved', 'true');
  assert.deepEqual(r.ids, ['rebase-1']);
  assert.match(r.run[0].action, /--subject "Rebase PROJ-1"/);
});

test('rebase: not offered when the base stands, running once started, and the round follows its completion', () => {
  assert.ok(!next(storyFile(withPr), ...still).ids.includes('rebase-1'));
  const started = next(storyFile(withPr, { Steps: [`- rebase-1 started ${T}`] }), '--base-moved', 'true');
  assert.deepEqual(started.ids, []);
  assert.deepEqual(started.busy, ['rebase-1']);
  const completed = next(storyFile(withPr, { Steps: [`- rebase-1 started ${T}`, `- rebase-1 completed ${T}`] }), ...still);
  assert.deepEqual(completed.ids, ['gate-round-1']);
});

test('rebase: a full pass with a moved base gets a rebase before the merge gate', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate' }, { 'Gate results': round(1) }), '--base-moved', 'true', '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['rebase-1']);
});

test('rebase: a stale story gets a rebase', () => {
  const r = next(storyFile({ ...withPr, status: 'stale' }, { 'Gate results': round(1) }), '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['rebase-1']);
});

// fix

test('fix: offered after a failed round while loop_count is below 3', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate', loop_count: '1' }, { 'Gate results': failed(1) }), ...still);
  assert.deepEqual(r.ids, ['fix-1']);
  assert.match(r.run[0].action, /--subject "Fix PROJ-1 #1" --body-file \.agent-out\/PROJ-1\/fix-1\.md/);
  assert.match(r.run[0].action, /story-check --to running/);
});

test('fix: a round with ci FAIL and SKIPPED verdicts is a failed round', () => {
  const block = ['### Round 1', `Head: ${HEAD}`, '- reviewer: SKIPPED', '- security: SKIPPED', '- qa: SKIPPED', '- po: SKIPPED', '- ci: FAIL', 'Findings:', '- [ci] blocker ci.yml:1, the PR conflicts with the base, rebase on the base'].join('\n');
  assert.deepEqual(next(storyFile({ ...withPr, status: 'qc-gate', loop_count: '1' }, { 'Gate results': block }), ...still).ids, ['fix-1']);
});

test('fix: not offered after a passed round', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate' }, { 'Gate results': round(1) }), ...still, '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['merge-gate']);
});

test('fix: a started fix is running, and its completion offers the next round', () => {
  const base = { ...withPr, status: 'running', loop_count: '1', dispatches: '{agent-PROJ-1: ctx_3}' };
  const started = next(storyFile(base, { 'Gate results': failed(1), Steps: [`- fix-1 started ${T}`] }), ...still);
  assert.deepEqual(started.ids, []);
  assert.deepEqual(started.busy, ['fix-1']);
  assert.match(started.running[0].on_report, /gate-2\.md/);
  const completed = next(storyFile(base, { 'Gate results': failed(1), Steps: [`- fix-1 started ${T}`, `- fix-1 completed ${T}`] }), ...still);
  assert.deepEqual(completed.ids, ['gate-round-2']);
});

test('fix: a new head after a failed round offers the next round', () => {
  const r = next(storyFile({ ...withPr, loop_count: '1' }, { 'Gate results': failed(1, { head: OTHER }) }), ...still);
  assert.deepEqual(r.ids, ['gate-round-2']);
});

// needs-human

test('needs-human: offered when loop_count is 3 and the last round failed', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate', loop_count: '3' }, { 'Gate results': [failed(1), failed(2), failed(3)] }), ...still);
  assert.deepEqual(r.ids, ['needs-human']);
  assert.match(r.run[0].action, /story-check --to needs-human/);
});

test('needs-human: not offered at loop_count 2', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate', loop_count: '2' }, { 'Gate results': [failed(1), failed(2)] }), ...still);
  assert.deepEqual(r.ids, ['fix-2']);
});

test('needs-human: a story at that status offers no step and shows the question and the way back', () => {
  const r = next(storyFile({ ...withPr, status: 'needs-human', loop_count: '3' }, { 'Gate results': [failed(1), failed(2), failed(3)], 'Needs human': 'Question: which criterion holds? Recommended: fix AC3. Other options: drop AC3.' }), ...still);
  assert.deepEqual(r.ids, []);
  assert.match(r.user[0], /which criterion holds/);
  assert.match(r.waits[0].reasons.join(' '), /--reset-loops/);
});

test('a closed PR goes to the user', () => {
  const r = next(storyFile({ ...withPr, status: 'pr-open' }, { 'Gate results': round(1) }), '--pr-state', 'closed');
  assert.deepEqual(r.ids, ['needs-human']);
});

// merge-gate

test('merge-gate: offered on a full pass at the current head, with ci PASS or NONE', () => {
  for (const ci of ['PASS', 'NONE']) {
    const r = next(storyFile({ ...withPr, status: 'qc-gate' }, { 'Gate results': round(1, { ci }) }), ...still, '--pr-head', HEAD);
    assert.deepEqual(r.ids, ['merge-gate'], ci);
    assert.match(r.run[0].action, new RegExp(`story-check --to pr-open --action merge-gate --head ${HEAD}`));
    assert.match(r.run[0].action, /--options '\["merge","revise"\]'/);
  }
});

test('merge-gate: not offered on ci FAIL, on a moved head, or without the --pr-head fact', () => {
  const ciFail = next(storyFile({ ...withPr, status: 'qc-gate', loop_count: '1' }, { 'Gate results': round(1, { ci: 'FAIL' }) }), ...still, '--pr-head', HEAD);
  assert.deepEqual(ciFail.ids, ['fix-1']);
  const moved = next(storyFile({ ...withPr, status: 'qc-gate' }, { 'Gate results': round(1) }), ...still, '--pr-head', OTHER);
  assert.deepEqual(moved.ids, ['gate-round-2']);
  assert.match(moved.run[0].action, new RegExp(OTHER));
  const noFact = next(storyFile({ ...withPr, status: 'qc-gate' }, { 'Gate results': round(1) }), ...still);
  assert.deepEqual(noFact.ids, []);
  assert.match(noFact.waits.find((w) => w.id === 'merge-gate').reasons.join(' '), /--pr-head/);
});

test('merge-gate: a passed round with a major finding is a failed round', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate', loop_count: '1' }, { 'Gate results': round(1, { findings: ['- [qa] major src/a.js:1, no test, add one'] }) }), ...still, '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['fix-1']);
});

test('merge-gate: a started gate waits for the user and is not offered again', () => {
  const r = next(storyFile({ ...withPr, status: 'pr-open' }, { 'Gate results': round(1), Steps: [`- merge-gate started ${T}`] }), ...still, '--pr-head', HEAD);
  assert.deepEqual(r.ids, []);
  assert.match(r.user[0], /merge gate/);
});

test('merge-gate: the answer revise offers a fix with the user\'s notes, then a new round', () => {
  const steps = [`- gate-round-1 completed ${T}`, `- merge-gate started ${T}`, `- merge-gate completed ${T} revise`];
  const r = next(storyFile({ ...withPr, status: 'pr-open' }, { 'Gate results': round(1), Steps: steps }), ...still, '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['fix-1']);
  const fixed = next(storyFile({ ...withPr, status: 'running', loop_count: '1' }, { 'Gate results': round(1), Steps: [...steps, `- fix-1 started ${T}`, `- fix-1 completed ${T}`] }), ...still, '--pr-head', HEAD);
  assert.deepEqual(fixed.ids, ['gate-round-2']);
});

// wait-merge, retro, record, done

const gated = [`- gate-round-1 completed ${T}`, `- merge-gate started ${T}`, `- merge-gate completed ${T} merge`];

test('wait-merge: offered after the answer merge, then it waits for the user\'s merge', () => {
  const open = { ...withPr, status: 'pr-open' };
  const r = next(storyFile(open, { 'Gate results': round(1), Steps: gated }), ...still, '--pr-head', HEAD, '--pr-state', 'open');
  assert.deepEqual(r.ids, ['wait-merge']);
  assert.match(r.run[0].action, /Merge PR 12 on the host; I continue when it is merged/);
  const waiting = next(storyFile(open, { 'Gate results': round(1), Steps: [...gated, `- wait-merge started ${T}`] }), ...still, '--pr-head', HEAD, '--pr-state', 'open');
  assert.deepEqual(waiting.ids, []);
  assert.match(waiting.user[0], /Merge PR 12/);
});

test('retro: offered only after --pr-state merged, and record waits for it', () => {
  const open = { ...withPr, status: 'pr-open' };
  const steps = [...gated, `- wait-merge started ${T}`];
  assert.deepEqual(next(storyFile(open, { 'Gate results': round(1), Steps: steps }), '--pr-state', 'open', ...still, '--pr-head', HEAD).ids, []);
  const r = next(storyFile(open, { 'Gate results': round(1), Steps: steps }), '--pr-state', 'merged');
  assert.deepEqual(r.ids, ['retro']);
  assert.match(r.run[0].action, /story-check --to merged/);
  assert.match(r.run[0].action, /--name retro-PROJ-1 /);
  assert.match(r.run[0].action, /orca-sdlc:retro-notes/);
});

test('record: offered after the retro is completed, and a running retro is not offered again', () => {
  const merged = { ...withPr, status: 'merged' };
  const running = next(storyFile(merged, { 'Gate results': round(1), Steps: [`- retro started ${T} dispatch ctx_7`] }));
  assert.deepEqual(running.ids, []);
  assert.deepEqual(running.busy, ['retro']);
  const r = next(storyFile(merged, { 'Gate results': round(1), Steps: [`- retro started ${T} dispatch ctx_7`, `- retro completed ${T}`] }));
  assert.deepEqual(r.ids, ['record']);
  assert.match(r.run[0].action, /track-log\.csv/);
  assert.match(r.run[0].action, /story-check --to done/);
});

test('done: a done story offers nothing', () => {
  const r = next(storyFile({ ...withPr, status: 'done' }, { 'Gate results': round(1) }));
  assert.equal(r.done, true);
  assert.deepEqual([r.ids, r.busy, r.stalled, r.waiting, r.user], [[], [], [], [], []]);
});

// Stalled steps

test('a running step whose worker is not alive is stalled, with the restart as recovery', () => {
  const file = storyFile({ line: 'feature' }, { Steps: [`- design started ${T} dispatch ctx_1`, `- qa-write started ${T} dispatch ctx_2`] });
  const r = next(file, '--alive', 'qa-PROJ-1-write,agent-PROJ-9');
  assert.deepEqual(r.busy, ['qa-write']);
  assert.equal(r.stalled.length, 1);
  assert.equal(r.stalled[0].id, 'design');
  assert.equal(r.stalled[0].worker, 'design-PROJ-1');
  assert.match(r.stalled[0].recovery, /worker-start --spec-file \.agent-out\/PROJ-1\/design\.md .*--name design-PROJ-1 /);
  assert.deepEqual(next(file, '--alive', 'qa-PROJ-1-write,design-PROJ-1').stalled, []);
  assert.deepEqual(next(file).stalled, []);
});

test('a fix whose coder runs under a fix worker name is alive', () => {
  const file = storyFile({ ...withPr, loop_count: '1' }, { 'Gate results': failed(1), Steps: [`- fix-1 started ${T}`] });
  assert.deepEqual(next(file, ...still, '--alive', 'agent-PROJ-1-fix-1').stalled, []);
  assert.equal(next(file, ...still, '--alive', 'agent-PROJ-12').stalled[0].id, 'fix-1');
});

test('a step that waits for the user is never stalled', () => {
  const r = next(storyFile({ ...withPr, status: 'pr-open' }, { 'Gate results': round(1), Steps: [`- merge-gate started ${T}`] }), ...still, '--pr-head', HEAD, '--alive', 'x');
  assert.deepEqual(r.stalled, []);
});

// Idempotence, text output, old stories, errors

test('two calls on the same file give the same output, and the script writes nothing', () => {
  const file = storyFile({ line: 'feature' });
  const before = readFileSync(file, 'utf8');
  assert.equal(run(file, '--json').out, run(file, '--json').out);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('the text output names the step, the reason, the action and the Steps line', () => {
  const r = run(storyFile({ line: 'feature' }));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^story PROJ-1 \(feature, running\)/);
  assert.match(r.out, /run now:\n- design: /);
  assert.match(r.out, /\n  do: /);
  assert.match(r.out, /\n  then append: - design started <UTC time> dispatch <id>/);
  assert.match(r.out, /waits:\n- code: /);
});

test('a story without the Steps section is read from its fields, dispatches and sections', () => {
  const text = story({ ...withPr, status: 'qc-gate', dispatches: '{agent-PROJ-1: ctx_3, gate-PROJ-1-1: ctx_4}' }).replace(/\n## Steps\n[\s\S]*$/, '\n');
  const dir = folder();
  write(dir, { 'PROJ-1/story.md': text });
  const r = next(join(dir, 'PROJ-1', 'story.md'), ...still);
  assert.equal(r.steps_section, false);
  assert.deepEqual(r.busy, ['gate-round-1']);
  assert.match(run(join(dir, 'PROJ-1', 'story.md')).out, /no "## Steps" section/);
});

test('a story with a broken field exits 1 with the story-check reasons', () => {
  const r = run(storyFile({ line: 'epic' }));
  assert.equal(r.code, 1);
  assert.match(r.out, /refused: line /);
});

test('usage errors exit 2', () => {
  const file = storyFile();
  assert.equal(run().code, 2);
  assert.equal(run(file, '--nope').code, 2);
  assert.equal(run(file, '--pr-state', 'gone').code, 2);
  assert.equal(run(file, '--base-moved', 'maybe').code, 2);
  assert.equal(run(join(folder(), 'none.md')).code, 2);
  assert.equal(run('--batch', join(folder(), 'none')).code, 2);
});

// Batch view

function stories(map) {
  const dir = folder();
  for (const [key, fields] of Object.entries(map)) write(dir, { [`${key}/story.md`]: story({ key, status: 'ready', run: '', ...fields }) });
  return dir;
}

function batch(dir, ...args) {
  const r = run('--batch', dir, '--json', ...args);
  assert.equal(r.code, 0, r.out + r.err);
  const j = JSON.parse(r.out);
  return { ...j, starts: j.start.map((s) => s.key), held: Object.fromEntries(j.wait.map((s) => [s.key, s.reasons.join(' ')])) };
}

test('batch: a story waits for its dependency and starts once it is merged', () => {
  const dir = stories({ 'PROJ-1': {}, 'PROJ-2': { depends_on: '[PROJ-1]' } });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2', '--limit', '3');
  assert.deepEqual(r.starts, ['PROJ-1']);
  assert.match(r.held['PROJ-2'], /depends on PROJ-1/);
  assert.match(r.start[0].action, /--name story-PROJ-1/);
  assert.match(r.start[0].action, /--action start --stories-dir/);
  const later = batch(stories({ 'PROJ-1': { status: 'merged', run: 'run_1' }, 'PROJ-2': { depends_on: '[PROJ-1]' } }), '--among', 'PROJ-1,PROJ-2', '--limit', '3');
  assert.deepEqual(later.starts, ['PROJ-2']);
});

test('batch: a story that shares a file with a running story waits', () => {
  const dir = stories({ 'PROJ-1': { status: 'running', run: 'run_1', files_expected: '[src/a.js]' }, 'PROJ-2': { files_expected: '[src/a.js, src/b.js]' }, 'PROJ-3': { files_expected: '[src/c.js]' } });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2,PROJ-3', '--limit', '3');
  assert.deepEqual(r.starts, ['PROJ-3']);
  assert.match(r.held['PROJ-2'], /PROJ-1 \(running\) shares src\/a\.js/);
});

test('batch: two ready stories that share a file start one at a time', () => {
  const dir = stories({ 'PROJ-1': { files_expected: '[src/a.js]' }, 'PROJ-2': { files_expected: '[src/a.js]' } });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2', '--limit', '3');
  assert.deepEqual(r.starts, ['PROJ-1']);
  assert.match(r.held['PROJ-2'], /PROJ-1 starts now and shares src\/a\.js/);
});

test('batch: the limit counts the running stories and the stories this call starts', () => {
  const dir = stories({ 'PROJ-1': { status: 'running', run: 'run_1' }, 'PROJ-2': {}, 'PROJ-3': {}, 'PROJ-4': {} });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2,PROJ-3,PROJ-4', '--limit', '2');
  assert.deepEqual(r.starts, ['PROJ-2']);
  assert.match(r.held['PROJ-3'], /the limit is 2/);
  assert.match(r.held['PROJ-4'], /the limit is 2/);
  assert.deepEqual(batch(dir, '--among', 'PROJ-1,PROJ-2,PROJ-3,PROJ-4', '--limit', '1').starts, []);
});

test('batch: a running story whose coordinator is not alive is stalled', () => {
  const dir = stories({ 'PROJ-1': { status: 'running', run: 'run_1' }, 'PROJ-2': { status: 'qc-gate', run: 'run_2', pr: '4', head: HEAD } });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2', '--alive', 'story-PROJ-2');
  assert.deepEqual(r.stalled.map((s) => s.key), ['PROJ-1']);
  assert.match(r.stalled[0].recovery, /--name story-PROJ-1/);
  assert.deepEqual(batch(dir, '--among', 'PROJ-1,PROJ-2').stalled, []);
});

test('batch: two running stories that changed the same file are an overlap, and the later one waits', () => {
  const dir = stories({ 'PROJ-1': { status: 'running', run: 'run_1', files_changed: '[src/a.js]' }, 'PROJ-2': { status: 'qc-gate', run: 'run_2', pr: '4', head: HEAD, files_changed: '[src/a.js, src/b.js]' }, 'PROJ-3': { status: 'running', run: 'run_3', files_changed: '[src/c.js]' } });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2,PROJ-3');
  assert.equal(r.overlap.length, 1);
  assert.deepEqual([r.overlap[0].key, r.overlap[0].first, r.overlap[0].files], ['PROJ-2', 'PROJ-1', ['src/a.js']]);
  assert.match(r.overlap[0].action, /--subject "Wait for PROJ-1"/);
});

test('batch: one summary line per story with key, line, status, pr, rounds and what waits for the user', () => {
  const dir = stories({
    'PROJ-1': { status: 'pr-open', run: 'run_1', pr: '7', head: HEAD },
    'PROJ-2': { line: 'feature' },
    'PROJ-3': { status: 'needs-human', run: 'run_3' },
  });
  write(dir, { 'PROJ-1/story.md': story({ key: 'PROJ-1', status: 'pr-open', pr: '7', head: HEAD }, { 'Gate results': round(1) }) });
  write(dir, { 'PROJ-3/story.md': story({ key: 'PROJ-3', status: 'needs-human' }, { 'Needs human': 'Question: CSV or JSON? Recommended: CSV. Other options: JSON.' }) });
  const r = batch(dir, '--among', 'PROJ-1,PROJ-2,PROJ-3,PROJ-9');
  const byKey = Object.fromEntries(r.summary.map((s) => [s.key, s]));
  assert.deepEqual(Object.keys(byKey), ['PROJ-1', 'PROJ-2', 'PROJ-3', 'PROJ-9']);
  assert.deepEqual([byKey['PROJ-1'].line, byKey['PROJ-1'].status, byKey['PROJ-1'].pr, byKey['PROJ-1'].rounds], ['small', 'pr-open', '7', 1]);
  assert.match(byKey['PROJ-1'].user, /merge/i);
  assert.equal(byKey['PROJ-2'].user, '');
  assert.match(byKey['PROJ-3'].user, /CSV or JSON/);
  assert.equal(byKey['PROJ-9'].status, 'missing');
  const text = run('--batch', dir, '--among', 'PROJ-1,PROJ-2,PROJ-3');
  assert.match(text.out, /start now:\n- PROJ-2: /);
  assert.match(text.out, /summary:\n- PROJ-1 \| small \| pr-open \| pr 7 \| rounds 1 \| /);
});

// The UI note

const NOTE = 'Layout: one table.\nAccessibility checks: focus order.';

test('ui story: the design action names the UI note and ui-ux-pro-max, and its report copies the note', () => {
  const r = next(storyFile({ line: 'feature', ui: 'true' }));
  assert.match(r.run[0].action, /`ui: true`.*UI note.*orca-sdlc:ui-ux-pro-max/);
  assert.match(r.run[0].action, /`orca-sdlc:planner` agent with the UI note/);
  const busy = next(storyFile({ line: 'feature', ui: 'true' }, { Steps: [`- design started ${T} dispatch ctx_1`] }));
  assert.match(busy.running.find((s) => s.id === 'design').on_report, /Copy the UI note under "UI note", the Plan/);
  assert.doesNotMatch(next(storyFile({ line: 'feature' })).run[0].action, /UI note|ui-ux-pro-max/);
});

test('ui story: a completed design without the UI note is not complete, and neither code nor the plan gate is offered', () => {
  const steps = [`- design started ${T} dispatch ctx_1`, `- design completed ${T} /w/design.md`];
  const r = next(storyFile({ line: 'feature', ui: 'true' }, { Plan: OPEN_PLAN, 'Acceptance tests': TESTS, Steps: steps }));
  assert.deepEqual(r.ids, []);
  assert.match(r.waits.find((w) => w.id === 'design').reasons.join(' '), /"UI note" section is empty/);
  assert.match(r.waits.find((w) => w.id === 'code').reasons.join(' '), /the UI note is not written/);
});

test('ui story: a written plan without Steps lines and without the UI note offers design again', () => {
  const r = next(storyFile({ line: 'feature', ui: 'true' }, designed));
  assert.deepEqual(r.ids, ['design']);
  assert.match(r.run[0].why, /"UI note" section is empty/);
  assert.ok(r.waiting.includes('code'));
});

test('ui story: with the UI note and the plan, code is offered; a story with ui false needs no note', () => {
  assert.deepEqual(next(storyFile({ line: 'feature', ui: 'true' }, { ...designed, 'UI note': NOTE })).ids, ['code']);
  assert.deepEqual(next(storyFile({ line: 'feature', ui: 'true' }, { Plan: OPEN_PLAN, 'Acceptance tests': TESTS, 'UI note': NOTE })).ids, ['plan-gate']);
  assert.deepEqual(next(storyFile({ line: 'feature' }, designed)).ids, ['code']);
});

test('ui story on the small line has no design step and needs no UI note', () => {
  assert.deepEqual(next(storyFile({ ui: 'true' })).ids, ['code']);
});

test('the template carries the UI note section before the Plan', () => {
  assert.match(template, /\n## UI note\n[^\n]+\n\n## Plan\n/);
});

// cleanup

const recorded = [`- retro started ${T} dispatch ctx_7`, `- retro completed ${T}`, `- record completed ${T}`];

test('cleanup: offered once the story is done and recorded, with the cleanup script and the merged check', () => {
  const r = next(storyFile({ ...withPr, status: 'done' }, { 'Gate results': round(1), Steps: recorded }));
  assert.equal(r.done, false);
  assert.deepEqual(r.ids, ['cleanup']);
  assert.match(r.run[0].action, /gh pr view 12 --json state,mergedAt/);
  assert.match(r.run[0].action, /orca worktree list --json \| node "\$\{CLAUDE_PLUGIN_ROOT\}\/templates\/story-cleanup\.mjs" \.agent-out\/PROJ-1\/story\.md --worktrees -/);
  assert.match(r.run[0].action, /add no flag/);
  assert.equal(r.run[0].log, '- cleanup completed <UTC time>');
});

test('cleanup: not offered before done, and never again after its completed line', () => {
  const merged = next(storyFile({ ...withPr, status: 'merged' }, { 'Gate results': round(1), Steps: recorded.slice(0, 2) }));
  assert.deepEqual(merged.ids, ['record']);
  assert.match(merged.run[0].action, /story-cost\.mjs/);
  assert.match(merged.run[0].action, /Run story-next again/);
  const done = next(storyFile({ ...withPr, status: 'done' }, { 'Gate results': round(1), Steps: [...recorded, `- cleanup completed ${T}`] }));
  assert.equal(done.done, true);
  assert.deepEqual(done.ids, []);
});

// --workers and the watchdog view

const row = (name, state, liveness, dispatch = `ctx_${name}`) => ({ dispatchId: dispatch, state, liveness, workspace: `repo-1::/w/workspaces/${name}` });

function workersFile(rows) {
  const dir = folder();
  write(dir, { 'workers.json': JSON.stringify({ ok: true, result: { workers: rows } }) });
  return join(dir, 'workers.json');
}

function stalls(dir, rows, ...args) {
  const r = run('--stalls', dir, '--workers', workersFile(rows), '--json', '--now', '2026-12-10T09:00:00Z', ...args);
  assert.equal(r.code, 0, r.out + r.err);
  return JSON.parse(r.out);
}

test('--workers: an exited worker stalls its step, an unverifiable or unlisted one does not', () => {
  const file = storyFile({ line: 'feature' }, { Steps: [`- design started ${T} dispatch ctx_1`, `- qa-write started ${T} dispatch ctx_2`] });
  const r = next(file, '--workers', workersFile([row('design-PROJ-1', 'running', 'exited'), row('qa-PROJ-1-write', 'running', 'unverifiable')]));
  assert.deepEqual(r.stalled.map((s) => [s.id, s.kind]), [['design', 'worker-gone']]);
  assert.match(r.stalled[0].recovery, /Worker design-PROJ-1 is exited\. Restart the worker/);
  assert.deepEqual(r.busy, ['qa-write']);
  assert.deepEqual(next(file, '--workers', workersFile([])).stalled, []);
  assert.equal(next(file, '--workers', workersFile([row('design-PROJ-1', 'running', 'lost')])).stalled[0].id, 'design');
});

test('--workers: the newest row of a worker counts, and a reported worker without a completed line is report-unhandled', () => {
  const file = storyFile({ line: 'feature' }, { Steps: [`- design started ${T} dispatch ctx_2`] });
  const retried = next(file, '--workers', workersFile([row('design-PROJ-1', 'running', 'alive', 'ctx_2'), row('design-PROJ-1', 'failed', 'exited', 'ctx_1')]));
  assert.deepEqual(retried.stalled, []);
  const reported = next(file, '--workers', workersFile([row('design-PROJ-1', 'succeeded', 'exited', 'ctx_2')]));
  assert.equal(reported.stalled[0].kind, 'report-unhandled');
  assert.match(reported.stalled[0].recovery, /orca orchestration inbox --terminal run:run_1 --limit 50/);
  assert.doesNotMatch(reported.stalled[0].recovery, /Restart/);
});

test('--workers reads stdin, and bad input or --alive beside it exits 2', () => {
  const file = storyFile({ line: 'feature' }, { Steps: [`- design started ${T} dispatch ctx_1`] });
  const r = spawnSync('node', [script, file, '--json', '--workers', '-'], { encoding: 'utf8', input: JSON.stringify({ result: { workers: [row('design-PROJ-1', 'running', 'exited')] } }) });
  assert.equal(JSON.parse(r.stdout).stalled.length, 1);
  assert.equal(run(file, '--workers', file).code, 2);
  assert.equal(run(file, '--workers', workersFile([]), '--alive', 'x').code, 2);
  assert.equal(run('--stalls', dirname(dirname(file))).code, 2);
  assert.equal(run('--stalls', dirname(dirname(file)), '--workers', workersFile([]), '--idle-minutes', '0').code, 2);
});

test('stalls: a gone worker gives one send command to the run of its story', () => {
  const dir = stories({ 'PROJ-1': { status: 'running', run: 'run_1', line: 'feature' }, 'PROJ-2': { status: 'running', run: 'run_2' } });
  write(dir, { 'PROJ-1/story.md': story({ key: 'PROJ-1', line: 'feature', run: 'run_1' }, { Steps: [`- design started ${T} dispatch ctx_1`, `- qa-write started ${T} dispatch ctx_2`] }) });
  write(dir, { 'PROJ-2/story.md': story({ key: 'PROJ-2', run: 'run_2' }, { Steps: [`- code started ${T} dispatch ctx_3`] }) });
  const v = stalls(dir, [row('design-PROJ-1', 'running', 'exited'), row('qa-PROJ-1-write', 'running', 'alive'), row('agent-PROJ-2', 'running', 'alive')]);
  assert.equal(v.stories, 2);
  assert.deepEqual(v.send.map((s) => [s.key, s.step, s.kind]), [['PROJ-1', 'design', 'worker-gone']]);
  assert.match(v.send[0].command, /^orca orchestration send --to run:run_1 --subject "Stalled PROJ-1 design" --body "[^"`$]+"$/);
  assert.match(v.send[0].command, /--workers -/);
  assert.deepEqual([v.person, v.check], [[], []]);
});

test('stalls: a story with no step event for the idle time gets a wake, a fresh one and one that waits for the user do not', () => {
  const dir = stories({});
  write(dir, {
    'PROJ-1/story.md': story({ key: 'PROJ-1', run: 'run_1', ...withPr }, { Steps: [`- code started ${T} dispatch c`, `- code completed ${T} /w/r.md`] }),
    'PROJ-2/story.md': story({ key: 'PROJ-2', run: 'run_2', ...withPr }, { Steps: [`- code started ${T} dispatch c`, '- code completed 2026-12-10T08:50:00Z /w/r.md'] }),
    'PROJ-3/story.md': story({ key: 'PROJ-3', run: 'run_3', ...withPr, status: 'pr-open' }, { 'Gate results': round(1), Steps: [`- merge-gate started ${T}`] }),
    'PROJ-4/story.md': story({ key: 'PROJ-4', run: '', status: 'ready' }),
    'PROJ-5/story.md': story({ key: 'PROJ-5', run: 'run_5', status: 'needs-human' }),
  });
  const v = stalls(dir, []);
  assert.deepEqual(v.send.map((s) => [s.key, s.kind, s.minutes]), [['PROJ-1', 'idle', 60]]);
  assert.match(v.send[0].command, /--to run:run_1 --subject "Idle PROJ-1" --body "[^"`$]+"$/);
  assert.match(v.send[0].command, /Open: gate-round-1/);
  assert.deepEqual(stalls(dir, [], '--idle-minutes', '90').send, []);
  assert.deepEqual(stalls(dir, [], '--among', 'PROJ-2,PROJ-3').send, []);
});

test('stalls: a gone story coordinator goes to the person, with the way to continue from the story file', () => {
  const dir = stories({});
  write(dir, { 'PROJ-1/story.md': story({ key: 'PROJ-1', run: 'run_1', dispatches: '{story-PROJ-1: ctx_s, design-PROJ-1: ctx_1}', line: 'feature' }, { Steps: [`- design started ${T} dispatch ctx_1`] }) });
  const v = stalls(dir, [row('main', 'running', 'exited', 'ctx_s'), row('design-PROJ-1', 'running', 'exited', 'ctx_1')]);
  assert.deepEqual(v.send, []);
  assert.equal(v.person[0].kind, 'coordinator-gone');
  assert.match(v.person[0].text, /orca orchestration run-use --id run_1/);
  assert.match(v.person[0].text, /orca-sdlc:sdlc-coordinator/);
  assert.equal(stalls(dir, [row('main', 'running', 'unverifiable', 'ctx_s'), row('design-PROJ-1', 'running', 'alive', 'ctx_1')]).person.length, 0);
});

test('stalls: a stalled story without a run id goes to the person', () => {
  const dir = stories({});
  write(dir, { 'PROJ-1/story.md': story({ key: 'PROJ-1', run: '', dispatches: '{agent-PROJ-1: ctx_1}' }, { Steps: [`- run completed ${T}`, `- code started ${T} dispatch ctx_1`] }) });
  const v = stalls(dir, [row('agent-PROJ-1', 'running', 'lost', 'ctx_1')]);
  assert.deepEqual(v.send, []);
  assert.equal(v.person[0].kind, 'no-run');
});

test('stalls: a story that waits for the merge gets a merge check with the gh command and the wake', () => {
  const dir = stories({});
  write(dir, { 'PROJ-1/story.md': story({ key: 'PROJ-1', run: 'run_1', ...withPr, status: 'pr-open' }, { 'Gate results': round(1), Steps: [`- merge-gate started ${T}`, `- merge-gate completed ${T} merge`, `- wait-merge started ${T}`] }) });
  const v = stalls(dir, []);
  assert.deepEqual(v.send, []);
  assert.equal(v.check[0].read, 'gh pr view 12 --json state,mergedAt');
  assert.match(v.check[0].command, /--to run:run_1 --subject "Merged PROJ-1" --body "[^"`$]+--pr-state merged[^"`$]+"$/);
});

test('stalls: the text view lists the commands, and --precheck exits 4 when nothing is listed', () => {
  const dir = stories({});
  write(dir, { 'PROJ-1/story.md': story({ key: 'PROJ-1', run: 'run_1' }, { Steps: [`- code started ${T} dispatch c`] }) });
  const gone = workersFile([row('agent-PROJ-1', 'running', 'exited')]);
  const alive = workersFile([row('agent-PROJ-1', 'running', 'alive')]);
  const listed = run('--stalls', dir, '--workers', gone, '--precheck');
  assert.equal(listed.code, 0);
  assert.match(listed.out, /^stalls: 1 stories under way, 1 to send, 0 for the person, 0 merge checks\nsend:\n- PROJ-1 code \(worker-gone\): orca orchestration send --to run:run_1 /);
  const clear = run('--stalls', dir, '--workers', alive, '--precheck');
  assert.equal(clear.code, 4);
  assert.match(clear.out, /nothing stalled/);
  assert.equal(run('--stalls', dir, '--workers', alive).code, 0);
});

test('stalls: the view writes nothing and sends nothing', () => {
  const dir = stories({ 'PROJ-1': { status: 'running', run: 'run_1' } });
  const before = readFileSync(join(dir, 'PROJ-1', 'story.md'), 'utf8');
  stalls(dir, []);
  assert.equal(readFileSync(join(dir, 'PROJ-1', 'story.md'), 'utf8'), before);
});

// autonomous: on or full answers the gates by rule and merges into a working branch

test('autonomous plan-gate: answered by the coordinator, logged as approve, no user wait', () => {
  const r = next(storyFile({ line: 'feature', autonomous: 'on' }, { ...designed, Plan: OPEN_PLAN }));
  assert.deepEqual(r.ids, ['plan-gate']);
  assert.match(r.run[0].action, /Autonomous \(on\)/);
  assert.match(r.run[0].action, /\[auto\] plan decision/);
  assert.match(r.run[0].action, /park the story/);
  assert.doesNotMatch(r.run[0].action, /gate-create/);
  assert.match(r.run[0].log, /plan-gate completed .* approve \(autonomous/);
  assert.deepEqual(r.user, []);
  const done = next(storyFile({ line: 'feature', autonomous: 'on' }, { ...designed, Plan: OPEN_PLAN, Steps: [`- plan-gate completed ${T} approve (autonomous: 1 = A)`] }));
  assert.deepEqual(done.ids, ['code']);
});

test('autonomous full plan-gate: takes the recommended option and never parks', () => {
  const r = next(storyFile({ line: 'feature', autonomous: 'full' }, { ...designed, Plan: OPEN_PLAN }));
  assert.match(r.run[0].action, /Autonomous \(full\)/);
  assert.doesNotMatch(r.run[0].action, /park the story/);
});

test('autonomous merge-gate: checks auto-merge and merges at the gated head, no question', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate', autonomous: 'on' }, { 'Gate results': round(1) }), ...still, '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['merge-gate']);
  const a = r.run[0].action;
  assert.match(a, new RegExp(`story-check --to pr-open --action merge-gate --head ${HEAD}`));
  assert.match(a, /story-check --action auto-merge --default-branch <branch>/);
  assert.match(a, new RegExp(`gh pr merge 12 --squash --match-head-commit ${HEAD}`));
  assert.doesNotMatch(a, /gate-create/);
  assert.match(r.run[0].log, /merge-gate completed .* merge \(autonomous\)/);
  assert.deepEqual(r.user, []);
});

test('autonomous merge-gate: a pr-open story without its completed line gets the step again', () => {
  const r = next(storyFile({ ...withPr, status: 'pr-open', autonomous: 'on' }, { 'Gate results': round(1) }), ...still, '--pr-head', HEAD);
  assert.deepEqual(r.ids, ['merge-gate']);
});

test('autonomous: after the merge the retro runs, and its report merges the retro PR', () => {
  const merged = next(storyFile({ ...withPr, status: 'pr-open', autonomous: 'on' }, { 'Gate results': round(1), Steps: [`- merge-gate completed ${T} merge (autonomous)`] }), '--pr-state', 'merged');
  assert.deepEqual(merged.ids, ['retro']);
  const retro = next(storyFile({ ...withPr, status: 'merged', autonomous: 'on' }, { 'Gate results': round(1), Steps: [`- retro started ${T}`] }));
  assert.match(retro.running[0].on_report, /auto-merge --default-branch <branch>.*gh pr merge <retro PR> --squash/);
});

test('autonomous off: the gates still ask the user', () => {
  const r = next(storyFile({ ...withPr, status: 'qc-gate', autonomous: 'off' }, { 'Gate results': round(1) }), ...still, '--pr-head', HEAD);
  assert.match(r.run[0].action, /--options '\["merge","revise"\]'/);
  assert.match(r.run[0].action, /Never merge/);
});
