// Factory usage tracking, FACTORY_BUILD.md B4. Runs on SubagentStop ("subagent") and on Stop and SessionEnd ("main").
// Reads only the usage numbers from the finished agent's transcript. Stores counts, never prompt or code content.
// Never blocks the session on its own errors. On budget overrun it sets needs-human and asks Claude Code to stop.
// When a gate agent stops it also records the agent's verdict and the worktree's head in factory/.sessions/gate-<id>.jsonl,
// the gate evidence the merge policy trusts: a session cannot write that folder, and hooks run outside its sandbox.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const FACTORY_AGENTS = new Set(['architect', 'planner', 'coder', 'reviewer', 'security', 'qa', 'po']);
const GATE_VERDICTS = { reviewer: ['PASS', 'FAIL'], security: ['PASS', 'FAIL'], qa: ['PASS', 'FAIL'], po: ['ACCEPT', 'REJECT'] };
const HEADER = ['ticket_id', 'session_id', 'agent', 'model', 'input', 'output', 'cache_read', 'cache_create', 'started', 'finished', 'agent_id', 'cache_create_1h', 'cost_usd'];
const OPEN_STATUSES = new Set(['ready', 'running', 'qc-gate', 'stale']);

const mode = process.argv[2];
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const ticket = process.env.FACTORY_TICKET;
const home = process.env.FACTORY_HOME;

function quit(message) {
  if (message) process.stderr.write(`factory usage (${ticket}): ${message}\n`);
  process.exit(0);
}

if (!home) quit('FACTORY_HOME is not set, so usage was not saved.');

const agentType = String(input.agent_type ?? '').split(':').pop();
const forSubagent = mode === 'subagent' || mode === 'subagent-start';
if (forSubagent && !FACTORY_AGENTS.has(agentType)) quit();
const agent = forSubagent ? agentType : 'main';
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

// SubagentStart: open the agent's Timestamps row. SubagentStop closes it in updateTicket.
if (mode === 'subagent-start') {
  const file = `${home}/factory/tickets/${ticket}.md`;
  if (existsSync(file)) withLock(() => writeAtomic(file, addTimestamp(readFileSync(file, 'utf8'), agent, now())));
  process.exit(0);
}
const agentId = mode === 'subagent' ? String(input.agent_id ?? 'unknown') : 'main';
const sessionId = String(input.session_id ?? process.env.FACTORY_SESSION_ID ?? 'unknown');
const transcript = mode === 'subagent' ? input.agent_transcript_path : input.transcript_path;

// The text of the agent's last assistant message. One message spans several transcript lines with the same id.
function finalText(file) {
  let id;
  let text = '';
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    let line;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    if (line?.type !== 'assistant') continue;
    const message = line.message ?? {};
    if (message.id !== id) {
      id = message.id;
      text = '';
    }
    const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : Array.isArray(message.content) ? message.content : [];
    for (const block of blocks) if (block?.type === 'text') text += `${block.text}\n`;
  }
  return text;
}

// One line per gate agent stop: its own verdict line, or NONE, and the commit it judged. A tree with uncommitted
// changes to tracked files is marked dirty: what the agent saw is not what would merge.
function recordVerdict() {
  const text = (transcript && existsSync(transcript) ? finalText(transcript) : '') || String(input.last_assistant_message ?? '');
  const line = new RegExp(`^\\s*(?:-\\s*)?${agent}\\s*:\\s*(${GATE_VERDICTS[agent].join('|')})\\b(?!\\s*\\|)`, 'im').exec(text);
  const worktree = process.env.FACTORY_WORKTREE || input.cwd || process.cwd();
  const git = (...args) => spawnSync('git', ['-C', worktree, ...args], { encoding: 'utf8' });
  const head = git('rev-parse', 'HEAD');
  const status = git('status', '--porcelain', '--untracked-files=no');
  const record = {
    time: now(),
    kind: 'verdict',
    agent,
    verdict: line ? line[1].toUpperCase() : 'NONE',
    head: head.status === 0 ? head.stdout.trim() : '',
    dirty: status.status !== 0 || status.stdout.trim() !== '',
    agent_id: agentId,
    session_id: sessionId,
  };
  mkdirSync(`${home}/factory/.sessions`, { recursive: true });
  appendFileSync(`${home}/factory/.sessions/gate-${ticket}.jsonl`, `${JSON.stringify(record)}\n`);
}

if (mode === 'subagent' && GATE_VERDICTS[agent]) {
  try {
    recordVerdict();
  } catch (error) {
    process.stderr.write(`factory usage (${ticket}): the ${agent} verdict was not recorded: ${error.message}\n`);
  }
}
if (!transcript || !existsSync(transcript)) quit(`transcript not found: ${transcript}`);

