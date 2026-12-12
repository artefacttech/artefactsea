#!/usr/bin/env node
// Screens for the discover and specify stages. Agents write plain HTML screens; this script
//   render: screenshots each screen with a local Chrome (headless, file:// only) into <name>.png
//   dc:     turns the screens into Claude Design canvas artboards (project/<Name>.dc.html) and
//           project/canvas.json, one row per group (a design direction or a flow), on one page.
//           With --images <map.json> each artboard shows the screen's uploaded preview image: the
//           publishing chat must read every file it publishes, and a picture is read by looking at it.
//   check:  runs Impeccable's detector (`impeccable detect`) on each screen when it is installed, and
//           prints its findings per screen. Without the detector it prints `skipped` and exits 0.
// It calls no network itself and never publishes: the specify or discover chat publishes the folder.
// Screen convention: <dir>/<group>/<name>.html, optional <meta name="screen" content="width=1440,height=900">.
//
// Exit 0: done (check: findings included). Exit 1: a screen or the detector failed. Exit 2: usage error.

import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join, relative, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const USAGE = `usage: node screens.mjs render <screens-dir>
       node screens.mjs dc <screens-dir> <out-root> --page <id> --page-name <name> [--title <canvas title>] [--merge <canvas.json>] [--note <group>=<text> ...] [--images <map.json>]
       node screens.mjs check <screens-dir or screen.html> ...   (SCREENS_DETECTOR names the detector)
       map.json: {"<group>/<name>.html": "/_blob/<id>", ...}, the url upload_asset returned for each screen's PNG
       <screens-dir> holds one folder per group (a direction or a flow) with <name>.html screens.`;

class UsageError extends Error {}

export function screenSize(html) {
  const m = html.match(/<meta\s+name=["']screen["']\s+content=["']width=(\d+),\s*height=(\d+)["']/i);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 1440, h: 900 };
}

// A variant follows its screen: 03-review before 03-review-1024 (with .html, '-' sorts before '.').
export function groups(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new UsageError(`${dir} is no folder`);
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    .map((g) => ({ group: g, screens: readdirSync(join(dir, g)).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort().map((f) => join(dir, g, `${f}.html`)) }))
    .filter((g) => g.screens.length);
}

// A canvas path segment starts with a letter, digit or _, then only those and . - ; stems are unique.
// An artboard that shows a screen's uploaded preview image at the screen's size.
export function imageBoard(url, title, w, h) {
  const safe = String(url).replace(/"/g, '');
  return toDc(`<html><head><meta name="screen" content="width=${w},height=${h}"></head><body><div style="width: ${w}px; height: ${h}px; overflow: hidden; background: #ffffff"><img src="${safe}" alt="${title.replace(/"/g, '')}" style="width: ${w}px; height: ${h}px; display: block"></div></body></html>`, title);
}

export function boardName(group, file) {
  const stem = `${group}-${basename(file, '.html')}`.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[^A-Za-z0-9_]+/, '');
  return `${stem}.dc.html`;
}

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/'/g, '&#39;');
}

// Wraps a plain HTML screen in the Design artboard skeleton: styles and font links go to <helmet>,
// scripts are dropped (an artboard is markup only), the body goes inside <x-dc>.
export function toDc(html, title) {
  const { w, h } = screenSize(html);
  const head = (html.match(/<head[^>]*>([\s\S]*?)<\/head>/i) ?? [])[1] ?? '';
  const styles = [...head.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1].trim());
  const fonts = [...head.matchAll(/<link[^>]+href=["'](https:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*)["'][^>]*>/gi)].map((m) => m[0]);
  let body = (html.match(/<body[^>]*>([\s\S]*?)<\/body>/i) ?? [])[1] ?? html;
  body = body.replace(/<script[\s\S]*?<\/script>/gi, '').trim();
  const props = JSON.stringify({ $preview: { width: w, height: h } });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title.replace(/</g, '&lt;')}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
${fonts.join('\n')}
<style>
body{margin:0}
${styles.join('\n')}
</style>
</helmet>
${body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='${escapeAttr(props)}'>
class Component extends DCLogic {
renderVals() {
return {};
}
}
</script>
</body>
</html>
`;
}

// Builds or extends project/canvas.json: one row per group on the given page, below every row already there.
export function canvas({ existing, title, page, pageName, rows, notes = {}, now }) {
  const c = existing ? JSON.parse(JSON.stringify(existing)) : { v: 3, createdOnFiles: { v: 1, at: now }, title, launch: { view: 'canvas' }, pages: [], boards: {}, order: [], notes: {}, designSystems: [] };
  if (!c.title) c.title = title;
  c.pages = c.pages ?? [];
  if (!c.pages.some((p) => p.id === page)) c.pages.push({ id: page, name: pageName });
  const onPage = (b) => (b.page ?? c.pages[0]?.id) === page;
  let y = Math.max(0, ...Object.values(c.boards).filter(onPage).map((b) => b.y + b.h + 120 + 223), ...Object.values(c.notes ?? {}).filter(onPage).map((n) => n.y + 120));
  for (const row of rows) {
    const titleY = y;
    y += 223;
    let x = 0;
    for (const b of row.boards) {
      c.boards[b.path] = { x, y, w: b.w, h: b.h, title: b.title, page };
      if (!c.order.includes(b.path)) c.order.push(b.path);
      x += b.w + 80;
    }
    c.notes[`${page}-${row.group}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40)] = { x: 0, y: titleY, text: notes[row.group] ?? row.group, kind: 'title1', maxW: Math.max(x - 80, 400), page };
    y += Math.max(...row.boards.map((b) => b.h)) + 120;
  }
  return c;
}

