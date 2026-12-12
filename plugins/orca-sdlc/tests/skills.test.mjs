import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const skillNames = readdirSync(join(root, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
const agentFiles = readdirSync(join(root, 'agents')).filter((f) => f.endsWith('.md'));
const agentNames = agentFiles.map((f) => f.replace(/\.md$/, ''));

function frontmatter(file) {
  const text = readFileSync(file, 'utf8');
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, `${relative(root, file)} has no frontmatter`);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return fields;
}

function walk(dir) {
  const files = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...walk(p));
    else files.push(p);
  }
  return files;
}

test('there are 12 agents: 7 for the build, 3 for the spec stage and 2 for discover', () => {
  assert.deepEqual(agentNames.sort(), ['architect', 'coder', 'discover-directions', 'discover-research', 'planner', 'po', 'qa', 'reviewer', 'security', 'spec-requirements', 'spec-review', 'spec-ux']);
});

test('every skill has frontmatter with name equal to its folder and a description', () => {
  for (const name of skillNames) {
    const fm = frontmatter(join(root, 'skills', name, 'SKILL.md'));
    assert.equal(fm.name, name, `skills/${name}/SKILL.md name`);
    assert.ok(fm.description && fm.description.length > 0, `skills/${name}/SKILL.md description`);
  }
});

test('every agent has frontmatter with name equal to its file, a description, tools and model', () => {
  for (const file of agentFiles) {
    const fm = frontmatter(join(root, 'agents', file));
    assert.equal(fm.name, file.replace(/\.md$/, ''), `agents/${file} name`);
    assert.ok(fm.description, `agents/${file} description`);
    assert.ok(fm.tools, `agents/${file} tools`);
    assert.ok(fm.model, `agents/${file} model`);
  }
});

