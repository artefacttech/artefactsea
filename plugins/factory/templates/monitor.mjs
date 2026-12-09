#!/usr/bin/env node
// factory/monitor.mjs from the factory plugin. /factory:init copies it from the plugin's templates/monitor.mjs.
// Do not edit it in a project: /factory:init --upgrade replaces it. Node 18 or later, no packages.
//
// Usage: factory/run.sh top [--once] [--width <columns>]
//        factory/run.sh follow <id> [--from-start] [--follow]
//        factory/run.sh monitor [--once] [--width <columns>]
//
// They show a person that the agents work. They read factory/tickets, factory/logs, factory/usage.csv and the lock
// files, write nothing, and refuse to run inside a factory session.
// - top redraws the open tickets every 2 seconds: the agent at work, its latest action, times, gate round and cost.
// - follow prints one line per event of factory/logs/<id>.log, like tail -f.
// - monitor opens a tmux session with top and one follow pane per running ticket. Without tmux it runs top.
//
// A ticket log is the stream-json output of the ticket session: one JSON event per line, appended by each run.
// The main session launches agents with the Agent tool. A subagent's events carry parent_tool_use_id, the id of
// that Agent call, and the agent's report arrives as the tool_result of the same id.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const DONE = new Set(['merged', 'done']);
const LIVE = new Set(['running', 'qc-gate']);
// Row order in top and the order of the counts in its header. A running retro shows as status "retro".
const STATUS_ORDER = ['retro', 'running', 'qc-gate', 'needs-human', 'stale', 'pr-open', 'ready', 'merged', 'done'];
export const LIVE_MS = 60 * 1000;
export const SILENT_MS = 10 * 60 * 1000;
const REDRAW_MS = 2000;
const POLL_MS = 500;
const PANES_MS = 3000;
const TAIL_EVENTS = 30;
const WATCH_LINES = 8;
const CHUNK = 1 << 20;
// A longer line, such as a giant tool result, is skipped unparsed.
const MAX_LINE = 16 << 20;
// The most text kept from one event. A tool result never reaches the screen whole.
const TEXT_MAX = 300;
const SCAN_MAX = 64 * 1024;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const VERDICT = /^(reviewer|security|qa|po)\s*:\s*(PASS|FAIL|ACCEPT|REJECT)\b/i;
const TEST_RUN =
  /(^|[\s;&|(])(npm (run )?test|pnpm (run )?test|yarn (run )?test|bun test|node --test|npx (jest|vitest|mocha)|jest|vitest|mocha|pytest|python3? -m pytest|go test|cargo test|mvn test|gradle test|\.\/gradlew test|rspec|phpunit|make test|dotnet test|mix test)($|[\s;&|)])/;
// Lines the harness wraps around a subagent's report in the Agent tool result.
const HARNESS = /^(<[\w-]+>.*<\/[\w-]+>|\[Subagent hand-back\].*|agentId: .*|<\/?usage>.*)$/;

// ---------- text ----------

const clip = (text, max) => (text.length > max ? `${text.slice(0, Math.max(max - 1, 0))}…` : text);

// One line of at most max characters. Reads only the start of a long text.
export function oneLine(text, max = TEXT_MAX) {
  return clip(String(text ?? '').slice(0, max * 4).replace(/\s+/g, ' ').trim(), max);
}

