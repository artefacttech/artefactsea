import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogReader, apply, context, currentAgent, latestAction, mainPaneHeight, newState, planPanes, renderFrame, snapshot, ticketRounds } from '../templates/monitor.mjs';

// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const plugin = join(import.meta.dirname, '..');
const script = join(plugin, 'templates/monitor.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

// Stream-json events in the shapes of a real ticket log: the main session launches agents with the Agent tool, and a
// subagent's events carry parent_tool_use_id, the id of that Agent call.
const ev = {
  init: () => ({ type: 'system', subtype: 'init', cwd: '/work/T-001', session_id: 's1', model: 'claude-sonnet-5-5', tools: ['Bash'] }),
  tool: (s, id, name, input, parent = null) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: parent, timestamp: at(s) }),
  think: (s, parent = null) => ({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: 'x' }] }, parent_tool_use_id: parent, timestamp: at(s) }),
  text: (s, text, parent = null) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] }, parent_tool_use_id: parent, timestamp: at(s) }),
  done: (s, id, content, parent = null, extra = {}) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] }, parent_tool_use_id: parent, timestamp: at(s) }),
  agent: (s, id, type, description, prompt = `Ticket T-001. Task: ${description}.`) =>
    ev.tool(s, id, 'Agent', { subagent_type: `factory:${type}`, description, prompt, run_in_background: false }),
  started: (s, id, type) => ({ type: 'system', subtype: 'task_started', task_id: `task-${id}`, tool_use_id: id, subagent_type: `factory:${type}`, written_at: at(s) }),
  // The harness frames the report in the tool result. tool_use_result carries it clean.
  report: (s, id, report) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `  <tools-used-before-summary>Read</tools-used-before-summary>\n  \n[Subagent hand-back] The report follows:\n  ${report.replaceAll('\n', '\n  ')}` }] }] },
    parent_tool_use_id: null,
    timestamp: at(s),
    tool_use_result: { status: 'completed', agentType: 'factory:x', content: [{ type: 'text', text: report }] },
  }),
  result: (s, cost) => ({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: cost, num_turns: 12, duration_ms: 95000, written_at: at(s) }),
};

// One ticket session: main, a coder, then a gate of reviewer and qa in parallel, then the result.
const SESSION = [
  'Ignoring 3 permissions.allow entries from .claude/settings.json: this workspace has not been trusted.',
  ev.init(),
  ev.tool(0, 'm1', 'Bash', { command: 'git status' }),
  ev.done(0, 'm1', 'On branch factory/T-001'),
  { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } },
  ev.agent(1, 'a1', 'coder', 'Build T-001'),
  ev.started(1, 'a1', 'coder'),
  { type: 'user', message: { content: [{ type: 'text', text: 'Ticket T-001. Task: Build T-001.' }] }, parent_tool_use_id: 'a1', timestamp: at(1) },
  ev.tool(2, 'c1', 'Read', { file_path: '/work/T-001/src/app.js' }, 'a1'),
  ev.done(2, 'c1', 'x'.repeat(2_000_000), 'a1'),
  { type: 'mystery_event', payload: { a: 1 } },
  ev.tool(3, 'c2', 'Bash', { command: 'npm test' }, 'a1'),
  ev.done(4, 'c2', `Exit code 1\n${'not ok 1 - adds\n'.repeat(50000)}`, 'a1', { is_error: true }),
  ev.report(5, 'a1', 'Done. Step 1 built test first.\nCommits: abc123'),
  ev.agent(6, 'r1', 'reviewer', 'Review T-001 round 1', 'Ticket T-001, gate round 1. Task: review the diff.'),
  ev.agent(6, 'q1', 'qa', 'QA T-001 round 1', 'Ticket T-001, gate round 1. Task: run the tests.'),
  ev.tool(7, 'q2', 'Bash', { command: 'npm test' }, 'q1'),
  ev.tool(8, 'r2', 'Read', { file_path: '/work/T-001/src/app.js' }, 'r1'),
  ev.done(8, 'r2', 'const a = 1;', 'r1'),
  ev.report(9, 'r1', '- reviewer: PASS\nFindings: none'),
  ev.done(10, 'q2', '# pass 4', 'q1'),
  ev.report(11, 'q1', 'All 4 criteria map to tests.\n- qa: PASS'),
  ev.text(12, 'The gate passed in round 1.'),
  ev.result(13, 0.42),
];

