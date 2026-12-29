#!/usr/bin/env node
// Sequence script for an orca-sdlc story. It reads one story file plus the facts passed in flags and
// prints the steps of the coordinator's procedure that may run now, as a dependency graph.
// It decides only: it calls no network and no Orca command, and it writes no file.
// --stalls is the watchdog view: every story of a folder whose step stalled, with the message for its coordinator.
// The rules of the story file stay in story-check.mjs, which this script runs as a child process.
//
// Exit 0: the view was printed. Exit 1: the story file breaks a story-check rule. Exit 2: usage or parse error.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHECK = join(dirname(fileURLToPath(import.meta.url)), 'story-check.mjs');

const USAGE = `usage: node story-next.mjs <story.md> [--json] [--pr-state open|merged|closed] [--pr-head <sha>] [--base-moved true|false] [--alive <name,name> | --workers <file|->]
       node story-next.mjs --batch <stories-dir> [--among <KEY,KEY>] [--limit <N>] [--alive <name,name>] [--json]
       node story-next.mjs --stalls <stories-dir> --workers <file|-> [--among <KEY,KEY>] [--idle-minutes <N>] [--now <UTC time>] [--precheck] [--json]
       --workers takes the output of \`orca orchestration worker-list --json\`, as a file or on stdin (-).`;

const VALUE_FLAGS = ['--pr-state', '--pr-head', '--base-moved', '--alive', '--batch', '--among', '--limit', '--stalls', '--workers', '--idle-minutes', '--now'];
const GONE = ['exited', 'lost'];
const SETTLED = ['succeeded', 'failed'];
const PR_STATES = ['open', 'merged', 'closed'];
const RUNNING = ['running', 'qc-gate'];
const MAX_ROUNDS = 3;
const WANTED = { reviewer: ['PASS'], security: ['PASS'], qa: ['PASS'], po: ['ACCEPT'], ci: ['PASS', 'NONE'] };
const REPORT = (key, worker) => `Write your full report to \`<worktree>/.agent-out/${key}/${worker}.md\` and return at most 300 words plus that path in worker_done.`;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { limit: 3, idleMinutes: 15 };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--precheck') opts.precheck = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (VALUE_FLAGS.includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    } else if (a.startsWith('--')) throw new UsageError(`unknown flag ${a}`);
    else positional.push(a);
  }
  if (opts.help) return opts;
  if (opts.prState && !PR_STATES.includes(opts.prState)) throw new UsageError(`--pr-state ${opts.prState}: allowed are ${PR_STATES.join(', ')}`);
  if (opts.baseMoved !== undefined && !['true', 'false'].includes(opts.baseMoved)) throw new UsageError(`--base-moved ${opts.baseMoved}: allowed are true, false`);
  if (opts.baseMoved !== undefined) opts.baseMoved = opts.baseMoved === 'true';
  if (!/^[1-9]\d*$/.test(String(opts.limit))) throw new UsageError(`--limit ${opts.limit}: a whole number from 1`);
  opts.limit = Number(opts.limit);
  for (const k of ['alive', 'among']) if (typeof opts[k] === 'string') opts[k] = opts[k].split(',').map((s) => s.trim()).filter(Boolean);
  if (!/^[1-9]\d*$/.test(String(opts.idleMinutes))) throw new UsageError(`--idle-minutes ${opts.idleMinutes}: a whole number from 1`);
  opts.idleMinutes = Number(opts.idleMinutes);
  if (opts.now !== undefined && Number.isNaN(Date.parse(opts.now))) throw new UsageError(`--now ${opts.now}: a UTC time such as 2026-12-10T08:00:00Z`);
  if (opts.batch && opts.stalls) throw new UsageError('give --batch or --stalls');
  if (opts.stalls && !opts.workers) throw new UsageError('--stalls needs --workers');
  if (opts.alive && opts.workers) throw new UsageError('give --alive or --workers');
  const folder = opts.batch || opts.stalls;
  if (folder ? positional.length !== 0 : positional.length !== 1) throw new UsageError(folder ? `${opts.batch ? '--batch' : '--stalls'} takes no story file` : 'give one story file');
  opts.story = positional[0];
  return opts;
}

// Parsing helpers, copied from story-check.mjs: that file runs its main on import.

