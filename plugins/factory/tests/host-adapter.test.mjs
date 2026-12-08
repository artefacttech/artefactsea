import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { PASSWORD, USER, startServer } from './fixtures/fake-host.mjs';

const plugin = join(import.meta.dirname, '..');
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
  return spawnSync(join(p.home, 'factory/run.sh'), args, { cwd: p.home, encoding: 'utf8', env: env(p, extra) });
}

// The REST fakes run in this process, so run.sh must not block the event loop.
function factory(p, args, extra) {
  return new Promise((done) => {
    const child = spawn(join(p.home, 'factory/run.sh'), args, { cwd: p.home, env: env(p, extra) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
}

const hostState = (p) => JSON.parse(readFileSync(p.state, 'utf8'));
const PRS = [
  { number: 1, branch: 'factory/T-001', base: 'main', state: 'MERGED', title: 'T-001: one' },
  { number: 2, branch: 'factory/T-002', base: 'main', state: 'CLOSED', title: 'T-002: two' },
  { number: 3, branch: 'factory/T-002', base: 'main', state: 'OPEN', title: 'T-002: two again' },
  { number: 4, branch: 'factory/T-004', base: 'main', state: 'CLOSED', title: 'T-004: four' },
];
const COMMENTS = [
  { pr: 3, author: 'alice', path: 'src/app.js', line: 12, body: 'Use a constant here.' },
  { pr: 3, author: 'bob', body: 'Please add a test for an empty list.' },
];

// One entry per adapter. remote and gitHostUrl may use PORT, the fake REST server's port.
const HOSTS = [
  { name: 'github', gitHost: 'github', remote: 'git@github.com:acme/pilot.git', web: 'https://github.com/acme/pilot', pr: (n) => `https://github.com/acme/pilot/pull/${n}` },
  { name: 'gitlab self-hosted', gitHost: 'gitlab', gitHostUrl: 'https://gitlab.acme.io', remote: 'https://gitlab.acme.io/group/sub/pilot.git', web: 'https://gitlab.acme.io/group/sub/pilot', pr: (n) => `https://gitlab.acme.io/group/sub/pilot/-/merge_requests/${n}` },
  { name: 'azure', gitHost: 'azure', remote: 'https://acme@dev.azure.com/acme/Pilot%20Team/_git/pilot', web: 'https://dev.azure.com/acme/Pilot%20Team/_git/pilot', pr: (n) => `https://dev.azure.com/acme/Pilot%20Team/_git/pilot/pullrequest/${n}` },
  { name: 'bitbucket cloud', gitHost: 'bitbucket', rest: true, remote: 'https://factory-bot@bitbucket.org/acme/pilot.git', web: 'https://bitbucket.org/acme/pilot', pr: (n) => `https://bitbucket.org/acme/pilot/pull-requests/${n}`, env: (port) => ({ FACTORY_BITBUCKET_API: `http://127.0.0.1:${port}/2.0` }) },
  { name: 'bitbucket data center', gitHost: 'bitbucket', rest: true, remote: 'http://127.0.0.1:PORT/scm/prj/pilot.git', web: 'http://127.0.0.1:PORT/projects/PRJ/repos/pilot', pr: (n) => `http://127.0.0.1:PORT/projects/PRJ/repos/pilot/pull-requests/${n}/overview` },
  { name: 'gitea', gitHost: 'gitea', rest: true, gitHostUrl: 'http://127.0.0.1:PORT', remote: 'git@127.0.0.1:acme/pilot.git', web: 'http://127.0.0.1:PORT/acme/pilot', pr: (n) => `http://127.0.0.1:PORT/acme/pilot/pulls/${n}` },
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
      assert.deepEqual(await view('factory/T-001'), { url: pr(1), state: 'MERGED', number: 1 });
      assert.deepEqual(await view('factory/T-004'), { url: pr(4), state: 'CLOSED', number: 4 });
      assert.deepEqual(await view('factory/T-002'), { url: pr(3), state: 'OPEN', number: 3 }, 'an open PR wins over a closed one on the same branch');
      assert.deepEqual(await view(pr(2)), { url: pr(2), state: 'CLOSED', number: 2 }, 'a PR URL selects that PR');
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
      assert.equal(r.stdout.trim(), pr(5));
      const created = hostState(p).prs.find((x) => x.number === 5);
      assert.deepEqual([created.branch, created.base, created.title], ['factory/T-005', 'main', 'T-005: add the date filter']);
      assert.match(created.body, /^## Summary\nAdds the date filter\.\n\n\\?---\n- \[x\] AC1/);
      const again = await factory(p, args, extra);
      assert.equal(again.stdout.trim(), pr(5));
      assert.equal(hostState(p).prs.length, 5, 'no second PR for one branch');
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

test('the pr verbs have no merge, close, approve or delete', () => {
  const p = project({ gitHost: 'github', remote: 'https://github.com/acme/pilot.git', prs: PRS });
  for (const verb of ['merge', 'close', 'approve', 'delete', 'update']) {
    const r = factorySync(p, ['pr', verb, 'factory/T-002']);
    assert.equal(r.status, 2, verb);
    assert.match(r.stderr, /^usage: factory\/run\.sh pr create/);
  }
  assert.equal(hostState(p).calls.length, 0);
  // The checkout sync fast-forwards the local default branch to origin. That one local git call merges no PR.
  const fastForward = "git(['merge', '--ff-only', '--quiet', target])";
  const source = readFileSync(join(plugin, 'templates/run.sh'), 'utf8');
  assert.equal(source.split(fastForward).length, 2, 'the checkout sync has exactly one fast-forward call');
  assert.doesNotMatch(source.replace(fastForward, ''), /'merge'|"merge"|set-vote|--status=completed|\/merge\b/, 'no adapter calls a merge');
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