// The first lines of a text that carry words, without markdown bullets, headings and emphasis.
function wordLines(text, limit = 200) {
  const out = [];
  for (const raw of String(text ?? '').slice(0, SCAN_MAX).split('\n')) {
    const line = raw.replace(/^[\s>*#-]+/, '').replace(/\*\*|`/g, '').trim();
    if (line) out.push(line);
    if (out.length >= limit) break;
  }
  return out;
}

const firstLine = (text) => oneLine(wordLines(text, 1)[0] ?? '');

function textOf(content) {
  if (typeof content === 'string') return content.slice(0, SCAN_MAX);
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const part of content) {
    const piece = typeof part === 'string' ? part : part?.type === 'text' ? String(part.text ?? '') : '';
    text += (text ? '\n' : '') + piece.slice(0, SCAN_MAX);
    if (text.length >= SCAN_MAX) break;
  }
  return text;
}

export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d`;
}

const pad2 = (n) => String(n).padStart(2, '0');
const clock = (t) => {
  if (t === null || t === undefined || !Number.isFinite(t)) return '--:--:--';
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

// ---------- colors ----------

const AGENT_COLORS = { main: '1;37', architect: '35', planner: '34', coder: '32', reviewer: '36', security: '31', qa: '33', po: '95', stderr: '90' };
const SPARE_COLORS = ['94', '96', '92', '93', '91', '35'];
const STATUS_COLORS = { retro: '35', running: '32', 'qc-gate': '36', 'needs-human': '31', stale: '33', 'pr-open': '34' };

// A stable color per agent name: the known agents have their own, any other name hashes into the spare colors.
export function agentColor(name) {
  if (AGENT_COLORS[name]) return AGENT_COLORS[name];
  let hash = 0;
  for (const ch of String(name)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return SPARE_COLORS[hash % SPARE_COLORS.length];
}

export function colorOn(stream) {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(stream.isTTY);
}

const painter = (color) => (code, text) => (color && code && text ? `\x1b[${code}m${text}\x1b[0m` : text);

// ---------- the stream-json log ----------

export function newState({ home = '', testCommand = '' } = {}) {
  return {
    home,
    testCommand,
    // Agent tool_use id -> { key, name, task, started, done, background, parent }.
    agents: new Map(),
    order: [],
    // task_id of a task_started event -> the Agent tool_use id.
    tasks: new Map(),
    // Tool calls without a result yet: tool_use id -> { key, name, text, test }.
    calls: new Map(),
    // Latest action per agent key ('main' or an Agent tool_use id): { text, time, call }.
    actions: new Map(),
    open: false,
    started: null,
    result: null,
    rounds: 0,
    time: null,
    cwd: '',
  };
}

// A launch without an agent type, or a subagent whose launch is not in the log, is "agent?": a guess such as
// general-purpose would name an agent the factory never launched.
const UNKNOWN_AGENT = 'agent?';
const shortName = (type) => (type ? String(type).split(':').pop() : UNKNOWN_AGENT);
const nameOf = (state, key) => (key === 'main' ? 'main' : state.agents.get(key)?.name ?? 'agent');
const contentOf = (message) => (Array.isArray(message?.content) ? message.content : []);
const timeOf = (event) => {
  const t = Date.parse(event.timestamp ?? event.written_at ?? '');
  return Number.isFinite(t) ? t : null;
};

function shortPath(value, state) {
  const path = String(value ?? '');
  for (const root of [state.cwd, state.home]) {
    if (root && path === root) return '.';
    if (root && path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  }
  const home = homedir();
  return home && path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
}

// testCommand is the project's test command, or a list of them: commands.test and commands.test_fast.
export function isTestRun(command, testCommand = '') {
  const text = String(command ?? '');
  const own = (Array.isArray(testCommand) ? testCommand : [testCommand]).map((c) => String(c ?? '').trim());
  return own.some((c) => c.length > 2 && text.includes(c)) || TEST_RUN.test(text);
}

// A tool call in plain words: "Bash: npm test", "Read src/routes.js".
export function describeCall(name, input = {}, state = {}) {
  const path = (value) => shortPath(value, state);
  switch (name) {
    case 'Bash':
      return `Bash: ${oneLine(input.command, 160)}`;
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return `${name} ${path(input.file_path)}`;
    case 'NotebookEdit':
      return `${name} ${path(input.notebook_path)}`;
    case 'Grep':
      return `Grep ${oneLine(input.pattern, 80)}${input.path ? ` in ${path(input.path)}` : ''}`;
    case 'Glob':
      return `Glob ${oneLine(input.pattern, 80)}`;
    case 'Skill':
      return `Skill ${oneLine(input.skill ?? input.command, 80)}`;
    case 'TodoWrite':
      return 'updates its todo list';
    case 'WebFetch':
      return `WebFetch ${oneLine(input.url, 120)}`;
    case 'WebSearch':
      return `WebSearch ${oneLine(input.query, 120)}`;
    default: {
      const label = String(name ?? 'tool').replace(/^mcp__/, '').replaceAll('__', '/');
      const value = Object.values(input ?? {}).find((v) => typeof v === 'string');
      return value ? `${label}: ${oneLine(value, 120)}` : label;
    }
  }
}

// A subagent whose launch is not in the log, such as in a log from an older Claude Code, gets an entry on first sight.
// Its name comes from the owning launch when one is known: a task id of a task_started event, or a tool call whose
// input names the agent type. Otherwise from the event, else "agent?".
function agentFor(state, key, event) {
  let agent = state.agents.get(key);
  const owning = agent ? null : state.agents.get(state.tasks.get(key));
  if (owning) {
    state.agents.set(key, owning);
    return owning;
  }
  if (!agent) {
    const owner = state.calls.get(key);
    const type = event?.subagent_type || owner?.subagent_type;
    agent = { key, name: shortName(type), task: '', started: state.time, done: false, background: false, parent: owner?.key ?? 'main' };
    state.agents.set(key, agent);
    state.order.push(key);
  }
  return agent;
}

function launch(state, id, parent, input, item) {
  const name = shortName(input.subagent_type);
  const task = firstLine(input.description) || firstLine(input.prompt);
  state.agents.set(id, { key: id, name, task, started: state.time, done: false, background: input.run_in_background === true, parent });
  state.order.push(id);
  // The gate prompts name their round. Without that, each reviewer launch starts a round.
  const round = Number(/gate round (\d+)/i.exec(String(input.prompt ?? '').slice(0, SCAN_MAX))?.[1]);
  if (Number.isFinite(round)) state.rounds = Math.max(state.rounds, round);
  else if (name === 'reviewer') state.rounds += 1;
  state.calls.set(id, { key: parent, name: 'Agent', text: `launched ${name}`, test: false });
  state.actions.set(parent, { text: `launched ${name}`, time: state.time, call: null });
  return [item(name, 'launch', `launched: ${task || name}`)];
}

function finish(state, agent, text, status, item) {
  agent.done = true;
  const lines = wordLines(text);
  const first = oneLine(lines[0] ?? '');
  const ok = !status || status === 'completed';
  const items = [item(agent.name, 'finish', ok ? `finished: ${first || 'no report'}` : `stopped (${status})${first ? `: ${first}` : ''}`)];
  const seen = new Set([first]);
  for (const line of lines) {
    const match = VERDICT.exec(line);
    if (!match) continue;
    const verdict = `${match[1].toLowerCase()}: ${match[2].toUpperCase()}`;
    if (!seen.has(verdict)) items.push(item(agent.name, 'verdict', verdict));
    seen.add(verdict);
  }
  state.actions.set(agent.parent, { text: `${agent.name} finished`, time: state.time, call: null });
  return items;
}

function resultText(event, block) {
  const report = event.tool_use_result?.content;
  if (Array.isArray(report)) {
    const text = textOf(report);
    if (text.trim()) return text;
  }
  return textOf(block.content)
    .split('\n')
    .filter((line) => !HARNESS.test(line.trim()))
    .join('\n');
}

function onSystem(state, event, item) {
  switch (event.subtype) {
    case 'init': {
      // run.sh appends each session to the same log. The agents of an earlier session are gone.
      for (const agent of state.agents.values()) agent.done = true;
      state.calls.clear();
      state.actions.clear();
      state.open = true;
      state.started = null;
      state.result = null;
      state.cwd = String(event.cwd ?? '');
      return [item('main', 'session', `session started${event.model ? `, model ${event.model}` : ''}`)];
    }
    case 'task_started': {
      if (event.task_id && event.tool_use_id) state.tasks.set(event.task_id, event.tool_use_id);
      if (!event.tool_use_id || state.agents.has(event.tool_use_id)) return [];
      const input = { subagent_type: event.subagent_type, description: event.description, prompt: event.prompt, run_in_background: event.is_backgrounded };
      return launch(state, event.tool_use_id, 'main', input, item);
    }
    case 'task_notification': {
      const agent = state.agents.get(event.tool_use_id ?? state.tasks.get(event.task_id));
      return agent && !agent.done ? finish(state, agent, event.summary, event.status, item) : [];
    }
    case 'permission_denied': {
      const call = state.calls.get(event.tool_use_id);
      if (call) call.denied = true;
      const key = call?.key ?? state.tasks.get(event.agent_id) ?? 'main';
      return [item(nameOf(state, key), 'denied', `denied: ${call?.name ?? event.tool_name ?? 'a tool call'}`)];
    }
    default:
      return [];
  }
}

function onAssistant(state, event, key, item) {
  const items = [];
  const who = nameOf(state, key);
  for (const block of contentOf(event.message)) {
    if (block?.type === 'tool_use') {
      const input = block.input && typeof block.input === 'object' ? block.input : {};
      if (AGENT_TOOLS.has(block.name) && (input.subagent_type || input.prompt)) {
        if (!state.agents.has(block.id)) items.push(...launch(state, block.id, key, input, item));
        continue;
      }
      const text = describeCall(block.name, input, state);
      const subagentType = typeof input.subagent_type === 'string' ? input.subagent_type : '';
      state.calls.set(block.id, { key, name: block.name, text, test: block.name === 'Bash' && isTestRun(input.command, state.testCommand), subagent_type: subagentType });
      state.actions.set(key, { text, time: state.time, call: block.id });
      items.push(item(who, 'tool', text));
    } else if (block?.type === 'text' && String(block.text ?? '').trim()) {
      const line = firstLine(block.text);
      state.actions.set(key, { text: `says: ${line}`, time: state.time, call: null });
      // A subagent's last text is its report, which its finished line shows.
      if (key === 'main') items.push(item(who, 'text', line));
    }
  }
  return items;
}

function onUser(state, event, item) {
  const items = [];
  for (const block of contentOf(event.message)) {
    if (block?.type !== 'tool_result') continue;
    const id = block.tool_use_id;
    const call = state.calls.get(id);
    state.calls.delete(id);
    const agent = state.agents.get(id);
    if (agent) {
      // A background agent answers its launch at once. Its report comes later, in a task_notification.
      if (agent.background && !agent.acknowledged) agent.acknowledged = true;
      else if (!agent.done) items.push(...finish(state, agent, resultText(event, block), block.is_error ? 'failed' : 'completed', item));
      continue;
    }
    if (call && block.is_error && !call.denied) items.push(item(nameOf(state, call.key), 'error', `${call.name} failed: ${firstLine(textOf(block.content))}`));
    const action = call && state.actions.get(call.key);
    if (action?.call === id) action.call = null;
  }
  return items;
}

function onResult(state, event, item) {
  state.open = false;
  for (const agent of state.agents.values()) agent.done = true;
  state.calls.clear();
  const cost = Number(event.total_cost_usd);
  const parts = [event.subtype || (event.is_error ? 'error' : 'done')];
  if (event.total_cost_usd !== undefined && Number.isFinite(cost)) parts.push(`${cost.toFixed(2)} USD`);
  if (Number.isFinite(event.num_turns)) parts.push(`${event.num_turns} turns`);
  if (Number.isFinite(event.duration_ms)) parts.push(duration(event.duration_ms));
  state.result = { text: parts.join(', '), time: state.time, error: event.is_error === true };
  return [item('main', 'result', `session ended: ${state.result.text}`)];
}

// Applies one log line to the state and returns the follow lines it makes: { time, agent, kind, text }.
// A line that is no JSON, such as a warning Claude Code printed to stderr, comes in as a string.
export function apply(state, event) {
  if (typeof event === 'string') {
    const text = oneLine(event);
    return text ? [{ time: state.time, agent: 'stderr', kind: 'stderr', text }] : [];
  }
  if (!event || typeof event !== 'object' || Array.isArray(event)) return [];
  const time = timeOf(event);
  if (time !== null) {
    state.time = time;
    if (state.open && state.started === null) state.started = time;
  }
  const at = state.time;
  const item = (agent, kind, text) => ({ time: at, agent, kind, text: oneLine(text) });
  const key = typeof event.parent_tool_use_id === 'string' && event.parent_tool_use_id ? event.parent_tool_use_id : 'main';
  if (key !== 'main') agentFor(state, key, event);
  switch (event.type) {
    case 'system':
      return onSystem(state, event, item);
    case 'assistant':
      return onAssistant(state, event, key, item);
    case 'user':
      return onUser(state, event, item);
    case 'result':
      return onResult(state, event, item);
    default:
      return [];
  }
}

// The newest launched agent without a result, else main. others counts the other agents still at work.
export function currentAgent(state) {
  const working = state.order.map((key) => state.agents.get(key)).filter((agent) => agent && !agent.done);
  const agent = working.at(-1);
  return agent ? { key: agent.key, name: agent.name, others: working.length - 1 } : { key: 'main', name: 'main', others: 0 };
}

// The latest action of an agent. A test command that has not returned yet reads "running tests".
export function latestAction(state, key = currentAgent(state).key) {
  const action = state.actions.get(key);
  if (!action) return { text: key === 'main' ? '' : 'starting', time: key === 'main' ? null : state.agents.get(key)?.started ?? null };
  const call = action.call ? state.calls.get(action.call) : null;
  if (call?.test) return { text: `running tests: ${action.text.replace(/^Bash: /, '')}`, time: action.time };
  return { text: action.text, time: action.time };
}

const parseLine = (text) => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : text;
  } catch {
    return undefined;
  }
};

// Reads one log incrementally. poll() reads only the bytes added since the last call and keeps a partial last line
// until it is complete. A log that shrinks or is replaced is read again from the start.
export class LogReader {
  constructor(file, { home = '', testCommand = '' } = {}) {
    this.file = file;
    this.options = { home, testCommand };
    this.reset();
  }

  reset() {
    this.offset = 0;
    this.ino = null;
    this.parts = [];
    this.partLength = 0;
    this.skipping = false;
    this.exists = false;
    this.mtime = null;
    this.state = newState(this.options);
  }

  poll() {
    let info;
    try {
      info = statSync(this.file);
    } catch {
      this.exists = false;
      return [];
    }
    const items = [];
    if (this.ino !== null && (info.ino !== this.ino || info.size < this.offset)) {
      this.reset();
      items.push({ time: null, agent: 'monitor', kind: 'note', text: 'the log was replaced: reading it from the start' });
    }
    this.exists = true;
    this.ino = info.ino;
    this.mtime = info.mtimeMs;
    if (info.size > this.offset) {
      const fd = openSync(this.file, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(CHUNK, info.size - this.offset));
        while (this.offset < info.size) {
          const n = readSync(fd, buffer, 0, Math.min(buffer.length, info.size - this.offset), this.offset);
          if (n <= 0) break;
          this.offset += n;
          this.take(buffer.subarray(0, n), items);
        }
      } finally {
        closeSync(fd);
      }
    }
    // A last line that is complete JSON but has no newline yet counts now. Any other partial line waits.
    if (this.partLength && !this.skipping) {
      const tail = this.parts.at(-1);
      if (tail[tail.length - 1] === 0x7d) {
        const event = parseLine(Buffer.concat(this.parts).toString('utf8'));
        if (event !== undefined && typeof event === 'object') {
          this.parts = [];
          this.partLength = 0;
          items.push(...apply(this.state, event));
        }
      }
    }
    return items;
  }

  take(chunk, items) {
    let start = 0;
    for (let nl = chunk.indexOf(10, start); nl >= 0; nl = chunk.indexOf(10, start)) {
      this.line(chunk.subarray(start, nl), items);
      start = nl + 1;
    }
    if (start < chunk.length && !this.skipping) {
      this.parts.push(Buffer.from(chunk.subarray(start)));
      this.partLength += chunk.length - start;
      if (this.partLength > MAX_LINE) {
        this.parts = [];
        this.partLength = 0;
        this.skipping = true;
      }
    }
  }

  line(piece, items) {
    if (this.skipping) {
      this.skipping = false;
      items.push({ time: this.state.time, agent: 'monitor', kind: 'note', text: `skipped a log line over ${MAX_LINE >> 20} MiB` });
      return;
    }
    const bytes = this.partLength ? Buffer.concat([...this.parts, piece]) : piece;
    this.parts = [];
    this.partLength = 0;
    const text = bytes.toString('utf8');
    if (!text.trim()) return;
    const event = parseLine(text);
    items.push(...apply(this.state, event === undefined ? text : event));
  }
}

// ---------- tickets, usage and locks ----------

function parseTicket(file) {
  const text = readFileSync(file, 'utf8');
  const end = text.indexOf('\n---', 4);
  const fields = {};
  if (text.startsWith('---\n') && end > 0) {
    for (const line of text.slice(4, end).split('\n')) {
      const match = /^([a-z_]+):[ \t]*(.*)$/.exec(line);
      if (match) fields[match[1]] = unquote(match[2].trim());
    }
  }
  return { ...fields, id: fields.id || basename(file, '.md'), text };
}

// A YAML scalar without its quotes. A session may write pr: "local: factory/logs/T-001-pr.md".
function unquote(value) {
  return value.length > 1 && /^"[^]*"$|^'[^]*'$/.test(value) ? value.slice(1, -1) : value;
}

function listTickets(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!/^T-\d+\.md$/.test(name)) continue;
    try {
      out.push(parseTicket(join(dir, name)));
    } catch {}
  }
  return out;
}

function sectionLine(text, name) {
  const match = new RegExp(`\\n## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(text);
  return (match?.[1] ?? '').split('\n').map((line) => line.trim()).find((line) => line && !/^<.*>$/.test(line)) ?? '';
}

function ticketElapsed(text, now) {
  const match = /\n## Timestamps\n([\s\S]*?)(?=\n## |$)/.exec(text);
  const rows = (match?.[1] ?? '')
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|\s*(step|-)/.test(line))
    .map((line) => line.split('|').map((c) => c.trim()))
    .filter((cells) => cells[1] && cells[2]);
  if (!rows.length) return null;
  const first = Date.parse(rows[0][2]);
  const ends = rows.map((cells) => Date.parse(cells[3] || '')).filter(Number.isFinite);
  const last = rows.some((cells) => !cells[3]) ? now : Math.max(...ends);
  return Number.isFinite(first) && Number.isFinite(last) ? last - first : null;
}

// The highest gate round with a verdict in the ticket. The template's "PASS | FAIL" placeholders count as none.
export function ticketRounds(text) {
  const section = /\n## Gate results\n([\s\S]*?)(?=\n## |$)/.exec(text ?? '')?.[1] ?? '';
  const parts = section.split(/^### Round (\d+)[ \t]*$/m);
  let rounds = 0;
  for (let i = 1; i < parts.length; i += 2) {
    if (/:\s*(PASS|FAIL|ACCEPT|REJECT)\s*$/m.test(parts[i + 1] ?? '')) rounds = Math.max(rounds, Number(parts[i]));
  }
  return rounds;
}

function readCsv(file) {
  const [header, ...rows] = readFileSync(file, 'utf8').trim().split('\n');
  const keys = (header ?? '').split(',');
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((v, i) => [keys[i], v])));
}

