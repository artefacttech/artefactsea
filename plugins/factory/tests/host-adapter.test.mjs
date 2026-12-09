import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { PASSWORD, USER, startServer } from './fixtures/fake-host.mjs';
import { recordGate } from './fixtures/factory-project.mjs';

// The suite must not show notifications on the machine that runs it. A test that checks them sets FACTORY_NOTIFY_LOG.
process.env.FACTORY_DESKTOP_NOTIFY ??= 'off';
const plugin = join(import.meta.dirname, '..');
// No test may hang: each test and each run.sh call has a hard timeout.
const test = (name, fn) => nodeTest(name, { timeout: 120000 }, fn);
const CALL_MS = 60000;
const fakeHost = join(import.meta.dirname, 'fixtures', 'fake-host.mjs');
const HELPER = `!f() { test "$1" = get && printf 'username=${USER}\\npassword=${PASSWORD}\\n'; }; f`;

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: isolated() });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// No global or system git config: the credential comes only from the project's own helper.
const isolated = (env = {}) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env });

// A project with factory/run.sh and a config for one git host. The remote is never contacted.
function project({ gitHost, gitHostUrl = '', remote, helper = HELPER, web = '', prs = [], comments = [] }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'factory-host-')));
  const home = join(base, 'pilot');
  const bin = join(base, 'bin');
  mkdirSync(join(home, 'factory/tickets'), { recursive: true });
  mkdirSync(bin);
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'config', 'user.email', 'factory@example.com');
  git(home, 'config', 'user.name', 'factory test');
  git(home, 'remote', 'add', 'origin', remote);
  // git fetch and push on origin go to a missing local path, so no test touches the network.
  git(home, 'config', `url.${join(base, 'nowhere.git')}.insteadOf`, remote);
  if (helper) git(home, 'config', 'credential.helper', helper);
  const config = JSON.parse(readFileSync(join(plugin, 'templates/config.json'), 'utf8'));
  Object.assign(config, { git_host: gitHost, git_host_url: gitHostUrl, default_branch: 'main' });
  writeFileSync(join(home, 'factory/config.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(home, 'factory/run.sh'), readFileSync(join(plugin, 'templates/run.sh'), 'utf8').replace('{{VERSION}}', 'test'));
  copyFileSync(join(plugin, 'templates/confine.mjs'), join(home, 'factory/confine.mjs'));
  chmodSync(join(home, 'factory/run.sh'), 0o755);
  for (const cli of ['gh', 'glab', 'az']) {
    writeFileSync(join(bin, cli), `#!/bin/sh\nexec "${process.execPath}" "${fakeHost}" ${cli} "$@"\n`);
    chmodSync(join(bin, cli), 0o755);
  }
  const state = join(base, 'host-state.json');
  writeFileSync(state, JSON.stringify({ web, prs, comments, calls: [] }));
  writeFileSync(join(base, 'body.md'), '## Summary\nAdds the date filter.\n\n---\n- [x] AC1\n');
  return { base, home, bin, state, body: join(base, 'body.md') };
}

const env = (p, extra = {}) => isolated({ PATH: `${p.bin}:${process.env.PATH}`, FAKE_HOST_STATE: p.state, FACTORY_TICKET: '', FACTORY_LOCAL: '', ...extra });

function factorySync(p, args, extra) {
  return spawnSync(join(p.home, 'factory/run.sh'), args, { cwd: p.home, encoding: 'utf8', env: env(p, extra), timeout: CALL_MS, killSignal: 'SIGKILL' });
}

// The REST fakes run in this process, so run.sh must not block the event loop.
function factory(p, args, extra) {
  return new Promise((done) => {
    const child = spawn(join(p.home, 'factory/run.sh'), args, { cwd: p.home, env: env(p, extra) });
    const deadline = setTimeout(() => child.kill('SIGKILL'), CALL_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => {
      clearTimeout(deadline);
      done({ status, stdout, stderr });
    });
  });
}

const hostState = (p) => JSON.parse(readFileSync(p.state, 'utf8'));
const ci = (n, name) => `https://ci.example/${n}/${name}`;
const PRS = [
  { number: 1, branch: 'factory/T-001', base: 'main', state: 'MERGED', title: 'T-001: one' },
  { number: 2, branch: 'factory/T-002', base: 'main', state: 'CLOSED', title: 'T-002: two' },
  {
    number: 3,
    branch: 'factory/T-002',
    base: 'main',
    state: 'OPEN',
    title: 'T-002: two again',
    mergeable: true,
    checks: [
      { name: 'unit', outcome: 'pass', url: ci(3, 'unit') },
      { name: 'docs', outcome: 'skip', url: ci(3, 'docs') },
    ],
  },
  { number: 4, branch: 'factory/T-004', base: 'main', state: 'CLOSED', title: 'T-004: four' },
  // PR 5 is the one the create test opens.
  {
    number: 6,
    branch: 'factory/T-006',
    base: 'main',
    state: 'OPEN',
    title: 'T-006: a red PR with a conflict',
    mergeable: false,
    checks: [
      { name: 'unit', outcome: 'fail', url: ci(6, 'unit') },
      { name: 'lint', outcome: 'pass', url: ci(6, 'lint') },
    ],
  },
  { number: 7, branch: 'factory/T-007', base: 'main', state: 'OPEN', title: 'T-007: checks still run', mergeable: null, checks: [{ name: 'unit', outcome: 'pending', url: ci(7, 'unit') }] },
  { number: 8, branch: 'factory/T-008', base: 'main', state: 'OPEN', title: 'T-008: no CI', mergeable: true, checks: [] },
];
const COMMENTS = [
  { id: 31, pr: 3, author: 'alice', path: 'src/app.js', line: 12, body: 'Use a constant here.' },
  { id: 32, pr: 3, author: 'bob', body: 'Please add a test for an empty list.' },
  { id: 61, pr: 6, author: 'dave', path: 'src/x.js', line: 5, body: 'Rename this variable.' },
  { id: 62, pr: 6, author: 'erin', path: 'src/y.js', line: 2, body: 'Fixed in the last push.', resolved: true },
];

// One entry per adapter. remote and gitHostUrl may use PORT, the fake REST server's port.
// failedUrl: the link pr checks gives for the failed check of PR 6. Azure links the build of the policy evaluation.
// unknownMergeable: what pr view says for PR 7. Gitea's mergeable is a plain boolean, so it cannot say "unknown".
const HOSTS = [
  { name: 'github', gitHost: 'github', remote: 'git@github.com:acme/pilot.git', web: 'https://github.com/acme/pilot', pr: (n) => `https://github.com/acme/pilot/pull/${n}` },
  { name: 'gitlab self-hosted', gitHost: 'gitlab', gitHostUrl: 'https://gitlab.acme.io', remote: 'https://gitlab.acme.io/group/sub/pilot.git', web: 'https://gitlab.acme.io/group/sub/pilot', pr: (n) => `https://gitlab.acme.io/group/sub/pilot/-/merge_requests/${n}` },
  {
    name: 'azure',
    gitHost: 'azure',
    remote: 'https://acme@dev.azure.com/acme/Pilot%20Team/_git/pilot',
    web: 'https://dev.azure.com/acme/Pilot%20Team/_git/pilot',
    pr: (n) => `https://dev.azure.com/acme/Pilot%20Team/_git/pilot/pullrequest/${n}`,
    failedUrl: 'https://dev.azure.com/acme/Pilot%20Team/_build/results?buildId=600',
  },
  { name: 'bitbucket cloud', gitHost: 'bitbucket', rest: true, remote: 'https://factory-bot@bitbucket.org/acme/pilot.git', web: 'https://bitbucket.org/acme/pilot', pr: (n) => `https://bitbucket.org/acme/pilot/pull-requests/${n}`, env: (port) => ({ FACTORY_BITBUCKET_API: `http://127.0.0.1:${port}/2.0` }) },
  { name: 'bitbucket data center', gitHost: 'bitbucket', rest: true, remote: 'http://127.0.0.1:PORT/scm/prj/pilot.git', web: 'http://127.0.0.1:PORT/projects/PRJ/repos/pilot', pr: (n) => `http://127.0.0.1:PORT/projects/PRJ/repos/pilot/pull-requests/${n}/overview` },
  { name: 'gitea', gitHost: 'gitea', rest: true, gitHostUrl: 'http://127.0.0.1:PORT', remote: 'git@127.0.0.1:acme/pilot.git', web: 'http://127.0.0.1:PORT/acme/pilot', pr: (n) => `http://127.0.0.1:PORT/acme/pilot/pulls/${n}`, unknownMergeable: false },
];

async function withHost(host, body) {
  const server = host.rest ? await startServer() : null;
  const port = server?.port ?? 0;
  const fill = (s) => String(s ?? '').replaceAll('PORT', port);
  const p = project({ gitHost: host.gitHost, gitHostUrl: fill(host.gitHostUrl), remote: fill(host.remote), web: fill(host.web), prs: structuredClone(PRS), comments: COMMENTS });
  server?.use(p.state);
  try {
    await body(p, { pr: (n) => fill(host.pr(n)), extra: host.env ? host.env(port) : {} });
  } finally {
    await server?.close();
  }
}

for (const host of HOSTS) {
  test(`${host.name}: view reads OPEN, MERGED and CLOSED, and exits 1 with no output when there is no PR`, async () => {
    await withHost(host, async (p, { pr, extra }) => {
      const view = async (arg) => {
        const r = await factory(p, ['pr', 'view', arg], extra);
        return r.status === 0 ? JSON.parse(r.stdout) : r;
      };
      assert.deepEqual(await view('factory/T-001'), { url: pr(1), state: 'MERGED', number: 1, mergeable: null });
      assert.deepEqual(await view('factory/T-004'), { url: pr(4), state: 'CLOSED', number: 4, mergeable: null });
      assert.deepEqual(await view('factory/T-002'), { url: pr(3), state: 'OPEN', number: 3, mergeable: true }, 'an open PR wins over a closed one on the same branch');
      assert.deepEqual(await view(pr(2)), { url: pr(2), state: 'CLOSED', number: 2, mergeable: null }, 'a PR URL selects that PR');
      const none = await view('factory/T-009');
      assert.equal(none.status, 1, none.stderr);
      assert.equal(none.stdout, '');
    });
  });

  test(`${host.name}: create opens a PR and prints its URL, and a second create returns the open PR`, async () => {
    await withHost(host, async (p, { pr, extra }) => {
      const args = ['pr', 'create', '--base', 'main', '--head', 'factory/T-005', '--title', 'T-005: add the date filter', '--body-file', p.body];
      const r = await factory(p, args, extra);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), pr(9));
      const created = hostState(p).prs.find((x) => x.number === 9);
      assert.deepEqual([created.branch, created.base, created.title], ['factory/T-005', 'main', 'T-005: add the date filter']);
      assert.match(created.body, /^## Summary\nAdds the date filter\.\n\n\\?---\n- \[x\] AC1/);
      const again = await factory(p, args, extra);
      assert.equal(again.stdout.trim(), pr(9));
      assert.equal(hostState(p).prs.length, PRS.length + 1, 'no second PR for one branch');
    });
  });

  test(`${host.name}: comments prints the author, file:line for inline comments, and the body`, async () => {
    await withHost(host, async (p, { extra }) => {
      const r = await factory(p, ['pr', 'comments', 'factory/T-002'], extra);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^\[alice\] src\/app\.js:12\nUse a constant here\.$/m);
      assert.match(r.stdout, /^\[bob\]\nPlease add a test for an empty list\.$/m);
      assert.doesNotMatch(r.stdout, /added 1 commit|voted 10|deleted text/, 'system notes and deleted comments are left out');
      const none = await factory(p, ['pr', 'comments', 'factory/T-009'], extra);
      assert.equal(none.status, 1);
    });
  });

  test(`${host.name}: view reports a conflict as mergeable false, and checks prints the CI state of the PR head`, async () => {
    await withHost(host, async (p, { pr, extra }) => {
      const json = async (args) => {
        const r = await factory(p, args, extra);
        assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
        return JSON.parse(r.stdout);
      };
      assert.equal((await json(['pr', 'view', 'factory/T-006'])).mergeable, false);
      assert.equal((await json(['pr', 'view', pr(7)])).mergeable, host.unknownMergeable ?? null, 'still being computed');
      assert.deepEqual(await json(['pr', 'checks', 'factory/T-006']), { state: 'FAILURE', failed: [{ name: 'unit', url: host.failedUrl ?? ci(6, 'unit') }] });
      assert.deepEqual(await json(['pr', 'checks', 'factory/T-007']), { state: 'PENDING', failed: [] });
      assert.deepEqual(await json(['pr', 'checks', 'factory/T-002']), { state: 'SUCCESS', failed: [] });
      assert.deepEqual(await json(['pr', 'checks', pr(8)]), { state: 'NONE', failed: [] }, 'a head without checks');
      const none = await factory(p, ['pr', 'checks', 'factory/T-009'], extra);
      assert.equal(none.status, 1, 'no PR is exit 1');
    });
  });

  test(`${host.name}: a host failure is exit 2, not "no PR"`, async () => {
    await withHost(host, async (p, { extra }) => {
      writeFileSync(p.state, JSON.stringify({ ...hostState(p), down: true }));
      for (const verb of ['view', 'checks', 'comments']) {
        const r = await factory(p, ['pr', verb, 'factory/T-002'], extra);
        assert.equal(r.status, 2, `${verb}: ${r.stderr}`);
        assert.match(r.stderr, /^factory\/run\.sh pr: /);
      }
    });
  });

  test(`${host.name}: the watcher writes the failed check and the unresolved comment of an open PR into the ticket`, async () => {
    await withHost(host, async (p, { pr, extra }) => {
      ticket(p, 'T-006', { status: 'pr-open', pr: pr(6), loop_count: '2' });
      const r = await factory(p, ['watch', '--once'], { ...extra, FACTORY_WATCH_SECONDS: '1' });
      assert.equal(r.status, 0, r.stderr);
      const text = readFileSync(join(p.home, 'factory/tickets/T-006.md'), 'utf8');
      const round = /\n## PR feedback\n([^]*?)(?=\n## )/.exec(text)[1];
      assert.match(round, /^### Feedback round 1, \S+\n/);
      assert.ok(round.includes(`- CI: unit failed. Log: ${host.failedUrl ?? ci(6, 'unit')}\n- Comment [dave] src/x.js:5: Rename this variable.`), round);
      assert.doesNotMatch(round, /Fixed in the last push/, 'a resolved comment is not feedback');
      assert.match(text, /^loop_count: 3$/m, 'the round counts as a failed round');
      assert.match(text, /^status: needs-human$/m, 'the third failed round stops the ticket');
      assert.match(text, /^ci: red$/m);
    });
  });
}