function chrome() {
  const found = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => existsSync(p));
  if (!found) throw new UsageError('no Chrome found for render: install Google Chrome, or skip the previews');
  return found;
}

// Headless Chrome lays a page out at least 500px wide whatever --window-size says, and the
// screenshot then cuts that layout at the window width. A narrower screen (a phone) is drawn in
// an iframe of its own size, so its media queries and its fixed bars see the phone width.
// A framed screen is shot at the load event, which waits for the iframe: with a virtual-time
// budget Chrome left parts of a fixed bar unpainted inside the iframe.
export const MIN_WINDOW = 500;

export function frameHtml(src, w, h) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden}iframe{display:block;border:0;width:${w}px;height:${h}px}</style></head><body><iframe src="${src}"></iframe></body></html>`;
}

function render(dir) {
  const bin = chrome();
  let failed = 0;
  for (const { screens } of groups(dir)) {
    for (const file of screens) {
      const { w, h } = screenSize(readFileSync(file, 'utf8'));
      const png = file.replace(/\.html$/, '.png');
      let url = pathToFileURL(resolve(file)).href;
      let tmp;
      if (w < MIN_WINDOW) {
        tmp = mkdtempSync(join(tmpdir(), 'screens-'));
        writeFileSync(join(tmp, 'frame.html'), frameHtml(url, w, h));
        url = pathToFileURL(join(tmp, 'frame.html')).href;
      }
      const wait = tmp ? [] : ['--virtual-time-budget=4000'];
      const r = spawnSync(bin, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${w},${h}`, ...wait, `--screenshot=${png}`, url], { encoding: 'utf8' });
      if (tmp) rmSync(tmp, { recursive: true, force: true });
      if (!existsSync(png)) { failed++; console.error(`render failed: ${file}: ${(r.stderr || '').trim().split('\n').pop()}`); } else console.log(png);
    }
  }
  return failed;
}

function dc(dir, outRoot, opts) {
  const proj = join(outRoot, 'project');
  mkdirSync(proj, { recursive: true });
  const rows = [];
  for (const { group, screens } of groups(dir)) {
    const boards = screens.map((file) => {
      const html = readFileSync(file, 'utf8');
      const path = boardName(group, file);
      const title = `${group} · ${basename(file, '.html')}`;
      const size = screenSize(html);
      const url = opts.imageMap?.[`${group}/${basename(file)}`];
      if (opts.imageMap && !url) throw new UsageError(`--images has no url for ${group}/${basename(file)}`);
      writeFileSync(join(proj, path), url ? imageBoard(url, title, size.w, size.h) : toDc(html, title));
      return { path, title, ...size };
    });
    rows.push({ group, boards });
  }
  if (!rows.length) throw new UsageError(`${dir} holds no <group>/<name>.html screen`);
  const existing = opts.merge && existsSync(opts.merge) ? JSON.parse(readFileSync(opts.merge, 'utf8')) : null;
  const title = opts.title ?? 'Design';
  if (!existing) {
    // A new canvas opens on Main.dc.html: a cover that names the canvas and each group.
    const items = rows.map((r) => `<li style="margin: 0 0 12px">${(opts.notes[r.group] ?? r.group).replace(/</g, '&lt;')}</li>`).join('');
    writeFileSync(join(proj, 'Main.dc.html'), toDc(`<html><head><meta name="screen" content="width=880,height=560"><style>.cover{box-sizing:border-box;width:880px;height:560px;padding:64px;font:400 20px/1.5 system-ui,sans-serif;color:#1c1f2a;background:#fff}.cover h1{margin:0 0 24px;font-size:44px}</style></head><body><div class="cover"><h1>${title.replace(/</g, '&lt;')}</h1><ul style="margin: 0; padding-left: 24px">${items}</ul></div></body></html>`, title));
    rows.unshift({ group: 'cover', boards: [{ path: 'Main.dc.html', title, w: 880, h: 560 }] });
    opts.notes.cover = opts.notes.cover ?? title;
  }
  const c = canvas({ existing, title, page: opts.page, pageName: opts.pageName, rows, notes: opts.notes, now: new Date().toISOString() });
  writeFileSync(join(proj, 'canvas.json'), `${JSON.stringify(c, null, 2)}\n`);
  console.log(`${Object.keys(c.boards).length} artboards in ${join(proj, 'canvas.json')}; this call wrote ${rows.flatMap((r) => r.boards).length} on page ${opts.page}`);
}