const FOLLOW_LINES = [
  '--:--:--  stderr     Ignoring 3 permissions.allow entries from .claude/settings.json: this workspace has not been trusted.',
  '--:--:--  main       session started, model claude-sonnet-5-5',
  '10:00:00  main       Bash: git status',
  '10:00:01  coder      launched: Build T-001',
  '10:00:02  coder      Read src/app.js',
  '10:00:03  coder      Bash: npm test',
  '10:00:04  coder      Bash failed: Exit code 1',
  '10:00:05  coder      finished: Done. Step 1 built test first.',
  '10:00:06  reviewer   launched: Review T-001 round 1',
  '10:00:06  qa         launched: QA T-001 round 1',
  '10:00:07  qa         Bash: npm test',
  '10:00:08  reviewer   Read src/app.js',
  '10:00:09  reviewer   finished: reviewer: PASS',
  '10:00:11  qa         finished: All 4 criteria map to tests.',
  '10:00:11  qa         qa: PASS',
  '10:00:12  main       The gate passed in round 1.',
  '10:00:13  main       session ended: success, 0.42 USD, 12 turns, 1m35s',
];

const jsonl = (events) => events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n';

function feed(state, events) {
  const items = [];
  for (const e of events) items.push(...apply(state, e));
  return items;
}

const until = (marker) => SESSION.slice(0, SESSION.indexOf(marker) + 1);

function project(name = 'pilot') {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), 'factory-monitor-'))), name);
  mkdirSync(join(home, 'factory/tickets'), { recursive: true });
  mkdirSync(join(home, 'factory/logs'), { recursive: true });
  return home;
}

function ticket(home, id, fields = {}) {
  const values = { title: `ticket ${id}`, line: 'small', status: 'ready', budget_usd: '2', ...fields };
  let text = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').replace('id: T-000', `id: ${id}`);
  for (const [key, value] of Object.entries(values)) text = text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
  writeFileSync(join(home, 'factory/tickets', `${id}.md`), text);
}

const env = (home, extra = {}) => ({ ...process.env, FACTORY_HOME: home, FACTORY_TICKET: '', TZ: 'UTC', NO_COLOR: '1', FORCE_COLOR: '', TMUX: '', ...extra });
const monitor = (home, args, extra) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: env(home, extra), timeout: 20000 });
const visible = (line) => line.replace(ANSI, '');

test('the current agent is the newest launched agent without a result, and its latest action is in plain words', () => {
  const state = newState({ home: '/home/pilot' });
  feed(state, until(SESSION[3]));
  assert.deepEqual(currentAgent(state), { key: 'main', name: 'main', others: 0 });
  assert.equal(latestAction(state).text, 'Bash: git status');

  feed(state, SESSION.slice(4, SESSION.findIndex((e) => e?.message?.content?.[0]?.id === 'c2') + 1));
  assert.equal(currentAgent(state).name, 'coder');
  assert.deepEqual(latestAction(state), { text: 'running tests: npm test', time: T0 + 3000 }, 'a test command without its result yet');

  feed(state, [SESSION[12]]);
  assert.equal(latestAction(state).text, 'Bash: npm test', 'the result arrived');

  feed(state, [SESSION[13]]);
  assert.equal(currentAgent(state).name, 'main', 'the coder report arrived');
  assert.equal(latestAction(state).text, 'coder finished');

  // The gate runs reviewer and qa at once. The newest wins, and the others count.
  feed(state, SESSION.slice(14, 18));
  assert.deepEqual(currentAgent(state), { key: 'q1', name: 'qa', others: 1 });
  assert.equal(latestAction(state).text, 'running tests: npm test');
  assert.equal(latestAction(state, 'r1').text, 'Read src/app.js', 'a path inside the worktree is relative');
  feed(state, SESSION.slice(18, 20));
  assert.deepEqual(currentAgent(state), { key: 'q1', name: 'qa', others: 0 }, 'the reviewer finished first');
  assert.equal(state.rounds, 1, 'the gate prompt names round 1');

  feed(state, SESSION.slice(20));
  assert.equal(currentAgent(state).name, 'main');
  assert.equal(state.open, false);
  assert.match(state.result.text, /^success, 0\.42 USD/);
});