// The cost of the usage.csv rows that finished today, local time. Cached while the file stays the same.
function spentToday(ctx, now) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  let info;
  try {
    info = statSync(ctx.paths.usage);
  } catch {
    return 0;
  }
  const key = `${info.mtimeMs} ${info.size} ${day.getTime()}`;
  if (ctx.spent?.key === key) return ctx.spent.value;
  let value = 0;
  try {
    for (const row of readCsv(ctx.paths.usage)) {
      const at = Date.parse(row.finished || row.started || '');
      if (Number.isFinite(at) && at >= day.getTime()) value += Number(row.cost_usd) || 0;
    }
  } catch {}
  ctx.spent = { key, value };
  return value;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// run.sh lock files hold "[owner] <pid>".
function lockInfo(file) {
  let words;
  try {
    words = readFileSync(file, 'utf8').trim().split(/\s+/);
  } catch {
    return null;
  }
  const pid = Number(words.at(-1));
  const valid = Number.isInteger(pid) && pid > 0;
  return { owner: words.length > 1 ? words[0] : '', pid: valid ? pid : 0, alive: valid && alive(pid) };
}

function tailLines(file, count) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8').split('\n').filter((line) => line.trim()).slice(-count);
  } finally {
    closeSync(fd);
  }
}

// ---------- top ----------

