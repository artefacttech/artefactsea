import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const root = join(import.meta.dirname, '..');
const script = join(root, 'templates', 'story-cost.mjs');
const template = readFileSync(join(root, 'templates', 'story.md'), 'utf8');

function folder() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'orca-cost-')));
}

function write(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function story(dir, key, { status = 'done', loops = 0, rounds = 0, steps = [] } = {}) {
  let text = template.replace(/^key:.*$/m, `key: ${key}`).replace(/^status:.*$/m, `status: ${status}`).replace(/^line:.*$/m, 'line: small').replace(/^loop_count:.*$/m, `loop_count: ${loops}`);
  const blocks = Array.from({ length: rounds }, (_, i) => `### Round ${i + 1}\nHead: abc1234\n- reviewer: PASS\nFindings: none`).join('\n');
  text = text.replace(/(^## Gate results\n)[\s\S]*?(?=^## )/m, (_, h) => `${h}${blocks}\n\n`).replace(/(^## Steps\n)[\s\S]*$/m, (_, h) => `${h}${steps.join('\n')}\n`);
  const file = join(dir, key, 'story.md');
  write(file, text);
  return file;
}

function run(...args) {
  const r = spawnSync('node', [script, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function cost(...args) {
  const r = run(...args, '--json');
  assert.equal(r.code, 0, r.out + r.err);
  return JSON.parse(r.out);
}

const usage = (id, input, output, extra = {}) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...extra } } });
const slug = (path) => path.replace(/[^A-Za-z0-9]/g, '-');

const STEPS = [
  '- run completed 2026-12-10T08:00:00Z',
  '- code started 2026-12-10T08:00:10Z dispatch ctx_1',
  '- code completed 2026-12-10T08:20:10Z /w/agent-PROJ-1/.agent-out/PROJ-1/agent-PROJ-1.md',
  '- gate-round-1 started 2026-12-10T08:20:30Z dispatch ctx_2',
  '- gate-round-1 completed 2026-12-10T08:30:00Z /w/gate-PROJ-1-1/.agent-out/PROJ-1/gate-PROJ-1-1.md',
  '- merge-gate started 2026-12-10T08:30:10Z',
  '- merge-gate completed 2026-12-10T09:00:10Z merge',
];

test('wall time per step comes from the started and completed lines', () => {
  const c = cost(story(folder(), 'PROJ-1', { steps: STEPS, rounds: 1 }));
  assert.deepEqual(c.steps.map((s) => [s.id, s.seconds]), [['code', 1200], ['gate-round-1', 570], ['merge-gate', 1800]]);
  assert.equal(c.wall_seconds, 3610);
});

test('a step that ran twice is listed twice, and a started step without a completed line has no time', () => {
  const steps = ['- design started 2026-12-10T08:00:00Z dispatch a', '- design completed 2026-12-10T08:05:00Z /w/design-PROJ-1/.agent-out/PROJ-1/design-PROJ-1.md', '- design started 2026-12-10T08:10:00Z dispatch b', '- design completed 2026-12-10T08:12:00Z /w/design-PROJ-1/.agent-out/PROJ-1/design-PROJ-1.md', '- code started 2026-12-10T08:13:00Z dispatch c'];
  const c = cost(story(folder(), 'PROJ-1', { status: 'running', steps }));
  assert.deepEqual(c.steps.map((s) => [s.id, s.seconds]), [['design', 300], ['design', 120], ['code', null]]);
  assert.match(run(story(folder(), 'PROJ-1', { status: 'running', steps })).out, /- code: running/);
});

test('gate rounds come from the round blocks and failed rounds from loop_count', () => {
  const c = cost(story(folder(), 'PROJ-1', { rounds: 3, loops: 2 }));
  assert.equal(c.gate_rounds, 3);
  assert.equal(c.failed_rounds, 2);
});

test('a story without step lines prints no time and no invented figure', () => {
  const c = cost(story(folder(), 'PROJ-1'));
  assert.equal(c.wall_seconds, null);
  assert.deepEqual(c.steps, []);
  assert.equal(c.tokens, null);
  assert.match(run(story(folder(), 'PROJ-1')).out, /wall -, gate rounds 0, failed rounds 0, tokens -/);
});

test('without --transcripts the tokens are not read, and the output says so', () => {
  const file = story(folder(), 'PROJ-1', { steps: STEPS });
  const c = cost(file);
  assert.deepEqual(c.workers.map((w) => [w.worker, w.worktree, w.tokens]), [['agent-PROJ-1', '/w/agent-PROJ-1', null], ['gate-PROJ-1-1', '/w/gate-PROJ-1-1', null]]);
  assert.match(run(file).out, /tokens: not read\. Pass --transcripts/);
  assert.match(run(file).out, /cost: no source/);
});

test('tokens per worker are summed from the transcripts of its worktree, each message id once, sub-agents included', () => {
  const dir = folder();
  const projects = join(dir, 'projects');
  const file = story(dir, 'PROJ-1', { steps: STEPS });
  write(join(projects, slug('/w/agent-PROJ-1'), 's1.jsonl'), [usage('m1', 10, 5), usage('m1', 10, 5), usage('m2', 1, 2, { cache_read_input_tokens: 100, cache_creation_input_tokens: 7 }), '{"type":"user","message":{"usage":{"input_tokens":999}}}', 'not json "usage"'].join('\n'));
  write(join(projects, slug('/w/agent-PROJ-1'), 's1', 'subagents', 'a.jsonl'), usage('m3', 4, 4));
  const c = cost(file, '--transcripts', projects);
  const coder = c.workers.find((w) => w.worker === 'agent-PROJ-1').tokens;
  assert.deepEqual(coder, { input_tokens: 15, cache_creation_input_tokens: 7, cache_read_input_tokens: 100, output_tokens: 11, messages: 3 });
  assert.equal(c.workers.find((w) => w.worker === 'gate-PROJ-1-1').tokens, null);
  assert.deepEqual(c.tokens, { input_tokens: 15, cache_creation_input_tokens: 7, cache_read_input_tokens: 100, output_tokens: 11 });
  const text = run(file, '--transcripts', projects).out;
  assert.match(text, /- agent-PROJ-1 \(code\): in 15, cache write 7, cache read 100, out 11, 3 messages/);
  assert.match(text, /- gate-PROJ-1-1 \(gate-round-1\): no transcript found/);
});

test('the track log line of the story is printed with its column names', () => {
  const dir = folder();
  const file = story(dir, 'PROJ-1');
  const log = join(dir, 'track-log.csv');
  writeFileSync(log, 'key,date,line,src_lines,test_lines,fix_rounds,blocking,minutes\nPROJ-2,2026-12-09,small,1,1,0,0,9\nPROJ-1,2026-12-10,small,40,60,1,2,61\n');
  assert.deepEqual(cost(file, '--track-log', log).track, { key: 'PROJ-1', date: '2026-12-10', line: 'small', src_lines: '40', test_lines: '60', fix_rounds: '1', blocking: '2', minutes: '61' });
  assert.match(run(file, '--track-log', log).out, /track log: .*fix_rounds 1, blocking 2, minutes 61/);
  assert.equal(cost(file, '--track-log', join(dir, 'none.csv')).track, null);
});

test('batch: one line per story and the totals', () => {
  const dir = folder();
  const projects = join(dir, 'projects');
  story(dir, 'PROJ-1', { steps: STEPS, rounds: 1 });
  story(dir, 'PROJ-2', { status: 'running', rounds: 2, loops: 2, steps: ['- code started 2026-12-10T08:00:00Z dispatch x', '- code completed 2026-12-10T08:01:00Z /w/agent-PROJ-2/.agent-out/PROJ-2/agent-PROJ-2.md'] });
  story(dir, 'PROJ-3', { status: 'ready' });
  write(join(projects, slug('/w/agent-PROJ-1'), 's.jsonl'), usage('m1', 10, 5));
  write(join(projects, slug('/w/agent-PROJ-2'), 's.jsonl'), usage('m1', 1, 1));
  const b = cost('--batch', dir, '--transcripts', projects);
  assert.deepEqual(b.stories.map((s) => s.key), ['PROJ-1', 'PROJ-2', 'PROJ-3']);
  assert.deepEqual(b.total, { stories: 3, wall_seconds: 3670, gate_rounds: 3, failed_rounds: 2, tokens: { input_tokens: 11, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 6 } });
  assert.deepEqual(cost('--batch', dir, '--among', 'PROJ-2,PROJ-9').stories.map((s) => s.key), ['PROJ-2']);
  const text = run('--batch', dir, '--transcripts', projects).out;
  assert.match(text, /^batch cost: 3 stories, story wall time summed 61m10s, gate rounds 3, failed rounds 2, tokens in 11, /);
  assert.match(text, /\n- PROJ-3 \| small \| ready \| wall - \| rounds 0 \| failed 0 \| tokens -\n/);
});

test('the script writes nothing', () => {
  const dir = folder();
  const file = story(dir, 'PROJ-1', { steps: STEPS });
  const before = readdirSync(dir, { recursive: true }).sort();
  run(file);
  run('--batch', dir);
  assert.deepEqual(readdirSync(dir, { recursive: true }).sort(), before);
});

test('usage errors exit 2', () => {
  const dir = folder();
  const file = story(dir, 'PROJ-1');
  assert.equal(run().code, 2);
  assert.equal(run(file, '--nope').code, 2);
  assert.equal(run(join(dir, 'none.md')).code, 2);
  assert.equal(run(file, '--transcripts', join(dir, 'none')).code, 2);
  assert.equal(run('--batch', join(dir, 'none')).code, 2);
  assert.equal(run('--batch', dir, file).code, 2);
});
