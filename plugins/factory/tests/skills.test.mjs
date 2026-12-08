import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Static checks that keep the skills honest: the frontmatter, the runner contract of /factory:inbox,
// and the untestable-criterion check of /factory:new and ticket-splitting.

const SKILLS = join(import.meta.dirname, '..', 'skills');

// The run.sh verbs /factory:inbox may run, with the flags each verb accepts. status is read-only.
const CONTRACT = {
  inbox: ['--json'],
  resume: ['--budget', '--add-budget', '--note', '--reset-loops'],
  split: ['--criteria', '--title', '--status', '--reason'],
  review: [],
  doctor: ['--json', '--fix', '--quick'],
  status: [],
};
// Verbs the inbox may only name for the person to run. watch runs until stopped.
const PERSON_ONLY = ['watch'];

function parse(name) {
  const text = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8');
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${name}: no frontmatter block`);
  const fields = {};
  for (const line of match[1].split('\n')) {
    const field = line.match(/^([a-z-]+):\s*(.*)$/);
    if (field) fields[field[1]] = field[2].replace(/^"(.*)"$/, '$1');
  }
  return { fields, body: match[2], text };
}

// The body split at "## Never": rules may name what the instructions must not.
function sections(body) {
  const at = body.search(/^## Never$/m);
  return at < 0 ? { rules: body, never: '' } : { rules: body.slice(0, at), never: body.slice(at) };
}

const skillNames = readdirSync(SKILLS).filter((name) => existsSync(join(SKILLS, name, 'SKILL.md')));

test('every skill names its folder and has a description', () => {
  for (const name of skillNames) {
    const { fields } = parse(name);
    assert.equal(fields.name, name, `${name}: name differs from the folder`);
    assert.ok((fields.description || '').length > 40, `${name}: description missing or too short`);
  }
});

test('every skill is either a command or a helper hidden from the menu', () => {
  for (const name of skillNames) {
    const { fields } = parse(name);
    const command = fields['disable-model-invocation'] === 'true';
    const helper = fields['user-invocable'] === 'false';
    assert.ok(command !== helper, `${name}: needs exactly one of disable-model-invocation: true or user-invocable: false`);
  }
});

test('inbox, new and ticket-splitting carry the expected frontmatter', () => {
  for (const name of ['inbox', 'new']) {
    const { fields, body } = parse(name);
    assert.equal(fields['disable-model-invocation'], 'true', `${name}: a command skill`);
    assert.ok(fields['argument-hint'], `${name}: argument-hint missing`);
    assert.match(body, /\$ARGUMENTS/, `${name}: never reads its argument`);
  }
  assert.equal(parse('ticket-splitting').fields['user-invocable'], 'false');
});

test('the inbox runs only runner verbs from the contract', () => {
  const { text } = parse('inbox');
  const used = [...text.matchAll(/factory\/run\.sh\s+([a-z-]+)/g)].map((m) => m[1]);
  for (const verb of used) {
    assert.ok(verb in CONTRACT || PERSON_ONLY.includes(verb), `inbox uses run.sh ${verb}, which is not in the contract`);
  }
  for (const verb of ['inbox', 'resume', 'split', 'review', 'doctor', 'status']) {
    assert.ok(used.includes(verb), `inbox never uses run.sh ${verb}`);
  }
});

test('the inbox passes only the flags the contract defines', () => {
  const { text } = parse('inbox');
  for (const m of text.matchAll(/factory\/run\.sh\s+([a-z-]+)([^`\n]*)/g)) {
    const [, verb, rest] = m;
    if (PERSON_ONLY.includes(verb)) continue;
    // Flags inside a quoted argument, such as a note, are text, not flags.
    const flags = rest.replace(/"[^"]*"/g, '').match(/--[a-z][a-z-]*/g) || [];
    for (const flag of flags) {
      assert.ok(CONTRACT[verb].includes(flag), `inbox passes ${flag} to run.sh ${verb}`);
    }
  }
});

test('the inbox names watch only for the person to start', () => {
  const { text } = parse('inbox');
  for (const line of text.split('\n').filter((l) => /run\.sh\s+watch/.test(l))) {
    assert.match(line, /\bperson\b.*\bterminal\b/, `watch named outside a hand-over to the person: ${line}`);
  }
});