export function paths(home = process.env.FACTORY_HOME || resolve(dirname(SCRIPT), '..')) {
  const f = join(home, 'factory');
  return {
    home,
    tickets: join(f, 'tickets'),
    logs: join(f, 'logs'),
    usage: join(f, 'usage.csv'),
    config: join(f, 'config.json'),
    watchLock: join(f, '.watch.lock'),
    retroLock: join(f, '.retro.lock'),
    watchLog: join(f, 'logs', 'watch.log'),
  };
}

export function context(home) {
  const p = paths(home);
  let testCommand = [];
  try {
    const commands = JSON.parse(readFileSync(p.config, 'utf8')).commands ?? {};
    testCommand = [commands.test, commands.test_fast].map((c) => String(c ?? '')).filter(Boolean);
  } catch {}
  return { paths: p, testCommand, readers: new Map(), spent: null };
}

function readerFor(ctx, id) {
  let reader = ctx.readers.get(id);
  if (!reader) {
    reader = new LogReader(join(ctx.paths.logs, `${id}.log`), { home: ctx.paths.home, testCommand: ctx.testCommand });
    ctx.readers.set(id, reader);
  }
  return reader;
}

function ticketRow(ctx, t, now) {
  const row = { id: t.id, line: t.line ?? '', status: t.status ?? '', agent: '', action: '', ago: null, elapsed: null, gate: 0, cost: t.cost_usd, pr: t.pr ?? '', live: false, silent: false };
  try {
    const reader = readerFor(ctx, t.id);
    reader.poll();
    const s = reader.state;
    const working = LIVE.has(row.status) || row.status === 'retro';
    row.live = reader.exists && now - reader.mtime < LIVE_MS;
    row.silent = working && (!reader.exists || now - reader.mtime > SILENT_MS);
    row.gate = Math.max(s.rounds, ticketRounds(t.text));
    if (working || s.open) {
      const current = currentAgent(s);
      const action = latestAction(s, current.key);
      row.agent = current.others ? `${current.name} +${current.others}` : current.name;
      row.action = action.text || (reader.exists ? 'starting' : 'no log yet');
      const at = action.time ?? (reader.exists ? reader.mtime : null);
      row.ago = at === null ? null : now - at;
      row.elapsed = s.open && s.started !== null ? now - s.started : ticketElapsed(t.text, now);
    } else {
      row.agent = '-';
      if (row.status === 'needs-human') row.action = `needs human: ${sectionLine(t.text, 'Needs human')}`;
      else if (s.result) row.action = `last session: ${s.result.text}`;
      row.ago = reader.exists ? now - reader.mtime : null;
      row.elapsed = ticketElapsed(t.text, now);
    }
  } catch (error) {
    row.action = `cannot read: ${error.message}`;
  }
  return row;
}