function unquote(s) {
  return s.replace(/^(["'])(.*)\1$/, '$2');
}

function parseValue(raw) {
  const v = raw.trim();
  if (v.startsWith('[') && v.endsWith(']')) return v.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
  return unquote(v);
}

function readStory(path) {
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (kv) fields[kv[1]] = parseValue(kv[2]);
  }
  const sections = {};
  let name = null;
  for (const line of text.slice(m[0].length).split('\n')) {
    const h = line.match(/^## (.+?)\s*$/);
    if (h) { name = h[1]; sections[name] = []; } else if (name) sections[name].push(line);
  }
  for (const k of Object.keys(sections)) sections[k] = sections[k].join('\n').trim();
  return { path, fields, sections };
}

function list(v) {
  return Array.isArray(v) ? v : v ? [v] : [];
}

function sameCommit(a, b) {
  const [x, y] = [String(a).toLowerCase(), String(b).toLowerCase()];
  if (!/^[0-9a-f]{7,40}$/.test(x) || !/^[0-9a-f]{7,40}$/.test(y)) return false;
  return x.startsWith(y) || y.startsWith(x);
}

function unwritten(section) {
  return !section || /^<[^>]*>$/.test(section);
}

function parseRounds(text) {
  const rounds = [];
  for (const line of (text ?? '').split('\n')) {
    const h = line.match(/^### Round (\d+)\s*$/);
    if (h) rounds.push({ n: Number(h[1]), lines: [] });
    else if (rounds.length) rounds.at(-1).lines.push(line);
  }
  for (const r of rounds) {
    const verdicts = {};
    for (const line of r.lines) {
      const v = line.match(/^- (reviewer|security|qa|po|ci):\s*(.*?)\s*$/);
      if (v) verdicts[v[1]] = v[2];
    }
    r.head = r.lines.map((l) => l.match(/^Head:\s*(\S+)\s*$/)).find(Boolean)?.[1] ?? '';
    r.passed = Object.entries(WANTED).every(([agent, wanted]) => wanted.includes(verdicts[agent])) && !r.lines.some((l) => /^\s*- \[[^\]]+\]\s+(blocker|major)\b/i.test(l));
  }
  return rounds;
}

// One event per line of "## Steps": - <step id> started|completed <UTC time> [rest]
function parseSteps(text) {
  const events = [];
  for (const line of (text ?? '').split('\n')) {
    const m = line.match(/^- (\S+) (started|completed) (\S+)(?:\s+(.*?))?\s*$/);
    if (m) events.push({ id: m[1], kind: m[2], time: m[3], rest: m[4] ?? '', idx: events.length });
  }
  return events;
}

function parseDispatches(raw) {
  const map = {};
  for (const m of String(raw ?? '').matchAll(/([A-Za-z0-9_.-]+)\s*:\s*([A-Za-z0-9_.-]+)/g)) map[m[1]] = m[2];
  return map;
}

// Reads the output of \`orca orchestration worker-list --json\`: one row per Dispatch, newest first.
// A row names its worktree in "workspace" (<repo id>::<path>); the last path segment is the worker name.
function readWorkers(source) {
  let j;
  try {
    j = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8'));
  } catch (e) {
    throw new UsageError(`--workers ${source}: ${e.message}`);
  }
  const rows = j?.result?.workers ?? j?.workers ?? (Array.isArray(j) ? j : null);
  if (!Array.isArray(rows)) throw new UsageError(`--workers ${source}: no workers list, expected the output of \`orca orchestration worker-list --json\``);
  return rows.map((r) => ({ dispatch: r.dispatchId ?? '', name: String(r.workspace ?? '').split('::').pop().split('/').filter(Boolean).pop() ?? '', state: r.state ?? '', liveness: r.liveness ?? '' }));
}

// What the worker list proves about one worker: its newest row, or null when the list has none.
// Orca's rule holds: only \`exited\` and \`lost\` prove a worker gone. \`unverifiable\` and a missing row prove nothing.
function probe(rows, match) {
  const row = rows.find(match);
  if (!row) return null;
  return { ...row, gone: GONE.includes(row.liveness), settled: SETTLED.includes(row.state) };
}

// Runs story-check.mjs, the judge of the story file's rules.
function check(path, args) {
  const r = spawnSync(process.execPath, [CHECK, path, ...args, '--json'], { encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 1) throw new UsageError((r.stderr || 'story-check failed').trim().replace(/^story-check: /, '').split('\nusage:')[0]);
  return JSON.parse(r.stdout);
}

// The step table: worker, action text, Steps line and the text for its report, per step kind.
// "Reference" names the row of the reference table in the sdlc-coordinator skill that holds the full spec text.
function describe(kind, n, c) {
  const { key, dir, branch, base, pr } = c;
  const start = (spec, name, flags) => `orca orchestration worker-start --spec-file ${dir}/${spec} --worktree new-child --name ${name} ${flags}`;
  const started = (id, dispatch = true) => `- ${id} started <UTC time>${dispatch ? ' dispatch <id>' : ''}`;
  const completed = (id, result) => `- ${id} completed <UTC time>${result ? ` ${result}` : ''}`;
  const coder = c.dispatches[`agent-${key}`] ?? '<implDispatch>';
  const again = 'Run story-next again in the same turn and do what it prints.';
  switch (kind) {
    case 'run':
      return {
        id: 'run', workers: [],
        action: `Run \`orca orchestration run-create --objective "${key}: ${c.title}" --json\`. Record the run id in \`run\`. Then \`story-check --to running\` and set status \`running\`. ${again}`,
        log: completed('run'),
      };
    case 'design': {
      const cmd = start('design.md', `design-${key}`, '--agent claude --setup skip');
      return {
        id: 'design', workers: [`design-${key}`],
        action: `Write the spec ${dir}/design.md (reference: design) and start worker design-${key}: \`${cmd}\`. ${c.ui ? 'The story has `ui: true`: add the [UI] lines of the reference, so the worker writes the UI note with `orca-sdlc:ui-ux-pro-max` before any agent runs. ' : ''}The worker launches ${c.architecture ? 'the `orca-sdlc:architect` agent, then ' : ''}the \`orca-sdlc:planner\` agent${c.architecture || c.ui ? ` with the ${[c.ui && 'UI note', c.architecture && 'note'].filter(Boolean).join(' and the ')}` : ''}. When qa-write is listed too, start both from one shell command. Record the dispatch id in \`dispatches\`.`,
        log: started('design'),
        onReport: `Copy ${c.ui ? 'the UI note under "UI note", ' : ''}${c.architecture ? 'the Architecture note and ' : ''}the Plan from the report file into the story. Append \`${completed('design', '<report path>')}\`. ${again}`,
        recovery: `Restart the worker for design with the same spec: \`${cmd}\`. Record the new dispatch id and append \`${started('design')}\`.`,
      };
    }
    case 'qa-write': {
      const cmd = start('qa-write.md', `qa-${key}-write`, '--agent claude --setup run');
      return {
        id: 'qa-write', workers: [`qa-${key}-write`],
        action: `Write the spec ${dir}/qa-write.md (reference: qa-write) with the Request and the Acceptance criteria only, and start worker qa-${key}-write: \`${cmd}\`. The worker follows \`orca-sdlc:criteria-testing\`, write phase. Record the dispatch id in \`dispatches\`.`,
        log: started('qa-write'),
        onReport: `Copy the test file to ${dir}/acceptance.test.<ext> and write its path and its result on the base commit under "Acceptance tests". Append \`${completed('qa-write', '<report path>')}\`. ${again}`,
        recovery: `Restart the worker for qa-write with the same spec: \`${cmd}\`. Record the new dispatch id and append \`${started('qa-write')}\`.`,
      };
    }
    case 'plan-gate':
      if (c.auto) return {
        id: 'plan-gate', workers: [],
        action: `Autonomous (${c.auto}): answer the plan gate yourself by the rule of the reference (plan-gate, autonomous). Per open decision take the option the story's words describe${c.auto === 'on' ? '; else the recommended option, unless it edits or deletes an existing test the story does not allow, adds a dependency, an outside service, a secret or a cost, deletes data, or goes against the story\'s words. When every option of a decision does one of these, park the story: \`story-check --to needs-human\`, set status \`needs-human\` and write the decision under "Needs human"' : '; else the recommended option'}. Write one line per decision under "Assumptions" in the story-format form, tagged: \`- A<n> <UTC time>: [auto] plan decision <n>: <question> Assumed: <option>. Why: <rule>. If wrong: <what changes>. State: open\`. ${again}`,
        log: completed('plan-gate', 'approve (autonomous: <n> = <option>, ...)'),
      };
      return {
        id: 'plan-gate', workers: [],
        action: `Run \`orca orchestration gate-create --question "Approve the plan for ${key}?" --options '["approve","revise"]'\` and show the user the Plan (reference: plan-gate). End the turn.`,
        log: started('plan-gate', false),
        user: `Answer the plan gate for ${key}: approve or revise.`,
        onReport: `On the user's answer, resolve the gate and append \`${completed('plan-gate', 'approve|revise')}\`. For revise, write the user's notes to ${dir}/plan-notes.md first. ${again}`,
      };
    case 'code': {
      const cmd = start('impl.md', `agent-${key}`, '--agent claude --setup run');
      return {
        id: 'code', workers: [`agent-${key}`],
        action: `Write the spec ${dir}/impl.md (reference: code) with the story path, the base ref ${base} and the branch ${branch}, and start worker agent-${key}: \`${cmd}\`. The worker is the coder and follows \`orca-sdlc:test-first-coding\`, \`orca-sdlc:ponytail\`, \`orca-sdlc:code-standard\`, \`orca-sdlc:systematic-debugging\`, \`orca-sdlc:verification-before-completion\`, \`orca-sdlc:receiving-code-review\`, \`orca-sdlc:pr-writing\` and \`orca-sdlc:story-format\`.${c.ui ? ' Add the [UI] lines of the reference: `orca-sdlc:ui-ux-pro-max`, screenshots on desktop and mobile before and after, one shared report linked in the PR body.' : ''} Record the dispatch id in \`dispatches\`. Keep this worker until the merge.`,
        log: started('code'),
        onReport: `When the coder reports that its last verification runs, write the gate spec ${dir}/gate-${c.next}.md now (reference: gate-round). When it reports its PR, record \`pr\` and \`head\` and append \`${completed('code', '<report path>')}\`. ${again} A question from the coder goes to the user.`,
        recovery: `Restart the worker for code with the same spec${c.pushed ? ` on the pushed branch (add \`--base-branch origin/${branch}\`)` : ''}: \`${cmd}\`. Record the new dispatch id and append \`${started('code')}\`.`,
      };
    }
    case 'rebase': {
      const id = `rebase-${n}`;
      const send = `orca orchestration send --to dispatch:${coder} --subject "Rebase ${key}" --body-file ${dir}/${id}.md`;
      return {
        id, workers: [`agent-${key}`],
        action: `\`story-check --to running\` and set status \`running\`. Write the request to ${dir}/${id}.md (fetch, rebase on ${base}, push, report the new head) and send it to the coder: \`${send}\` (reference: rebase).`,
        log: started(id, false),
        onReport: `Record the new \`head\`. Append \`${completed(id)}\`. ${again}`,
        recovery: `Restart the coder for ${id}: \`${start('impl.md', `agent-${key}`, `--base-branch origin/${branch} --agent claude --setup run`)}\`, record the new dispatch id, then send ${dir}/${id}.md to it and append \`${started(id, false)}\`.`,
      };
    }
    case 'gate-round': {
      const id = `gate-round-${n}`;
      const cmd = start(`gate-${n}.md`, `gate-${key}-${n}`, `--base-branch origin/${branch} --agent claude --setup run`);
      const head = c.head || '<head>';
      return {
        id, workers: [`gate-${key}-${n}`],
        action: `\`git fetch origin\`. Record \`pr\` ${pr || '<number>'} and \`head\` ${head} in the story. \`story-check --to qc-gate --action gate-round\` and set status \`qc-gate\`. Write ${dir}/round${n}.diff with \`git diff ${base}...origin/${branch}\`. When \`.orca-sdlc/standard.json\` exists, write ${dir}/round${n}-standard.md with standard-check.mjs. Write the spec ${dir}/gate-${n}.md (reference: gate-round) and start worker gate-${key}-${n} in this turn: \`${cmd}\`. Its first act is the fail-fast check of the head, the mergeable state and CI. Then it launches the \`orca-sdlc:reviewer\`, \`orca-sdlc:security\` and \`orca-sdlc:qa\` agents in parallel, then \`orca-sdlc:po\`. Record the dispatch id in \`dispatches\`.`,
        log: started(id),
        onReport: `Copy the round block unchanged under "Gate results". On any FAIL, REJECT or SKIPPED raise \`loop_count\` by 1 in the same edit. Append \`${completed(id, '<report path>')}\`. ${again}`,
        recovery: `Restart the worker for ${id} with the same spec: \`${cmd}\`. Record the new dispatch id and append \`${started(id)}\`.`,
      };
    }
    case 'fix': {
      const id = `fix-${n}`;
      const send = `orca orchestration send --to dispatch:${coder} --subject "Fix ${key} #${n}" --body-file ${dir}/${id}.md`;
      const fresh = start(`${id}.md`, `agent-${key}-fix-${n}`, `--base-branch origin/${branch} --agent claude --setup run`);
      return {
        id, workers: [`agent-${key}`],
        action: `\`story-check --to running\` and set status \`running\`. Write the findings of round ${n}${c.revise ? ' and the user\'s notes from the merge gate, and raise `loop_count` by 1' : ''} to ${dir}/${id}.md and send them to the coder: \`${send}\` (reference: fix). When agent-${key} is gone, put the code spec above the findings and start a new coder: \`${fresh}\`.`,
        log: started(id, false),
        onReport: `When the coder reports that its last verification runs, write the gate spec ${dir}/gate-${n + 1}.md now. When it reports, record the new \`head\` and append \`${completed(id, '<report path>')}\`. ${again}`,
        recovery: `Restart the coder for ${id}: put the code spec above the findings in ${dir}/${id}.md and run \`${fresh}\`. Record the new dispatch id and append \`${started(id, false)}\`.`,
      };
    }
    case 'needs-human':
      return {
        id: 'needs-human', workers: [],
        action: `\`story-check --to needs-human\` and set status \`needs-human\`. Write the "Needs human" line (Question, Recommended, Other options). Run \`orca orchestration task-update --status blocked\` and ask the user (reference: needs-human).${c.auto ? ' Autonomous run: the story is parked; report it to the batch in worker_done and stop working on it. Stories that do not depend on it go on.' : ''} End the turn.`,
        log: started('needs-human', false),
      };
    case 'merge-gate':
      if (c.auto) return {
        id: 'merge-gate', workers: [],
        action: `Autonomous (${c.auto}): \`story-check --to pr-open --action merge-gate --head ${c.head}\` and set status \`pr-open\`. Then \`story-check --action auto-merge --default-branch <branch> --head ${c.head}\` with the branch from \`gh repo view --json defaultBranchRef -q .defaultBranchRef.name\`. On exit 0: \`gh pr merge ${pr} --squash --match-head-commit ${c.head}\`, append \`${completed('merge-gate', 'merge (autonomous)')}\`, and run story-next with \`--pr-state merged\` in the same turn. On exit 1: merge nothing, \`story-check --to needs-human\`, set status \`needs-human\` and write the refusal under "Needs human" (reference: merge-gate, autonomous).`,
        log: completed('merge-gate', 'merge (autonomous)'),
      };
      return {
        id: 'merge-gate', workers: [],
        action: `\`story-check --to pr-open --action merge-gate --head ${c.head}\` and set status \`pr-open\`. Run \`orca orchestration task-create "Merge ${key}"\`, then \`orca orchestration gate-create --task <mergeTask> --question "Is PR ${key} ready to merge?" --options '["merge","revise"]'\`. Summarise for the user: the PR link, the last round block, \`loop_count\` and each open assumption (reference: merge-gate).${c.ui ? ' Add the [UI] lines of the reference: the running app, the screenshot report and the browser tab.' : ''} End the turn. Never merge.`,
        log: started('merge-gate', false),
        user: `Answer the merge gate for PR ${pr} of ${key}: merge or revise.`,
        onReport: `On the user's answer, append \`${completed('merge-gate', 'merge|revise')}\`. ${again}`,
      };
    case 'wait-merge':
      if (c.auto) return {
        id: 'wait-merge', workers: [],
        action: `Autonomous (${c.auto}): read \`gh pr view ${pr} --json state,mergedAt\`. MERGED: run story-next with \`--pr-state merged\` in the same turn. OPEN: do the autonomous merge of the merge-gate step again.`,
        log: started('wait-merge', false),
        onReport: `Pass the state as --pr-state.`,
      };
      return {
        id: 'wait-merge', workers: [],
        action: `Say in one line: "Merge PR ${pr} on the host; I continue when it is merged". End the turn. Never merge, and never ask a worker to merge.`,
        log: started('wait-merge', false),
        user: `Merge PR ${pr} of ${key} on the host.`,
        onReport: `On each wake, read \`gh pr view ${pr} --json state,mergedAt,headRefOid\` and pass the state as --pr-state. The user's message that the PR is merged counts as merged.`,
      };
    case 'retro': {
      const cmd = start('retro.md', `retro-${key}`, '--agent claude --setup run');
      return {
        id: 'retro', workers: [`retro-${key}`],
        action: `\`story-check --to merged\` and set status \`merged\`. Mark every other \`pr-open\` story of this repository \`stale\` (\`story-check --to stale\` on its file). Write the spec ${dir}/retro.md (reference: retro) and start worker retro-${key} from the base: \`${cmd}\`. The worker follows \`orca-sdlc:retro-notes\`. Record the dispatch id, then \`orca orchestration worker-release --dispatch <id>\` for every other dispatch of the story.`,
        log: [completed('wait-merge'), started('retro')].join(' and '),
        onReport: `${c.auto ? `Autonomous (${c.auto}): when the report names a retro PR, run \`story-check --action auto-merge --default-branch <branch>\` and on exit 0 \`gh pr merge <retro PR> --squash\`; on exit 1 leave the PR open and note it in the report line. ` : ''}Append \`${completed('retro', '<report path>')}\`. ${again}`,
        recovery: `Restart the worker for retro with the same spec: \`${cmd}\`. Record the new dispatch id and append \`${started('retro')}\`.`,
      };
    }
    case 'record':
      return {
        id: 'record', workers: [],
        action: `Append one line to .agent-out/track-log.csv (header \`key,date,line,src_lines,test_lines,fix_rounds,blocking,minutes\`). Write the summary to ${dir}/jira.md and post it with \`orca jira comment add ${key} --body-file ${dir}/jira.md\` when the story came from Jira (reference: record). Release the retro dispatch. Write the output of \`node "\${CLAUDE_PLUGIN_ROOT}/templates/story-cost.mjs" ${dir}/story.md --track-log .agent-out/track-log.csv --transcripts "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"\` to ${dir}/cost.md and add it to the summary. Then \`story-check --to done\` and set status \`done\`. ${again}`,
        log: completed('record'),
      };
    case 'cleanup':
      return {
        id: 'cleanup', workers: [],
        action: `Read \`gh pr view ${pr || '<number>'} --json state,mergedAt\` and go on only when the state is MERGED. Run \`orca worktree list --json | node "\${CLAUDE_PLUGIN_ROOT}/templates/story-cleanup.mjs" ${dir}/story.md --worktrees -\` (reference: cleanup). Run each command it prints under "remove", unchanged. Show the user each line under "kept" and leave those worktrees. Remove no other worktree and add no flag.`,
        log: completed('cleanup'),
      };
    default:
      throw new Error(`unknown step ${kind}`);
  }
}

// Decides the view of one story: { story, steps_section, run, running, stalled, waits, user, done } or { invalid }.
function evaluate(path, facts) {
  const story = readStory(path);
  if (!story) throw new UsageError(`${path} has no frontmatter`);
  const valid = check(path, []);
  if (!valid.allowed) return { invalid: valid.reasons };

  const f = story.fields;
  const s = story.sections;
  const key = f.key;
  const events = parseSteps(s.Steps);
  const dispatches = parseDispatches(f.dispatches);
  const rounds = parseRounds(s['Gate results']);
  const lc = Number(f.loop_count);
  const head = facts.prHead ?? f.head ?? '';
  const out = {
    story: { key, line: f.line, status: f.status, pr: f.pr ?? '', head: f.head ?? '', loop_count: lc, rounds: rounds.length },
    steps_section: 'Steps' in s,
    run: [], running: [], stalled: [], waits: [], user: [], done: false,
  };
  const c = {
    key, title: f.title ?? '', dir: `.agent-out/${key}`, branch: f.branch, base: f.base || 'origin/main', pr: f.pr ?? '', head,
    architecture: f.architecture === 'true', ui: f.ui === 'true', dispatches, next: rounds.length + 1, pushed: Boolean(f.pr), revise: false,
    auto: ['on', 'full'].includes(f.autonomous) ? f.autonomous : '',
  };

  const last = (id, after = -1) => events.findLast((e) => e.id === id && e.idx > after);
  const offer = (kind, n, why) => {
    const d = describe(kind, n, c);
    out.run.push({ id: d.id, why, action: d.action, log: d.log });
  };
  const wait = (id, reasons) => out.waits.push({ id, reasons });
  const coderAlive = (names) => names.some((a) => a === `agent-${key}` || a.startsWith(`agent-${key}-`));
  const busy = (kind, n) => {
    const d = describe(kind, n, c);
    const worker = d.workers[0] ?? null;
    const seen = facts.workers && worker ? probe(facts.workers, (r) => r.name === worker || (worker === `agent-${key}` && r.name.startsWith(`agent-${key}-fix-`))) : null;
    const alive = !facts.alive || !worker || (worker === `agent-${key}` ? coderAlive(facts.alive) : facts.alive.includes(worker));
    if (seen?.settled) out.stalled.push({ id: d.id, worker, kind: 'report-unhandled', recovery: `Worker ${worker} reported (${seen.state}) and ${d.id} has no completed line. Read its report with \`orca orchestration inbox --terminal run:${f.run || '<run>'} --limit 50\`, then: ${d.onReport ?? 'handle the report.'}` });
    else if (seen?.gone) out.stalled.push({ id: d.id, worker, kind: 'worker-gone', recovery: `Worker ${worker} is ${seen.liveness}. ${d.recovery}` });
    else if (!alive) out.stalled.push({ id: d.id, worker, kind: 'worker-gone', recovery: `Worker ${worker} is not alive. ${d.recovery}` });
    else out.running.push({ id: d.id, worker, since: last(d.id)?.time ?? null, on_report: d.onReport ?? '' });
    if (alive && d.user) out.user.push(d.user);
  };
  // open, running or done, from the last Steps line of the step; the dispatches map counts as a started line.
  const state = (id, { worker, evidence = false, after = -1 } = {}) => {
    const e = last(id, after);
    if (e?.kind === 'completed' || evidence) return 'done';
    if (e?.kind === 'started' || (after < 0 && worker && dispatches[worker])) return 'running';
    return 'open';
  };

  if (f.status === 'done') {
    // Cleanup follows the record step. A done story without a record line is from before the step and stays done.
    if (last('record')?.kind === 'completed' && last('cleanup')?.kind !== 'completed') offer('cleanup', null, 'the story is done and its worktrees are still on disk');
    else out.done = true;
    return out;
  }

  if (facts.prState === 'merged' || f.status === 'merged') {
    const retro = state('retro', { worker: `retro-${key}` });
    if (retro === 'open') offer('retro', null, facts.prState === 'merged' ? '--pr-state is merged' : 'status is merged');
    else if (retro === 'running') { busy('retro'); wait('record', ['retro is not completed']); } else offer('record', null, 'the retro is completed');
    return out;
  }

  if (f.status === 'needs-human') {
    out.user.push(unwritten(s['Needs human']) ? `${key} is needs-human and its "Needs human" section is empty: ask the coordinator of the story.` : s['Needs human']);
    wait('needs-human', [`the user's answer. After it: \`story-check --to running\` and set status \`running\`. After 3 failed rounds, only the user's own answer to continue opens a new round: \`story-check --to running --reset-loops\`, set status, set \`loop_count\` to 0, write the Work log line \`- user <time>: continue after 3 rounds: <the user's words>\`. Append \`- needs-human completed <UTC time>\` and run story-next again.`]);
    return out;
  }

  if (facts.prState === 'closed') {
    offer('needs-human', null, `PR ${f.pr} is closed without a merge: the user decides`);
    return out;
  }

  if (!f.run && last('run')?.kind !== 'completed') {
    offer('run', null, 'the run id is empty');
    return out;
  }

  const prOpen = Boolean(f.pr && f.head);
  const codeEvent = last('code');
  const code = prOpen || codeEvent?.kind === 'completed' ? 'done' : codeEvent?.kind === 'started' || dispatches[`agent-${key}`] ? 'running' : 'open';

  if (code === 'open') {
    const missing = [];
    if (f.line === 'feature') {
      const gate = last('plan-gate');
      const revise = gate?.kind === 'completed' && /^revise\b/.test(gate.rest);
      const plan = s.Plan ?? '';
      // A ui story needs its UI note before the plan counts: the design step is complete with both.
      const noted = !c.ui || !unwritten(s['UI note']);
      const design = state('design', { worker: `design-${key}`, evidence: !revise && !unwritten(plan) && noted, after: revise ? gate.idx : -1 });
      const designed = design === 'done' && noted && !unwritten(plan);
      if (design === 'open') offer('design', null, revise ? 'the user answered revise at the plan gate: add the notes to the spec' : !unwritten(plan) && !noted ? 'the story has ui: true and its "UI note" section is empty: the design step writes the UI note before the plan' : 'feature line, the run exists and the Plan is empty');
      else if (design === 'running') busy('design');
      else if (!noted) wait('design', ['the story has ui: true and its "UI note" section is empty: copy the UI note from the design report into the story']);
      if (design !== 'done') missing.push('design is not completed');
      else if (!noted) missing.push('the UI note is not written');

      const criteria = (s['Acceptance criteria'] ?? '').split('\n').filter((l) => /^- \[[ xX]\] AC\d+:\s*\S/.test(l)).length;
      const qa = state('qa-write', { worker: `qa-${key}-write`, evidence: !unwritten(s['Acceptance tests']) });
      if (qa === 'open' && criteria > 0) offer('qa-write', null, `feature line, the run exists and the story has ${criteria} acceptance criteria`);
      else if (qa === 'open') wait('qa-write', ['the story has no acceptance criterion with text']);
      else if (qa === 'running') busy('qa-write');
      if (qa !== 'done') missing.push('qa-write is not completed');

      if (designed && !/Open decisions:\s*none\.?\s*$/i.test(plan)) {
        const answer = state('plan-gate', { after: last('design')?.idx ?? -1 });
        if (answer === 'open') offer('plan-gate', null, 'the Plan ends with open decisions');
        else if (answer === 'running') busy('plan-gate');
        if (answer !== 'done') missing.push('the plan gate has no approve');
      }
    }
    if (missing.length) wait('code', missing);
    else offer('code', null, f.line === 'feature' ? 'design and qa-write are completed and the Plan has no open decision or the user approved it' : `${f.line} line: the run exists and this line has no design step`);
    return out;
  }
  if (code === 'running') {
    busy('code');
    return out;
  }

  // From here the PR exists: rounds, fixes, rebases and the merge gate.
  const R = rounds.length;
  const lastRound = rounds[R - 1];
  const next = R + 1;
  const rebases = events.filter((e) => /^rebase-\d+$/.test(e.id) && e.kind === 'completed').length + 1;
  const stale = f.status === 'stale';
  const moved = facts.baseMoved === true || stale;
  const baseFact = 'pass --base-moved true|false: `git fetch origin`, then true when `git merge-base --is-ancestor <base> origin/<branch>` fails';

  const round = last(`gate-round-${next}`);
  if (round?.kind === 'started' || (!round && dispatches[`gate-${key}-${next}`])) { busy('gate-round', next); return out; }
  if (round?.kind === 'completed') { wait(`gate-round-${next}`, [`the Steps section has a completed line for round ${next} and "Gate results" has no "### Round ${next}" block: copy the round block from the report`]); return out; }
  if (last(`rebase-${rebases}`)?.kind === 'started') { busy('rebase', rebases); return out; }

  const wantRound = (why) => {
    if (facts.baseMoved === undefined && !stale) return wait(`gate-round-${next}`, [baseFact]);
    if (moved) return offer('rebase', rebases, stale ? 'status is stale: another PR merged since this PR opened' : `the base moved and round ${next} needs the branch on the current base`);
    const allowed = check(path, ['--to', 'qc-gate', '--action', 'gate-round']);
    return allowed.allowed ? offer('gate-round', next, why) : wait(`gate-round-${next}`, allowed.reasons);
  };

  if (R === 0) { wantRound('pr and head are recorded and the story has no round'); return out; }

  const roundEvents = events.filter((e) => /^gate-round-\d+$/.test(e.id));
  const gate = last('merge-gate', roundEvents.at(-1)?.idx ?? -1);
  const revise = lastRound.passed && gate?.kind === 'completed' && /^revise\b/.test(gate.rest);

  if (!lastRound.passed || revise) {
    c.revise = revise;
    const fix = last(`fix-${R}`, revise ? gate.idx : -1);
    const headMoved = !revise && lastRound.head && head && !sameCommit(lastRound.head, head);
    if (fix?.kind === 'started') { busy('fix', R); return out; }
    if (!lastRound.passed && lc >= MAX_ROUNDS) { offer('needs-human', null, `loop_count is ${lc} and round ${R} failed`); return out; }
    if (fix?.kind === 'completed' || headMoved) wantRound(fix ? `fix-${R} is completed` : `round ${R} failed on ${lastRound.head.slice(0, 7)} and the head is now ${head.slice(0, 7)}`);
    else offer('fix', R, revise ? 'the user answered revise at the merge gate' : `round ${R} failed and loop_count is ${lc}`);
    return out;
  }

  if (lastRound.head && head && !sameCommit(lastRound.head, head)) { wantRound(`round ${R} passed on ${lastRound.head.slice(0, 7)} and the head is now ${head.slice(0, 7)}`); return out; }
  if (moved) { offer('rebase', rebases, stale ? 'status is stale: another PR merged since this PR opened' : `round ${R} passed and the base moved`); return out; }

  if (gate?.kind === 'completed') {
    if (last('wait-merge', gate.idx)) busy('wait-merge');
    else offer('wait-merge', null, 'the user answered merge at the merge gate');
    wait('retro', [facts.prState ? `--pr-state is ${facts.prState}` : 'pass --pr-state: `gh pr view <number> --json state,mergedAt`']);
    return out;
  }
  // An autonomous merge gate runs in one turn: a pr-open story without its completed line gets the step again.
  if (!c.auto && (gate?.kind === 'started' || (!gate && f.status === 'pr-open'))) { busy('merge-gate'); return out; }

  if (facts.baseMoved === undefined) { wait('merge-gate', [baseFact]); return out; }
  if (!['qc-gate', 'pr-open'].includes(f.status)) { wantRound(`round ${R} passed and status is ${f.status}: the merge gate opens from qc-gate`); return out; }
  if (!facts.prHead) { wait('merge-gate', ['pass --pr-head <sha>: `gh pr view <number> --json headRefOid`']); return out; }
  const allowed = check(path, ['--to', 'pr-open', '--action', 'merge-gate', '--head', facts.prHead]);
  if (allowed.allowed) offer('merge-gate', null, `round ${R} is a full pass on the current head ${head.slice(0, 7)}`);
  else wait('merge-gate', allowed.reasons);
  return out;
}

function printStory(v) {
  const st = v.story;
  const lines = [`story ${st.key} (${st.line}, ${st.status}) pr ${st.pr || '-'} head ${st.head ? st.head.slice(0, 7) : '-'} rounds ${st.rounds} loop_count ${st.loop_count}`];
  if (!v.steps_section) lines.push('note: the story has no "## Steps" section. The state is read from the fields, the dispatches map and the sections. Add "## Steps" as the last section before the first line.');
  if (v.done) lines.push('done: nothing to run');
  if (v.run.length) lines.push('run now:', ...v.run.flatMap((r) => [`- ${r.id}: ${r.why}`, `  do: ${r.action}`, `  then append: ${r.log}`]));
  if (v.running.length) lines.push('running:', ...v.running.flatMap((r) => [`- ${r.id}${r.worker ? ` (${r.worker})` : ''}${r.since ? ` since ${r.since}` : ''}`, ...(r.on_report ? [`  on its report: ${r.on_report}`] : [])]));
  if (v.stalled.length) lines.push('stalled:', ...v.stalled.map((r) => `- ${r.id}: ${r.recovery}`));
  if (v.waits.length) lines.push('waits:', ...v.waits.map((w) => `- ${w.id}: ${w.reasons.join('; ')}`));
  if (v.user.length) lines.push('waits for the user:', ...v.user.map((u) => `- ${u}`));
  if (!v.done && !v.run.length) lines.push('nothing to start now: end the turn');
  console.log(lines.join('\n'));
}

function batchView(opts) {
  const dir = opts.batch;
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UsageError(`--batch ${dir} is no folder`);
  const found = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'story.md'))).map((e) => e.name).sort();
  const keys = opts.among ?? found.filter((k) => readStory(join(dir, k, 'story.md')));
  const out = { limit: opts.limit, start: [], wait: [], running: [], stalled: [], overlap: [], summary: [] };
  const startCheck = () => ['--action', 'start', '--stories-dir', dir, '--limit', String(opts.limit), '--among', keys.join(',')];
  const startsNow = [];
  const active = [];
  let runs = 0;
  const views = keys.map((key) => {
    const path = join(dir, key, 'story.md');
    const story = existsSync(path) ? readStory(path) : null;
    const view = story ? evaluate(path, {}) : null;
    if (view && !view.invalid && RUNNING.includes(story.fields.status)) runs += 1;
    return { key, path, story, view };
  });
  for (const { key, path, story, view } of views) {
    if (!story) {
      out.wait.push({ key, reasons: [`${path} is no story file`] });
      out.summary.push({ key, line: '', status: 'missing', pr: '', rounds: 0, user: '' });
      continue;
    }
    const f = story.fields;
    if (view.invalid) {
      out.wait.push({ key, reasons: view.invalid.map((r) => `fix the story file: ${r}`) });
      out.summary.push({ key, line: f.line ?? '', status: 'invalid', pr: f.pr ?? '', rounds: 0, user: 'Fix the story file.' });
      continue;
    }
    out.summary.push({ key, line: f.line, status: f.status, pr: f.pr ?? '', rounds: view.story.rounds, user: view.user.join(' ') });
    const worker = `story-${key}`;
    const spec = `.agent-out/${key}/batch.md`;
    const cmd = `orca orchestration worker-start --spec-file ${spec} --worktree current --agent claude --name ${worker}`;
    if (RUNNING.includes(f.status)) {
      // Two running stories that changed the same file: the story later in the start order waits for the other's merge.
      for (const o of active) {
        const shared = list(o.files_changed).filter((p) => list(f.files_changed).includes(p));
        if (shared.length) out.overlap.push({ key, first: o.key, files: shared, action: `Tell the coordinator of ${key} to wait for the merge of ${o.key} and rebase: \`orca orchestration send --to dispatch:<dispatch of ${worker}> --subject "Wait for ${o.key}" --body-file .agent-out/${key}/wait-${o.key}.md\`.` });
      }
      active.push(f);
      if (opts.alive && !opts.alive.includes(worker)) out.stalled.push({ key, worker, recovery: `Worker ${worker} is not alive and ${key} is ${f.status}. Restart the story coordinator with the same spec: \`${cmd}\`. It continues with story-next.` });
      else out.running.push({ key, worker, status: f.status });
      continue;
    }
    if (f.status !== 'ready') continue;
    const reasons = [...check(path, startCheck()).reasons];
    if (!reasons.length) {
      // The stories this call starts count like running stories for the stories after them.
      if (runs + startsNow.length >= opts.limit) reasons.push(`${runs + startsNow.length} stories run or start now, the limit is ${opts.limit}`);
      const mine = new Set([...list(f.files_expected), ...list(f.files_changed)]);
      for (const o of startsNow) {
        const shared = [...new Set([...list(o.files_expected), ...list(o.files_changed)])].filter((p) => mine.has(p));
        if (shared.length) reasons.push(`${o.key} starts now and shares ${shared.join(', ')}`);
        if (f.exclusive === 'true' && o.exclusive === 'true') reasons.push(`this story is exclusive and ${o.key} starts now and is exclusive too`);
      }
    }
    if (reasons.length) { out.wait.push({ key, reasons }); continue; }
    startsNow.push(f);
    out.start.push({
      key, worker,
      why: `status is ready, every dependency is merged or done, no running story shares a file, and ${runs + startsNow.length} of ${opts.limit} slots are used`,
      action: `Run \`story-check .agent-out/${key}/story.md --action start --stories-dir .agent-out --limit ${opts.limit} --among ${keys.join(',')}\`. On exit 0 set the story's status to \`running\`, write the spec ${spec} (reference: story spec) and start the story coordinator: \`${cmd}\`.`,
    });
  }
  return out;
}