// One API response is written as several transcript lines that repeat the same message id and usage.
function sumTranscript(file, mainOnly) {
  const perModel = new Map();
  const seen = new Set();
  let started = null;
  let finished = null;
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    if (!raw.trim()) continue;
    let line;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    if (mainOnly && line.isSidechain) continue;
    if (line.timestamp) {
      if (!started || line.timestamp < started) started = line.timestamp;
      if (!finished || line.timestamp > finished) finished = line.timestamp;
    }
    const message = line.type === 'assistant' ? line.message : null;
    const usage = message?.usage;
    if (!usage || !message.id || seen.has(message.id) || message.model === '<synthetic>') continue;
    seen.add(message.id);
    const counts = perModel.get(message.model) ?? { input: 0, output: 0, cache_read: 0, cache_5m: 0, cache_1h: 0 };
    counts.input += usage.input_tokens ?? 0;
    counts.output += usage.output_tokens ?? 0;
    counts.cache_read += usage.cache_read_input_tokens ?? 0;
    if (usage.cache_creation) {
      counts.cache_5m += usage.cache_creation.ephemeral_5m_input_tokens ?? 0;
      counts.cache_1h += usage.cache_creation.ephemeral_1h_input_tokens ?? 0;
    } else {
      counts.cache_5m += usage.cache_creation_input_tokens ?? 0;
    }
    perModel.set(message.model, counts);
  }
  return { perModel, started, finished };
}

function loadPrices() {
  const file = `${home}/factory/prices.json`;
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).models ?? {} : {};
}

function cost(prices, model, c) {
  const p = prices[model] ?? prices[model.replace(/-\d{8}$/, '')];
  if (!p) return null;
  const micro = c.input * p.input + c.output * p.output + c.cache_read * p.cache_read + c.cache_5m * p.cache_create_5m + c.cache_1h * p.cache_create_1h;
  return micro / 1e6;
}

function withLock(work) {
  const lock = `${home}/factory/.usage.lock`;
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60000) rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (Date.now() > deadline) quit('usage.csv stayed locked for 15 seconds, so usage was not saved.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

function readRows(file) {
  if (!existsSync(file)) return [];
  const [header, ...lines] = readFileSync(file, 'utf8').trim().split('\n');
  const keys = header.split(',');
  return lines.filter(Boolean).map((line) => Object.fromEntries(line.split(',').map((v, i) => [keys[i], v])));
}

function frontmatter(text) {
  const end = text.indexOf('\n---', 4);
  return text.startsWith('---\n') && end > 0 ? [text.slice(0, end), text.slice(end)] : [null, text];
}

function getField(text, key) {
  const [head] = frontmatter(text);
  return head?.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1].trim() ?? '';
}

function setField(text, key, value) {
  const [head, body] = frontmatter(text);
  if (head === null) return text;
  const pattern = new RegExp(`^${key}:.*$`, 'm');
  const next = pattern.test(head) ? head.replace(pattern, `${key}: ${value}`) : `${head}\n${key}: ${value}`;
  return next + body;
}

function setSection(text, name, body) {
  const heading = `\n## ${name}\n`;
  const start = text.indexOf(heading);
  if (start < 0) return `${text.trimEnd()}\n${heading}${body}\n`;
  const after = start + heading.length;
  const next = text.indexOf('\n## ', after);
  return text.slice(0, after) + body + '\n' + (next < 0 ? '' : text.slice(next));
}

function addTimestamp(text, step, start) {
  const heading = '\n## Timestamps\n';
  const at = text.indexOf(heading);
  if (at < 0) return `${text.trimEnd()}\n${heading}| step | start | end |\n|---|---|---|\n| ${step} | ${start} | |\n`;
  const after = at + heading.length;
  const next = text.indexOf('\n## ', after);
  const end = next < 0 ? text.length : next;
  const body = text.slice(after, end).replace(/\s+$/, '');
  return `${text.slice(0, after)}${body}\n| ${step} | ${start} | |\n${text.slice(end)}`;
}

function closeTimestamp(text, step, finish) {
  const lines = text.split('\n');
  const start = lines.indexOf('## Timestamps');
  if (start < 0) return text;
  let stop = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  if (stop < 0) stop = lines.length;
  for (let i = stop - 1; i > start; i--) {
    const open = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*\|\s*$/.exec(lines[i]);
    if (open && open[1] === step) {
      lines[i] = `| ${step} | ${open[2]} | ${finish} |`;
      return lines.join('\n');
    }
  }
  return text;
}