// Everything top shows, read from the files. Missing files give empty parts, never an error.
export function snapshot(ctx, now = Date.now()) {
  const p = ctx.paths;
  const all = listTickets(p.tickets);
  const counts = new Map();
  for (const t of all) counts.set(t.status || 'unknown', (counts.get(t.status || 'unknown') ?? 0) + 1);
  const open = all.filter((t) => !DONE.has(t.status));
  const retro = lockInfo(p.retroLock);
  if (retro?.alive && /^T-\d+$/.test(retro.owner)) open.push({ id: `retro-${retro.owner}`, status: 'retro', line: 'retro', text: '', cost_usd: '', pr: '' });
  const rank = (status) => (STATUS_ORDER.includes(status) ? STATUS_ORDER.indexOf(status) : STATUS_ORDER.length);
  open.sort((a, b) => rank(a.status) - rank(b.status) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const shown = new Set(open.map((t) => t.id));
  for (const id of ctx.readers.keys()) if (!shown.has(id)) ctx.readers.delete(id);
  return {
    project: basename(p.home),
    now,
    watcher: lockInfo(p.watchLock),
    spent: spentToday(ctx, now),
    counts,
    rows: open.map((t) => ticketRow(ctx, t, now)),
    watch: tailLines(p.watchLog, WATCH_LINES),
  };
}

// Joins colored segments into one line of at most width visible characters.
function fit(segments, width, paint) {
  let left = width;
  let out = '';
  for (const [text, code] of segments) {
    if (left <= 0) break;
    const piece = clip(String(text), left);
    out += paint(code, piece);
    left -= piece.length;
  }
  return out;
}

const prNumber = (pr) => /(\d+)\/?$/.exec(pr)?.[1];
// A local-mode PR is a description file, "local: factory/logs/<id>-pr.md". The PR column shows "local".
const isLocalPr = (pr) => /^local:/.test(pr);

const COLUMNS = [
  { key: 'n', title: '#' },
  // The marker sits right after the number, with no gap.
  { key: 'mark', title: '', tight: true },
  { key: 'id', title: 'id' },
  { key: 'status', title: 'status' },
  { key: 'agent', title: 'agent', max: 16 },
  { key: 'action', title: 'latest action', flex: true, min: 16 },
  { key: 'ago', title: 'ago', right: true, drop: 6 },
  { key: 'elapsed', title: 'elapsed', right: true, drop: 4 },
  { key: 'cost', title: 'cost', right: true, drop: 5 },
  { key: 'gate', title: 'gate', right: true, drop: 3 },
  { key: 'line', title: 'line', drop: 2 },
  { key: 'pr', title: 'PR', drop: 1, max: 70 },
];

function cells(row, index, prShort) {
  const cost = row.cost === '' || row.cost === undefined ? '' : (Number(row.cost) || 0).toFixed(2);
  return {
    n: index < 9 ? String(index + 1) : '',
    mark: row.silent ? '!' : row.live ? '●' : ' ',
    id: row.id,
    status: row.status,
    agent: row.agent,
    action: row.action,
    ago: row.ago === null ? '' : duration(row.ago),
    elapsed: row.elapsed === null ? '' : duration(row.elapsed),
    cost,
    gate: row.gate ? String(row.gate) : '-',
    line: row.line,
    pr: isLocalPr(row.pr) ? 'local' : prShort && row.pr ? `#${prNumber(row.pr) ?? row.pr}` : row.pr,
  };
}

// The table layout for a width: columns that do not fit drop out, the PR first, and the action takes the rest.
function layout(values, width) {
  let columns = COLUMNS.slice();
  const measure = (column) => Math.min(column.max ?? Infinity, Math.max(column.title.length, ...values.map((v) => v[column.key].length)));
  const gaps = () => columns.slice(1).reduce((sum, c) => sum + (c.tight ? 0 : 2), 0);
  const fixed = () => columns.filter((c) => !c.flex).reduce((sum, c) => sum + measure(c), 0) + gaps();
  const action = COLUMNS.find((c) => c.flex);
  while (fixed() + action.min > width) {
    const droppable = columns.filter((c) => c.drop).sort((a, b) => a.drop - b.drop);
    if (!droppable.length) break;
    columns = columns.filter((c) => c !== droppable[0]);
  }
  const widths = new Map(columns.map((c) => [c.key, c.flex ? 0 : measure(c)]));
  widths.set(action.key, Math.max(action.min, width - fixed()));
  return { columns, widths };
}

// One frame of top as lines of at most width visible characters, and at most height lines when height is set.
export function renderFrame(model, { width = 100, height = 0, color = false } = {}) {
  const paint = painter(color);
  const out = [];
  const watcher = model.watcher?.alive
    ? [`watcher running, pid ${model.watcher.pid}`, '32']
    : [model.watcher ? `watcher not running (stale lock, pid ${model.watcher.pid || 'none'})` : 'watcher not running', '33'];
  out.push(fit([['factory ', '1'], [model.project, '1'], [`  ${clock(model.now)}  `, ''], watcher, [`  today ${model.spent.toFixed(2)} USD`, '']], width, paint));
  const order = [...STATUS_ORDER, ...[...model.counts.keys()].filter((s) => !STATUS_ORDER.includes(s))];
  const counts = order.filter((s) => model.counts.get(s)).flatMap((s, i) => [...(i ? [['  ', '']] : []), [`${s} ${model.counts.get(s)}`, STATUS_COLORS[s] ?? '']]);
  out.push(fit(counts.length ? counts : [['no tickets', '90']], width, paint));
  out.push('');

  const rows = model.rows;
  const watch = model.watch ?? [];
  // Lines besides the ticket rows: 3 header, 1 table header, the watch.log block, 2 footer.
  let watchLines = watch.length;
  let space = Infinity;
  if (height > 0) {
    const room = (n) => height - 3 - 1 - (n ? n + 2 : 0) - 2;
    while (watchLines > 0 && room(watchLines) < Math.max(rows.length, 1)) watchLines -= 1;
    space = Math.max(room(watchLines), 1);
  }
  if (!rows.length) {
    out.push(fit([['No open tickets. Done and merged tickets are not shown.', '90']], width, paint));
  } else {
    // A full PR URL when it fits next to a readable action, else #<number>.
    let values = rows.map((row, i) => cells(row, i, false));
    let plan = layout(values, width);
    const cramped = !plan.columns.some((c) => c.key === 'pr') || plan.widths.get('action') < 50 || values.some((v) => v.pr.length > 70);
    if (cramped && rows.some((row) => row.pr)) {
      values = rows.map((row, i) => cells(row, i, true));
      plan = layout(values, width);
    }
    const cell = (column, text) => {
      const w = plan.widths.get(column.key);
      const t = clip(text, w);
      return column.right ? t.padStart(w) : t.padEnd(w);
    };
    const join = (parts) => parts.flatMap((part, i) => (i && !plan.columns[i].tight ? [['  ', ''], part] : [part]));
    out.push(fit(join(plan.columns.map((c) => [cell(c, c.title), '90'])), width, paint).trimEnd());
    const shown = rows.length > space ? space - 1 : rows.length;
    for (let i = 0; i < shown; i++) {
      const row = rows[i];
      const v = values[i];
      const code = {
        mark: row.silent ? '1;31' : '32',
        status: STATUS_COLORS[row.status] ?? '',
        agent: agentColor(row.agent.split(' ')[0]),
        ago: row.silent ? '31' : '',
        n: '90',
      };
      out.push(fit(join(plan.columns.map((c) => [cell(c, v[c.key]), code[c.key] ?? ''])), width, paint).trimEnd());
    }
    if (shown < rows.length) out.push(fit([[`+${rows.length - shown} more tickets`, '90']], width, paint));
  }
  if (watchLines) {
    out.push('', fit([['factory/logs/watch.log', '90']], width, paint));
    for (const line of watch.slice(-watchLines)) out.push(fit([[line, '']], width, paint));
  }
  out.push('');
  out.push(fit([['q quit   1-9 follow a ticket   ● log changed in the last minute   ! running, log silent over 10 minutes', '90']], width, paint));
  return height > 0 ? out.slice(0, height) : out;
}

function widthOption(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 20) throw new UsageError(`--width needs a number of columns, 20 or more, not "${value ?? ''}"`);
  return n;
}