function printBatch(v) {
  const lines = [`batch: ${v.summary.length} stories, limit ${v.limit}, ${v.running.length + v.stalled.length} running`];
  if (v.start.length) lines.push('start now:', ...v.start.flatMap((s) => [`- ${s.key}: ${s.why}`, `  do: ${s.action}`]));
  if (v.running.length) lines.push('running:', ...v.running.map((s) => `- ${s.key} (${s.worker}, ${s.status})`));
  if (v.stalled.length) lines.push('stalled:', ...v.stalled.map((s) => `- ${s.key}: ${s.recovery}`));
  if (v.overlap.length) lines.push('overlap:', ...v.overlap.map((s) => `- ${s.key} and ${s.first} both changed ${s.files.join(', ')}. ${s.action}`));
  if (v.wait.length) lines.push('wait:', ...v.wait.map((s) => `- ${s.key}: ${s.reasons.join('; ')}`));
  lines.push('summary:', ...v.summary.map((s) => `- ${s.key} | ${s.line || '-'} | ${s.status} | pr ${s.pr || '-'} | rounds ${s.rounds} | ${s.user || '-'}`));
  if (!v.start.length) lines.push(v.running.length + v.stalled.length ? 'nothing to start now: end the turn' : 'no story runs and none may start: the batch is finished or waits for the user');
  console.log(lines.join('\n'));
}

