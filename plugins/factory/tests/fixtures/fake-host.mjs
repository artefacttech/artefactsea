// Fake git hosts for the adapter tests. No network: everything reads and writes one JSON state file.
//   node fake-host.mjs <gh|glab|az> <args...>   acts as that CLI
//   startServer()                               serves the Bitbucket Cloud, Bitbucket Data Center and Gitea REST APIs
//                                               from the state file set with use(file)
// State: { web, prs: [{ number, branch, base, state: OPEN|MERGED|CLOSED, title, body }], comments: [{ pr, author, path, line, body }], calls: [] }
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
  const find = (n) => state.prs.find((p) => p.number === Number(n));
  const commit = () => save(file, { ...load(file), prs: state.prs });

  if (cli === 'gh') {
    const show = (p) => ({ url: `${state.web}/pull/${p.number}`, state: p.state, number: p.number });
    if (args[0] === 'pr' && args[1] === 'create') {
      const p = add(state, { branch: opt('head'), base: opt('base'), title: opt('title'), body: readFileSync(opt('body-file'), 'utf8') });
      commit();
      return out(`Creating pull request for ${p.branch} into ${p.base}\n\n${show(p).url}\n`);
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      const p = find(args[2]);
      if (!p) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}. (repository.pullRequest)`);
      if (!opt('json').includes('comments')) return out(show(p));
      const general = commentsOf(state, p.number).filter((c) => !c.path);
      return out({ reviews: [{ author: { login: 'carol' }, body: '', state: 'APPROVED' }], comments: general.map((c) => ({ author: { login: c.author }, body: c.body })) });
    }
    if (args[0] === 'pr' && args[1] === 'list') return out(state.prs.filter((p) => p.branch === opt('head')).map(show));
    if (args[0] === 'api') {
      const n = Number(/pulls\/(\d+)\/comments/.exec(args.at(-1))[1]);
      return out(commentsOf(state, n).filter((c) => c.path).map((c) => ({ user: { login: c.author }, path: c.path, line: c.line, original_line: c.line, body: c.body })));
    }
  }

  if (cli === 'glab') {
    const STATES = { OPEN: 'opened', MERGED: 'merged', CLOSED: 'closed' };
    const show = (p) => ({ iid: p.number, state: STATES[p.state], web_url: `${state.web}/-/merge_requests/${p.number}` });
    if (args[0] === 'mr' && args[1] === 'create') {
      const p = add(state, { branch: opt('source-branch'), base: opt('target-branch'), title: opt('title'), body: opt('description') });
      commit();
      return out(`!${p.number} ${p.title} (${p.branch})\n`);
    }
    if (args[0] === 'api') {
      const endpoint = args.at(-1);
      let m = /merge_requests\/(\d+)\/discussions/.exec(endpoint);
      if (m) {
        const notes = commentsOf(state, Number(m[1])).map((c) => ({
          type: c.path ? 'DiffNote' : null,
          author: { username: c.author },
          body: c.body,
          system: false,
          position: c.path ? { new_path: c.path, new_line: c.line, old_path: c.path, old_line: null } : null,
        }));
        return out([{ notes }, { notes: [{ author: { username: 'ghost' }, body: 'added 1 commit', system: true }] }]);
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
    const show = (p) => ({ pullRequestId: p.number, status: STATES[p.state], sourceRefName: `refs/heads/${p.branch}`, repository: { webUrl: state.web } });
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
    if (args[0] === 'devops' && args[1] === 'invoke') {
      const n = Number(args.find((a) => a.startsWith('pullRequestId=')).split('=')[1]);
      const threads = commentsOf(state, n).map((c) => ({
        isDeleted: false,
        threadContext: c.path ? { filePath: `/${c.path}`, rightFileStart: { line: c.line, offset: 1 } } : null,
        comments: [{ author: { displayName: c.author }, content: c.body, commentType: 'text', isDeleted: false }],
      }));
      threads.push({ isDeleted: false, threadContext: null, comments: [{ author: { displayName: 'Project Collection Service Accounts' }, content: 'Carol voted 10', commentType: 'system' }] });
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
      if (req.headers.authorization !== AUTH) return send(401, { error: 'unauthorized' });
      const body = raw ? JSON.parse(raw) : null;
      const find = (n) => state.prs.find((p) => p.number === Number(n));
      const commit = (pr) => {
        save(file, { ...load(file), prs: state.prs });
        return pr;
      };
      const origin = `http://${req.headers.host}`;
      const path = url.pathname;
      let m;

      // Bitbucket Cloud 2.0. Pages hold one item, so the client must follow "next".
      if ((m = /^\/2\.0\/repositories\/acme\/pilot\/pullrequests(?:\/(\d+))?(\/comments)?$/.exec(path))) {
        const STATES = { OPEN: 'OPEN', MERGED: 'MERGED', CLOSED: 'DECLINED' };
        const show = (p) => ({ id: p.number, state: STATES[p.state], links: { html: { href: `${state.web}/pull-requests/${p.number}` } }, source: { branch: { name: p.branch } } });
        const page = Number(url.searchParams.get('page') ?? 1);
        const paged = (items) => {
          const next = new URL(url.href.replace('http://fake', origin));
          next.searchParams.set('page', String(page + 1));
          return { values: items.slice(page - 1, page), ...(page < items.length ? { next: next.href } : {}) };
        };
        if (req.method === 'POST' && !m[1]) {
          return send(201, show(commit(add(state, { branch: body.source.branch.name, base: body.destination.branch.name, title: body.title, body: body.description }))));
        }
        if (m[2]) {
          const items = commentsOf(state, Number(m[1])).map((c, i) => ({ id: i + 1, user: { display_name: c.author }, content: { raw: c.body }, deleted: false, ...(c.path ? { inline: { path: c.path, to: c.line, from: null } } : {}) }));
          items.push({ id: 99, user: { display_name: 'mallory' }, content: { raw: 'deleted text' }, deleted: true });
          return send(200, paged(items));
        }
        if (m[1]) return find(m[1]) ? send(200, show(find(m[1]))) : send(404, { type: 'error' });
        return send(200, paged(state.prs.map(show)));
      }

      // Bitbucket Data Center 1.0. Pages hold one item, so the client must follow nextPageStart.
      if ((m = /^\/rest\/api\/1\.0\/projects\/PRJ\/repos\/pilot\/pull-requests(?:\/(\d+))?(\/activities)?$/.exec(path))) {
        const STATES = { OPEN: 'OPEN', MERGED: 'MERGED', CLOSED: 'DECLINED' };
        const show = (p) => ({ id: p.number, state: STATES[p.state], fromRef: { id: `refs/heads/${p.branch}` }, toRef: { id: `refs/heads/${p.base}` }, links: { self: [{ href: `${state.web}/pull-requests/${p.number}/overview` }] } });
        const start = Number(url.searchParams.get('start') ?? 0);
        const paged = (items) => ({ values: items.slice(start, start + 1), isLastPage: start + 1 >= items.length, ...(start + 1 < items.length ? { nextPageStart: start + 1 } : {}) });
        if (req.method === 'POST' && !m[1]) {
          if (body.fromRef.repository.slug !== 'pilot' || body.toRef.repository.project.key !== 'PRJ') return send(400, { errors: [{ message: 'bad ref' }] });
          return send(201, show(commit(add(state, { branch: body.fromRef.id.replace('refs/heads/', ''), base: body.toRef.id.replace('refs/heads/', ''), title: body.title, body: body.description }))));
        }
        if (m[2]) {
          const items = commentsOf(state, Number(m[1])).map((c, i) => ({
            action: 'COMMENTED',
            commentAction: 'ADDED',
            comment: { id: i + 1, text: c.body, author: { name: c.author, displayName: c.author }, comments: [] },
            ...(c.path ? { commentAnchor: { path: c.path, line: c.line, lineType: 'ADDED', fileType: 'TO' } } : {}),
          }));
          items.push({ action: 'APPROVED', user: { name: 'carol' } });
          return send(200, paged(items));
        }
        if (m[1]) return find(m[1]) ? send(200, show(find(m[1]))) : send(404, { errors: [{ message: 'not found' }] });
        const at = url.searchParams.get('at');
        return send(200, paged(state.prs.filter((p) => `refs/heads/${p.branch}` === at).map(show)));
      }

      // Gitea 1.x. The list pages hold one item, as on a server whose page cap is below the client's limit.
      if ((m = /^\/api\/v1\/repos\/acme\/pilot\/(pulls|issues)(?:\/(\d+))?(\/reviews(?:\/(\d+)\/comments)?|\/comments)?$/.exec(path))) {
        const show = (p) => ({ number: p.number, state: p.state === 'OPEN' ? 'open' : 'closed', merged: p.state === 'MERGED', html_url: `${state.web}/pulls/${p.number}`, head: { ref: p.branch } });
        const page = Number(url.searchParams.get('page') ?? 1);
        const n = Number(m[2]);
        const notes = commentsOf(state, n);
        if (m[1] === 'pulls' && req.method === 'POST' && !m[2]) return send(201, show(commit(add(state, { branch: body.head, base: body.base, title: body.title, body: body.body }))));
        if (m[1] === 'issues' && m[3] === '/comments') return send(200, notes.filter((c) => !c.path).map((c) => ({ body: c.body, user: { login: c.author } })));
        if (m[4]) return send(200, notes.filter((c) => c.path).map((c) => ({ body: c.body, path: c.path, position: c.line, original_position: 0, user: { login: c.author } })));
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