test('every orca-sdlc:<name> reference names a skill folder or an agent file', () => {
  const files = [...walk(join(root, 'skills')), ...walk(join(root, 'agents'))].filter((f) => f.endsWith('.md'));
  const missing = [];
  for (const file of files) {
    for (const m of readFileSync(file, 'utf8').matchAll(/orca-sdlc:([a-z][a-z0-9-]*)/g)) {
      if (!skillNames.includes(m[1]) && !agentNames.includes(m[1])) missing.push(`${relative(root, file)}: ${m[0]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every skill listed in an agent exists as a skill folder', () => {
  for (const file of agentFiles) {
    const list = frontmatter(join(root, 'agents', file)).skills ?? '';
    for (const m of list.matchAll(/orca-sdlc:([a-z0-9-]+)/g)) assert.ok(skillNames.includes(m[1]), `${file}: ${m[0]}`);
  }
});

test('architect, planner, reviewer and po have no Edit, Write or Bash tool', () => {
  for (const name of ['architect', 'planner', 'reviewer', 'po']) {
    const tools = frontmatter(join(root, 'agents', `${name}.md`)).tools;
    assert.doesNotMatch(tools, /\b(Edit|Write|Bash)\b/, `${name} tools: ${tools}`);
  }
});

test('only the coder has the Edit tool', () => {
  for (const file of agentFiles) {
    const hasEdit = /\bEdit\b/.test(frontmatter(join(root, 'agents', file)).tools);
    assert.equal(hasEdit, file === 'coder.md', `${file}`);
  }
});

test('no file outside skills/audit/security-audit/ carries a term of the old line', () => {
  const banned = /factory\/|FACTORY_|run\.sh|\/factory:|usage\.sh|local_mode/;
  const skip = join(root, 'skills', 'audit', 'security-audit');
  const hits = [];
  for (const file of walk(root)) {
    if (file.startsWith(skip) || file.includes(`${join(root, 'tests')}`) || file.includes(`${join(root, 'licenses')}`)) continue;
    if (/\.(png|jpg|gif|ico|woff2?)$/.test(file) || statSync(file).size > 2_000_000) continue;
    const text = readFileSync(file, 'utf8');
    if (banned.test(text)) hits.push(relative(root, file));
  }
  assert.deepEqual(hits, []);
});

test('the coordinator names each agent or one of its skills', () => {
  const text = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  for (const file of agentFiles) {
    const name = file.replace(/\.md$/, '');
    const skills = [...(frontmatter(join(root, 'agents', file)).skills ?? '').matchAll(/orca-sdlc:([a-z0-9-]+)/g)].map((m) => m[1]).filter((s) => skillNames.includes(s));
    const named = text.includes(`orca-sdlc:${name}`) || text.includes(`agent-<KEY>`) && name === 'coder' || skills.some((s) => text.includes(s));
    assert.ok(named, `the coordinator names neither ${name} nor one of its skills`);
  }
});

test('the coordinator and batch name story-check.mjs, and the script exists', () => {
  assert.ok(existsSync(join(root, 'templates', 'story-check.mjs')), 'templates/story-check.mjs exists');
  const call = 'node "${CLAUDE_PLUGIN_ROOT}/templates/story-check.mjs"';
  const coordinator = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  assert.ok(coordinator.includes(call), 'the coordinator names the story-check.mjs call');
  for (const flags of ['--to qc-gate --action gate-round', '--to pr-open --action merge-gate --head', '--to merged', '--to done', '--to running --reset-loops']) {
    assert.ok(coordinator.includes(`story-check ${flags}`), `the coordinator names story-check ${flags}`);
  }
  const batch = readFileSync(join(root, 'skills', 'batch', 'SKILL.md'), 'utf8');
  assert.ok(batch.includes(call), 'batch names the story-check.mjs call');
  assert.match(batch, /--action start --stories-dir \.agent-out --limit/);
});

test('the coordinator and batch name story-next.mjs, and the script exists', () => {
  assert.ok(existsSync(join(root, 'templates', 'story-next.mjs')), 'templates/story-next.mjs exists');
  const call = 'node "${CLAUDE_PLUGIN_ROOT}/templates/story-next.mjs"';
  const coordinator = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  assert.ok(coordinator.includes(`${call} .agent-out/<KEY>/story.md`), 'the coordinator names the story-next.mjs call');
  for (const flag of ['--pr-state', '--pr-head', '--base-moved', '--alive', 'orca orchestration worker-list']) {
    assert.ok(coordinator.includes(flag), `the coordinator names ${flag}`);
  }
  const batch = readFileSync(join(root, 'skills', 'batch', 'SKILL.md'), 'utf8');
  assert.ok(batch.includes(`${call} --batch .agent-out --among`), 'batch names the story-next.mjs --batch call');
  assert.match(batch, /\.agent-out\/batch-<run>\.md/);
});

test('every step id of the sequence script has a row in the coordinator reference', () => {
  const coordinator = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  const script = readFileSync(join(root, 'templates', 'story-next.mjs'), 'utf8');
  const kinds = [...script.matchAll(/^    case '([a-z-]+)':/gm)].map((m) => m[1]);
  assert.equal(kinds.length, 14);
  for (const kind of kinds) {
    assert.match(coordinator, new RegExp(`^### ${kind}$`, 'm'), `reference section for ${kind}`);
    assert.match(coordinator, new RegExp(`^\\| \`${kind}(-<[kN]>)?\` \\|`, 'm'), `reference row for ${kind}`);
  }
});

test('the Steps section is in the template and in story-format, and every spec carries the report line', () => {
  assert.match(readFileSync(join(root, 'templates', 'story.md'), 'utf8'), /^## Steps$/m);
  const format = readFileSync(join(root, 'skills', 'story-format', 'SKILL.md'), 'utf8');
  assert.match(format, /^## Steps$/m);
  assert.ok(format.includes('- <step id> started <UTC time> [dispatch <id>]'));
  assert.ok(format.includes('- <step id> completed <UTC time> [<result path>]'));
  const report = 'return at most 300 words plus that path in worker_done';
  assert.ok(readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8').includes(report), 'coordinator');
  // Build agents run inside Orca workers and report through worker_done; the spec agents run as plain subagents of the specify chat.
  for (const file of agentFiles.filter((f) => !f.startsWith('spec-') && !f.startsWith('discover-'))) assert.ok(readFileSync(join(root, 'agents', file), 'utf8').includes('at most 300 words plus that path in worker_done') || readFileSync(join(root, 'agents', file), 'utf8').includes('round block in full in worker_done'), file);
  for (const file of agentFiles.filter((f) => f.startsWith('spec-') || f.startsWith('discover-'))) assert.match(readFileSync(join(root, 'agents', file), 'utf8'), /at most [23]00 words/, file);
});

test('the round format carries the Head line in the template and in story-format', () => {
  for (const file of [join(root, 'templates', 'story.md'), join(root, 'skills', 'story-format', 'SKILL.md')]) {
    assert.match(readFileSync(file, 'utf8'), /### Round 1\nHead: \S+/, relative(root, file));
  }
});

test('the round block carries the ci line after po in the template and in story-format', () => {
  for (const file of [join(root, 'templates', 'story.md'), join(root, 'skills', 'story-format', 'SKILL.md')]) {
    assert.match(readFileSync(file, 'utf8'), /- po: ACCEPT \| REJECT\n- ci: PASS \| FAIL \| NONE\n/, relative(root, file));
  }
  assert.match(readFileSync(join(root, 'skills', 'story-format', 'SKILL.md'), 'utf8'), /`SKIPPED`[^\n]*`ci: FAIL`/);
});

test('the gate spec fails fast and the merge gate names the next step', () => {
  const text = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  for (const part of ['gh pr view <number> --json mergeable,mergeStateStatus,headRefOid', '`SKIPPED`', '`- ci: FAIL`', '`[ci] blocker`', 'git merge-base --is-ancestor <base> origin/agent/<KEY>-<slug>', 'Merge PR <number> on the host; I continue when it is merged', 'gh pr view <number> --json state,mergedAt']) {
    assert.ok(text.includes(part), `the coordinator names ${part}`);
  }
});

test('the qa run phase runs the lint command', () => {
  const text = readFileSync(join(root, 'skills', 'criteria-testing', 'SKILL.md'), 'utf8');
  assert.match(text.slice(text.indexOf('## Run phase')), /Run the lint command/);
});

test('hooks.json parses and points at an existing executable script', () => {
  const hooks = JSON.parse(readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'));
  const commands = Object.values(hooks.hooks).flat().flatMap((g) => g.hooks.map((h) => h.command));
  assert.ok(commands.length > 0);
  for (const c of commands) {
    const path = c.replace(/"/g, '').replace('${CLAUDE_PLUGIN_ROOT}', root);
    assert.ok(existsSync(path), `${path} exists`);
    accessSync(path, constants.X_OK);
  }
});

test('plugin.json has version 1.6.0', () => {
  const plugin = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(plugin.version, '1.6.0');
  assert.equal(plugin.name, 'orca-sdlc');
});

// 1.1.0: UI note, cleanup, cost, dispatch and watchdog

const read = (...parts) => readFileSync(join(root, ...parts), 'utf8');

test('the UI note is in the template, story-format, the coordinator, the planner and the qa method', () => {
  assert.match(read('templates', 'story.md'), /^## UI note$/m);
  assert.match(read('skills', 'story-format', 'SKILL.md'), /^## UI note$/m);
  const coordinator = read('skills', 'sdlc-coordinator', 'SKILL.md');
  for (const part of ['orca-sdlc:ui-ux-pro-max', '`## UI note`', 'DESIGN.md', 'proposes nothing that departs from them', 'Accessibility checks']) assert.ok(coordinator.includes(part), `the coordinator names ${part}`);
  assert.match(read('agents', 'planner.md'), /plan to the UI note/);
  const qa = read('skills', 'criteria-testing', 'SKILL.md');
  for (const part of ['orca skills get orca-cli --reference references/browser.md', 'orca screenshot --page <id> --json', '`## UI note`', 'screenshot <absolute path>']) assert.ok(qa.includes(part), `criteria-testing names ${part}`);
  assert.match(read('agents', 'qa.md'), /screenshot <absolute path>/);
});

test('the browser pass runs only after reviewer, security and qa pass in the round', () => {
  const qa = read('skills', 'criteria-testing', 'SKILL.md');
  for (const part of ['Web UI (browser pass)', 'only after reviewer, security and your first launch all returned PASS', '`browser pending`', 'run no test command again']) assert.ok(qa.includes(part), `criteria-testing names ${part}`);
  const coordinator = read('skills', 'sdlc-coordinator', 'SKILL.md');
  for (const part of ['Launch qa first without the browser pass', 'Only when reviewer, security and qa all return PASS', 'launch no browser pass']) assert.ok(coordinator.includes(part), `the coordinator names ${part}`);
  assert.match(read('agents', 'qa.md'), /browser pending/);
  assert.match(read('skills', 'story-format', 'SKILL.md'), /a passed round never does/);
});

test('the cleanup, cost and stall scripts exist and the skills call them with their real flags', () => {
  for (const name of ['story-cleanup.mjs', 'story-cost.mjs']) assert.ok(existsSync(join(root, 'templates', name)), name);
  const coordinator = read('skills', 'sdlc-coordinator', 'SKILL.md');
  assert.ok(coordinator.includes('orca worktree list --json | node "${CLAUDE_PLUGIN_ROOT}/templates/story-cleanup.mjs" .agent-out/<KEY>/story.md --worktrees -'));
  assert.ok(coordinator.includes('node "${CLAUDE_PLUGIN_ROOT}/templates/story-cost.mjs" .agent-out/<KEY>/story.md --track-log .agent-out/track-log.csv --transcripts'));
  assert.ok(read('skills', 'batch', 'SKILL.md').includes('templates/story-cost.mjs" --batch .agent-out --among'));
  const watchdog = read('skills', 'watchdog', 'SKILL.md');
  assert.ok(watchdog.includes('orca orchestration worker-list --json --limit 100 | node "${CLAUDE_PLUGIN_ROOT}/templates/story-next.mjs" --stalls .agent-out --workers -'));
  for (const part of ['orca automations create --name "orca-sdlc watchdog"', '--precheck', 'orca orchestration send --to run:<run id>', 'orca orchestration run-use --id <run id>']) assert.ok(watchdog.includes(part), `watchdog names ${part}`);
});

test('dispatch creates one automation, keeps the story file as the lock and leaves the merge to the person', () => {
  const text = read('skills', 'dispatch', 'SKILL.md');
  for (const part of ['orca automations create --name "orca-sdlc dispatch"', '--workspace "path:', '--precheck', 'gh issue list -R <owner>/<repo> --label <label> --state open', 'glab issue list', 'orca jira search', 'orca-sdlc:batch', 'orca-sdlc:story-splitting', 'Definition of Ready', 'in any status but `ready`', '--disabled']) assert.ok(text.includes(part), `dispatch names ${part}`);
  assert.match(read('skills', 'batch', 'SKILL.md'), /When `orca-sdlc:dispatch` started this batch[^\n]*go on without the yes/);
});

test('no skill or agent text tells an agent to merge, except the autonomous merge behind story-check --action auto-merge', () => {
  const hits = [];
  for (const file of [...walk(join(root, 'skills')), ...walk(join(root, 'agents'))].filter((f) => f.endsWith('.md') && !f.includes(join('skills', 'audit', 'security-audit')))) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/\b(gh pr merge|glab mr merge)\b/.test(line) && !/\b(never|no|not)\b/i.test(line) && !/story-check --action auto-merge/.test(line)) hits.push(`${relative(root, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
  for (const name of ['dispatch', 'watchdog', 'batch', 'sdlc-coordinator']) assert.match(read('skills', name, 'SKILL.md'), /never merge/i, name);
});

test('the README has the sections of 1.1.0', () => {
  const text = read('README.md');
  for (const heading of ['## When a run stalls', '## Automatic dispatch', '## Cleanup after the merge', '## Cost and tokens']) assert.ok(text.includes(`\n${heading}\n`), heading);
  assert.match(text, /cost: no source/);
});

test('ponytail is wired to the coder: agent skills, procedure, code spec, licence and sources', () => {
  const coder = frontmatter(join(root, 'agents', 'coder.md'));
  assert.match(coder.skills, /orca-sdlc:ponytail/);
  const coderText = readFileSync(join(root, 'agents', 'coder.md'), 'utf8');
  assert.match(coderText, /smallest complete one with `ponytail` at the full level/);
  const coordinator = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  assert.match(coordinator, /Load and follow `orca-sdlc:test-first-coding`, `orca-sdlc:ponytail`/);
  const skill = readFileSync(join(root, 'skills', 'ponytail', 'SKILL.md'), 'utf8');
  for (const part of ['## In orca-sdlc', '## Provenance', '96608e078b2d5ea607c5c3b8b5a54d1c1fba6846', 'licenses/dietrichgebert-ponytail-LICENSE']) assert.ok(skill.includes(part), part);
  assert.ok(existsSync(join(root, 'licenses', 'dietrichgebert-ponytail-LICENSE')));
  const sources = readFileSync(join(root, 'SOURCES.md'), 'utf8');
  assert.match(sources, /\| ponytail \| https:\/\/github\.com\/DietrichGebert\/ponytail \|/);
  for (const name of ['architect', 'planner', 'qa', 'reviewer', 'security', 'po']) {
    assert.doesNotMatch(frontmatter(join(root, 'agents', `${name}.md`)).skills ?? '', /ponytail/, `${name} does not load ponytail`);
  }
});

test('init turns attribution off, and the hook that enforces it is registered', () => {
  const init = readFileSync(join(root, 'skills', 'init', 'SKILL.md'), 'utf8');
  assert.ok(init.includes('"attribution": {"commit": "", "pr": ""}'));
  assert.match(init, /Add the attribution setting of Step 3 item 8 when it is missing/);
  const hooks = readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8');
  assert.ok(hooks.includes('hooks/orca-no-attribution.sh'));
});

test('story-splitting and batch run the wave preview, and the script exists', () => {
  assert.ok(existsSync(join(root, 'templates', 'waves.mjs')));
  const split = readFileSync(join(root, 'skills', 'story-splitting', 'SKILL.md'), 'utf8');
  for (const part of ['### 9a. Check the waves', 'templates/waves.mjs', 'prefactor story first that splits it by area', 'Split at the contract']) assert.ok(split.includes(part), part);
  const batch = readFileSync(join(root, 'skills', 'batch', 'SKILL.md'), 'utf8');
  assert.ok(batch.includes('templates/waves.mjs" .agent-out --limit <N>'));
});

test('specify runs the three spec agents, writes only after approval and prints the batch prompt', () => {
  const skill = readFileSync(join(root, 'skills', 'specify', 'SKILL.md'), 'utf8');
  for (const part of ['orca-sdlc:spec-requirements', 'orca-sdlc:spec-ux', 'orca-sdlc:spec-review', 'docs/specs/<slug>.md', 'docs/tickets/<KEY>-<slug>.md', 'On approval write', 'Use the orca-sdlc batch skill.', 'No Orca run', '.agent-out/specify/<slug>/']) assert.ok(skill.includes(part), part);
  const review = frontmatter(join(root, 'agents', 'spec-review.md'));
  assert.doesNotMatch(review.tools, /\b(Write|Edit)\b/, 'spec-review writes nothing');
  for (const name of ['spec-requirements', 'spec-ux']) {
    const text = readFileSync(join(root, 'agents', `${name}.md`), 'utf8');
    assert.match(text, /\.agent-out\/specify\//, `${name} writes drafts under .agent-out/specify/`);
  }
  assert.match(readFileSync(join(root, 'agents', 'spec-requirements.md'), 'utf8'), /templates\/waves\.mjs/);
  assert.match(frontmatter(join(root, 'agents', 'spec-ux.md')).skills, /orca-sdlc:ui-ux-pro-max/);
});

test('discover runs research and three directions, publishes as the only writer, and specify reuses it', () => {
  const skill = readFileSync(join(root, 'skills', 'discover', 'SKILL.md'), 'utf8');
  for (const part of ['orca-sdlc:discover-research', 'Launch three `orca-sdlc:discover-directions` agents in one message', 'You are the only writer of the canvas', 'templates/screens.mjs\" dc', 'Client material stays local', 'docs/discovery/<slug>.md', 'you may publish only what you have read', '--images .agent-out/discover/<slug>/images.json']) assert.ok(skill.includes(part), part);
  const directions = readFileSync(join(root, 'agents', 'discover-directions.md'), 'utf8');
  assert.match(directions, /publish nothing: the skill renders the previews of all three directions and alone writes the canvas/);
  assert.match(frontmatter(join(root, 'agents', 'discover-research.md')).tools, /WebSearch, WebFetch/);
  const specify = readFileSync(join(root, 'skills', 'specify', 'SKILL.md'), 'utf8');
  for (const part of ['Discover switch', 'Never ask again what `docs/discovery/` already decided', '--page final --page-name Final --merge', 'docs/design/screens/<flow>/']) assert.ok(specify.includes(part), part);
  assert.match(readFileSync(join(root, 'agents', 'spec-ux.md'), 'utf8'), /build from it and redraw nothing/);
  assert.match(readFileSync(join(root, 'agents', 'spec-review.md'), 'utf8'), /8\. No rework/);
});

test('specify asks about discover only for a new product or a redesign; an existing UI is the design', () => {
  const specify = readFileSync(join(root, 'skills', 'specify', 'SKILL.md'), 'utf8');
  assert.match(specify, /when the project has no UI yet \(a new product\) or the request asks for a redesign or a new look/);
  assert.match(specify, /A project whose UI exists, in code or on a Claude Design canvas the user names, gets no question/);
  assert.match(readFileSync(join(root, 'agents', 'spec-ux.md'), 'utf8'), /first record that UI as `DESIGN\.md` from the shipped screens/);
});

test('screens are desktop by default; discover and spec-ux draw a phone screen only when asked', () => {
  const skill = readFileSync(join(root, 'skills', 'discover', 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('Phone screens are optional: draw them only when the user asks for a phone or mobile view'));
  assert.ok(skill.includes('recommended: no, desktop only'));
  assert.doesNotMatch(skill, /main screen on desktop and on a phone/);
  assert.ok(readFileSync(join(root, 'agents', 'discover-directions.md'), 'utf8').includes('only when the brief or the answers ask for phone screens'));
  const ux = readFileSync(join(root, 'agents', 'spec-ux.md'), 'utf8');
  assert.ok(ux.includes('Draw phone screens (`390,844`) only when the product spec or the user asks for them'));
  assert.doesNotMatch(ux, /or `390,844` for a phone\)/);
});

test('design-critique, spec-clarify and spec-analyze are wired, with provenance, licences and sources', () => {
  const wired = [['discover-directions', 'design-critique'], ['spec-ux', 'design-critique'], ['spec-review', 'design-critique'], ['spec-review', 'spec-analyze'], ['spec-requirements', 'spec-clarify']];
  for (const [agent, skill] of wired) assert.match(frontmatter(join(root, 'agents', `${agent}.md`)).skills, new RegExp(`orca-sdlc:${skill}\\b`), `${agent} loads ${skill}`);
  for (const agent of ['discover-directions', 'spec-ux', 'spec-review']) assert.ok(readFileSync(join(root, 'agents', `${agent}.md`), 'utf8').includes('templates/screens.mjs" check'), `${agent} runs the design check`);
  const sources = readFileSync(join(root, 'SOURCES.md'), 'utf8');
  const origin = {
    'design-critique': ['https://github.com/pbakaus/impeccable', 'b1f13fb119aae2a19c84545bc2f57d71c6cd2a20', 'licenses/pbakaus-impeccable-LICENSE'],
    'spec-clarify': ['https://github.com/github/spec-kit', '425e9b14305d3e19547f36b9371c849c96fe6a74', 'licenses/github-spec-kit-LICENSE'],
    'spec-analyze': ['https://github.com/github/spec-kit', '425e9b14305d3e19547f36b9371c849c96fe6a74', 'licenses/github-spec-kit-LICENSE'],
  };
  for (const [skill, [repo, commit, licence]] of Object.entries(origin)) {
    const text = readFileSync(join(root, 'skills', skill, 'SKILL.md'), 'utf8');
    for (const part of ['## Provenance', repo, commit, licence]) assert.ok(text.includes(part), `${skill}: ${part}`);
    assert.ok(existsSync(join(root, licence)), licence);
    assert.ok(sources.includes(`| ${skill} | ${repo} |`), `SOURCES.md row for ${skill}`);
  }
  const clarify = readFileSync(join(root, 'skills', 'spec-clarify', 'SKILL.md'), 'utf8');
  assert.match(clarify, /at most 5 questions/i);
  assert.match(clarify, /\(assumed\)/);
  assert.match(clarify, /leaves to a person, such as editing an existing test or adding a dependency, is always one of the questions and never an assumption/);
  const specify = readFileSync(join(root, 'skills', 'specify', 'SKILL.md'), 'utf8');
  assert.match(specify, /\(user \| recommended \| discover \| assumed\)/);
  assert.match(specify, /at most 5/);
  const review = readFileSync(join(root, 'agents', 'spec-review.md'), 'utf8');
  for (const part of ['10. Consistency', '11. Design quality']) assert.ok(review.includes(part), part);
  assert.match(readFileSync(join(root, 'agents', 'spec-requirements.md'), 'utf8'), /spec-clarify/);
});

test('the autonomous flag is documented where each actor reads it', () => {
  const batch = readFileSync(join(root, 'skills', 'batch', 'SKILL.md'), 'utf8');
  for (const part of ['## Autonomous run', '`Autonomous: on`', '`Max stories: <N>`', 'autonomous-report.md', 'Never merge it']) assert.ok(batch.includes(part), part);
  const coordinator = readFileSync(join(root, 'skills', 'sdlc-coordinator', 'SKILL.md'), 'utf8');
  for (const part of ['story-check --action auto-merge', 'gh pr merge <number> --squash --match-head-commit <head>', '[auto]']) assert.ok(coordinator.includes(part), part);
  const format = readFileSync(join(root, 'skills', 'story-format', 'SKILL.md'), 'utf8');
  assert.match(format, /`autonomous` is `off` \(default\), `on` or `full`/);
  const hooks = readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8');
  assert.ok(hooks.includes('hooks/orca-merge-guard.sh'));
  assert.match(readFileSync(join(root, 'templates', 'story.md'), 'utf8'), /^autonomous: off$/m);
  assert.ok(readFileSync(join(root, 'skills', 'specify', 'SKILL.md'), 'utf8').includes('the user adds `Autonomous: on`'));
});