test('a subagent seen without its launch, as in an older log, and a background agent are tracked', () => {
  const state = newState();
  feed(state, [ev.init(), { ...ev.tool(1, 'x1', 'Grep', { pattern: 'TODO' }, 'old-agent'), subagent_type: 'factory:planner' }]);
  assert.deepEqual(currentAgent(state), { key: 'old-agent', name: 'planner', others: 0 });
  assert.equal(latestAction(state).text, 'Grep TODO');

  feed(state, [ev.tool(2, 'b1', 'Task', { subagent_type: 'security', prompt: 'Check it.', run_in_background: true })]);
  feed(state, [ev.done(2, 'b1', 'Async agent launched in the background.')]);
  assert.equal(currentAgent(state).name, 'security', 'the launch answer is no report');
  const items = feed(state, [{ type: 'system', subtype: 'task_notification', tool_use_id: 'b1', status: 'completed', summary: '- security: FAIL\nFindings: one', written_at: at(3) }]);
  assert.deepEqual(items.map((i) => i.text), ['finished: security: FAIL']);
  assert.equal(currentAgent(state).name, 'planner');

  // A new session in the same log: the agents of the old one are gone.
  feed(state, [ev.init()]);
  assert.equal(currentAgent(state).name, 'main');
});

test('follow --from-start prints one line per event in order, and exits at the result line', () => {
  const home = project();
  ticket(home, 'T-001', { status: 'pr-open' });
  writeFileSync(join(home, 'factory/logs/T-001.log'), jsonl(SESSION));
  const r = monitor(home, ['follow', 'T-001', '--from-start']);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.deepEqual(lines, FOLLOW_LINES);
  for (const line of lines) assert.ok(line.length < 400, 'a huge tool result is never printed whole');

  const last = monitor(home, ['follow', 'T-001']);
  assert.equal(last.status, 0, last.stderr);
  assert.deepEqual(last.stdout.trimEnd().split('\n'), FOLLOW_LINES, 'fewer than 30 events: all of them');
});

test('follow without --from-start shows the last 30 events of a long log', () => {
  const home = project();
  ticket(home, 'T-002', { status: 'pr-open' });
  const many = Array.from({ length: 40 }, (_, i) => ev.tool(i, `t${i}`, 'Bash', { command: `echo ${i}` }));
  writeFileSync(join(home, 'factory/logs/T-002.log'), jsonl([ev.init(), ...many, ev.result(50, 1)]));
  const lines = monitor(home, ['follow', 'T-002']).stdout.trimEnd().split('\n');
  assert.equal(lines.length, 31);
  assert.match(lines[0], /12 earlier events\. --from-start shows them\./);
  assert.match(lines[1], /Bash: echo 11$/);
  assert.match(lines.at(-1), /session ended: success, 1\.00 USD/);
});

test('a growing log with a partial last line is read once the line is complete', () => {
  const home = project();
  const file = join(home, 'factory/logs/T-003.log');
  const reader = new LogReader(file);
  assert.deepEqual(reader.poll(), [], 'no log yet');
  assert.equal(reader.exists, false);

  const line = JSON.stringify(ev.tool(1, 'p1', 'Bash', { command: 'npm run lint' }));
  writeFileSync(file, `${JSON.stringify(ev.init())}\n${line.slice(0, 40)}`);
  assert.deepEqual(reader.poll().map((i) => i.text), ['session started, model claude-sonnet-5-5']);
  appendFileSync(file, line.slice(40, -1));
  assert.deepEqual(reader.poll(), [], 'still partial');
  appendFileSync(file, `${line.slice(-1)}\n`);
  assert.deepEqual(reader.poll().map((i) => i.text), ['Bash: npm run lint']);
  assert.deepEqual(reader.poll(), [], 'each line counts once');
  appendFileSync(file, `not json from stderr\n${JSON.stringify({ type: 'brand_new_event', x: 1 })}\n`);
  assert.deepEqual(reader.poll().map((i) => `${i.agent} ${i.text}`), ['stderr not json from stderr'], 'an unknown event type prints nothing');

  // A new log in place of the old one is read from the start.
  writeFileSync(file, `${JSON.stringify(ev.init())}\n`);
  assert.deepEqual(reader.poll().map((i) => i.text), ['the log was replaced: reading it from the start', 'session started, model claude-sonnet-5-5']);
});