async function top({ once = false, width = null } = {}) {
  const ctx = context();
  const out = process.stdout;
  if (once || !out.isTTY || !process.stdin.isTTY) {
    const columns = width ?? (out.columns || Number(process.env.COLUMNS) || 100);
    out.write(`${renderFrame(snapshot(ctx), { width: columns, color: colorOn(out) }).join('\n')}\n`);
    return;
  }
  let rows = [];
  let child = null;
  let timer = null;
  let entered = false;
  const enter = () => {
    entered = true;
    out.write('\x1b[?1049h\x1b[?25l');
    process.stdin.setRawMode(true);
    process.stdin.resume();
  };
  const leave = () => {
    if (!entered) return;
    entered = false;
    out.write('\x1b[?25h\x1b[?1049l');
    try {
      process.stdin.setRawMode(false);
    } catch {}
    process.stdin.pause();
  };
  const draw = () => {
    if (child) return;
    let lines;
    try {
      const model = snapshot(ctx);
      rows = model.rows;
      lines = renderFrame(model, { width: width ?? out.columns ?? 100, height: out.rows || 0, color: colorOn(out) });
    } catch (error) {
      lines = [`top could not read the factory files: ${error.message}`];
    }
    out.write(`\x1b[H${lines.map((line) => `${line}\x1b[K`).join('\n')}\x1b[J`);
  };
  const quit = (code = 0) => {
    clearInterval(timer);
    leave();
    process.exit(code);
  };
  // A number opens that ticket in follow mode. q in follow comes back here.
  const openFollow = (row) => {
    if (!row) return;
    clearInterval(timer);
    leave();
    child = spawn(process.execPath, [SCRIPT, 'follow', row.id, '--follow'], { stdio: 'inherit', env: { ...process.env, FACTORY_HOME: ctx.paths.home } });
    child.on('exit', () => {
      child = null;
      enter();
      draw();
      timer = setInterval(draw, REDRAW_MS);
    });
  };
  process.on('exit', leave);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => (child ? null : quit(0)));
  process.on('uncaughtException', (error) => {
    leave();
    console.error(error);
    process.exit(1);
  });
  process.stdin.on('data', (data) => {
    if (child) return;
    const key = data.toString();
    if (key === 'q' || key === 'Q' || key === '\x03') quit(0);
    else if (/^[1-9]$/.test(key)) openFollow(rows[Number(key) - 1]);
  });
  out.on('resize', draw);
  enter();
  draw();
  timer = setInterval(draw, REDRAW_MS);
}