test('the inbox pre-approves only contract verbs and no file tools', () => {
  const { fields } = parse('inbox');
  const tools = (fields['allowed-tools'] || '').split(/,\s*/).filter(Boolean);
  assert.ok(tools.length > 0, 'allowed-tools missing');
  for (const tool of tools) {
    assert.doesNotMatch(tool, /^(Edit|Write|MultiEdit|NotebookEdit)\b/, `inbox pre-approves ${tool}`);
    const bash = tool.match(/^Bash\((.*)\)$/);
    if (!bash) {
      assert.equal(tool, 'AskUserQuestion', `unexpected tool ${tool}`);
      continue;
    }
    const verb = bash[1].match(/^factory\/run\.sh ([a-z-]+)/);
    assert.ok(verb && verb[1] in CONTRACT, `inbox pre-approves ${bash[1]}`);
  }
});

test('the inbox gives no merge, push, rebase, commit or ticket edit instructions', () => {
  const { text, body } = parse('inbox');
  const { rules, never } = sections(body);
  // No git write, host CLI or host adapter command anywhere in the file.
  assert.doesNotMatch(text, /\bgit\s+(merge|push|rebase|commit|reset|checkout|switch|restore|stash|cherry-pick|pull|fetch|tag|branch|worktree|am|apply|add|rm|mv)\b/);
  assert.doesNotMatch(text, /\b(gh|glab|tea)\s+[a-z]+/);
  assert.doesNotMatch(text, /\baz\s+repos\b/);
  assert.doesNotMatch(text, /run\.sh\s+pr\b/);
  assert.doesNotMatch(text, /\bsed\s+-i\b/);
  // Outside the Never section, no instruction to push, rebase or commit.
  assert.doesNotMatch(rules, /\b(push|pushes|rebase|rebases|commit|commits)\b/i);
  // Outside the Never section, a sentence about merging forbids it, leaves it to the person, or only shows the command.
  for (const sentence of rules.split(/(?<=[.:!?]"?)\s+|\n/).filter((s) => /merge/i.test(s))) {
    if (/\b(never|not)\b/i.test(sentence)) continue;
    assert.doesNotMatch(sentence, /\b(run|runs|execute|perform|complete|approve)\b/i, `merge instruction: ${sentence}`);
    assert.match(sentence, /\b(person|you)\s+merges?\b|\bshow\b|\bmerge command\b/i, `merge instruction: ${sentence}`);
  }
  // No direct ticket edit outside the Never section.
  for (const line of rules.split('\n')) {
    assert.doesNotMatch(line, /\b(edit|write|change|set)\b[^.]*factory\/tickets/i, `ticket edit: ${line}`);
    assert.doesNotMatch(line, /\bset\s+`?status\b/i, `status edit: ${line}`);
    assert.doesNotMatch(line, /\b(Edit|Write) tool\b/, `file tool: ${line}`);
  }
  // The Never section forbids each of them.
  for (const word of ['merge', 'push', 'rebase', 'commit', 'factory/tickets/', 'doctor --fix']) {
    assert.ok(never.includes(word), `the Never section does not name ${word}`);
  }
});

test('the inbox asks one item at a time with the advice first', () => {
  const { body } = parse('inbox');
  assert.match(body, /AskUserQuestion/);
  assert.match(body, /\(Recommended\)/);
  assert.match(body, /`needs-human`, then `review`, then `blocked`, then `cap`/);
  assert.match(body, /`cost_usd` of `budget_usd`/);
  assert.match(body, /type/i, 'no word on typed answers');
});

test('/factory:new flags untestable criteria before it writes a ticket', () => {
  const { body } = parse('new');
  for (const needle of [
    'factory/logs/doctor.json',
    'factory/config.json',
    'Criteria no agent can check',
    'browser',
    'device',
    'manual sign-off',
    'external system',
    'service the test command does not start',
    '**Keep**',
    '**Move**',
    '**Drop**',
    'status: needs-human',
    'Question:',
    'Recommended:',
    'Other options:',
    'Never write a ticket whose criteria no agent can check without saying so',
  ]) {
    assert.ok(body.includes(needle), `/factory:new does not mention: ${needle}`);
  }
  const ask = body.indexOf('Criteria no agent can check');
  const write = body.indexOf('copy `factory/tickets/_TEMPLATE.md`');
  assert.ok(ask > 0 && write > 0 && ask < write, '/factory:new must ask about flagged criteria before it writes the tickets');
});

test('ticket-splitting checks each criterion against what the environment can run', () => {
  const { body } = parse('ticket-splitting');
  assert.match(body, /^### 7\. Check what the environment can test$/m);
  for (const needle of ['factory/logs/doctor.json', 'slot_setup_command', '**A browser**', '**A device**', '**A manual sign-off**', '**An external system**', '**A service the test command does not start**', '## Criteria no agent can check']) {
    assert.ok(body.includes(needle), `ticket-splitting does not mention: ${needle}`);
  }
  const numbers = [...body.matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepEqual(numbers, numbers.map((_, i) => i + 1), 'process steps are not numbered 1 to N');
});