test('follow keeps printing while the log grows, and waits for a partial line', async () => {
  const home = project();
  ticket(home, 'T-004', { status: 'running' });
  const file = join(home, 'factory/logs/T-004.log');
  writeFileSync(file, jsonl([ev.init(), ev.tool(1, 'g1', 'Bash', { command: 'git status' })]));
  const child = spawn(process.execPath, [script, 'follow', 'T-004'], { env: env(home), stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((done) => child.on('exit', done));
  let out = '';
  child.stdout.on('data', (data) => (out += data));
  const wait = async (check, what) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((done) => setTimeout(done, 50));
    assert.ok(check(), `${what}: ${out}`);
  };
  try {
    await wait(() => out.includes('Bash: git status'), 'the first lines');
    const line = JSON.stringify(ev.agent(2, 'a1', 'coder', 'Build T-004'));
    appendFileSync(file, line.slice(0, 30));
    await new Promise((done) => setTimeout(done, 1200));
    assert.ok(!out.includes('launched'), 'a partial line waits');
    appendFileSync(file, `${line.slice(30)}\n${JSON.stringify(ev.result(3, 0.1))}\n`);
    await wait(() => out.includes('session ended'), 'the rest of the log');
    const code = await exited;
    assert.equal(code, 0, 'follow stops at the result line');
    assert.deepEqual(
      out.trimEnd().split('\n').map((l) => l.slice(10)),
      ['main       session started, model claude-sonnet-5-5', 'main       Bash: git status', 'coder      launched: Build T-004', 'main       session ended: success, 0.10 USD, 12 turns, 1m35s'],
    );
  } finally {
    child.kill();
  }
});

test('the live marker and the silent warning depend on the log file times', () => {
  const home = project();
  const now = Date.now();
  const log = (id, events, ageMs) => {
    const file = join(home, 'factory/logs', `${id}.log`);
    writeFileSync(file, jsonl(events));
    const t = new Date(now - ageMs);
    utimesSync(file, t, t);
  };
  const working = [ev.init(), ev.agent(1, 'a1', 'coder', 'Build'), ev.tool(2, 'c1', 'Edit', { file_path: '/work/T-001/src/app.js' }, 'a1')];
  ticket(home, 'T-001', { status: 'running', pr: '' });
  log('T-001', working, 5_000);
  ticket(home, 'T-002', { status: 'running' });
  log('T-002', working, 11 * 60_000);
  ticket(home, 'T-003', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/3' });
  log('T-003', [...working, ev.result(3, 0.5)], 11 * 60_000);
  ticket(home, 'T-004', { status: 'qc-gate' });
  ticket(home, 'T-005', { status: 'merged' });
  ticket(home, 'T-006', { status: 'running' });
  log('T-006', working, 5 * 60_000);

  const model = snapshot(context(home), now);
  const byId = Object.fromEntries(model.rows.map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(byId), ['T-001', 'T-002', 'T-006', 'T-004', 'T-003'], 'running first, merged tickets not shown');
  assert.deepEqual([byId['T-001'].live, byId['T-001'].silent], [true, false], 'log changed 5 s ago');
  assert.deepEqual([byId['T-002'].live, byId['T-002'].silent], [false, true], 'running, log silent for 11 minutes');
  assert.deepEqual([byId['T-006'].live, byId['T-006'].silent], [false, false], 'running, log silent for 5 minutes: no mark yet');
  assert.deepEqual([byId['T-003'].live, byId['T-003'].silent], [false, false], 'an old log of a ticket that waits for its merge');
  assert.deepEqual([byId['T-004'].live, byId['T-004'].silent], [false, true], 'qc-gate without any log');
  assert.equal(byId['T-001'].agent, 'coder');
  assert.equal(byId['T-001'].action, 'Edit src/app.js');
  assert.equal(byId['T-003'].action, 'last session: success, 0.50 USD, 12 turns, 1m35s');

  const frame = renderFrame(model, { width: 120 }).map(visible);
  const row = (id) => frame.find((line) => line.includes(` ${id} `)) ?? '';
  assert.match(row('T-001'), /^1● +T-001 +running +coder +Edit src\/app\.js/);
  assert.match(row('T-002'), /^2! +T-002 +running/);
  assert.match(row('T-006'), /^3  +T-006 +running +coder/);
  assert.match(row('T-004'), /^4! +T-004 +qc-gate +main +no log yet/);
  assert.match(row('T-003'), /^5  +T-003 +pr-open/);
});

test('top renders a frame that fits the width when files are missing', () => {
  const empty = project('empty');
  const r = monitor(empty, ['top', '--once', '--width', '80']);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0], /^factory empty {2}\d\d:\d\d:\d\d {2}watcher not running {2}today 0\.00 USD$/);
  assert.ok(lines.some((line) => line.startsWith('No open tickets.')));

  const nothing = join(realpathSync(mkdtempSync(join(tmpdir(), 'factory-monitor-'))), 'none');
  assert.equal(monitor(nothing, ['top', '--once']).status, 0, 'no factory folder at all');

  const home = project();
  ticket(home, 'T-001', { status: 'running', pr: 'https://github.com/acme/pilot/pull/1' });
  ticket(home, 'T-002', { status: 'needs-human' });
  writeFileSync(join(home, 'factory/tickets/T-003.md'), 'no frontmatter at all\n');
  writeFileSync(join(home, 'factory/logs/T-002.log'), '{"type":"assistant","message":');
  writeFileSync(join(home, 'factory/.watch.lock'), 'not a pid\n');
  writeFileSync(join(home, 'factory/usage.csv'), `ticket_id,session_id,agent,model,input,output,cache_read,cache_create,started,finished,agent_id,cache_create_1h,cost_usd\nT-001,s,coder,m,1,1,1,1,${new Date().toISOString()},${new Date().toISOString()},a,0,0.25\nT-001,s,qa,m,1,1,1,1,2020-01-01T00:00:00Z,2020-01-01T00:00:00Z,b,0,9\n`);
  for (const width of [40, 60, 80, 200]) {
    const frame = monitor(home, ['top', '--once', `--width=${width}`]);
    assert.equal(frame.status, 0, frame.stderr);
    const lines = frame.stdout.trimEnd().split('\n');
    for (const line of lines) assert.ok(visible(line).length <= width, `${width}: ${line}`);
  }
  const wide = monitor(home, ['top', '--once', '--width', '200']).stdout.split('\n');
  assert.match(wide[0], /watcher not running \(stale lock, pid none\) {2}today 0\.25 USD$/, 'only the usage rows that finished today');
  assert.match(wide[1], /^running 1 {2}needs-human 1 {2}unknown 1$/);
  assert.ok(wide.some((line) => /^1! +T-001 +running +main +no log yet/.test(line)), 'a running ticket without a log, with the warning');
  assert.ok(wide.some((line) => /^3 +T-003 /.test(line)), 'a ticket file without frontmatter');

  const narrow = renderFrame(snapshot(context(home)), { width: 80, height: 8 });
  assert.ok(narrow.length <= 8, 'a short terminal gets at most its height');
  assert.equal(monitor(home, ['top', '--width', '5']).status, 2, 'a width under 20 is a usage error');
});