// ---------- follow ----------

export function formatItem(item, { color = false, width = 0 } = {}) {
  const paint = painter(color);
  const time = clock(item.time);
  const name = item.agent.padEnd(9);
  const room = width > 0 ? Math.max(width - time.length - name.length - 4, 10) : TEXT_MAX;
  const text = clip(item.text, room);
  let painted = text;
  if (item.kind === 'verdict' || item.kind === 'finish') painted = text.replace(/\b(PASS|ACCEPT)\b/, (m) => paint('32', m)).replace(/\b(FAIL|REJECT)\b/, (m) => paint('31', m));
  if (item.kind === 'result') painted = paint('1', text);
  if (item.kind === 'error' || item.kind === 'denied') painted = paint('31', text);
  if (item.kind === 'stderr' || item.kind === 'note') painted = paint('90', text);
  return `${paint('90', time)}  ${paint(agentColor(item.agent), name)}  ${painted}`;
}

function liveId(ctx, id) {
  const retro = /^retro-(T-\d+)$/.exec(id);
  if (retro) {
    const lock = lockInfo(ctx.paths.retroLock);
    return Boolean(lock?.alive && lock.owner === retro[1]);
  }
  try {
    return LIVE.has(parseTicket(join(ctx.paths.tickets, `${id}.md`)).status);
  } catch {
    return false;
  }
}

async function follow(id, { fromStart = false, keep = false } = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id ?? '')) throw new UsageError('follow needs a ticket id, for example T-001');
  const ctx = context();
  const file = join(ctx.paths.logs, `${id}.log`);
  const ticketId = id.replace(/^retro-/, '');
  const known = [join(ctx.paths.tickets, `${ticketId}.md`), join(ctx.paths.home, 'factory', 'archive', `${ticketId}.md`), file].some((path) => existsSync(path));
  if (!known) {
    console.error(`factory/run.sh follow: there is no ticket ${ticketId} and no factory/logs/${id}.log.`);
    process.exitCode = 1;
    return;
  }
  const out = process.stdout;
  const color = colorOn(out);
  const print = (item) => out.write(`${formatItem(item, { color, width: out.isTTY ? out.columns : 0 })}\n`);
  const reader = new LogReader(file, { home: ctx.paths.home, testCommand: ctx.testCommand });
  const first = reader.poll();
  const shown = fromStart ? first : first.slice(-TAIL_EVENTS);
  if (shown.length < first.length) print({ time: null, agent: 'monitor', kind: 'note', text: `${first.length - shown.length} earlier events. --from-start shows them.` });
  shown.forEach(print);
  if (!reader.exists) print({ time: null, agent: 'monitor', kind: 'note', text: `waiting for factory/logs/${id}.log` });

  const finished = () => reader.state.result !== null && !reader.state.open;
  // Without --follow, follow stops at the session's result line, or when the ticket no longer runs and its log is quiet.
  const ended = () => {
    if (keep) return false;
    if (finished()) return true;
    if (!liveId(ctx, id) && (!reader.exists || Date.now() - reader.mtime > LIVE_MS)) {
      print({ time: null, agent: 'monitor', kind: 'note', text: `${id} is not running and its log has no result line. --follow keeps watching.` });
      return true;
    }
    return false;
  };
  if (ended()) return;

  const keys = process.stdin.isTTY;
  let ticks = 0;
  let timer = null;
  const stop = () => {
    clearInterval(timer);
    if (keys) {
      try {
        process.stdin.setRawMode(false);
      } catch {}
      process.stdin.pause();
    }
  };
  if (keys) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', (data) => {
      const key = data.toString();
      if (key === 'q' || key === 'Q' || key === '\x03') stop();
    });
    process.on('exit', () => {
      try {
        process.stdin.setRawMode(false);
      } catch {}
    });
    print({ time: null, agent: 'monitor', kind: 'note', text: `following ${id}. q stops.` });
  }
  timer = setInterval(() => {
    for (const item of reader.poll()) print(item);
    ticks += 1;
    if ((finished() || ticks % 10 === 0) && ended()) stop();
  }, POLL_MS);
}

// ---------- monitor: tmux ----------

class UsageError extends Error {}

function which(name) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    try {
      const info = statSync(join(dir, name));
      if (info.isFile() && info.mode & 0o111) return join(dir, name);
    } catch {}
  }
  return null;
}

const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

export function installHint(platform = process.platform) {
  const install = platform === 'darwin' ? 'brew install tmux' : 'sudo apt install tmux (Debian, Ubuntu) or sudo dnf install tmux (Fedora)';
  return `tmux is not installed. ${install} enables the split view. Showing top.`;
}

export const sessionName = (home) => `factory-monitor-${basename(home).replace(/[^A-Za-z0-9_-]/g, '-')}`;

// Ticket ids that have a session now: running and qc-gate tickets, and a running retro as retro-<id>.
function liveIds(ctx) {
  const ids = listTickets(ctx.paths.tickets)
    .filter((t) => LIVE.has(t.status))
    .map((t) => t.id)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const retro = lockInfo(ctx.paths.retroLock);
  if (retro?.alive && /^T-\d+$/.test(retro.owner)) ids.push(`retro-${retro.owner}`);
  return ids;
}

// What the pane loop does next. memory holds the loop's panes (id -> pane) and the ids whose pane a person closed:
// such a pane stays closed until its ticket stops running. The loop ends when the top pane is gone.
export function planPanes(memory, live, existing, topPane) {
  if (!existing.has(topPane)) return { quit: true, open: [], close: [] };
  const close = [];
  for (const [id, pane] of memory.panes) {
    if (!existing.has(pane)) {
      memory.panes.delete(id);
      if (live.includes(id)) memory.dismissed.add(id);
    } else if (!live.includes(id)) close.push({ id, pane });
  }
  for (const id of memory.dismissed) if (!live.includes(id)) memory.dismissed.delete(id);
  const open = live.filter((id) => !memory.panes.has(id) && !memory.dismissed.has(id));
  return { quit: false, open, close };
}