test('the CLI adapters pass the repository and the host to gh, glab and az', async () => {
  await withHost(HOSTS[0], async (p) => {
    await factory(p, ['pr', 'view', 'factory/T-001']);
    const [call] = hostState(p).calls;
    assert.deepEqual(call.args.slice(0, 3), ['pr', 'list', '--repo=github.com/acme/pilot']);
    assert.equal(call.env.GH_HOST, 'github.com');
    assert.equal(call.env.GH_PROMPT_DISABLED, '1');
  });
  await withHost(HOSTS[1], async (p) => {
    await factory(p, ['pr', 'view', 'factory/T-001']);
    const [call] = hostState(p).calls;
    assert.deepEqual(call.args, ['api', '--hostname=gitlab.acme.io', 'projects/group%2Fsub%2Fpilot/merge_requests?source_branch=factory%2FT-001&state=all&per_page=100']);
    assert.equal(call.env.GITLAB_HOST, 'gitlab.acme.io');
  });
  await withHost(HOSTS[2], async (p) => {
    await factory(p, ['pr', 'view', 'factory/T-001']);
    const [call] = hostState(p).calls;
    for (const arg of ['--org=https://dev.azure.com/acme', '--project=Pilot Team', '--repository=pilot', '--status=all']) assert.ok(call.args.includes(arg), arg);
  });
});

