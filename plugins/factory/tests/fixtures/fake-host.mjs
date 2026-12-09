// Fake git hosts for the adapter tests. No network: everything reads and writes one JSON state file.
//   node fake-host.mjs <gh|glab|az> <args...>   acts as that CLI
//   startServer()                               serves the Bitbucket Cloud, Bitbucket Data Center and Gitea REST APIs
//                                               from the state file set with use(file)
// State: { web, down, refuse_merge, prs: [{ number, branch, base, state: OPEN|MERGED|CLOSED, title, body,
//          mergeable: true|false|null, checks: [{ name, outcome: pass|fail|pending|skip, url }], head, merge_refusal }],
//          comments: [{ id, pr, author, path, line, body, resolved }], calls: [] }
// down: true makes every CLI call fail as on a network error and every REST call answer HTTP 503.
// A merge succeeds only with the PR's head sha (head, default abc<n>def): it sets state MERGED, merged_head, merged_with
// and merge_commit, and counts merge_attempts. merge_refusal, or refuse_merge for every PR, makes the host refuse it
// with that text, as branch protection does.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

export const USER = 'factory-bot';
export const PASSWORD = 's3cret';
const AUTH = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;

const load = (file) => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, state) => writeFileSync(file, JSON.stringify(state, null, 2));

function add(state, pr) {
  const number = Math.max(0, ...state.prs.map((p) => p.number)) + 1;
  const created = { number, state: 'OPEN', ...pr };
  state.prs.push(created);
  return created;
}

const commentsOf = (state, n) => state.comments.filter((c) => c.pr === n);
const sha = (p) => p.head ?? `abc${p.number}def`;
const mergeCommit = (p) => `${'f'.repeat(32)}${String(p.number).padStart(8, '0')}`;

// The host's merge: null when it merged, else the refusal.
function merge(state, p, head, method) {
  p.merge_attempts = (p.merge_attempts ?? 0) + 1;
  const refusal = p.merge_refusal ?? state.refuse_merge;
  if (refusal) return refusal;
  if (head !== sha(p)) return `the head moved: expected ${head}, the branch is at ${sha(p)}`;
  Object.assign(p, { state: 'MERGED', merged_head: head, merged_with: method, merge_commit: mergeCommit(p) });
  return null;
}
const checksOf = (p) => p.checks ?? [];
const buildId = (p, i) => p.number * 100 + i;

// ---------- CLIs ----------