// The watchdog view. For every story of the folder that is under way: a step whose worker is proven gone or whose
// report nobody handled, a story with no step event for --idle-minutes, a coordinator that is gone, a merge to look up.
// It sends nothing: each entry carries the Orca command for the watchdog chat to run.
function stallView(opts) {
  const dir = opts.stalls;
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UsageError(`--stalls ${dir} is no folder`);
  const rows = readWorkers(opts.workers);
  const now = opts.now ? Date.parse(opts.now) : Date.now();
  const found = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'story.md'))).map((e) => e.name).sort();
  const out = { idle_minutes: opts.idleMinutes, send: [], person: [], check: [], stories: 0 };
  const send = (run, subject, body) => `orca orchestration send --to run:${run} --subject "${subject}" --body "${body}"`;
  for (const key of opts.among ?? found) {
    const path = join(dir, key, 'story.md');
    const story = existsSync(path) ? readStory(path) : null;
    if (!story || ['ready', 'needs-human'].includes(story.fields.status)) continue;
    const view = evaluate(path, { workers: rows });
    if (view.invalid || view.done) continue;
    out.stories += 1;
    const f = story.fields;
    // The message body goes through a shell in double quotes: it carries no quote, backtick or dollar sign.
    const again = `story-next for ${path}`;
    const chat = `Open a chat in the main checkout, run \`orca orchestration run-use --id ${f.run || '<run>'}\` and follow \`orca-sdlc:sdlc-coordinator\` for ${key} from step 2: the story file holds the state.`;
    const coordinator = parseDispatches(f.dispatches)[`story-${key}`];
    const seen = coordinator ? probe(rows, (r) => r.dispatch === coordinator) : null;
    if (seen?.gone && RUNNING.includes(f.status)) {
      out.person.push({ key, kind: 'coordinator-gone', text: `The coordinator of ${key} (story-${key}, dispatch ${coordinator}) is ${seen.liveness} and the story is ${f.status}. ${chat}` });
      continue;
    }
    if (!f.run) {
      if (view.stalled.length) out.person.push({ key, kind: 'no-run', text: `${key} has a stalled step (${view.stalled.map((s) => s.id).join(', ')}) and no run id to send to. ${chat}` });
      continue;
    }
    for (const s of view.stalled) {
      out.send.push({ key, step: s.id, kind: s.kind, worker: s.worker, command: send(f.run, `Stalled ${key} ${s.id}`, `Step ${s.id} of ${key} is stalled (${s.kind}): worker ${s.worker}. Pipe the output of orca orchestration worker-list --json into ${again} with --workers - and your other fact flags, then do the recovery it prints under stalled.`) });
    }
    const merge = view.running.find((r) => r.id === 'wait-merge');
    if (merge && f.pr) {
      out.check.push({ key, pr: f.pr, read: `gh pr view ${f.pr} --json state,mergedAt`, command: send(f.run, `Merged ${key}`, `PR ${f.pr} of ${key} is merged on the host. Run ${again} with --pr-state merged and do what it prints.`) });
      continue;
    }
    if (view.stalled.length || view.running.length || view.user.length) continue;
    const times = parseSteps(story.sections.Steps).map((e) => Date.parse(e.time)).filter((t) => !Number.isNaN(t));
    const lastEvent = times.length ? Math.max(...times) : Date.parse(f.created ?? '');
    if (Number.isNaN(lastEvent)) continue;
    const minutes = Math.floor((now - lastEvent) / 60000);
    if (minutes < opts.idleMinutes) continue;
    const open = [...view.run.map((r) => r.id), ...view.waits.map((w) => w.id)].join(', ');
    out.send.push({ key, step: open, kind: 'idle', minutes, command: send(f.run, `Idle ${key}`, `${key} is ${f.status}, no worker runs and its last step event is ${minutes} minutes old. Open: ${open}. Run ${again} with your fact flags and do what it prints.`) });
  }
  return out;
}

