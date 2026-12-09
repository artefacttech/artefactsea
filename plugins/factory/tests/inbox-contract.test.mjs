import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { factory, localPr, plugin, project, setSection, ticket } from './fixtures/factory-project.mjs';

// The contract between run.sh inbox --json and skills/inbox/SKILL.md: what the skill reads must be what the runner
// prints, and every command the runner offers must be one the skill may run, or one it shows the person.
// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const test = (name, fn) => nodeTest(name, { timeout: 180000 }, fn);
const skill = readFileSync(join(plugin, 'skills/inbox/SKILL.md'), 'utf8');
const [, frontmatter, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(skill);
const allowedTools = /^allowed-tools:\s*(.*)$/m.exec(frontmatter)[1].split(/,\s*/);
const config = JSON.parse(readFileSync(join(plugin, 'templates/config.json'), 'utf8'));
const settings = JSON.parse(readFileSync(join(plugin, 'templates/settings.json'), 'utf8'));
// A permission rule as a regex: * stands for any text, and a trailing " *" also matches the bare command.
const ruleRe = (rule) => {
  const body = /^Bash\((.*)\)$/.exec(rule)?.[1];
  if (body === undefined) return null;
  const words = body.endsWith(' *') ? `${body.slice(0, -2)}*` : body;
  return new RegExp(`^${words.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
};
const matches = (rules, command) => rules.some((rule) => ruleRe(rule)?.test(command));

function fixture() {
  const p = project({ config: { daily_budget_usd: 5, merge: { mode: 'auto', protected_paths: ['db/migrations/**'], require_ci: true } } });
  ticket(p, 'T-001', { title: 'Filter the export', status: 'needs-human', cost_usd: '3.10', budget_usd: '3.00', loop_count: '1' });
  setSection(p, 'T-001', 'Gate results', '### Round 1\n- reviewer: PASS\n- security: PASS\n- qa: FAIL\nFindings:\n- [qa] major src/export.js:31, AC2 has no test');
  setSection(
    p,
    'T-001',
    'Needs human',
    'Question: budget reached: the session spent 3.1000 USD of the 3.00 USD left. Should the ticket get more budget? Recommended: Raise the budget: `factory/run.sh resume T-001 --budget 6`. Other options: Move AC3 to a new ticket with `factory/run.sh split T-001 --criteria AC3`, or close the PR.',
  );
  ticket(p, 'T-002', { status: 'needs-human', loop_count: '3' });
  setSection(p, 'T-002', 'Needs human', 'The coder could not reach the database.');
  localPr(p, 'T-003', { 'db/migrations/001.sql': 'create table t ();\n' });
  ticket(p, 'T-004', { status: 'pr-open', pr: 'https://github.com/acme/pilot/pull/4', ci: 'green' });
  ticket(p, 'T-005', { depends_on: '[T-003]' });
  // Today's spend is at the daily cap.
  const now = new Date().toISOString().slice(0, 10);
  writeFileSync(join(p.home, 'factory/usage.csv'), `ticket_id,session_id,agent,model,input,output,cache_read,cache_create,started,finished,agent_id,cache_create_1h,cost_usd\nT-009,s9,coder,claude-opus-5-5,1,2,3,4,${now}T01:00:00Z,${now}T01:10:00Z,c9,0,5.000000\n`);
  return p;
}

test('run.sh inbox --json prints what skills/inbox/SKILL.md reads', () => {
  const p = fixture();
  // One watcher tick records why the merge policy left T-003 to a person.
  assert.equal(factory(p, ['watch', '--once', '--local']).status, 0);
  const r = factory(p, ['inbox', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);

  // "The output has `items` and `health`."
  assert.match(body, /The output has `items` and `health`\./);
  assert.deepEqual(Object.keys(out), ['items', 'health']);

  // The kinds, in the order the skill sorts them, and every kind appears.
  const order = /Sort the items by `kind`: `([a-z-]+)`, then `([a-z-]+)`, then `([a-z-]+)`, then `([a-z-]+)`\./.exec(body).slice(1);
  assert.deepEqual([...new Set(out.items.map((i) => i.kind))].sort(), [...order].sort());

  // Every field name the skill writes in backticks is a key of the JSON or a config key it names for the person.
  const keys = new Set([...Object.keys(out), ...out.items.flatMap((i) => Object.keys(i)), ...out.items.flatMap((i) => i.actions.flatMap((a) => Object.keys(a))), ...Object.keys(out.health)]);
  const configKeys = new Set(Object.keys(config));
  const named = [...body.matchAll(/`([a-z][a-z_]*)`/g)].map((m) => m[1]).filter((word) => !order.includes(word));
  for (const word of new Set(named)) {
    if (/^(stop|status|inbox|resume|split|review|doctor|digest)$/.test(word)) continue;
    assert.ok(keys.has(word) || configKeys.has(word), `the skill reads \`${word}\`, which run.sh inbox --json does not print`);
  }
  for (const key of ['reason', 'gate', 'question', 'recommended', 'options', 'actions', 'cost_usd', 'budget_usd', 'loop_count', 'command']) {
    assert.ok(named.includes(key), `the skill never reads ${key}`);
  }

  // Each card shows `cost_usd` of `budget_usd` and the gate round: numbers and the R<n> line.
  for (const item of out.items) {
    assert.equal(typeof item.cost_usd, 'number');
    assert.equal(typeof item.budget_usd, 'number');
    assert.equal(typeof item.loop_count, 'number');
    assert.match(item.gate, /^-$|^R\d+ (PASS|FAIL|-)\/(PASS|FAIL|-)\/(PASS|FAIL|-)\/(ACCEPT|REJECT|-)$/);
    assert.ok(Array.isArray(item.options));
    for (const action of item.actions) assert.deepEqual(Object.keys(action), ['label', 'command']);
  }
  // The health block holds what the skill shows: the watcher, today's spend and the cap.
  for (const key of ['watcher', 'spent_today_usd', 'daily_budget_usd', 'cap_reached']) assert.ok(key in out.health, key);

  // Every command an action offers starts with factory/run.sh. The skill runs the pre-approved ones, which its
  // allowed-tools let through without a prompt. approve is the person's: the skill shows it, never runs it, and the
  // project settings deny it in a claude session.
  const runnable = /its verb is `doctor`, `split`, `resume` or `review`/.test(body) ? ['doctor', 'split', 'resume', 'review'] : [];
  assert.equal(runnable.length, 4, 'the skill names the verbs it runs from actions');
  const commands = out.items.flatMap((i) => i.actions.map((a) => a.command));
  assert.ok(commands.length >= 5);
  for (const command of commands) {
    const verb = /^factory\/run\.sh ([a-z]+)\b/.exec(command)?.[1];
    assert.ok(verb, `an action that is no run.sh command: ${command}`);
    if (runnable.includes(verb)) {
      // A value in angle brackets is for the person to fill in, so the filled command is checked.
      const filled = command.replace(/<[^>]*>/g, 'text');
      assert.ok(matches(allowedTools, filled), `the skill may run ${command}, but its allowed-tools do not pre-approve it`);
      assert.ok(matches(settings.permissions.allow, filled) || verb === 'resume' || verb === 'split', `the project settings prompt for ${command}`);
    } else {
      assert.equal(verb, 'approve', `an action the skill neither runs nor shows: ${command}`);
      assert.ok(!matches(allowedTools, command), 'the skill never pre-approves approve');
      assert.ok(matches(settings.permissions.deny, command), 'the project settings deny approve in a claude session');
      assert.match(body, /show `factory\/run\.sh approve <id>` in a code block, for the person to run in a terminal/);
    }
  }
  // The read-only steps of the skill run without a prompt for the whole session, not only in the skill's first turn.
  for (const command of ['factory/run.sh inbox --json', 'factory/run.sh review T-003', 'factory/run.sh status', 'factory/run.sh digest', 'factory/run.sh doctor --json', 'node factory/doctor.mjs --quick']) {
    assert.ok(matches(settings.permissions.allow, command), `the project settings prompt for ${command}`);
  }

  // The items this fixture makes, so a change in the runner shows here first.
  const byTicket = Object.fromEntries(out.items.map((i) => [`${i.kind} ${i.ticket}`, i]));
  assert.deepEqual(Object.keys(byTicket).sort(), ['blocked T-005', 'cap ', 'needs-human T-001', 'needs-human T-002', 'review T-003', 'review T-004']);
  assert.equal(byTicket['needs-human T-001'].question, 'budget reached: the session spent 3.1000 USD of the 3.00 USD left. Should the ticket get more budget?');
  assert.match(byTicket['review T-003'].reason, /Not merged automatically: it changes the protected path db\/migrations\/\*\*/);
  assert.deepEqual(byTicket['review T-003'].actions.map((a) => a.command), ['factory/run.sh review T-003', 'factory/run.sh approve T-003']);
  assert.deepEqual(byTicket['review T-004'].actions.map((a) => a.command), ['factory/run.sh review T-004', 'factory/run.sh approve T-004'], 'a host PR gets approve too');
});
