import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { boardName, canvas, findDetector, frameHtml, groups, imageBoard, MIN_WINDOW, screenSize, summarize, toDc } from '../templates/screens.mjs';

const script = join(import.meta.dirname, '..', 'templates', 'screens.mjs');
const SCREEN = `<!doctype html><html><head><meta name="screen" content="width=1280,height=800"><link href="https://fonts.googleapis.com/css2?family=Geist" rel="stylesheet"><style>.x{color:#0E1737}</style><script>alert(1)</script></head><body><main class="x"><h1>Claims</h1><button>Download</button></main><script>window.y=1</script></body></html>`;

test('a screen declares its size, with 1440 by 900 as the default', () => {
  assert.deepEqual(screenSize(SCREEN), { w: 1280, h: 800 });
  assert.deepEqual(screenSize('<html></html>'), { w: 1440, h: 900 });
});

test('toDc wraps a screen in the Design artboard skeleton', () => {
  const dc = toDc(SCREEN, 'A · review');
  assert.ok(dc.includes('<script src="./support.js"></script>'));
  assert.match(dc, /<x-dc>\n<helmet>\n<link href="https:\/\/fonts\.googleapis\.com[^>]+>\n<style>\nbody\{margin:0\}\n\.x\{color:#0E1737\}\n<\/style>\n<\/helmet>\n<main class="x">/);
  assert.match(dc, /data-props='\{"\$preview":\{"width":1280,"height":800\}\}'/);
  assert.match(dc, /class Component extends DCLogic/);
  assert.doesNotMatch(dc, /alert\(1\)|window\.y/, 'screen scripts are dropped');
});

test('board names are safe canvas paths and unique per group', () => {
  assert.equal(boardName('A ledger', '/x/01 review.html'), 'A-ledger-01-review.dc.html');
  assert.equal(boardName('-b', '/x/home.html'), 'b-home.dc.html');
});

test('canvas lays out one row per group and a title above each, with no overlap', () => {
  const rows = [{ group: 'A', boards: [{ path: 'A-1.dc.html', w: 1440, h: 900 }, { path: 'A-2.dc.html', w: 390, h: 844 }] }, { group: 'B', boards: [{ path: 'B-1.dc.html', w: 1440, h: 900 }] }];
  const c = canvas({ title: 'T', page: 'directions', pageName: 'Directions', rows, notes: { A: 'A Ledger' }, now: '2026-12-11T00:00:00Z' });
  assert.deepEqual(c.pages, [{ id: 'directions', name: 'Directions' }]);
  assert.equal(c.boards['A-2.dc.html'].x, 1440 + 80);
  assert.ok(c.boards['B-1.dc.html'].y >= c.boards['A-1.dc.html'].y + 900 + 120);
  assert.equal(c.notes['directions-A'].text, 'A Ledger');
  assert.equal(c.notes['directions-A'].kind, 'title1');
  assert.deepEqual(c.createdOnFiles, { v: 1, at: '2026-12-11T00:00:00Z' });
});

test('merging a new page keeps every board and adds the new ones below', () => {
  const first = canvas({ title: 'T', page: 'directions', pageName: 'Directions', rows: [{ group: 'A', boards: [{ path: 'A-1.dc.html', w: 1440, h: 900 }] }], now: 'x' });
  first.boards['A-1.dc.html'].title = 'kept';
  const merged = canvas({ existing: first, title: 'T', page: 'final', pageName: 'Final', rows: [{ group: 'flow', boards: [{ path: 'flow-1.dc.html', w: 1440, h: 900 }] }], now: 'y' });
  assert.equal(merged.boards['A-1.dc.html'].title, 'kept');
  assert.equal(merged.boards['flow-1.dc.html'].page, 'final');
  assert.deepEqual(merged.pages.map((p) => p.id), ['directions', 'final']);
  assert.equal(merged.createdOnFiles.at, 'x');
});

test('dc writes artboards, a Main cover and canvas.json from a screens folder', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-screens-')));
  mkdirSync(join(dir, 'screens', 'A'), { recursive: true });
  writeFileSync(join(dir, 'screens', 'A', 'review.html'), SCREEN);
  const r = spawnSync('node', [script, 'dc', join(dir, 'screens'), join(dir, 'out'), '--page', 'directions', '--page-name', 'Directions', '--title', 'Expense claim', '--note', 'A=A Ledger'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['Main.dc.html', 'A-review.dc.html', 'canvas.json']) assert.ok(existsSync(join(dir, 'out', 'project', f)), f);
  const c = JSON.parse(readFileSync(join(dir, 'out', 'project', 'canvas.json'), 'utf8'));
  assert.equal(c.order[0], 'Main.dc.html');
  assert.equal(c.title, 'Expense claim');
  assert.ok(readFileSync(join(dir, 'out', 'project', 'Main.dc.html'), 'utf8').includes('A Ledger'));
});

test('dc refuses a page id the canvas cannot hold', () => {
  const r = spawnSync('node', [script, 'dc', '/tmp', '/tmp/x', '--page', 'bad page!', '--page-name', 'X'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('image artboards show the uploaded preview at the screen size, and dc uses them with --images', () => {
  const board = imageBoard('/_blob/abc', 'A · review', 390, 844);
  assert.match(board, /<img src="\/_blob\/abc" alt="A · review" style="width: 390px; height: 844px; display: block">/);
  assert.match(board, /"\$preview":\{"width":390,"height":844\}/);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-screens-')));
  mkdirSync(join(dir, 'screens', 'A'), { recursive: true });
  writeFileSync(join(dir, 'screens', 'A', 'review.html'), SCREEN);
  writeFileSync(join(dir, 'map.json'), JSON.stringify({ 'A/review.html': '/_blob/xyz' }));
  const r = spawnSync('node', [script, 'dc', join(dir, 'screens'), join(dir, 'out'), '--page', 'directions', '--page-name', 'Directions', '--images', join(dir, 'map.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const art = readFileSync(join(dir, 'out', 'project', 'A-review.dc.html'), 'utf8');
  assert.ok(art.includes('/_blob/xyz'));
  assert.doesNotMatch(art, /<main class="x">/, 'the image board carries no screen HTML');
  writeFileSync(join(dir, 'empty.json'), '{}');
  assert.equal(spawnSync('node', [script, 'dc', join(dir, 'screens'), join(dir, 'out2'), '--page', 'd', '--page-name', 'D', '--images', join(dir, 'empty.json')], { encoding: 'utf8' }).status, 2);
});

test('a phone screen renders in an iframe of its own width, since headless Chrome lays out at least 500px', () => {
  assert.equal(MIN_WINDOW, 500);
  const html = frameHtml('file:///s/A/03-review-390.html', 390, 844);
  assert.match(html, /<iframe src="file:\/\/\/s\/A\/03-review-390\.html">/);
  assert.match(html, /iframe\{display:block;border:0;width:390px;height:844px\}/);
  assert.match(html, /html,body\{margin:0;overflow:hidden\}/);
});

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('render lays a 390px screen out at 390px', { skip: !existsSync(CHROME) && 'no local Chrome' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'screens-render-'));
  mkdirSync(join(dir, 'A'));
  // The page is 390px wide only when its media query sees 390: then the bar is navy, else coral.
  writeFileSync(join(dir, 'A', '01-phone.html'), '<!doctype html><html><head><meta name="screen" content="width=390,height=844"><style>body{margin:0}div{height:844px;background:#FF6436}@media (max-width:400px){div{background:#0E1737}}</style></head><body><div></div></body></html>');
  const r = spawnSync(process.execPath, [script, 'render', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const png = readFileSync(join(dir, 'A', '01-phone.png'));
  assert.equal(png.readUInt32BE(16), 390);
  assert.equal(png.readUInt32BE(20), 844);
  assert.deepEqual(firstPixel(png), [0x0e, 0x17, 0x37]);
});

// The top-left pixel of a PNG: on the first row every filter adds zero to the first pixel.
function firstPixel(png) {
  const idat = [];
  for (let i = 8; i < png.length;) {
    const len = png.readUInt32BE(i);
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT') idat.push(png.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return [raw[1], raw[2], raw[3]];
}

test('a screen variant follows its screen: 03-review, then 03-review-1024, then 04-ready', () => {
  const dir = mkdtempSync(join(tmpdir(), 'screens-order-'));
  mkdirSync(join(dir, 'claim'));
  for (const f of ['04-ready.html', '03-review-1024.html', '03-review.html', 'notes.md']) writeFileSync(join(dir, 'claim', f), '<html></html>');
  assert.deepEqual(groups(dir)[0].screens.map((f) => f.split('/').pop()), ['03-review.html', '03-review-1024.html', '04-ready.html']);
});

// A stand-in for Impeccable's detector: prints its version, or two findings for the first screen and exits 2.
function fakeDetector(dir) {
  const bin = join(dir, 'impeccable');
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi
[ "$1" = detect ] && [ "$2" = --json ] && [ "$3" = --no-config ] || { echo "bad args: $*" >&2; exit 1; }
f="$4"
printf '[{"antipattern":"low-contrast","severity":"warning","file":"%s","snippet":"2.1:1 (need 4.5:1)"},{"antipattern":"repeating-stripes-gradient","severity":"advisory","advisory":true,"file":"%s","snippet":"decorative stripes"}]' "$f" "$f"
exit 2
`);
  chmodSync(bin, 0o755);
  return bin;
}

test('findDetector takes SCREENS_DETECTOR, then the project copy, then the user copy, then PATH', () => {
  const t = mkdtempSync(join(tmpdir(), 'det-'));
  const make = (p) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, '#!/bin/sh\n'); chmodSync(p, 0o755); return p; };
  const proj = join(t, 'proj'), home = join(t, 'home'), bin = join(t, 'bin');
  assert.equal(findDetector({ env: { PATH: bin }, home, cwd: proj }), null);
  const onPath = make(join(bin, 'impeccable'));
  assert.equal(findDetector({ env: { PATH: bin }, home, cwd: proj }), onPath);
  const user = make(join(home, '.claude', 'skills', 'impeccable', 'scripts', 'impeccable'));
  assert.equal(findDetector({ env: { PATH: bin }, home, cwd: proj }), user);
  const project = make(join(proj, '.claude', 'skills', 'impeccable', 'scripts', 'impeccable'));
  assert.equal(findDetector({ env: { PATH: bin }, home, cwd: proj }), project);
  assert.equal(findDetector({ env: { PATH: bin, SCREENS_DETECTOR: onPath }, home, cwd: proj }), onPath);
  assert.equal(findDetector({ env: { PATH: bin, SCREENS_DETECTOR: join(t, 'missing') }, home, cwd: proj }), null, 'a set SCREENS_DETECTOR is the only place looked at');
});

test('summarize counts findings and advisories per screen, and lists clean screens', () => {
  const out = summarize({ version: '9.9.9', base: '/s', files: ['/s/a/01-x.html', '/s/a/02-y.html', '/s/b/03-z.html'], findings: [
    { antipattern: 'low-contrast', severity: 'warning', file: '/s/a/01-x.html', snippet: '2.1:1' },
    { antipattern: 'stripes', severity: 'advisory', advisory: true, file: '/s/a/01-x.html', snippet: 's'.repeat(300) },
    { antipattern: 'cramped-padding', severity: 'warning', file: '/s/b/03-z.html', snippet: '<li>' },
    { antipattern: 'cramped-padding', severity: 'warning', file: '/s/b/03-z.html', snippet: '<li>' },
  ] });
  assert.match(out, /^design check: Impeccable detector 9\.9\.9 on 3 screens$/m);
  assert.match(out, /^a\/01-x\.html: 1 finding, 1 advisory$/m);
  assert.match(out, /^  warning low-contrast: 2\.1:1$/m);
  assert.match(out, /^  advisory stripes: s{157}\.\.\.$/m);
  assert.match(out, /^a\/02-y\.html: clean$/m);
  assert.match(out, /^b\/03-z\.html: 2 findings, 0 advisories$/m);
  assert.match(out, /^  warning cramped-padding: <li> \(2 times\)$/m, 'identical findings print once with a count');
  assert.match(out, /^total: 3 findings and 1 advisory in 2 of 3 screens$/m);
});

test('check runs the detector on every screen and exits 0 with its findings', () => {
  const t = mkdtempSync(join(tmpdir(), 'chk-'));
  const dir = join(t, 'screens');
  mkdirSync(join(dir, 'claim'), { recursive: true });
  writeFileSync(join(dir, 'claim', '01-start.html'), SCREEN);
  writeFileSync(join(dir, 'claim', 'README.md'), '# not a screen');
  const r = spawnSync(process.execPath, [script, 'check', dir], { encoding: 'utf8', env: { ...process.env, SCREENS_DETECTOR: fakeDetector(t) } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Impeccable detector 9\.9\.9 on 1 screens/);
  assert.match(r.stdout, /claim\/01-start\.html: 1 finding, 1 advisory/);
  assert.match(r.stdout, /total: 1 finding and 1 advisory in 1 of 1 screens/);
});

test('check says skipped and exits 0 when no detector is installed', () => {
  const t = mkdtempSync(join(tmpdir(), 'chk-'));
  mkdirSync(join(t, 's'));
  writeFileSync(join(t, 's', '01-a.html'), SCREEN);
  const r = spawnSync(process.execPath, [script, 'check', join(t, 's')], { encoding: 'utf8', env: { ...process.env, SCREENS_DETECTOR: join(t, 'none') } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^design check: skipped, Impeccable's detector is not installed/m);
});

const realDetector = findDetector({ env: { PATH: process.env.PATH } });
test('check finds low-contrast text with the installed detector', { skip: !realDetector && 'Impeccable is not installed' }, () => {
  const t = mkdtempSync(join(tmpdir(), 'chk-'));
  writeFileSync(join(t, '01-grey.html'), '<!doctype html><html><head><style>body{background:#888;margin:0}p{color:#777;font-size:14px;padding:24px}</style></head><body><main><p>Total claimed SGD 1,284.50 across 12 receipts.</p></main></body></html>');
  const r = spawnSync(process.execPath, [script, 'check', t], { encoding: 'utf8', env: { ...process.env, SCREENS_DETECTOR: realDetector } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /low-contrast/);
});