// Impeccable's detector: SCREENS_DETECTOR when set (and then only it), else the project's copy, the
// user's copy, then an `impeccable` on PATH. Null when none is executable. The name differs from the
// launcher's own IMPECCABLE_BIN, which names the engine binary: pointing that at the launcher loops.
export function findDetector({ env = process.env, home = homedir(), cwd = process.cwd() } = {}) {
  const runnable = (p) => {
    try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; }
  };
  if (env.SCREENS_DETECTOR) return runnable(env.SCREENS_DETECTOR) ? env.SCREENS_DETECTOR : null;
  const tail = ['.claude', 'skills', 'impeccable', 'scripts', 'impeccable'];
  const paths = [join(cwd, ...tail), join(home, ...tail), ...String(env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'impeccable'))];
  return paths.find(runnable) ?? null;
}

function htmlFiles(target) {
  if (!existsSync(target)) throw new UsageError(`${target} does not exist`);
  if (!statSync(target).isDirectory()) return target.endsWith('.html') ? [resolve(target)] : [];
  return readdirSync(target, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? htmlFiles(join(target, e.name)) : e.name.endsWith('.html') ? [resolve(target, e.name)] : []));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summarize({ version, base, files, findings }) {
  const lines = [`design check: Impeccable detector ${version} on ${files.length} screens`];
  let flagged = 0, total = 0, advisories = 0;
  for (const file of files) {
    const mine = findings.filter((f) => resolve(f.file ?? '') === file);
    const adv = mine.filter((f) => f.advisory).length;
    const name = relative(base, file) || basename(file);
    if (!mine.length) { lines.push(`${name}: clean`); continue; }
    flagged++; total += mine.length - adv; advisories += adv;
    lines.push(`${name}: ${plural(mine.length - adv, 'finding')}, ${plural(adv, 'advisory').replace(/advisorys$/, 'advisories')}`);
    // One line per distinct finding: a rule that hits eight identical rows prints once, with its count.
    const seen = new Map();
    for (const f of mine) {
      const snippet = String(f.snippet ?? f.description ?? '').replace(/\s+/g, ' ');
      const line = `  ${f.advisory ? 'advisory' : f.severity ?? 'finding'} ${f.antipattern}: ${snippet.length > 160 ? `${snippet.slice(0, 157)}...` : snippet}`;
      seen.set(line, (seen.get(line) ?? 0) + 1);
    }
    for (const [line, n] of seen) lines.push(n > 1 ? `${line} (${n} times)` : line);
  }
  lines.push(`total: ${plural(total, 'finding')} and ${plural(advisories, 'advisory').replace(/advisorys$/, 'advisories')} in ${flagged} of ${files.length} screens`);
  return lines.join('\n');
}

export function check(targets) {
  const files = targets.flatMap(htmlFiles);
  if (!files.length) throw new UsageError(`no .html screen in ${targets.join(' ')}`);
  const bin = findDetector();
  if (!bin) {
    console.log("design check: skipped, Impeccable's detector is not installed (https://github.com/pbakaus/impeccable). Check the screens by hand with the design-critique skill.");
    return 0;
  }
  const version = spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout?.trim() || 'unknown';
  // --no-config: the result depends on the screens alone, never on the caller's folder or ignore rules.
  const r = spawnSync(bin, ['detect', '--json', '--no-config', ...files], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 2) {
    console.error(`design check: the detector failed (exit ${r.status}): ${(r.stderr || r.error?.message || '').trim().slice(0, 500)}`);
    return 1;
  }
  const findings = r.stdout.trim() ? JSON.parse(r.stdout) : [];
  const base = targets.length === 1 && statSync(targets[0]).isDirectory() ? resolve(targets[0]) : process.cwd();
  console.log(summarize({ version, base, files, findings }));
  return 0;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opts = { notes: {} };
  const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (['--page', '--page-name', '--title', '--merge'].includes(a)) opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = rest[++i];
    else if (a === '--images') opts.imageMap = JSON.parse(readFileSync(rest[++i], 'utf8'));
    else if (a === '--note') { const [g, ...t] = String(rest[++i]).split('='); opts.notes[g] = t.join('='); }
    else if (a.startsWith('--')) throw new UsageError(`unknown flag ${a}`);
    else pos.push(a);
  }
  if (cmd === 'render' && pos.length === 1) process.exit(render(pos[0]) ? 1 : 0);
  if (cmd === 'check' && pos.length >= 1) process.exit(check(pos));
  if (cmd === 'dc' && pos.length === 2) {
    if (!opts.page || !opts.pageName) throw new UsageError('dc needs --page <id> and --page-name <name>');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(opts.page)) throw new UsageError('--page: 1 to 40 of A-Z a-z 0-9 _ -');
    dc(pos[0], pos[1], opts);
    return;
  }
  throw new UsageError(cmd ? `bad arguments for ${cmd}` : 'give a command');
}

const invoked = process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]));
if (invoked) {
  try {
    main();
  } catch (e) {
    console.error(`screens: ${e.message}${e instanceof UsageError ? `\n${USAGE}` : ''}`);
    process.exit(2);
  }
}