function command(ctx, ...args) {
  return ['env', `FACTORY_HOME=${ctx.paths.home}`, process.execPath, SCRIPT, ...args].map(shellQuote).join(' ');
}

// A follow pane below top keeps at least this many lines.
const FOLLOW_ROWS = 8;

// The height of the top pane in a window of rows lines: half of it, short of what the follow panes below need. tmux's
// own default of 24 lines left a new follow pane one line high in a terminal of 25 lines.
export function mainPaneHeight(rows) {
  return Math.max(3, Math.min(Math.floor(rows / 2), rows - FOLLOW_ROWS - 1));
}

async function monitor(options) {
  const tmux = which('tmux');
  if (!tmux) {
    console.log(installHint());
    return top(options);
  }
  const ctx = context();
  const session = sessionName(ctx.paths.home);
  const run = (...args) => spawnSync(tmux, args, { encoding: 'utf8' });
  if (run('has-session', '-t', `=${session}`).status !== 0) {
    const size = process.stdout.isTTY && process.stdout.columns ? ['-x', String(process.stdout.columns), '-y', String(process.stdout.rows)] : [];
    const r = run('new-session', '-d', '-s', session, '-n', 'factory', ...size, '-P', '-F', '#{window_id} #{pane_id}', command(ctx, 'top'));
    const [win, pane] = (r.stdout ?? '').trim().split(/\s+/);
    if (r.status !== 0 || !win || !pane) {
      console.error(`tmux could not start the session ${session}: ${(r.stderr || r.error?.message || '').trim()}`);
      process.exitCode = 1;
      return;
    }
    // The pane loop runs in its own window of the same session, and ends with it.
    run('new-window', '-d', '-t', `=${session}:`, '-n', 'panes', command(ctx, 'panes', session, win, pane));
  }
  const attach = process.env.TMUX ? ['switch-client', '-t', `=${session}`] : ['attach-session', '-t', `=${session}`];
  const r = spawnSync(tmux, attach, { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
}

// The loop inside the tmux session: a follow pane for each ticket that starts, closed when the ticket stops running.
// The top pane gets mainPaneHeight of the window whenever the panes or the window height change.
async function panes(session, win, topPane) {
  const tmux = which('tmux');
  if (!tmux || !session || !win || !topPane) throw new UsageError('panes needs the tmux session, window and top pane');
  const ctx = context();
  const run = (...args) => spawnSync(tmux, args, { encoding: 'utf8' });
  const memory = { panes: new Map(), dismissed: new Set() };
  const say = (text) => console.log(`${clock(Date.now())}  ${text}`);
  say(`pane loop for ${session}: a follow pane per running ticket, every ${PANES_MS / 1000} s`);
  let laidOut = 0;
  const tick = () => {
    const listed = run('list-panes', '-t', win, '-F', '#{pane_id}');
    if (listed.status !== 0) process.exit(0);
    const plan = planPanes(memory, liveIds(ctx), new Set(listed.stdout.split('\n').filter(Boolean)), topPane);
    if (plan.quit) {
      run('kill-session', '-t', `=${session}`);
      process.exit(0);
    }
    for (const { id, pane } of plan.close) {
      run('kill-pane', '-t', pane);
      say(`${id} stopped running: closed its pane`);
    }
    for (const id of plan.open) {
      const r = run('split-window', '-d', '-t', topPane, '-P', '-F', '#{pane_id}', command(ctx, 'follow', id, '--follow'));
      const pane = r.stdout?.trim();
      if (r.status === 0 && pane) {
        memory.panes.set(id, pane);
        say(`${id} runs: opened pane ${pane}`);
      } else say(`${id}: tmux could not open a pane: ${(r.stderr ?? '').trim()}`);
    }
    const rows = Number(run('display-message', '-p', '-t', win, '#{window_height}').stdout?.trim()) || 0;
    if (!plan.close.length && !plan.open.length && rows === laidOut) return;
    laidOut = rows;
    if (rows > 0) run('set-window-option', '-t', win, 'main-pane-height', String(mainPaneHeight(rows)));
    run('select-layout', '-t', win, 'main-horizontal');
  };
  tick();
  setInterval(tick, PANES_MS);
}

// ---------- command line ----------

function parse(args, flags, valued = []) {
  const options = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const [name, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null];
    if (valued.includes(name)) options[name] = inline ?? args[++i];
    else if (flags.includes(arg)) options[arg] = true;
    else if (arg.startsWith('--')) throw new UsageError(`unknown option ${arg}`);
    else options._.push(arg);
  }
  return options;
}

const USAGE = 'usage: factory/run.sh top [--once] [--width <columns>] | follow <id> [--from-start] [--follow] | monitor [--once] [--width <columns>]';

async function main(argv) {
  const [verb, ...args] = argv;
  if (process.env.FACTORY_TICKET) {
    console.error(`factory/run.sh ${verb ?? 'top'} is for a person. It does not run inside a factory session.`);
    process.exitCode = 2;
    return;
  }
  process.stdout.on('error', (error) => {
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });
  try {
    if (verb === 'top' || verb === 'monitor') {
      const o = parse(args, ['--once'], ['--width']);
      if (o._.length) throw new UsageError(`unexpected argument ${o._[0]}`);
      const options = { once: Boolean(o['--once']), width: o['--width'] === undefined ? null : widthOption(o['--width']) };
      await (verb === 'top' ? top(options) : monitor(options));
    } else if (verb === 'follow') {
      const o = parse(args, ['--from-start', '--follow']);
      if (o._.length !== 1) throw new UsageError('follow takes one ticket id');
      await follow(o._[0], { fromStart: Boolean(o['--from-start']), keep: Boolean(o['--follow']) });
    } else if (verb === 'panes') {
      await panes(...args);
    } else {
      throw new UsageError(verb ? `unknown command ${verb}` : 'no command');
    }
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`factory/run.sh: ${error.message}\n${USAGE}`);
    process.exitCode = 2;
  }
}

const invoked = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(SCRIPT);
  } catch {
    return false;
  }
})();
if (invoked) await main(process.argv.slice(2));