function printStalls(v) {
  const lines = [`stalls: ${v.stories} stories under way, ${v.send.length} to send, ${v.person.length} for the person, ${v.check.length} merge checks`];
  if (v.send.length) lines.push('send:', ...v.send.map((s) => `- ${s.key} ${s.step} (${s.kind}): ${s.command}`));
  if (v.person.length) lines.push('tell the person:', ...v.person.map((s) => `- ${s.key} (${s.kind}): ${s.text}`));
  if (v.check.length) lines.push('check:', ...v.check.map((s) => `- ${s.key}: read \`${s.read}\`. When the state is MERGED: ${s.command}`));
  if (!v.send.length && !v.person.length && !v.check.length) lines.push('nothing stalled');
  console.log(lines.join('\n'));
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  if (opts.stalls) {
    const view = stallView(opts);
    if (opts.json) console.log(JSON.stringify(view));
    else printStalls(view);
    if (opts.precheck && !view.send.length && !view.person.length && !view.check.length) process.exit(4);
    return;
  }
  if (opts.batch) {
    const view = batchView(opts);
    if (opts.json) console.log(JSON.stringify(view));
    else printBatch(view);
    return;
  }
  if (!existsSync(opts.story) || !statSync(opts.story).isFile()) throw new UsageError(`${opts.story} is no file`);
  const view = evaluate(opts.story, { prState: opts.prState, prHead: opts.prHead, baseMoved: opts.baseMoved, alive: opts.alive, workers: opts.workers ? readWorkers(opts.workers) : undefined });
  if (view.invalid) {
    if (opts.json) console.log(JSON.stringify({ allowed: false, reasons: view.invalid }));
    else for (const r of view.invalid) console.log(`refused: ${r}`);
    process.exit(1);
  }
  if (opts.json) console.log(JSON.stringify(view));
  else printStory(view);
}

try {
  main();
} catch (e) {
  console.error(`story-next: ${e.message}${e instanceof UsageError ? `\n${USAGE}` : ''}`);
  process.exit(e instanceof UsageError ? 2 : 3);
}