test('monitor falls back to top and names the tmux install when tmux is not on PATH', () => {
  const home = project();
  ticket(home, 'T-001', { status: 'ready' });
  const bin = mkdtempSync(join(tmpdir(), 'factory-nobin-'));
  const r = monitor(home, ['monitor', '--once', '--width', '80'], { PATH: bin });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0], process.platform === 'darwin' ? /^tmux is not installed\. brew install tmux enables the split view\./ : /^tmux is not installed\. sudo apt install tmux/);
  assert.match(lines[1], /^factory pilot {2}/, 'then the top frame');
  assert.ok(lines.some((line) => /^1 +T-001 +ready/.test(line)));
});

test('monitor starts a tmux session with top and the pane loop, then attaches', () => {
  const home = project('my.app');
  const bin = mkdtempSync(join(tmpdir(), 'factory-tmux-'));
  const calls = join(bin, 'calls.txt');
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\ncase "$1" in\n  has-session) exit 1 ;;\n  new-session) echo '@7 %3' ;;\nesac\nexit 0\n`);
  chmodSync(join(bin, 'tmux'), 0o755);
  const r = monitor(home, ['monitor'], { PATH: `${bin}:/usr/bin:/bin` });
  assert.equal(r.status, 0, r.stderr);
  const lines = readFileSync(calls, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 4, lines.join('\n'));
  assert.equal(lines[0], 'has-session -t =factory-monitor-my-app');
  assert.match(lines[1], /^new-session -d -s factory-monitor-my-app -n factory -P -F #\{window_id\} #\{pane_id\} 'env' 'FACTORY_HOME=.*\/my\.app' '.*' '.*monitor\.mjs' 'top'$/);
  assert.match(lines[2], /^new-window -d -t =factory-monitor-my-app: -n panes .*'panes' 'factory-monitor-my-app' '@7' '%3'$/);
  assert.equal(lines[3], 'attach-session -t =factory-monitor-my-app');
});

test('the pane loop opens a pane per running ticket and closes it when the ticket stops', () => {
  const memory = { panes: new Map(), dismissed: new Set() };
  assert.deepEqual(planPanes(memory, ['T-001', 'T-002'], new Set(['%0']), '%0'), { quit: false, open: ['T-001', 'T-002'], close: [] });
  memory.panes.set('T-001', '%1').set('T-002', '%2');
  assert.deepEqual(planPanes(memory, ['T-002', 'T-003'], new Set(['%0', '%1', '%2']), '%0'), { quit: false, open: ['T-003'], close: [{ id: 'T-001', pane: '%1' }] });
  memory.panes.delete('T-001');
  // A person closed the T-002 pane while T-002 still runs: it stays closed.
  assert.deepEqual(planPanes(memory, ['T-002'], new Set(['%0']), '%0'), { quit: false, open: [], close: [] });
  assert.deepEqual(planPanes(memory, [], new Set(['%0']), '%0'), { quit: false, open: [], close: [] });
  assert.deepEqual(planPanes(memory, ['T-002'], new Set(['%0']), '%0').open, ['T-002'], 'it runs again later: a new pane');
  assert.equal(planPanes(memory, ['T-002'], new Set(['%5']), '%0').quit, true, 'top quit: the loop ends the session');
});

test('the gate round comes from the ticket when the log has none', () => {
  const template = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8');
  assert.equal(ticketRounds(template), 0, 'the template placeholders are no verdict');
  const two = template.replace('### Round 1\n- reviewer: PASS | FAIL', '### Round 1\n- reviewer: FAIL\n\n### Round 2\n- reviewer: PASS');
  assert.equal(ticketRounds(two), 2);
});

test('run.sh top, follow and monitor reach monitor.mjs, and refuse inside a factory session', () => {
  const home = project();
  spawnSync('git', ['init', '-q', home]);
  writeFileSync(join(home, 'factory/run.sh'), readFileSync(join(plugin, 'templates/run.sh'), 'utf8').replace('{{VERSION}}', 'test'));
  copyFileSync(join(plugin, 'templates/confine.mjs'), join(home, 'factory/confine.mjs'));
  chmodSync(join(home, 'factory/run.sh'), 0o755);
  copyFileSync(script, join(home, 'factory/monitor.mjs'));
  ticket(home, 'T-001', { status: 'pr-open' });
  writeFileSync(join(home, 'factory/logs/T-001.log'), jsonl(SESSION));
  const run = (args, extra = {}) => spawnSync(join(home, 'factory/run.sh'), args, { encoding: 'utf8', env: { ...env(home, extra), FACTORY_HOME: '' } });
  const r = run(['follow', 'T-001', '--from-start']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trimEnd().split('\n'), FOLLOW_LINES);
  assert.match(run(['top', '--once']).stdout, /^factory pilot /);
  const session = run(['top', '--once'], { FACTORY_TICKET: 'T-001' });
  assert.equal(session.status, 2);
  assert.match(session.stderr, /is for a person\. It does not run inside a factory session\./);
  assert.equal(run(['follow']).status, 2, 'follow needs an id');
  assert.equal(run(['follow', '../x']).status, 2, 'an id is no path');
  assert.equal(run(['follow', 'T-404']).status, 1, 'an unknown ticket');
});

test('the PR column shows "local" for a local PR, without the quotes a session may write, and no agent is labelled general-purpose', () => {
  const home = project();
  ticket(home, 'T-001', { status: 'pr-open', pr: '"local: factory/logs/T-001-pr.md"' });
  ticket(home, 'T-002', { status: 'pr-open', pr: "'https://github.com/acme/pilot/pull/2'" });
  const frame = monitor(home, ['top', '--once', '--width', '200']);
  assert.equal(frame.status, 0, frame.stderr);
  const lines = frame.stdout.split('\n');
  assert.match(lines.find((line) => /^1 +T-001 /.test(line)), / local$/, 'a local PR reads "local"');
  assert.match(lines.find((line) => /^2 +T-002 /.test(line)), / https:\/\/github\.com\/acme\/pilot\/pull\/2$/, 'the quotes are gone');

  // A subagent whose launch is not in the log, and a launch without an agent type.
  const state = newState();
  const items = feed(state, [ev.init(), ev.tool(1, 'x1', 'Read', { file_path: 'src/a.js' }, 'unseen-launch')]);
  assert.deepEqual(currentAgent(state), { key: 'unseen-launch', name: 'agent?', others: 0 });
  items.push(...feed(state, [ev.tool(2, 'a9', 'Agent', { description: 'Look around', prompt: 'Look around.' })]));
  assert.equal(currentAgent(state).name, 'agent?');
  // The owning launch names the agent: a task id that a task_started event tied to a factory launch.
  const owned = newState();
  items.push(...feed(owned, [ev.init(), ev.agent(1, 'a1', 'coder', 'Build T-001'), ev.started(1, 'a1', 'coder'), ev.tool(2, 'c1', 'Bash', { command: 'ls' }, 'task-a1')]));
  assert.equal(items.at(-1).agent, 'coder', 'the event of the task is the coder');
  assert.equal(currentAgent(owned).name, 'coder');
  assert.ok(!JSON.stringify(items).includes('general-purpose'), 'no agent is called general-purpose');
});

// A fake tmux that logs each call. list-panes prints the top pane, split-window a new pane, display-message the height.
function fakeTmux({ rows = '30', panes = '%0' } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'factory-tmux-'));
  const calls = join(bin, 'calls.txt');
  const script = [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> "${calls}"`,
    'case "$1" in',
    `  list-panes) echo '${panes}' ;;`,
    "  split-window) echo '%1' ;;",
    `  display-message) echo '${rows}' ;;`,
    'esac',
    'exit 0',
  ].join('\n');
  writeFileSync(join(bin, 'tmux'), `${script}\n`);
  chmodSync(join(bin, 'tmux'), 0o755);
  return { bin, lines: () => readFileSync(calls, 'utf8').trimEnd().split('\n') };
}