test('the REST adapters send the git credential and follow every page', async () => {
  for (const host of HOSTS.filter((h) => h.rest)) {
    await withHost(host, async (p, { extra }) => {
      const r = await factory(p, ['pr', 'view', 'factory/T-002'], extra);
      assert.equal(JSON.parse(r.stdout).number, 3, 'the open PR sits on the second page');
      const calls = hostState(p).calls;
      assert.ok(calls.length >= 2, `${host.name} read more than one page`);
      assert.ok(calls.every((c) => c.auth === `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`), host.name);
    });
  }
});

test('a REST adapter takes no token from the environment: without a git credential it stops', async () => {
  const host = HOSTS.find((h) => h.name === 'gitea');
  const server = await startServer();
  const p = project({ gitHost: 'gitea', gitHostUrl: `http://127.0.0.1:${server.port}`, remote: host.remote, helper: '', web: '', prs: PRS });
  server.use(p.state);
  try {
    const r = await factory(p, ['pr', 'view', 'factory/T-001'], { GITEA_TOKEN: 'from-env', GH_TOKEN: 'from-env', GITLAB_TOKEN: 'from-env' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /git has no stored credential for http:\/\/127\.0\.0\.1:\d+/);
    assert.equal(hostState(p).calls.length, 0, 'nothing reached the host');
  } finally {
    await server.close();
  }
});

test('in a ticket session pr create refuses a head other than factory/<ticket>, and local mode refuses every PR', () => {
  const p = project({ gitHost: 'github', remote: 'https://github.com/acme/pilot.git', web: 'https://github.com/acme/pilot', prs: [] });
  const create = (head, extra) => factorySync(p, ['pr', 'create', '--base', 'main', '--head', head, '--title', 't', '--body-file', p.body], extra);
  const refused = create('factory/T-002', { FACTORY_TICKET: 'T-001' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /the session for T-001 opens a PR only from factory\/T-001, not from factory\/T-002/);
  assert.equal(create('main', { FACTORY_TICKET: 'T-001' }).status, 2);
  assert.equal(hostState(p).calls.length, 0, 'the host saw nothing');
  assert.equal(create('factory/T-001', { FACTORY_TICKET: 'T-001', FACTORY_LOCAL: '1' }).status, 2);
  const ok = create('factory/T-001', { FACTORY_TICKET: 'T-001', FACTORY_LOCAL: '0' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'https://github.com/acme/pilot/pull/1');
});

test('the pr verbs have no merge, close, approve or delete, and only approve and the merge policy merge', () => {
  const p = project({ gitHost: 'github', remote: 'https://github.com/acme/pilot.git', prs: PRS });
  for (const verb of ['merge', 'close', 'approve', 'delete', 'update']) {
    const r = factorySync(p, ['pr', verb, 'factory/T-002']);
    assert.equal(r.status, 2, verb);
    assert.match(r.stderr, /^usage: factory\/run\.sh pr create/);
  }
  assert.equal(hostState(p).calls.length, 0, 'agents reach the host only through the pr verbs, and none of them merges');
  // One caller chain reaches an adapter's merge: mergeOnHost, from the merge policy and approve. No pr verb reaches it.
  const source = readFileSync(join(plugin, 'templates/run.sh'), 'utf8');
  const count = (text) => source.split(text).length - 1;
  assert.equal(count('host.merge('), 1, 'mergeOnHost is the one caller of an adapter merge');
  assert.doesNotMatch(/async function pr\(\[verb, \.\.\.args\]\) \{[^]*?\n}\n/.exec(source)[0], /\bmerge\b|mergeLocal|mergeOnHost|autoMerge|approve/, 'the pr verbs never reach a merge');
});

test('a PR URL on another host or of another repository is refused before any call', () => {
  const p = project({ gitHost: 'github', remote: 'https://github.com/acme/pilot.git', prs: PRS });
  const other = factorySync(p, ['pr', 'view', 'https://evil.example.com/acme/pilot/pull/1']);
  assert.equal(other.status, 2);
  assert.match(other.stderr, /is not on the configured git host github\.com/);
  assert.match(factorySync(p, ['pr', 'view', 'https://github.com/acme/other/pull/1']).stderr, /is not a pull request of the repository pilot/);
  assert.equal(hostState(p).calls.length, 0);
});

// Remote URL forms: [git_host, origin URL, git_host_url, expected fields of `run.sh pr repo`].
const REMOTES = [
  ['github', 'https://github.com/acme/pilot.git', '', { host: 'github.com', owner: 'acme', repo: 'pilot', web: 'https://github.com' }],
  ['github', 'git@github.com:acme/pilot.git', '', { host: 'github.com', owner: 'acme', repo: 'pilot' }],
  ['github', 'ssh://git@github.com/acme/pilot', '', { host: 'github.com', owner: 'acme', repo: 'pilot' }],
  ['github', 'https://ghe.acme.io/acme/pilot.git', '', { host: 'ghe.acme.io', web: 'https://ghe.acme.io' }],
  ['github', 'git@github-work:acme/pilot.git', 'https://github.com', { host: 'github.com', owner: 'acme' }],
  ['gitlab', 'https://gitlab.com/group/sub/pilot.git', '', { host: 'gitlab.com', path: 'group/sub/pilot', repo: 'pilot' }],
  ['gitlab', 'git@gitlab.acme.io:group/pilot.git', '', { host: 'gitlab.acme.io', path: 'group/pilot' }],
  ['gitlab', 'ssh://git@gitlab.acme.io:2222/group/sub/pilot.git', '', { host: 'gitlab.acme.io', web: 'https://gitlab.acme.io', path: 'group/sub/pilot' }],
  ['gitlab', 'https://acme.io/gitlab/group/pilot.git', 'https://acme.io/gitlab', { web: 'https://acme.io/gitlab', path: 'group/pilot' }],
  ['bitbucket', 'https://factory-bot@bitbucket.org/acme/pilot.git', '', { cloud: true, workspace: 'acme', repo: 'pilot', api: 'https://api.bitbucket.org/2.0' }],
  ['bitbucket', 'git@bitbucket.org:acme/pilot.git', '', { cloud: true, workspace: 'acme', repo: 'pilot' }],
  ['bitbucket', 'https://bitbucket.acme.io/scm/prj/pilot.git', '', { cloud: false, web: 'https://bitbucket.acme.io', project: 'PRJ', repo: 'pilot' }],
  ['bitbucket', 'https://acme.io/bitbucket/scm/PRJ/pilot.git', '', { cloud: false, web: 'https://acme.io/bitbucket', project: 'PRJ' }],
  ['bitbucket', 'ssh://git@bitbucket.acme.io:7999/prj/pilot.git', 'https://bitbucket.acme.io', { cloud: false, web: 'https://bitbucket.acme.io', project: 'PRJ', repo: 'pilot' }],
  ['bitbucket', 'https://bitbucket.acme.io/scm/~alice/pilot.git', '', { project: '~alice', repo: 'pilot' }],
  ['azure', 'https://dev.azure.com/acme/Pilot%20Team/_git/pilot', '', { org: 'https://dev.azure.com/acme', project: 'Pilot Team', repo: 'pilot', host: 'dev.azure.com' }],
  ['azure', 'https://acme@dev.azure.com/acme/Pilot/_git/pilot', '', { org: 'https://dev.azure.com/acme', project: 'Pilot', repo: 'pilot' }],
  ['azure', 'git@ssh.dev.azure.com:v3/acme/Pilot/pilot', '', { org: 'https://dev.azure.com/acme', project: 'Pilot', repo: 'pilot' }],
  ['azure', 'https://acme.visualstudio.com/Pilot/_git/pilot', '', { org: 'https://acme.visualstudio.com', project: 'Pilot', repo: 'pilot' }],
  ['azure', 'https://acme.visualstudio.com/DefaultCollection/Pilot/_git/pilot', '', { org: 'https://acme.visualstudio.com', project: 'Pilot' }],
  ['azure', 'acme@vs-ssh.visualstudio.com:v3/acme/Pilot/pilot', '', { org: 'https://acme.visualstudio.com', project: 'Pilot', repo: 'pilot' }],
  ['azure', 'https://tfs.acme.io/tfs/DefaultCollection/Pilot/_git/pilot', '', { org: 'https://tfs.acme.io/tfs/DefaultCollection', project: 'Pilot', repo: 'pilot' }],
  ['gitea', 'https://gitea.acme.io/acme/pilot.git', '', { web: 'https://gitea.acme.io', owner: 'acme', repo: 'pilot' }],
  ['gitea', 'git@gitea.acme.io:acme/pilot.git', '', { web: 'https://gitea.acme.io', owner: 'acme' }],
  ['gitea', 'ssh://git@gitea.acme.io:2222/acme/pilot.git', '', { web: 'https://gitea.acme.io', host: 'gitea.acme.io' }],
  ['gitea', 'https://acme.io/git/acme/pilot.git', '', { web: 'https://acme.io/git', owner: 'acme', repo: 'pilot' }],
  ['gitea', 'https://codeberg.org/acme/pilot.git', '', { web: 'https://codeberg.org', owner: 'acme' }],
];

test('pr repo reads the owner, repository, project and workspace from every remote form', () => {
  for (const [gitHost, remote, gitHostUrl, expected] of REMOTES) {
    const p = project({ gitHost, gitHostUrl, remote });
    const r = factorySync(p, ['pr', 'repo']);
    assert.equal(r.status, 0, `${remote}: ${r.stderr}`);
    const repo = JSON.parse(r.stdout);
    for (const [key, value] of Object.entries(expected)) assert.equal(repo[key], value, `${remote}: ${key}`);
  }
});

test('pr repo stops with a reason on a remote it cannot read or an unknown git_host', () => {
  const local = project({ gitHost: 'github', remote: '/srv/git/pilot.git' });
  const r = factorySync(local, ['pr', 'repo']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot read a host and repository from the origin URL \/srv\/git\/pilot\.git/);
  const azure = project({ gitHost: 'azure', remote: 'https://github.com/acme/pilot.git' });
  assert.match(factorySync(azure, ['pr', 'repo']).stderr, /does not have the v3\/organization\/project\/repository form/);
  const unknown = project({ gitHost: 'sourcehut', remote: 'https://git.sr.ht/~acme/pilot' });
  assert.match(factorySync(unknown, ['pr', 'repo']).stderr, /git_host in factory\/config\.json is "sourcehut"/);
});

function ticket(p, id, fields) {
  mkdirSync(join(p.home, 'factory/tickets'), { recursive: true });
  let text = readFileSync(join(plugin, 'templates/ticket.md'), 'utf8').replace('id: T-000', `id: ${id}`);
  for (const [key, value] of Object.entries({ line: 'small', budget_usd: '1.00', ...fields })) text = text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
  writeFileSync(join(p.home, 'factory/tickets', `${id}.md`), text);
}
const field = (p, id, key) => readFileSync(join(p.home, 'factory/tickets', `${id}.md`), 'utf8').match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1];

test('the merge check finds a merge through the GitLab adapter and marks the other open PR stale', () => {
  const host = HOSTS[1];
  const p = project({ gitHost: 'gitlab', gitHostUrl: host.gitHostUrl, remote: host.remote, web: host.web, prs: PRS });
  ticket(p, 'T-001', { status: 'pr-open', pr: host.pr(1) });
  ticket(p, 'T-003', { status: 'pr-open', pr: host.pr(3) });
  const r = factorySync(p, ['status']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(field(p, 'T-001', 'status'), 'merged');
  assert.equal(field(p, 'T-003', 'status'), 'stale');
  assert.match(r.stdout, /T-001 is merged/);
});

test('the merge check finds a merge through the Gitea REST adapter', async () => {
  const host = HOSTS.find((h) => h.name === 'gitea');
  const server = await startServer();
  const fill = (s) => s.replaceAll('PORT', server.port);
  const p = project({ gitHost: 'gitea', gitHostUrl: fill(host.gitHostUrl), remote: host.remote, web: fill(host.web), prs: PRS });
  ticket(p, 'T-001', { status: 'pr-open', pr: fill(host.pr(1)) });
  ticket(p, 'T-003', { status: 'pr-open', pr: fill(host.pr(3)) });
  server.use(p.state);
  try {
    const r = await factory(p, ['status']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(field(p, 'T-001', 'status'), 'merged');
    assert.equal(field(p, 'T-003', 'status'), 'stale');
  } finally {
    await server.close();
  }
});

// A real origin for the merge tests: the base and one branch per name, each with its own file. Returns the head shas.
function withOrigin(p, remote, branches) {
  const origin = join(p.base, 'origin.git');
  git(p.base, 'init', '-q', '--bare', '-b', 'main', origin);
  git(p.home, 'config', '--unset', `url.${join(p.base, 'nowhere.git')}.insteadOf`);
  git(p.home, 'config', `url.${origin}.insteadOf`, remote);
  writeFileSync(join(p.home, '.gitignore'), 'factory/tickets/T-*.md\nfactory/logs/\nfactory/.sessions/\nfactory/BOARD.md\n.env\n');
  git(p.home, 'add', '-A');
  git(p.home, 'commit', '-q', '-m', 'baseline');
  git(p.home, 'push', '-q', 'origin', 'main');
  const heads = {};
  for (const branch of branches) {
    git(p.home, 'switch', '-q', '-c', branch, 'main');
    writeFileSync(join(p.home, `${branch.replace('/', '-')}.txt`), `${branch}\n`);
    git(p.home, 'add', '-A');
    git(p.home, 'commit', '-q', '-m', `feat: ${branch}`);
    git(p.home, 'push', '-q', 'origin', branch);
    heads[branch] = git(p.home, 'rev-parse', 'HEAD');
    git(p.home, 'switch', '-q', 'main');
  }
  return heads;
}

const GATE = '\n## Gate results\n### Round 1\n- reviewer: PASS\n- security: PASS\n- qa: PASS\n- po: ACCEPT\nFindings: none\n';
const REFUSAL = 'At least 1 approving review is required by reviewers with write access.';

for (const host of HOSTS) {
  test(`${host.name}: the merge policy holds a refused PR and a moved head without a retry, then merges the head that moved on with that head`, async () => {
    await withHost(host, async (p, { pr, extra }) => {
      const config = JSON.parse(readFileSync(join(p.home, 'factory/config.json'), 'utf8'));
      Object.assign(config, { auto_retro: false, commands: { install: '', test: 'true', lint: '', build: '' }, merge: { mode: 'auto', protected_paths: [], require_ci: true } });
      writeFileSync(join(p.home, 'factory/config.json'), JSON.stringify(config, null, 2));
      const heads = withOrigin(p, git(p.home, 'config', '--get', 'remote.origin.url'), ['factory/T-010', 'factory/T-011']);
      const state = hostState(p);
      const open = (number, fields) => ({ number, branch: `factory/T-0${number}`, base: 'main', state: 'OPEN', title: `T-0${number}`, mergeable: true, checks: [], ...fields });
      // PR 10: branch protection refuses it. PR 11: the host has a head the factory never saw.
      state.prs.push(open(10, { head: heads['factory/T-010'], merge_refusal: REFUSAL }), open(11, { head: 'f00d'.repeat(10) }));
      writeFileSync(p.state, JSON.stringify(state));
      for (const [id, n] of [['T-010', 10], ['T-011', 11]]) {
        ticket(p, id, { status: 'pr-open', pr: pr(n), ci: 'none' });
        const file = join(p.home, 'factory/tickets', `${id}.md`);
        writeFileSync(file, readFileSync(file, 'utf8').replace(/\n## Gate results\n[^]*?(?=\n## )/, GATE));
        recordGate(p.home, id, heads[`factory/${id}`]);
      }
      const watch = () => factory(p, ['watch', '--once'], { ...extra, FACTORY_WATCH_SECONDS: '1' });
      const prOf = (n) => hostState(p).prs.find((x) => x.number === n);

      const r = await watch();
      assert.equal(r.status, 0, r.stderr);
      for (const [id, n] of [['T-010', 10], ['T-011', 11]]) assert.deepEqual([prOf(n).state, field(p, id, 'status')], ['OPEN', 'pr-open'], id);
      // Bitbucket's merge takes no expected head, so its adapter compares the head first and never sends the merge.
      const tries = [prOf(10).merge_attempts, prOf(11).merge_attempts];
      assert.deepEqual(tries, [1, host.name.startsWith('bitbucket') ? undefined : 1]);
      const stopped = Object.fromEntries(
        readFileSync(join(p.home, 'factory/logs/events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((e) => e.event === 'merge-stopped').map((e) => [e.ticket, e.detail]),
      );
      assert.ok(stopped['T-010'].includes(REFUSAL), stopped['T-010']);
      assert.match(stopped['T-011'], /moved/, 'the host refused a head that is not the checked one');

      assert.equal((await watch()).status, 0);
      assert.deepEqual([prOf(10).merge_attempts, prOf(11).merge_attempts], tries, 'a refused head and base pair is not sent again');

      // The branch moves on for real: a new push, which the host shows. The new pair merges with that head.
      git(p.home, 'switch', '-q', 'factory/T-011');
      writeFileSync(join(p.home, 'more.txt'), 'more\n');
      git(p.home, 'add', 'more.txt');
      git(p.home, 'commit', '-q', '-m', 'feat: more');
      git(p.home, 'push', '-q', 'origin', 'factory/T-011');
      const moved = git(p.home, 'rev-parse', 'HEAD');
      git(p.home, 'switch', '-q', 'main');
      recordGate(p.home, 'T-011', moved);
      const later = hostState(p);
      later.prs.find((x) => x.number === 11).head = moved;
      writeFileSync(p.state, JSON.stringify(later));
      assert.equal((await watch()).status, 0);
      assert.deepEqual([prOf(11).state, prOf(11).merged_head, prOf(11).merged_with, field(p, 'T-011', 'status')], ['MERGED', moved, 'merge', 'merged']);
      assert.match(readFileSync(join(p.home, 'factory/tickets/T-011.md'), 'utf8'), /merged by the merge policy on the host into main as f{7}/, 'the merge commit the host reported');
      assert.equal(prOf(10).merge_attempts, 1);
    });
  });
}