function runCli(cli, args) {
  const file = process.env.FAKE_HOST_STATE;
  const state = load(file);
  state.calls.push({ cli, args, env: { GH_HOST: process.env.GH_HOST, GITLAB_HOST: process.env.GITLAB_HOST, GH_PROMPT_DISABLED: process.env.GH_PROMPT_DISABLED } });
  save(file, state);
  const opt = (name) => {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === `--${name}`) return args[i + 1];
      if (args[i].startsWith(`--${name}=`)) return args[i].slice(name.length + 3);
    }
    return undefined;
  };
  const out = (value) => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
  const fail = (message) => {
    process.stderr.write(`${message}\n`);
    process.exit(1);
  };
  if (state.down) fail(`error connecting to ${cli === 'gh' ? 'api.github.com' : cli === 'glab' ? 'gitlab.acme.io' : 'dev.azure.com'}: dial tcp: i/o timeout`);
  const find = (n) => state.prs.find((p) => p.number === Number(n));
  const commit = () => save(file, { ...load(file), prs: state.prs });

  if (cli === 'gh') {
    const MERGEABLE = { true: 'MERGEABLE', false: 'CONFLICTING' };
    const show = (p) => ({ url: `${state.web}/pull/${p.number}`, state: p.state, number: p.number, mergeable: MERGEABLE[p.mergeable] ?? 'UNKNOWN' });
    if (args[0] === 'pr' && args[1] === 'create') {
      const p = add(state, { branch: opt('head'), base: opt('base'), title: opt('title'), body: readFileSync(opt('body-file'), 'utf8') });
      commit();
      return out(`Creating pull request for ${p.branch} into ${p.base}\n\n${show(p).url}\n`);
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      const p = find(args[2]);
      if (!p) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}. (repository.pullRequest)`);
      if (opt('json').includes('mergeCommit')) return out({ state: p.state, mergeCommit: p.merge_commit ? { oid: p.merge_commit } : null });
      if (!opt('json').includes('comments')) return out(show(p));
      const general = commentsOf(state, p.number).filter((c) => !c.path);
      return out({
        reviews: [{ id: 'PRR_approval', author: { login: 'carol' }, body: '', state: 'APPROVED' }],
        comments: general.map((c) => ({ id: c.id, author: { login: c.author }, body: c.body })),
      });
    }
    if (args[0] === 'pr' && args[1] === 'list') return out(state.prs.filter((p) => p.branch === opt('head')).map(show));
    if (args[0] === 'pr' && args[1] === 'merge') {
      const p = find(args[2]);
      if (!p || p.state !== 'OPEN') fail(`GraphQL: Pull request #${args[2]} is not open (mergePullRequest)`);
      const refused = merge(state, p, opt('match-head-commit'), args.includes('--squash') ? 'squash' : args.includes('--merge') ? 'merge' : 'unknown');
      commit();
      if (refused) fail(`X Pull request acme/pilot#${p.number} is not mergeable: ${refused}`);
      return out(`✓ Merged pull request acme/pilot#${p.number} (${p.title})\n`);
    }
    // gh pr checks prints the JSON and exits 8 while a check is pending and 1 when one failed.
    if (args[0] === 'pr' && args[1] === 'checks') {
      const p = find(args[2]);
      const checks = checksOf(p);
      if (!checks.length) fail(`no checks reported on the '${p.branch}' branch`);
      const BUCKET = { pass: 'pass', fail: 'fail', pending: 'pending', skip: 'skipping' };
      out(checks.map((c) => ({ name: c.name, bucket: BUCKET[c.outcome], link: c.url })));
      process.exit(checks.some((c) => c.outcome === 'fail') ? 1 : checks.some((c) => c.outcome === 'pending') ? 8 : 0);
    }
    if (args[0] === 'api' && args[1] === 'graphql') {
      const n = Number(args[args.indexOf('-F', args.indexOf('-F', args.indexOf('-F') + 1) + 1) + 1].split('=')[1]);
      const nodes = commentsOf(state, n)
        .filter((c) => c.path)
        .map((c) => ({ isResolved: Boolean(c.resolved), comments: { nodes: [{ fullDatabaseId: String(c.id) }] } }));
      return out({ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } });
    }
    if (args[0] === 'api') {
      const n = Number(/pulls\/(\d+)\/comments/.exec(args.at(-1))[1]);
      return out(commentsOf(state, n).filter((c) => c.path).map((c) => ({ id: c.id, user: { login: c.author }, path: c.path, line: c.line, original_line: c.line, body: c.body })));
    }
  }

  if (cli === 'glab') {
    const STATES = { OPEN: 'opened', MERGED: 'merged', CLOSED: 'closed' };
    const MERGE_STATUS = { true: 'mergeable', false: 'conflict' };
    const pipeline = (p) => {
      const checks = checksOf(p);
      if (!checks.length) return null;
      const status = checks.some((c) => c.outcome === 'fail') ? 'failed' : checks.some((c) => c.outcome === 'pending') ? 'running' : 'success';
      return { id: 500 + p.number, status, web_url: `${state.web}/-/pipelines/${500 + p.number}` };
    };
    const show = (p) => ({
      iid: p.number,
      state: STATES[p.state],
      web_url: `${state.web}/-/merge_requests/${p.number}`,
      has_conflicts: p.mergeable === false,
      detailed_merge_status: MERGE_STATUS[p.mergeable] ?? 'checking',
      head_pipeline: pipeline(p),
      merge_commit_sha: p.merged_with === 'merge' ? p.merge_commit : null,
      squash_commit_sha: p.merged_with === 'squash' ? p.merge_commit : null,
    });
    if (args[0] === 'mr' && args[1] === 'create') {
      const p = add(state, { branch: opt('source-branch'), base: opt('target-branch'), title: opt('title'), body: opt('description') });
      commit();
      return out(`!${p.number} ${p.title} (${p.branch})\n`);
    }
    if (args[0] === 'api') {
      const endpoint = args.at(-1);
      let m = /merge_requests\/(\d+)\/merge\?(.*)$/.exec(endpoint);
      if (m && opt('method') === 'PUT') {
        const p = find(m[1]);
        const q = new URLSearchParams(m[2]);
        if (q.get('should_remove_source_branch') !== 'false') fail('glab: the fake expects should_remove_source_branch=false');
        const refused = merge(state, p, q.get('sha'), q.get('squash') === 'true' ? 'squash' : 'merge');
        commit();
        if (refused) fail(`glab: 405 Method Not Allowed {"message":"${refused}"}`);
        return out(show(p));
      }
      m = /merge_requests\/(\d+)\/discussions/.exec(endpoint);
      if (m) {
        const notes = commentsOf(state, Number(m[1])).map((c) => ({
          id: c.id,
          type: c.path ? 'DiffNote' : null,
          author: { username: c.author },
          body: c.body,
          system: false,
          resolvable: Boolean(c.path),
          resolved: Boolean(c.resolved),
          position: c.path ? { new_path: c.path, new_line: c.line, old_path: c.path, old_line: null } : null,
        }));
        return out([{ notes }, { notes: [{ id: 9999, author: { username: 'ghost' }, body: 'added 1 commit', system: true }] }]);
      }
      m = /pipelines\/(\d+)\/jobs\?(.*)$/.exec(endpoint);
      if (m) {
        const p = state.prs.find((x) => 500 + x.number === Number(m[1]));
        const jobs = checksOf(p).filter((c) => c.outcome === 'fail').map((c) => ({ name: c.name, web_url: c.url, status: 'failed', allow_failure: false }));
        jobs.push({ name: 'optional-lint', web_url: `${state.web}/-/jobs/1`, status: 'failed', allow_failure: true });
        return out(jobs);
      }
      m = /merge_requests\/(\d+)$/.exec(endpoint);
      if (m) {
        const p = find(m[1]);
        if (!p) fail('glab: 404 Not Found (HTTP 404)');
        return out(show(p));
      }
      m = /merge_requests\?(.*)$/.exec(endpoint);
      if (m) return out(state.prs.filter((p) => p.branch === new URLSearchParams(m[1]).get('source_branch')).map(show));
    }
  }

  if (cli === 'az') {
    const STATES = { OPEN: 'active', MERGED: 'completed', CLOSED: 'abandoned' };
    const MERGE_STATUS = { true: 'succeeded', false: 'conflicts' };
    const show = (p) => ({
      pullRequestId: p.number,
      status: STATES[p.state],
      mergeStatus: MERGE_STATUS[p.mergeable] ?? 'queued',
      sourceRefName: `refs/heads/${p.branch}`,
      repository: { webUrl: state.web },
      ...(p.merge_commit ? { lastMergeCommit: { commitId: p.merge_commit } } : {}),
    });
    const verb = args.slice(0, 3).join(' ');
    if (verb === 'repos pr create') {
      const at = args.indexOf('--description');
      const lines = [];
      for (let i = at + 1; i < args.length && !args[i].startsWith('--'); i++) lines.push(args[i]);
      const p = add(state, { branch: opt('source-branch'), base: opt('target-branch'), title: opt('title'), body: lines.join('\n') });
      commit();
      return out(show(p));
    }
    if (verb === 'repos pr show') {
      const p = find(opt('id'));
      if (!p) fail('ERROR: TF401180: The requested pull request was not found.');
      return out(show(p));
    }
    if (verb === 'repos pr list') return out(state.prs.filter((p) => p.branch === opt('source-branch')).map(show));
    if (verb === 'repos pr policy') {
      const p = find(opt('id'));
      const STATUS = { pass: 'approved', fail: 'rejected', pending: 'running', skip: 'notApplicable' };
      const evaluations = checksOf(p).map((c, i) => ({
        configuration: { type: { id: '0609b952-1397-4640-95ec-e00a01b2c241', displayName: 'Build' }, settings: { displayName: c.name } },
        context: { buildId: buildId(p, i) },
        status: STATUS[c.outcome],
      }));
      // A reviewer policy waits for people, not for CI. The adapter leaves it out.
      evaluations.push({ configuration: { type: { id: 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd', displayName: 'Minimum number of reviewers' }, settings: {} }, status: 'rejected' });
      return out(evaluations);
    }
    if (args[0] === 'devops' && args[1] === 'invoke' && opt('resource') === 'pullRequests' && opt('http-method') === 'PATCH') {
      const p = find(args.find((a) => a.startsWith('pullRequestId=')).split('=')[1]);
      const body = JSON.parse(readFileSync(opt('in-file'), 'utf8'));
      if (body.status !== 'completed' || body.completionOptions?.deleteSourceBranch !== false) fail('ERROR: the fake expects status completed and deleteSourceBranch false');
      const refused = merge(state, p, body.lastMergeSourceCommit?.commitId, body.completionOptions.mergeStrategy === 'squash' ? 'squash' : 'merge');
      commit();
      if (refused) fail(`ERROR: TF401027: ${refused}`);
      return out(show(p));
    }
    if (args[0] === 'devops' && args[1] === 'invoke') {
      const n = Number(args.find((a) => a.startsWith('pullRequestId=')).split('=')[1]);
      const threads = commentsOf(state, n).map((c) => ({
        id: c.id,
        isDeleted: false,
        status: c.resolved ? 'fixed' : 'active',
        threadContext: c.path ? { filePath: `/${c.path}`, rightFileStart: { line: c.line, offset: 1 } } : null,
        comments: [{ id: 1, author: { displayName: c.author }, content: c.body, commentType: 'text', isDeleted: false }],
      }));
      threads.push({ id: 9999, isDeleted: false, threadContext: null, comments: [{ id: 1, author: { displayName: 'Project Collection Service Accounts' }, content: 'Carol voted 10', commentType: 'system' }] });
      return out({ value: threads, count: threads.length });
    }
  }
  fail(`fake ${cli}: unexpected arguments ${JSON.stringify(args)}`);
}

// ---------- REST server ----------

export function startServer() {
  let file = null;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const state = load(file);
      const url = new URL(req.url, 'http://fake');
      state.calls.push({ method: req.method, path: url.pathname, query: url.search, auth: req.headers.authorization ?? null, body: raw ? JSON.parse(raw) : null });
      save(file, state);
      const send = (status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (state.down) return send(503, { error: 'service unavailable' });
      if (req.headers.authorization !== AUTH) return send(401, { error: 'unauthorized' });
      const body = raw ? JSON.parse(raw) : null;
      const find = (n) => state.prs.find((p) => p.number === Number(n));
      const bySha = (value) => state.prs.find((p) => sha(p).startsWith(value));
      const commit = (pr) => {
        save(file, { ...load(file), prs: state.prs });
        return pr;
      };
      const origin = `http://${req.headers.host}`;
      const path = url.pathname;
      let m;

      // Bitbucket Cloud 2.0. Pages hold one item, so the client must follow "next".
      const page = Number(url.searchParams.get('page') ?? 1);
      const cloudPaged = (items) => {
        const next = new URL(url.href.replace('http://fake', origin));
        next.searchParams.set('page', String(page + 1));
        return { values: items.slice(page - 1, page), ...(page < items.length ? { next: next.href } : {}) };
      };
      if ((m = /^\/2\.0\/repositories\/acme\/pilot\/commit\/([^/]+)\/statuses$/.exec(path))) {
        const STATE = { pass: 'SUCCESSFUL', fail: 'FAILED', pending: 'INPROGRESS', skip: 'SUCCESSFUL' };
        return send(200, cloudPaged(checksOf(bySha(m[1])).map((c) => ({ key: c.name, name: c.name, state: STATE[c.outcome], url: c.url }))));
      }
      if ((m = /^\/2\.0\/repositories\/acme\/pilot\/pullrequests\/(\d+)\/mergeability\/checks$/.exec(path))) {
        const p = find(m[1]);
        const git = { type: 'git_mergeability_check', status: p.mergeable === null || p.mergeable === undefined ? 'UNKNOWN' : p.mergeable ? 'PASSED' : 'FAILED', required: true, blocking: true };
        if (p.mergeable === true) git.reason = 'clean';
        if (p.mergeable === false) git.reason = 'conflicts';
        return send(200, { size: 2, values: [{ type: 'pullrequest_state_check', status: 'PASSED', required: true, blocking: true }, git] });
      }
      // Bitbucket Cloud answers with 12-character hashes.
      const cloudShow = (p) => ({
        id: p.number,
        state: { OPEN: 'OPEN', MERGED: 'MERGED', CLOSED: 'DECLINED' }[p.state],
        links: { html: { href: `${state.web}/pull-requests/${p.number}` } },
        source: { branch: { name: p.branch }, commit: { hash: sha(p).slice(0, 12) } },
        ...(p.merge_commit ? { merge_commit: { hash: p.merge_commit.slice(0, 12) } } : {}),
      });
      if ((m = /^\/2\.0\/repositories\/acme\/pilot\/pullrequests\/(\d+)\/merge$/.exec(path)) && req.method === 'POST') {
        const p = find(m[1]);
        if (body.close_source_branch !== false) return send(400, { type: 'error', error: { message: 'the fake expects close_source_branch false' } });
        const refused = merge(state, p, sha(p), body.merge_strategy === 'squash' ? 'squash' : 'merge');
        commit(p);
        return refused ? send(400, { type: 'error', error: { message: refused } }) : send(200, cloudShow(p));
      }
      if ((m = /^\/2\.0\/repositories\/acme\/pilot\/pullrequests(?:\/(\d+))?(\/comments)?$/.exec(path))) {
        const show = cloudShow;
        if (req.method === 'POST' && !m[1]) {
          return send(201, show(commit(add(state, { branch: body.source.branch.name, base: body.destination.branch.name, title: body.title, body: body.description }))));
        }
        if (m[2]) {
          const items = commentsOf(state, Number(m[1])).map((c) => ({
            id: c.id,
            user: { display_name: c.author },
            content: { raw: c.body },
            deleted: false,
            ...(c.path ? { inline: { path: c.path, to: c.line, from: null } } : {}),
            ...(c.resolved ? { resolution: { type: 'comment_resolution', user: { display_name: 'carol' } } } : {}),
          }));
          items.push({ id: 99, user: { display_name: 'mallory' }, content: { raw: 'deleted text' }, deleted: true });
          return send(200, cloudPaged(items));
        }
        if (m[1]) return find(m[1]) ? send(200, show(find(m[1]))) : send(404, { type: 'error' });
        return send(200, cloudPaged(state.prs.map(show)));
      }

      // Bitbucket Data Center 1.0. Pages hold one item, so the client must follow nextPageStart.
      const start = Number(url.searchParams.get('start') ?? 0);
      const dcPaged = (items) => ({ values: items.slice(start, start + 1), isLastPage: start + 1 >= items.length, ...(start + 1 < items.length ? { nextPageStart: start + 1 } : {}) });
      if ((m = /^\/rest\/build-status\/latest\/commits\/([^/]+)$/.exec(path))) {
        const STATE = { pass: 'SUCCESSFUL', fail: 'FAILED', pending: 'INPROGRESS', skip: 'SUCCESSFUL' };
        return send(200, dcPaged(checksOf(bySha(m[1])).map((c) => ({ key: c.name, name: c.name, state: STATE[c.outcome], url: c.url }))));
      }
      if ((m = /^\/rest\/api\/1\.0\/projects\/PRJ\/repos\/pilot\/pull-requests(?:\/(\d+))?(\/activities|\/merge)?$/.exec(path))) {
        const STATES = { OPEN: 'OPEN', MERGED: 'MERGED', CLOSED: 'DECLINED' };
        const show = (p) => ({
          id: p.number,
          version: p.version ?? 0,
          state: STATES[p.state],
          fromRef: { id: `refs/heads/${p.branch}`, latestCommit: sha(p) },
          toRef: { id: `refs/heads/${p.base}` },
          links: { self: [{ href: `${state.web}/pull-requests/${p.number}/overview` }] },
          ...(p.merge_commit ? { properties: { mergeCommit: { id: p.merge_commit, displayId: p.merge_commit.slice(0, 11) } } } : {}),
        });
        if (req.method === 'POST' && !m[1]) {
          if (body.fromRef.repository.slug !== 'pilot' || body.toRef.repository.project.key !== 'PRJ') return send(400, { errors: [{ message: 'bad ref' }] });
          return send(201, show(commit(add(state, { branch: body.fromRef.id.replace('refs/heads/', ''), base: body.toRef.id.replace('refs/heads/', ''), title: body.title, body: body.description }))));
        }
        if (m[2] === '/merge' && req.method === 'POST') {
          const p = find(m[1]);
          if (url.searchParams.get('version') !== String(p.version ?? 0)) return send(409, { errors: [{ message: 'You are attempting to modify a pull request based on out-of-date information.' }] });
          const refused = merge(state, p, sha(p), body?.strategyId === 'squash' ? 'squash' : 'merge');
          commit(p);
          return refused ? send(409, { errors: [{ message: refused }] }) : send(200, show(p));
        }
        if (m[2] === '/merge') {
          const p = find(m[1]);
          const outcome = p.mergeable === true ? 'CLEAN' : p.mergeable === false ? 'CONFLICTED' : 'UNKNOWN';
          return send(200, { conflicted: p.mergeable === false, outcome, vetoes: [] });
        }
        if (m[2]) {
          const items = commentsOf(state, Number(m[1])).map((c) => ({
            action: 'COMMENTED',
            commentAction: 'ADDED',
            comment: { id: c.id, text: c.body, author: { name: c.author, displayName: c.author }, state: c.resolved ? 'RESOLVED' : 'OPEN', threadResolved: Boolean(c.resolved), comments: [] },
            ...(c.path ? { commentAnchor: { path: c.path, line: c.line, lineType: 'ADDED', fileType: 'TO' } } : {}),
          }));
          items.push({ action: 'APPROVED', user: { name: 'carol' } });
          return send(200, dcPaged(items));
        }
        if (m[1]) return find(m[1]) ? send(200, show(find(m[1]))) : send(404, { errors: [{ message: 'not found' }] });
        const at = url.searchParams.get('at');
        return send(200, dcPaged(state.prs.filter((p) => `refs/heads/${p.branch}` === at).map(show)));
      }

      // Gitea 1.x. The list pages hold one item, as on a server whose page cap is below the client's limit.
      if ((m = /^\/api\/v1\/repos\/acme\/pilot\/commits\/([^/]+)\/status$/.exec(path))) {
        const STATUS = { pass: 'success', fail: 'failure', pending: 'pending', skip: 'skipped' };
        const statuses = checksOf(bySha(m[1])).map((c) => ({ context: c.name, status: STATUS[c.outcome], target_url: c.url }));
        return send(200, { state: statuses.length ? 'pending' : '', statuses, total_count: statuses.length, sha: m[1] });
      }
      if ((m = /^\/api\/v1\/repos\/acme\/pilot\/pulls\/(\d+)\/merge$/.exec(path)) && req.method === 'POST') {
        const p = find(m[1]);
        if (body.delete_branch_after_merge !== false) return send(422, { message: 'the fake expects delete_branch_after_merge false' });
        const refused = merge(state, p, body.head_commit_id, body.do);
        commit(p);
        if (refused) return send(405, { message: refused });
        res.writeHead(200);
        return res.end();
      }
      if ((m = /^\/api\/v1\/repos\/acme\/pilot\/(pulls|issues)(?:\/(\d+))?(\/reviews(?:\/(\d+)\/comments)?|\/comments)?$/.exec(path))) {
        const show = (p) => ({
          number: p.number,
          state: p.state === 'OPEN' ? 'open' : 'closed',
          merged: p.state === 'MERGED',
          mergeable: p.mergeable === true,
          html_url: `${state.web}/pulls/${p.number}`,
          head: { ref: p.branch, sha: sha(p) },
          merge_commit_sha: p.merge_commit ?? null,
        });
        const n = Number(m[2]);
        const notes = commentsOf(state, n);
        if (m[1] === 'pulls' && req.method === 'POST' && !m[2]) return send(201, show(commit(add(state, { branch: body.head, base: body.base, title: body.title, body: body.body }))));
        if (m[1] === 'issues' && m[3] === '/comments') return send(200, notes.filter((c) => !c.path).map((c) => ({ id: c.id, body: c.body, user: { login: c.author } })));
        if (m[4]) {
          return send(
            200,
            notes.filter((c) => c.path).map((c) => ({ id: c.id, body: c.body, path: c.path, position: c.line, original_position: 0, user: { login: c.author }, resolver: c.resolved ? { login: 'carol' } : null })),
          );
        }
        if (m[3]) return send(200, page === 1 ? [{ id: 1, body: '', state: 'COMMENT', user: { login: 'carol' } }] : []);
        if (m[2]) return find(m[2]) ? send(200, show(find(m[2]))) : send(404, { message: 'not found' });
        return send(200, state.prs.map(show).slice(page - 1, page));
      }
      send(404, { message: `no fake for ${req.method} ${path}` });
    });
  });
  const use = (stateFile) => (file = stateFile);
  const close = () => new Promise((done) => server.close(done));
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ port: server.address().port, use, close })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) runCli(process.argv[2], process.argv.slice(3));