test('the top pane takes half the window and every follow pane keeps at least 8 lines, where tmux left it 1', () => {
  for (let rows = 12; rows <= 80; rows++) {
    const top = mainPaneHeight(rows);
    assert.ok(top >= 3, `${rows} rows: top ${top}`);
    assert.ok(rows - top - 1 >= 8, `${rows} rows: follow ${rows - top - 1}`);
  }
  assert.equal(mainPaneHeight(60), 30);
  assert.equal(mainPaneHeight(25), 12, 'a 25-line terminal: the tmux default of 24 left 0 or 1 line below');
});

test('the pane loop sets the top pane height before the layout when a ticket starts', () => {
  const home = project();
  ticket(home, 'T-001', { status: 'running' });
  const tmux = fakeTmux({ rows: '25' });
  spawnSync(process.execPath, [script, 'panes', 'factory-pilot', '@1', '%0'], { encoding: 'utf8', env: env(home, { PATH: `${tmux.bin}:/usr/bin:/bin` }), timeout: 1500 });
  const lines = tmux.lines();
  const split = lines.findIndex((l) => l.startsWith('split-window -d -t %0 '));
  const height = lines.indexOf('set-window-option -t @1 main-pane-height 12');
  const layout = lines.indexOf('select-layout -t @1 main-horizontal');
  assert.ok(split >= 0 && split < height && height < layout, lines.join('\n'));
});