function updateTicket(rows) {
  const file = `${home}/factory/tickets/${ticket}.md`;
  if (!existsSync(file)) return false;
  const mine = rows.filter((r) => r.ticket_id === ticket);
  const byAgent = new Map();
  let tokens = 0;
  let total = 0;
  for (const r of mine) {
    const key = `${r.agent}\t${r.model}`;
    const sum = byAgent.get(key) ?? { agent: r.agent, model: r.model, input: 0, output: 0, cache_read: 0, cache_create: 0, cost: 0 };
    for (const k of ['input', 'output', 'cache_read', 'cache_create']) sum[k] += Number(r[k]) || 0;
    sum.cost += Number(r.cost_usd) || 0;
    byAgent.set(key, sum);
    tokens += (Number(r.input) || 0) + (Number(r.output) || 0) + (Number(r.cache_read) || 0) + (Number(r.cache_create) || 0);
    total += Number(r.cost_usd) || 0;
  }
  const table = [
    '| agent | model | input | output | cache read | cache create | cost USD |',
    '|---|---|---|---|---|---|---|',
    ...[...byAgent.values()].map((s) => `| ${s.agent} | ${s.model} | ${s.input} | ${s.output} | ${s.cache_read} | ${s.cache_create} | ${s.cost.toFixed(4)} |`),
  ].join('\n');

  let text = readFileSync(file, 'utf8');
  if (mode === 'subagent') text = closeTimestamp(text, agent, now());
  text = setField(text, 'tokens_total', tokens);
  text = setField(text, 'cost_usd', total.toFixed(4));
  text = setSection(text, 'Usage', table);

  const budget = Number(getField(text, 'budget_usd'));
  const overBudget = budget > 0 && total > budget && OPEN_STATUSES.has(getField(text, 'status'));
  if (overBudget) {
    text = setField(text, 'status', 'needs-human');
    // The attention form every needs-human reason has: Question, Recommended, Other options, on one line. The person
    // answers with run.sh resume or run.sh split, never by editing the ticket. The suggested budget is what the
    // ticket has plus the default of its line, as run.sh suggests it.
    let lineBudget = 2;
    try {
      lineBudget = Number(JSON.parse(readFileSync(`${home}/factory/config.json`, 'utf8')).budgets_usd?.[getField(text, 'line')]) || 2;
    } catch {}
    const suggested = Math.ceil(Math.max(total, budget) + lineBudget);
    text = setSection(
      text,
      'Needs human',
      `Question: budget reached: cost_usd ${total.toFixed(4)} passed budget_usd ${budget} at ${new Date().toISOString()}. Should the ticket get more budget? ` +
        `Recommended: Raise the budget: \`factory/run.sh resume ${ticket} --budget ${suggested}\`. The next session resumes from the first unfinished step. ` +
        `Other options: Move the remaining criteria to a new ticket with \`factory/run.sh split ${ticket} --criteria <AC ids>\`, or close the PR.`,
    );
  }
  writeAtomic(file, text);
  return overBudget;
}

const prices = loadPrices();

function rowsFor(file, rowAgent, rowAgentId, mainOnly) {
  const { perModel, started, finished } = sumTranscript(file, mainOnly);
  return [...perModel].map(([model, c]) => {
    const usd = cost(prices, model, c);
    if (usd === null) process.stderr.write(`factory usage (${ticket}): no price for ${model} in factory/prices.json.\n`);
    return {
      ticket_id: ticket,
      session_id: sessionId,
      agent: rowAgent,
      model,
      input: c.input,
      output: c.output,
      cache_read: c.cache_read,
      cache_create: c.cache_5m + c.cache_1h,
      started: started ?? '',
      finished: finished ?? '',
      agent_id: rowAgentId,
      cache_create_1h: c.cache_1h,
      cost_usd: usd === null ? '' : usd.toFixed(6),
    };
  });
}

// A subagent killed by a budget stop or an interrupt never fires SubagentStop. When the main session ends,
// count every factory subagent transcript of this session that has no row yet.
function missedSubagents(recorded) {
  const dir = join(dirname(transcript), basename(transcript, '.jsonl'), 'subagents');
  if (!existsSync(dir)) return [];
  const rows = [];
  for (const name of readdirSync(dir)) {
    const match = /^agent-(.+)\.jsonl$/.exec(name);
    if (!match || recorded.has(match[1])) continue;
    let type = '';
    try {
      type = String(JSON.parse(readFileSync(join(dir, `agent-${match[1]}.meta.json`), 'utf8')).agentType ?? '').split(':').pop();
    } catch {}
    if (FACTORY_AGENTS.has(type)) rows.push(...rowsFor(join(dir, name), type, match[1], false));
  }
  return rows;
}

const newRows = rowsFor(transcript, agent, agentId, mode === 'main');

const stop = withLock(() => {
  const csv = `${home}/factory/usage.csv`;
  const sameRun = (r) => r.ticket_id === ticket && r.session_id === sessionId && r.agent_id === agentId;
  const kept = readRows(csv).filter((r) => !sameRun(r));
  if (mode === 'main') {
    const recorded = new Set(kept.filter((r) => r.session_id === sessionId).map((r) => r.agent_id));
    newRows.push(...missedSubagents(recorded));
  }
  const rows = [...kept, ...newRows];
  writeAtomic(csv, [HEADER.join(','), ...rows.map((r) => HEADER.map((k) => r[k] ?? '').join(','))].join('\n') + '\n');
  return updateTicket(rows);
});

if (stop) {
  process.stdout.write(JSON.stringify({ continue: false, stopReason: `factory ticket ${ticket} reached its budget` }));
}
process.exit(0);
