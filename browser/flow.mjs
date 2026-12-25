// The main flows on an iPhone-sized page: BROWSER=webkit (Safari's engine) or chromium. Fake houses, a fake n8n, the
// built package at its real name through a local proxy: nothing here reaches the real site. Every server takes a free port.
import { chromium, firefox, webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fakeN8n, KEYS } from '../test/fake-n8n.mjs';

const kind = process.env.BROWSER || 'webkit', ROOT = new URL('..', import.meta.url).pathname, OUT = process.env.OUT || ROOT + 'shots';
const W = mkdtempSync(tmpdir() + '/carol-'), O = 'https://carol.rfgce.org/', M = 'The next house is not selected yet.';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const until = async (url) => { for (let i = 0; i < 60; i++) { try { await fetch(url); return; } catch { await sleep(150); } } throw new Error('not up: ' + url); };

// ---- which flows: GROUP picks one independent part, so that parts and browsers run side by side. Without it: all of them, one after the other.
const GROUPS = {
  form: ['sign-up form', 'phone number on the form', 'standby page'],
  calls: ['ready with a list', 'Share and the caroling link', 'Call buttons', 'a pasted message'],
  plan: ['leader asks and is approved', 'adds houses', 'closes and comes back', 'reorders by dragging', 'map', 'Upload image', 'New sign-ups', 'several houses at once', 'Share and the caroling link'],
  one: ['ready with a list', 'Share and the caroling link', 'Next house then Undo', 'quick taps with the home server down', 'reload keeps the step', 'Finish then Undo'],
  gps: ['ready with a list', 'Share and the caroling link', 'arrival by GPS'],
  go: ['ready with a list', 'an old group link'],
  steps: ['ready with a list', 'Share and the caroling link', 'a run of the version before, at each step'],
  run: ['ready with a list', 'Share and the caroling link', 'run: start', 'new version mid-run', 'church service down', 'home server down', 'quick taps on a slow signal', 'finish'],
  tabs: ['ready with a list', 'Share and the caroling link', 'tabs at every step', 'adds a house mid-run', 'carries on after Finish'],
  versions: ['ready with a list', 'Share and the caroling link', 'the version before and this one'],
  'reload-run': ['ready with a list', 'Share and the caroling link', 'run: start', 'hot reload mid-run'],
  'reload-list': ['ready with a list', 'hot reload on the list'],
};
const GROUP = process.env.GROUP || '';
if (GROUP && !GROUPS[GROUP]) throw new Error('no such group: ' + GROUP);
const wanted = (name) => (GROUP ? GROUPS[GROUP].some((x) => name.startsWith(x)) : name !== 'ready with a list');

// ---- servers: the package in versions A to D and the version before (OLD), n8n, David's host page
const OLD_REF = process.env.OLD_REF || 'c240e7bd0adcdee67cae9a7347ac15c4a84e7b3b';
if (!GROUP || ['versions', 'steps'].includes(GROUP)) { // the release a phone may come from, or go back to
  mkdirSync(`${W}/srcOLD`); mkdirSync(`${W}/OLD`); execSync(`git -C ${ROOT} archive ${OLD_REF} | tar -x -C ${W}/srcOLD`);
  execSync(`node ${W}/srcOLD/live/build.mjs ${W}/srcOLD ${W}/OLD`); writeFileSync(`${W}/OLD/public-key.pem`, KEYS.publicKey);
}
for (const k of ['A', 'B', 'C', 'D']) {
  cpSync(ROOT, `${W}/src${k}`, { recursive: true, filter: (f) => !/\/(\.git|node_modules|shots|data)(\/|$)/.test(f) });
  if (k !== 'A') for (const f of ['app', 'home', 'access', 'sync', 'run', 'live', 'ui', 'display']) appendFileSync(`${W}/src${k}/js/${f}.js`, `\nglobalThis.__ver = '${k}';\n`);
  mkdirSync(`${W}/${k}`); execSync(`node ${W}/src${k}/live/build.mjs ${W}/src${k} ${W}/${k}`); writeFileSync(`${W}/${k}/public-key.pem`, KEYS.publicKey);
}
const n = await fakeN8n('k').start(0), kids = [], signups = [], sent = [], refused = new Set();
let app = 0, pr = null, jitter = false, writes = 0, round = 0, dropped = 0, late = 0;
let taps = 0; // this test taps faster than anyone: each status counts as another phone, or the service's limit of 60 a minute stops it
const up = async (k) => { app = await free(); pr = spawn('node', ['server.mjs'], { cwd: `${W}/${k}`, env: { PATH: process.env.PATH, PORT: String(app), PAGES: 'on', STATE_FILE: W + '/last.json', SITES: O.slice(0, -1), HOME_URL: n.url }, stdio: 'ignore' }); kids.push(pr); await until(`http://127.0.0.1:${app}/`); };
const down = async () => { pr.kill(); await sleep(300); };
await up('A');
mkdirSync(W + '/srcA/data'); writeFileSync(W + '/srcA/data/leader-key.txt', 'k');
const hostPort = await free(), HOST = `http://127.0.0.1:${hostPort}/`;
kids.push(spawn('python3', ['serve.py', String(hostPort)], { cwd: W + '/srcA', env: { ...process.env, CAROL_LEADER_URL: n.url + '-owner' }, stdio: 'ignore' })); await until(HOST);

// ---- the internet, as far as these pages may see it
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=carol.rfgce.org -keyout ${W}/k.pem -out ${W}/c.pem 2>/dev/null`);
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const pass = (q, r, port, path = q.url) => { const u = http.request({ port, host: '127.0.0.1', method: q.method, path, headers: { ...q.headers, 'x-forwarded-for': q.url === '/live/write' ? `5.5.5.${++taps % 200}` : '5.5.5.5' } }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); a.on('error', () => r.destroy()); }); u.on('error', () => { if (!r.headersSent) r.writeHead(502); r.end(); }); q.pipe(u); r.on('close', () => u.destroy()); };
const web = https.createServer({ key: readFileSync(W + '/k.pem'), cert: readFileSync(W + '/c.pem') }, async (q, r) => {
  const u = new URL(q.url, 'https://' + q.headers.host), json = (o) => r.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(o));
  if (u.hostname === 'carol.rfgce.org') {
    // Slow phone signal: the first status of a round takes longer than the ones after it. One the phone gave up on never arrives.
    if (jitter && u.pathname === '/live/write') { const mine = ++writes, slowFirst = !round++; let gone = false; r.on('close', () => { gone = true; }); await sleep(slowFirst ? 1800 : 150); if (gone) { dropped++; return; } if (writes > mine) late++; }
    return pass(q, r, app);
  }
  if (q.method === 'OPTIONS') return r.writeHead(204, cors).end();
  if (u.pathname === '/webhook/carol-signup') { let t = ''; for await (const c of q) t += c; signups.push(JSON.parse(t)); return json({ ok: true }); }
  if (u.hostname === 'n8n.bratkov.digital') { let t = ''; q.on('data', (c) => { t += c; }); q.on('end', () => sent.push(t)); return pass(q, r, new URL(n.url).port); }
  if (u.hostname === 'photon.komoot.io') {
    const s = u.searchParams.get('q'), m = /^(\d+)\s+(\w+)/.exec(s), k = m ? +m[1] : 0;
    return json({ features: m ? [{ geometry: { coordinates: [-122.62 + ((k * 7) % 23) / 900, 45.40 + ((k * 5) % 19) / 900] }, properties: { housenumber: m[1], street: 'Fake Street', name: '', city: 'Portland', state: 'Oregon', postcode: '97267', countrycode: 'US', type: 'house', osm_key: 'place' } }] : [] });
  }
  if (u.hostname === 'router.project-osrm.org') {
    const pts = u.pathname.split('/').pop().split(';').map((x) => x.split(',').map(Number)), d = (a, b) => Math.round(Math.hypot(a[0] - b[0], a[1] - b[1]) * 20000);
    if (!u.pathname.startsWith('/table')) return json({ code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates: pts }, duration: 1, distance: 1 }] });
    const pick = (k) => { const v = u.searchParams.get(k); return v && v !== 'all' ? v.split(';').map(Number) : pts.map((_, i) => i); }, A = pick('sources'), B = pick('destinations');
    return json({ code: 'Ok', durations: A.map((a) => B.map((b) => d(pts[a], pts[b]))), distances: A.map((a) => B.map((b) => d(pts[a], pts[b]) * 10)) });
  }
  if (u.hostname === 'tile.openstreetmap.org') return r.writeHead(200, { ...cors, 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e8e4d8" stroke="#bbb"/></svg>');
  r.writeHead(404, cors).end();
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const proxy = http.createServer((q, r) => r.writeHead(502).end());
proxy.on('connect', (q, sock) => {
  const [host, port] = q.url.split(':'), mine = /^(carol\.rfgce\.org|n8n\.bratkov\.digital|photon\.komoot\.io|router\.project-osrm\.org|tile\.openstreetmap\.org)$/.test(host);
  if (!mine && !/(^|\.)(hivemq\.com|unpkg\.com|googleapis\.com|gstatic\.com)$/.test(host)) { refused.add(host); sock.end('HTTP/1.1 502 no\r\n\r\n'); return; }
  const to = mine ? net.connect(web.address().port, '127.0.0.1') : net.connect(+port, host);
  to.on('connect', () => { sock.write('HTTP/1.1 200 ok\r\n\r\n'); to.pipe(sock); sock.pipe(to); });
  for (const [a, b] of [[to, sock], [sock, to]]) { a.on('error', () => b.destroy()); a.on('close', () => b.destroy()); }
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));

// ---- phones
const b = await { chromium, firefox, webkit }[kind].launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: '127.0.0.1' } });
console.log(kind, b.version(), GROUP || 'everything');
// iPhones, and for Firefox a Galaxy S25 Ultra. Playwright's Firefox has no "isMobile".
const PHONE = kind === 'firefox' ? { viewport: { width: 412, height: 915 }, deviceScaleFactor: 3, hasTouch: true, userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0' } : devices['iPhone 15'];
const said = [];
const phone = async (name) => {
  const ctx = await b.newContext({ ...PHONE, ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'America/Los_Angeles' });
  ctx.setDefaultTimeout(20000);
  const watch = (p) => { p.on('pageerror', (e) => said.push(`${name} PAGE ERROR ${e.message}`)); p.on('console', (m) => { if (m.type() === 'error') said.push(`${name}: ${m.text().slice(0, 220)} ${(m.location().url || '').slice(0, 90)}`); }); };
  ctx.on('page', watch);
  return { ctx, page: await ctx.newPage() };
};
const text = (p, sel, re, ms = 20000) => p.waitForFunction(([s, r]) => { const x = document.querySelector(s); return x && !x.hidden && new RegExp(r).test(x.textContent); }, [sel, re], { timeout: ms });
const shot = (p, f) => p.screenshot({ path: `${OUT}/${kind}-${f}.png` });
const houses = (p) => p.$$eval('#stop-list li.stop .stop-name', (a) => a.map((x) => x.textContent));
const add = async (p, t) => { await p.fill('#stop-address', t); await p.click('#add-stop-btn'); await p.waitForFunction((k) => [...document.querySelectorAll('#stop-list .stop-name')].some((x) => x.textContent.startsWith(k)), t.split(' ')[0] + ' '); };
const fits = async (p, l) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), l + ' is wider than the phone');
const ready = async (x = p) => { await x.waitForLoadState(); await sleep(300); await go(x, 'houses'); await x.waitForSelector('#stop-list li.stop:visible'); await sleep(300); }; // the page opens on Now
/** Set a time on the sign-up form as a person does: iPhones have the 12-hour wheels (5-minute steps), others the browser's own input. */
const WHEELS = existsSync(ROOT + 'js/time-wheel.js') && /iPhone|iPad/.test(PHONE.userAgent);
const setTime = async (x, box, hhmm) => {
  if (!WHEELS) return x.fill(box, hhmm);
  const [h, m] = hhmm.split(':').map(Number);
  await x.tap(box + '-btn'); await x.waitForSelector('dialog.tw[open]');
  for (const [wheel, row] of [['hour', String((h + 11) % 12 + 1)], ['minute', String(m).padStart(2, '0')], ['half', h < 12 ? 'AM' : 'PM']]) {
    const at = x.locator(`#tw-${wheel} .tw-row`).getByText(row, { exact: true });
    await at.evaluate((n) => { n.parentElement.scrollTop = n.offsetHeight * [...n.parentElement.children].indexOf(n); }); // where a finger's swipe ends
    await x.waitForFunction(([w, t]) => document.querySelector(`#tw-${w} [aria-selected="true"]`)?.textContent === t, [wheel, row]);
  }
  await x.tap('.tw-done'); await x.waitForSelector('dialog.tw', { state: 'hidden' });
  assert.equal(await x.inputValue(box), hhmm); assert.equal(await x.textContent(box + '-btn'), `${(h + 11) % 12 + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`);
};
let failed = 0;
const ONLY = process.env.ONLY; // e.g. ONLY="sign-up form"; the later flows need the earlier ones
const flow = async (name, f, p) => { if (!wanted(name) || (ONLY && !name.includes(ONLY)) || (process.env.SKIP && new RegExp(process.env.SKIP).test(name))) return; const t = Date.now(); try { await f(); console.log('ok  ', name, Date.now() - t, 'ms'); } catch (e) { failed++; console.log('FAIL', name, e.message.slice(0, 500), (e.stack.match(/flow\.mjs:\d+/g) || []).slice(0, 2).join()); if (p && p()) await shot(p(), 'FAIL-' + name.replace(/\W+/g, '-')).catch(() => {}); } };

let L = await phone('leader'), p = L.page, D = await phone('host'), d = D.page, C = await phone('caroler'), c = C.page, code = '';
await flow('sign-up form', async () => {
  const { page: s } = await phone('family');
  await s.goto(O + 'signup'); await text(s, 'h1', 'Колядки'); if (WHEELS) await s.waitForSelector('#su-to-btn'); await fits(s, 'form'); await shot(s, '01-signup');
  assert.deepEqual([await s.inputValue('#su-from'), await s.inputValue('#su-to')], ['18:00', '21:00']);
  const box = await s.$$eval('.su-times label, .su-times input, .su-times button', (a) => a.filter((x) => x.checkVisibility()).map((x) => { const r = x.getBoundingClientRect(); return [r.top, r.height, r.left, r.right].map(Math.round); }));
  console.log('      labels and time boxes [top, height, left, right]', JSON.stringify(box)); assert.equal(box[1][0], box[3][0]); assert.ok(box[1][3] <= box[3][2]);
  await s.fill('#su-address', '104 Fake St'); await s.waitForSelector('#su-address-list li'); await s.tap('#su-address-list li'); assert.match(await s.inputValue('#su-address'), /104 Fake St/); await s.fill('#su-phone', '3605550123');
  await setTime(s, '#su-from', '06:00'); await s.tap('#su-send'); await text(s, '#su-sure-text', '6:00 утра'); await shot(s, '02-morning'); assert.equal(signups.length, 0);
  await s.tap('#su-change'); await setTime(s, '#su-from', '18:30'); await setTime(s, '#su-to', '18:15'); await s.tap('#su-send'); await text(s, '#su-times-error', 'позже');
  await setTime(s, '#su-to', '20:15'); await s.tap('#lang'); await text(s, 'h1', 'Carolers at'); await s.tap('#su-send'); await s.waitForSelector('#su-thanks:visible');
  assert.deepEqual([signups[0].ready_from, signups[0].no_after], ['18:30', '20:15']); assert.ok(signups[0].lat); await s.reload(); await text(s, 'h1', 'Carolers at');
});
// What the clipboard does: the text arrives at once, as typed input.
const paste = async (x, sel, t) => { await x.fill(sel, ''); await x.focus(sel); await x.evaluate((v) => document.execCommand('insertText', false, v), t); };
await flow('phone number on the form', async () => {
  const { page: s, ctx } = await phone('family with a phone'), had = signups.length;
  await s.goto(O + 'signup'); await s.tap('#lang'); await text(s, 'h1', 'Carolers at'); await s.fill('#su-address', '107 Fake St'); await s.waitForSelector('#su-address-list li'); await s.tap('#su-address-list li');
  const good = '(360) 555-0123', typed = async (t) => { await s.fill('#su-phone', ''); await s.locator('#su-phone').pressSequentially(t, { delay: 15 }); await s.locator('#su-phone').blur(); return s.inputValue('#su-phone'); };
  for (const t of ['3605550123', '+13605550123', '+1 360 555 0123', '13605550123', '1 (360) 555-0123', '360.555.0123']) assert.equal(await typed(t), good, 'typed ' + t);
  for (const t of ['+1 (360) 555-0123', '13605550123', '+13605550123', '360-555-0123', ' 360 555 0123 ']) { await paste(s, '#su-phone', t); await s.locator('#su-phone').blur(); assert.equal(await s.inputValue('#su-phone'), good, 'pasted ' + t); }
  await typed('360555'); await s.tap('#su-send'); await text(s, '#su-phone-error', '10 digits'); await shot(s, '02c-phone'); await fits(s, 'phone'); await sleep(500); assert.equal(signups.length, had, 'a short number was sent');
  await s.fill('#su-phone', ''); await s.tap('#su-send'); await text(s, '#su-phone-error', '^Please add your phone number'); await sleep(700); assert.ok(await s.isVisible('#su-phone-error')); assert.ok(await s.isHidden('#su-thanks')); assert.equal(signups.length, had, 'sent without a phone number'); await shot(s, '02d-no-phone');
  assert.ok(await s.evaluate(() => document.querySelector('#su-phone').getBoundingClientRect().top < document.querySelector('#su-name').getBoundingClientRect().top), 'phone above the family name');
  await typed('+13605550123'); await s.tap('#su-send'); await s.waitForSelector('#su-thanks:visible'); assert.equal(signups.length, had + 1); assert.equal(signups.at(-1).phone, good); await ctx.close();
});
await flow('leader asks and is approved', async () => {
  await d.goto(HOST + 'approve'); await text(d, '#say', '^Open'); await p.goto(O + 'lead'); await p.fill('#ask-name', 'Sam'); await shot(p, '03-ask'); await p.tap('#ask-btn'); await p.waitForSelector('#wait:visible');
  await d.waitForSelector('#asks .btn-primary'); await d.tap('#asks .btn-primary'); await text(d, '#say', '^Locked: only Sam$'); await p.waitForSelector('#stop-address:visible');
}, () => p);
// ---- the leader's screens, before and after the bottom bar (Now, Houses, Map)
const BAR = /Carry on/.test(readFileSync(ROOT + 'js/app.js', 'utf8') + readFileSync(ROOT + 'js/run.js', 'utf8') + readFileSync(ROOT + 'index.html', 'utf8'));
const SHOWN = { now: '#run-main', houses: '#stop-address', map: '#map' };
const go = async (x, where, bar = BAR) => {
  if (bar) await x.tap('#tab-' + where);
  else await x.evaluate((h) => { location.hash = h; }, { now: '#run', houses: '#admin', map: '#map' }[where]);
  await x.waitForSelector(SHOWN[where] + ':visible');
};
const ONE = !/`Go to \$\{/.test(readFileSync(ROOT + 'js/run.js', 'utf8')); // one big button a house, "Next house", and no question in between
const lastTap = new Map();
/** The big button. With one button a house a second tap within 1.5 s is ignored on purpose, so wait that out. */
const main = async (x, one = ONE) => { if (one) await sleep(Math.max(0, (lastTap.get(x) || 0) + 1700 - Date.now())); await x.tap('#run-main'); lastTap.set(x, Date.now()); };
const tapFast = (x) => x.tap('#run-main', { force: true }); // like a finger: does not wait until the button is ready
const asked = async (x) => /^Go to/.test(await x.textContent('#run-main'));
const untilTrack = (x, f, a, ms = 8000) => x.waitForFunction(([g, v]) => { const r = JSON.parse(localStorage['carolroute.state.v1']).routes[0], t = JSON.parse(localStorage['carolroute.go.' + r.channelId] || 'null')?.track; return new Function('t', 'v', 'return ' + g)(t || {}, v); }, [f, a], { timeout: ms });
const start = async (x, bar = BAR) => { if (bar) { await go(x, 'now', bar); await text(x, '#run-main', '^Start'); await main(x); } else await x.tap('#start-btn'); await sleep(200); };
/** Start, and on the way to the first house. */
const begin = async (x, bar = BAR) => { await start(x, bar); if (await asked(x)) await x.tap('#run-main'); await untilTrack(x, "t.phase === 'traveling'"); };
/** Arrived. */
const here = async (x, one = ONE) => { if (one) await x.getByText(/^We.re here/).filter({ visible: true }).first().tap(); else await x.tap('#run-main'); await untilTrack(x, "t.phase === 'at-stop'"); lastTap.set(x, Date.now()); };
/** On to the next house, from the way there or from singing. */
const next = async (x, one = ONE) => { const t = await track(x); if (!one) { if (t.phase === 'traveling') await here(x, false); if (!(await asked(x))) await x.tap('#run-main'); await text(x, '#run-main', '^Go to'); await x.tap('#run-main'); } else await main(x, true); await untilTrack(x, "t.phase === 'traveling' && t.cur !== v", t.cur); };
const track = (x) => x.evaluate(() => { const r = JSON.parse(localStorage['carolroute.state.v1']).routes[0], g = JSON.parse(localStorage['carolroute.go.' + r.channelId] || 'null'); return g && { phase: g.track.phase, cur: g.track.cur, status: g.track.status }; });
const stored = (x) => x.evaluate(() => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.map((s) => s.label));
const face = async (x) => ({ label: await x.textContent('.run-label'), name: await x.textContent('#run-name'), button: await x.textContent('#run-main') });
const over = async (x) => (await track(x))?.phase === 'finished';
const SECRET = 's'.repeat(43);
await flow('ready with a list', async () => { // already approved, 14 houses
  const hash = createHash('sha256').update(SECRET).digest('hex'); n.table.set('access', { rid: 'access', hash, state: 'locked', name: 'Sam', at: 1 }); n.table.set('r:' + hash, { rid: 'r:' + hash, hash, state: 'approved', name: 'Sam', at: 1 });
  await p.goto(O + 'signup'); await p.evaluate(([secret, ks]) => {
    localStorage['carolroute.lead'] = JSON.stringify({ secret, name: 'Sam', state: 'approved' });
    localStorage['carolroute.state.v1'] = JSON.stringify({ version: 2, seenStarters: [], activeRouteId: 'r_a', routes: [{ id: 'r_a', name: 'Caroling', start: { label: 'Ebenezer Church', lat: 45.4088454, lng: -122.627944 }, minutesPerHouse: 5, provider: 'osrm', channelId: [...crypto.getRandomValues(new Uint8Array(20))].map((x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join(''), stops: ks.map((k) => ({ id: 's_' + k, label: k + ' Fake Street, Portland, OR 97267', lat: k === 202 ? 45.40 + ((201 * 5) % 19) / 900 + 0.0004 : 45.40 + ((k * 5) % 19) / 900, lng: -122.62 + (((k === 202 ? 201 : k) * 7) % 23) / 900, publicName: '', earliest: '', latest: '', minutes: null, token: 'tok' + k })) }] });
  }, [SECRET, GROUP === 'gps' ? [101, 201, 202, 107] : [101, 103, 104, 107, 112, 115, 118, 121, 123, 126, 129, 131, 135, 139]]);
  // Location works and is far from every house, so no house is reached by itself in the middle of a test.
  await L.ctx.setGeolocation({ latitude: 45.4088454, longitude: -122.627944, accuracy: 8 }); await L.ctx.grantPermissions(['geolocation'], { origin: O.replace(/\/$/, '') });
  await p.goto(O); await ready(); assert.equal((await houses(p)).length, GROUP === 'gps' ? 4 : 14); await text(p, '#save-status', '^Saved$');
}, () => p);
await flow('adds houses', async () => { for (const k of [104, 107, 112, 118]) await add(p, k + ' Fake St, Portland'); await text(p, '#save-status', '^Saved$'); await fits(p, 'planner'); await shot(p, '04-list'); }, () => p);
await flow('closes and comes back', async () => { const was = await houses(p); await p.close(); p = await L.ctx.newPage(); await p.goto(O); await ready(); assert.deepEqual(await houses(p), was); }, () => p);
await flow('reorders by dragging', async () => {
  const was = await houses(p); await p.locator('#stop-list .handle').first().scrollIntoViewIfNeeded(); await sleep(1500);
  const h = await p.locator('#stop-list .handle').first().boundingBox(), x = h.x + h.width / 2, y = h.y + h.height / 2;
  if (kind === 'firefox') { // its test mouse sends no pointer events on a touch screen: the finger's events are made here
    const at = (type, to) => p.locator('#stop-list .handle').first().evaluate((el, [t, cx, cy]) => (window.__h = t === 'pointerdown' ? el : window.__h).dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 77, pointerType: 'touch', isPrimary: true, clientX: cx, clientY: cy })), [type, x, to]);
    await at('pointerdown', y); for (let k = 10; k <= 100; k += 10) { await at('pointermove', y + k); await sleep(16); } await shot(p, '05-drag'); await at('pointerup', y + 100); await sleep(400);
  } else { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x, y + 30, { steps: 4 }); await p.mouse.move(x, y + 100, { steps: 6 }); await shot(p, '05-drag'); await p.mouse.up(); await sleep(400); }
  const now = await houses(p); assert.notDeepEqual(now, was); assert.deepEqual([...now].sort(), [...was].sort());
}, () => p);
await flow('map', async () => {
  await go(p, 'map'); await p.waitForSelector('.pin-todo'); await p.waitForFunction(() => document.querySelector('.route-line')); await sleep(1200); await shot(p, '06-map'); await fits(p, 'map');
  const was = await houses(p); await p.locator('.pin-todo', { hasText: /^3$/ }).tap(); await text(p, '#map-pick-name', '^3\\.'); await p.tap('#map-earlier'); await sleep(400); assert.equal((await houses(p))[1], was[2]); await shot(p, '07-map-pick'); await go(p, 'houses');
}, () => p);
await flow('Upload image', async () => {
  const g = await b.newPage({ viewport: { width: 390, height: 500 }, deviceScaleFactor: 3 });
  await g.setContent('<body style="font:17px sans-serif;background:#fff;margin:12px">' + [['Houses for tomorrow'], ['123 Fake Street, Portland, OR 97267'], ['Grandma 126 Fake St', 'Portland OR 97267']].map((l) => `<div style="background:#e5e5ea;border-radius:18px;padding:10px 14px;margin:0 20px 10px 0">${l.join('<br>')}</div>`).join('')); await g.screenshot({ path: W + '/houses.png' }); await g.close();
  await p.setInputFiles('#image-file', W + '/houses.png'); await text(p, '#found-h', 'Found|No addr|Could not', 90000); await shot(p, '08-found'); assert.match(await p.textContent('#found-h'), /Found 2/); await p.tap('#found-add'); await p.waitForFunction(() => document.querySelectorAll('#stop-list li.stop').length === 6);
  if (await p.isVisible('#found-dlg')) await p.keyboard.press('Escape');
}, () => p);
await flow('New sign-ups: Add, Not now, Add all, Times changed', async () => {
  const at = (m) => new Date(Date.now() - m * 60000).toISOString(), row = (id, k, name, a, z, m) => ({ id, household: name, address: `${k} Fake Street, Portland, OR 97267`, lat: 45.40 + ((k * 5) % 19) / 900, lng: -122.62 + ((k * 7) % 23) / 900, ready_from: a, no_after: z, created: at(m) });
  const before = (await houses(p)).length, card = (t) => p.locator('#signup-box li.signup', { hasText: t }), check = () => p.evaluate(() => dispatchEvent(new Event('online')));
  n.signups = [row(1, 131, 'Family One', '18:00', '21:00', 50), row(2, 135, 'Family Two', '18:30', '20:00', 40), row(3, 139, 'Family Three', '17:00', '19:00', 30), row(4, 142, 'Family Four', '19:00', '21:30', 20)];
  await check(); await text(p, '#signup-box', 'New sign-ups'); assert.equal(await p.locator('#signup-box li.signup').count(), 4); if (ONE) { await text(p, '#signup-count', '^4'); assert.ok(await p.isVisible('#signup-count')); } await fits(p, 'sign-ups'); await p.locator('#signup-box').scrollIntoViewIfNeeded(); await shot(p, '08b-signups');
  const len = (k) => p.waitForFunction((x) => document.querySelectorAll('#stop-list li.stop').length === x, k);
  await card('Family One').getByText('Add', { exact: true }).tap(); await len(before + 1); await card('Family Two').getByText('Not now').tap(); await text(p, '#signup-box', 'Not now \\(1\\)');
  await p.locator('#signup-box .signup-all').tap(); await len(before + 3); await sleep(500); await p.locator('#signup-box summary').tap(); await card('Family Two').getByText('Add', { exact: true }).tap(); await len(before + 4);
  n.signups.push(row(5, 131, 'Family One', '19:15', '20:45', 0)); await check(); await text(p, '#signup-box', 'Times changed'); await shot(p, '08c-times'); await card('Family One').getByText('Update', { exact: true }).tap(); await p.waitForFunction(() => /7:15 PM to 8:45 PM/.test(document.querySelector('#stop-list').textContent)); await fits(p, 'list with times');
  await sleep(3000); await p.reload(); await ready(); await sleep(1500); assert.equal((await houses(p)).length, before + 4); assert.ok(await p.isHidden('#signup-box'), 'nothing left to decide after a reload'); if (ONE) assert.ok(await p.isHidden('#signup-count'));
}, () => p);
const FOUR = ['Zimin- 171 Fake Street, Portland, OR 97267', 'Petrov 173 Fake Street, Portland, OR 97267', '175 Fake Street, Portland, OR 97267', 'Ivanov: 177 Fake Street, Portland, OR 97267'];
await flow('several houses at once, page closed halfway', async () => {
  const more = [151, 153, 155, 157], had = await houses(p), storedNow = () => p.evaluate(() => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.length);
  const g = await b.newPage({ viewport: { width: 390, height: 500 }, deviceScaleFactor: 3 });
  await g.setContent('<body style="font:17px sans-serif;background:#fff;margin:12px">' + more.map((k) => `<div style="background:#e5e5ea;border-radius:18px;padding:10px 14px;margin:0 10px 10px 0">${k} Fake Street, Portland, OR 97267</div>`).join('')); await g.screenshot({ path: W + '/more.png' }); await g.close();
  const upload = async () => { await p.setInputFiles('#image-file', W + '/more.png'); await text(p, '#found-h', 'Found|No addr|Could not', 90000); assert.match(await p.textContent('#found-h'), /Found 4/); await p.tap('#found-add'); };
  await upload(); await p.waitForFunction((k) => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.length >= k, had.length + 1, { polling: 20 }); const kept = await storedNow(); await p.close();
  p = await L.ctx.newPage(); await p.goto(O); await ready(); const back = (await houses(p)).length; console.log('      closed with', kept - had.length, 'of 4 kept, back with', back - had.length); assert.ok(back >= kept);
  await upload(); await p.waitForFunction((k) => document.querySelectorAll('#stop-list li.stop').length >= k, had.length + 4); await sleep(1500); const all = await houses(p); assert.equal(all.length, had.length + 4); assert.equal(new Set(all).size, all.length, 'a house twice');
  if (await p.isVisible('#found-dlg')) await p.keyboard.press('Escape'); await text(p, '#save-status', '^Saved$');
}, () => p);
await flow('Share and the caroling link', async () => {
  await p.reload(); await p.waitForSelector('#share-btn:visible'); await p.tap('#share-btn'); await p.waitForSelector('#share-qr svg'); await shot(p, '09-share'); await fits(p, 'share');
  code = await p.evaluate(() => JSON.parse(localStorage['carolroute.state.v1']).routes[0].channelId); assert.ok((await p.evaluate(() => document.querySelector('#share-dlg').innerHTML + [...document.querySelectorAll('#share-dlg input')].map((x) => x.value))).includes('2026#' + code)); await p.tap('#share-dlg [data-close]');
  await c.goto(O + '2026#' + code); await text(c, '#d-headline', M); await shot(c, '10-before');
}, () => p);
await flow('standby page', async () => {
  if (GROUP) n.table.set('access', { rid: 'access', hash: 'f'.repeat(64), state: 'locked', name: 'Sam', at: 1 });
  const { page: s, ctx } = await phone('stranger');
  for (const w of ['', '2026', '2026#cut', 'lead']) { await s.goto('about:blank'); await s.goto(O + w); await s.waitForURL('**/2026*'); await text(s, '#d-headline', M); assert.equal(await s.$$eval('a,button,input', (a) => a.filter((x) => x.checkVisibility()).length), 0); }
  await shot(s, '11-standby'); await ctx.close();
});
const label = (w, ms = 45000) => c.waitForFunction((x) => !document.querySelector('#d-now').hidden && document.querySelector('#d-now-label').textContent.includes(x), w, { timeout: ms });
await flow('run: start, arrive, next house', async () => {
  await begin(p); await label('on the way'); await shot(p, '12-run'); await shot(c, '13-caroler'); await fits(p, 'run'); await fits(c, 'caroler');
  const one = await c.textContent('#d-now-name'); await here(p); await label('singing'); await shot(p, '14-next'); await next(p); await label('on the way'); assert.notEqual(await c.textContent('#d-now-name'), one);
  await c.goto('about:blank'); await c.goto(O); await label('on the way');
}, () => p);
await flow('new version mid-run', async () => { const at = await p.textContent('#run-name'); await down(); await up('B'); await p.reload(); await p.waitForSelector('#run-main:visible'); assert.equal(await p.evaluate(() => window.__ver), 'B'); assert.equal(await p.textContent('#run-name'), at); await p.close(); p = await L.ctx.newPage(); await p.goto(O); await p.waitForSelector('#run-main:visible'); assert.equal(await p.textContent('#run-name'), at); await here(p); await label('singing'); }, () => p);
await flow('church service down and back', async () => { await down(); await sleep(800); const t = Date.now(); await next(p); await label('on the way'); console.log('      by the backup after', Date.now() - t, 'ms'); await up('B'); await p.reload(); await p.waitForSelector('#run-main:visible'); await sleep(9000); await here(p); await label('singing'); await c.reload(); await label('singing'); }, () => p);
await flow('home server down', async () => { n.down = true; try { await p.reload(); await p.waitForSelector('#run-main:visible'); await next(p); await label('on the way'); } finally { n.down = false; } }, () => p);
const same = async (what) => { // the caroler's page ends on what the leader's phone says, stays there, and so does a page opened later
  const name = await p.textContent('#run-name'), w = /Heading/.test(await p.textContent('.run-label')) ? 'on the way' : 'singing', ok = () => c.waitForFunction(([x, y]) => !document.querySelector('#d-now').hidden && document.querySelector('#d-now-label').textContent.includes(x) && document.querySelector('#d-now-name').textContent === y, [w, name], { timeout: 30000 });
  const t = Date.now(); await ok(); const ms = Date.now() - t; await sleep(5000); assert.equal(await c.textContent('#d-now-name'), name); assert.ok((await c.textContent('#d-now-label')).includes(w)); await c.reload(); await ok(); await sleep(1500); assert.equal(await c.textContent('#d-now-name'), name); console.log('      ' + what + ': carolers end on', w, name, 'after', ms, 'ms');
};
await flow('quick taps on a slow signal', async () => {
  jitter = true; writes = dropped = late = 0;
  try {
    // Taps close together give up before sending; taps a little apart give up halfway. Both must end on the newest.
    for (const [taps, gap, slow, what] of [[6, 40, 250, 'two houses in one go'], [4, 450, 20, 'half a second between taps'], [2, 450, 20, 'done here, next house']]) { n.delay = slow; round = 0; for (let i = 0; i < taps; i++) { await tapFast(p); await sleep(gap); } if (ONE) await sleep(1700); await same(what); }
    if (ONE) { const was = await track(p); await sleep(1700); for (let i = 0; i < 3; i++) { await tapFast(p); await sleep(250); } const now = await track(p); assert.equal(Object.keys(now.status).length, Object.keys(was.status).length + 1, 'three quick taps went on more than one house'); await same('three quick taps, one house'); round = 0; await next(p); await sleep(300); await here(p); await same('next house, then here at once'); }
    console.log('      older statuses that came in late', late); assert.ok(dropped + late > 0, 'no status was overtaken: this did not test the race');
    console.log('      statuses sent', writes, 'given up for a newer one', dropped);
  } finally { jitter = false; n.delay = 0; }
}, () => p);
// Open pages find a new version by themselves: up to about a minute and a half, once, and never over someone's work.
const ver = (x) => x.evaluate(() => document.querySelector('meta[name="carol-version"]').content), counts = new Map();
const count = (x) => { const again = counts.has(x); counts.set(x, 0); if (!again) x.on('load', () => counts.set(x, counts.get(x) + 1)); };
const renewed = async (x, want, what) => { await x.waitForFunction((v) => document.querySelector('meta[name="carol-version"]')?.content === v, want, { timeout: 110000 }); await x.waitForLoadState(); console.log('      reloaded by itself:', what); };
const live = async () => (await (await fetch(`http://127.0.0.1:${app}/version.json`)).json()).version;
await flow('hot reload mid-run', async () => {
  const { page: s } = await phone('stranger'), { page: f1 } = await phone('family untouched'), { page: f2 } = await phone('family typing');
  await s.goto(O); await text(s, '#d-headline', M); await f1.goto(O + 'signup'); await f2.goto(O + 'signup'); await f2.fill('#su-address', '104 Fa'); await setTime(f2, '#su-from', '17:15'); await c.goto(O + '2026#' + code); await label('on the way');
  const house = await c.textContent('#d-now-name'), at = await p.textContent('#run-name'), old = await ver(p); assert.equal(await ver(c), old);
  const { page: f3 } = await phone('family with the wheels open'); await f3.goto(O + 'signup');
  if (WHEELS) { await f3.tap('#su-from-btn'); await f3.waitForSelector('dialog.tw[open]'); await shot(f3, '02b-wheels'); count(f3); }
  for (const x of [s, f1, f2, c, p]) count(x);
  await down(); await up('C'); const now = await live(); assert.notEqual(now, old); const t = Date.now();
  await Promise.all([renewed(s, now, 'standby page'), renewed(f1, now, 'untouched sign-up form'), renewed(c, now, 'caroling page')]); console.log('      all three after', Math.round((Date.now() - t) / 1000), 's');
  await label('on the way'); assert.equal(await c.textContent('#d-now-name'), house); await text(s, '#d-headline', M);
  await sleep(Math.max(0, 95000 - (Date.now() - t)));
  assert.deepEqual([s, f1, f2, c, p].map((x) => counts.get(x)), [1, 1, 0, 1, 0], 'reloads: standby, untouched form, typing, caroler, leader mid-run');
  if (WHEELS) { assert.equal(counts.get(f3), 0, 'reloaded under the open wheels'); assert.ok(await f3.isVisible('dialog.tw[open] .tw-done')); await f3.tap('.tw-done'); assert.equal(await f3.inputValue('#su-from'), '18:00'); console.log('      open wheels left alone'); }
  assert.deepEqual([await f2.inputValue('#su-address'), await f2.inputValue('#su-from')], ['104 Fa', '17:15']); assert.equal(await ver(p), old); assert.equal(await p.textContent('#run-name'), at);
  await here(p); await label('singing');
}, () => p);
await flow('finish, tapped quickly', async () => {
  jitter = true; n.delay = 250;
  try { for (let i = 0; i < 900 && !(await over(p)); i++) { await tapFast(p); await sleep(40); } await text(c, '#d-headline', 'done for tonight', 30000); await sleep(6000); } finally { jitter = false; n.delay = 0; }
  await text(c, '#d-headline', 'done for tonight', 500); await c.reload(); await text(c, '#d-headline', 'done for tonight'); await shot(c, '15-done'); await shot(p, '16-finished'); }, () => p);
await flow('hot reload on the list', async () => {
  if (!GROUP) await go(p, 'houses');
  await p.waitForSelector('#stop-list li.stop:visible'); const was = await houses(p);
  const t2 = await L.ctx.newPage(); await t2.goto(O); await ready(t2); await t2.fill('#stop-address', '150 Fa');
  const t3 = await L.ctx.newPage(); await t3.goto(O); await ready(t3); await paste(t3, '#stop-address', FOUR.join('\n')); await text(t3, '#found-h', 'Found 4', 30000);
  for (const x of [p, t2, t3]) count(x);
  await down(); await up('D'); const now = await live(), t = Date.now(); await renewed(p, now, 'leader, list untouched'); await sleep(Math.max(0, 95000 - (Date.now() - t)));
  console.log('      versions this tab reloaded for', await p.evaluate(() => sessionStorage['carolroute.reloaded'])); assert.deepEqual([counts.get(p), counts.get(t2), counts.get(t3)], [1, 0, 0], 'reloads: list untouched, leader typing, check list open'); assert.ok(await t3.isVisible('#found-add')); assert.match(await t3.textContent('#found-h'), /Found 4/); await p.waitForSelector('#stop-list li.stop:visible'); assert.deepEqual(await houses(p), was); assert.equal(await t2.inputValue('#stop-address'), '150 Fa'); await shot(p, '17-reloaded');
}, () => p);
await flow('tabs at every step of a run', async () => {
  if (ONE) await begin(p); else await start(p);
  // start question, on the way, singing, next question, on the way, singing
  for (const step of ONE ? ['on the way', 'singing', 'on the way again', 'singing again'] : ['who is first', 'on the way', 'singing', 'who is next', 'on the way again', 'singing again']) {
    if (!BAR && step === 'who is first') { await p.tap('#run-main'); await sleep(300); continue; } // without the bar there is no way back to this question but Start
    const was = await face(p), marks = await track(p), list = await stored(p);
    for (const where of ['houses', 'map']) {
      await go(p, where); assert.deepEqual(await track(p), marks, `${step}: ${where} changed the run`); await go(p, 'now'); assert.deepEqual(await face(p), was, `${step}: back from ${where}`);
    }
    await go(p, 'houses'); await go(p, 'map'); await go(p, 'now'); assert.deepEqual(await face(p), was, `${step}: back from both`);
    for (const where of ['houses', 'map', 'now']) {
      await go(p, where); await p.reload(); await p.waitForSelector(SHOWN[where] + ':visible'); await sleep(400); assert.deepEqual(await track(p), marks, `${step}: reload on ${where} changed the run`); assert.deepEqual(await stored(p), list);
      await go(p, 'now'); const now = await face(p); if (!/^who/.test(step)) assert.deepEqual(now, was, `${step}: after a reload on ${where}`); else if (now.button !== was.button) { console.log('      ' + step + ': the open question closes on a reload,', now.button); await p.tap('#run-main'); await text(p, '#run-main', 'Go to'); }
    }
    if (step === 'singing') { for (const where of ['now', 'houses', 'map']) { await go(p, where); await sleep(500); await fits(p, where); await shot(p, '20-run-' + where); } await go(p, 'now'); }
    if (!ONE) await p.tap('#run-main'); else if (/^on the way/.test(step)) await here(p); else await next(p);
    await sleep(200);
  }
  await label(/Heading/.test((await face(p)).label) ? 'on the way' : 'singing');
}, () => p);
const addMidRun = async (x, k) => { await go(x, 'houses'); await add(x, k + ' Fake St, Portland'); await sleep(300); };
await flow('adds a house mid-run', async () => {
  await sleep(500); if (await asked(p)) { await p.tap('#run-main'); await sleep(200); }
  const was = await face(p), marks = await track(p), had = await stored(p), seen = await c.textContent('#d-now-name');
  await addMidRun(p, 161); assert.equal((await stored(p)).length, had.length + 1); assert.deepEqual(await track(p), marks); await go(p, 'now'); assert.deepEqual(await face(p), was); await p.reload(); await go(p, 'now'); assert.deepEqual(await face(p), was); assert.deepEqual(await track(p), marks);
  await c.waitForFunction((x) => document.querySelector('#d-now-name').textContent === x, was.name); void seen;
  if (ONE) { // another house first
    await go(p, 'houses'); const last = p.locator('#stop-list li.stop').last(), name = await last.locator('.stop-name').textContent(); await last.locator('.stop-main').tap(); await fits(p, 'open house'); await shot(p, '21b-go-next'); await last.locator('.go-next').tap(); await sleep(400);
    await go(p, 'now'); assert.match(await p.textContent('#run'), new RegExp('Then: ' + name)); assert.deepEqual(await track(p), marks); await next(p); assert.equal(await p.textContent('#run-name'), name); await sleep(700); await undo(p); await sleep(200); assert.deepEqual([(await track(p)).cur, (await track(p)).status], [marks.cur, marks.status]);
  }
}, () => p);
const finish = async (x) => { for (let i = 0; i < 90 && !(await over(x)); i++) { await main(x); await sleep(60); } assert.ok(await over(x)); };
await flow('carries on after Finish with new houses', async () => {
  await finish(p); await text(c, '#d-headline', 'done for tonight', 30000); const marks = (await track(p)).status, had = await stored(p); await shot(p, '21-finished');
  if (!BAR) { console.log('      this version has no Carry on'); return; }
  await go(p, 'houses'); for (const k of [163, 167]) await add(p, k + ' Fake St, Portland'); await sleep(300); const carry = p.getByRole('button', { name: /^Carry on/ }).filter({ visible: true }).first();
  if (!(await carry.isVisible())) await go(p, 'now'); await shot(p, '22-carry-on'); await p.reload(); await carry.waitFor(); if (ONE) assert.ok(await p.isVisible('#run-again'), 'Start over beside Carry on'); await carry.tap(); await p.waitForSelector('#run-main:visible'); await sleep(300);
  for (const [k, v] of Object.entries(marks)) assert.equal((await track(p)).status[k], v, 'a mark was lost: ' + k);
  assert.equal((await stored(p)).length, had.length + 2); if (await asked(p)) await p.tap('#run-main'); await label('on the way'); assert.match(await c.textContent('#d-now-name'), /16[37] Fake/); await shot(p, '23-carried-on');
  await p.reload(); await go(p, 'now'); await finish(p); await text(c, '#d-headline', 'done for tonight', 30000); assert.equal(Object.keys((await track(p)).status).length, had.length + 2); await c.reload(); await text(c, '#d-headline', 'done for tonight');
  if (ONE) { // 2 hours later the run is over for good
    await go(p, 'houses'); await add(p, '169 Fake St, Portland'); await go(p, 'now'); await text(p, '#run-main', '^Carry on'); await sleep(2500);
    await p.evaluate(() => { const k = 'carolroute.go.' + JSON.parse(localStorage['carolroute.state.v1']).routes[0].channelId, g = JSON.parse(localStorage[k]); g.track.since -= 2 * 3600e3 + 60000; localStorage[k] = JSON.stringify(g); });
    await p.reload(); await go(p, 'now'); await sleep(1500); console.log('      2 hours later:', JSON.stringify(await face(p))); assert.match((await face(p)).button, /^Start/); await shot(p, '23b-later');
  }
}, () => p);
await flow('Call buttons, and the number goes nowhere else', async () => {
  if (!GROUP) return; // needs a run of its own
  // every status before it is sealed, and every activity report, as the page writes them
  await p.addInitScript(() => { window.__sealed = []; const f = crypto.subtle.encrypt.bind(crypto.subtle); crypto.subtle.encrypt = (a, k, d) => { window.__sealed.push(new TextDecoder().decode(d)); return f(a, k, d); }; });
  await p.reload(); await ready(); const ks = (await stored(p)).map((x) => parseInt(x, 10)), tel = (k) => `+1360555${String(k).padStart(4, '0')}`, NUMBER = /\(?360\)?[ .-]{0,2}555[ .-]?01\d\d/;
  n.signups = ks.map((k, i) => ({ id: i + 1, household: 'Family ' + k, address: `${k} Fake Street, Portland, OR 97267`, lat: 45.40 + ((k * 5) % 19) / 900, lng: -122.62 + ((k * 7) % 23) / 900, ready_from: '18:00', no_after: '21:00', phone: `(360) 555-${String(k).padStart(4, '0')}`, created: new Date(Date.now() - 3600000 + i * 1000).toISOString() }));
  sent.length = 0; await p.evaluate(() => dispatchEvent(new Event('online'))); await p.waitForFunction(() => /360/.test(localStorage['carolroute.phones'] || ''));
  const row = p.locator('#stop-list li.stop').nth(1), k2 = parseInt(await row.locator('.stop-name').textContent(), 10); await row.locator('.stop-main').tap(); const call = p.locator('#stop-list li.stop').nth(1).locator('.calls a'); await call.waitFor(); assert.equal(await call.getAttribute('href'), 'tel:' + tel(k2)); await fits(p, 'house with Call'); await shot(p, '24-call-house'); await p.locator('#stop-list li.stop').nth(1).locator('.stop-main').tap();
  await begin(p); await label('on the way');
  for (let i = 0; i < 3; i++) {
    const k = parseInt(await p.textContent('#run-name'), 10); await p.waitForSelector('.run-call a:visible'); assert.equal(await p.getAttribute('.run-call a', 'href'), 'tel:' + tel(k)); assert.match(await p.textContent('.run-call a'), /^Call \(360\) 555-/); if (!i) { await fits(p, 'run with Call'); await shot(p, '25-call-run'); }
    await here(p); await sleep(200); assert.equal(await p.getAttribute('.run-call a', 'href'), 'tel:' + tel(k), 'singing'); await next(p); await sleep(200);
  }
  await go(p, 'houses'); await go(p, 'map'); await go(p, 'now'); await label('on the way'); await sleep(8000); // the log is sent every 6 seconds
  const sealed = await p.evaluate(() => window.__sealed), shown = await c.evaluate(() => document.documentElement.outerHTML + JSON.stringify({ ...localStorage, ...sessionStorage })), kept = JSON.stringify([...n.table]), log = sent.filter((x) => x.includes('"log"'));
  console.log('      looked at', sealed.length, 'statuses,', sent.length, 'messages to the server,', log.length, 'of them activity'); assert.ok(sealed.length >= 6); assert.ok(sent.length > 3); assert.ok(log.length);
  for (const [what, t] of [['live status', sealed.join('\n')], ['caroling page', shown], ['messages to the server', sent.join('\n')], ['what the server keeps', kept], ['saved list', await p.evaluate(() => localStorage['carolroute.state.v1'] + JSON.stringify(Object.entries(localStorage).filter(([k]) => k.startsWith('carolroute.go.'))))]]) assert.ok(!NUMBER.test(t) && !/360555/.test(t), 'a phone number is in: ' + what);
}, () => p);
await flow('a pasted message with four houses', async () => {
  for (const [what, by, plus] of [['line breaks kept', '\n', 0], ['line breaks lost', ' ', 8]]) {
    const msg = 'Hi! Here are the houses for tonight:' + by + FOUR.map((x) => x.replace(/17\d/, (k) => +k + 10 * plus)).join(by), had = await stored(p), marks = await track(p);
    await go(p, 'houses'); await paste(p, '#stop-address', msg); await text(p, '#found-h', 'Found', 30000); assert.match(await p.textContent('#found-h'), /Found 4/, what); await fits(p, 'check list'); await shot(p, '26-paste-' + (plus ? 'lost' : 'kept'));
    await p.tap('#found-add'); await p.waitForFunction((k) => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.length === k, had.length + 4); await sleep(500); if (await p.isVisible('#found-dlg')) await p.keyboard.press('Escape');
    const all = await stored(p), added = all.filter((x) => !had.includes(x)).map((x) => parseInt(x, 10)).sort(); assert.deepEqual(added, [171, 173, 175, 177].map((k) => k + 10 * plus), what); assert.equal(await p.inputValue('#stop-address'), '', 'the box is not empty'); assert.deepEqual(await track(p), marks);
    const names = await p.evaluate(() => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.map((s) => s.publicName).filter(Boolean)); console.log('      ' + what + ', names kept:', names.join(', ')); assert.ok(names.some((x) => /Zimin/.test(x)));
  }
}, () => p);
const undo = async (x) => { await x.tap('#run-undo'); lastTap.set(x, Date.now()); };
await flow('Next house then Undo, on a slow signal', async () => {
  await begin(p); await next(p); await label('on the way'); if (!ONE) await here(p);
  jitter = true;
  try {
    for (const wait of ONE ? [700, 1100, 1800] : [150, 900, 1700]) for (const at of ['on the way', 'singing']) { // Undo while the first status is still on its way, or just after
      if (at === 'singing' && (await track(p)).phase !== 'at-stop') await here(p); await sleep(2500); const was = await face(p), marks = await track(p); round = 0;
      if (ONE) await main(p); else { if (!(await asked(p))) await p.tap('#run-main'); if (await asked(p)) await p.tap('#run-main'); }
      await sleep(wait); await undo(p); await sleep(100); assert.deepEqual([(await track(p)).cur, (await track(p)).phase], [marks.cur, marks.phase], 'Undo did not go back'); assert.equal((await face(p)).name, was.name); await same(`${at}, Undo after ${wait} ms`);
      if (at === 'singing') await next(p);
    }
    await shot(p, '30-undone');
  } finally { jitter = false; }
}, () => p);
// Known (branch late-order has the fix): all taps share one pass then, so an older status can land last. The resend every 60 s puts it right.
const soon = async (what) => {
  const right = async () => (await c.textContent('#d-now-name')) === (await p.textContent('#run-name')) && (await c.textContent('#d-now-label')).includes(/Heading/.test(await p.textContent('.run-label')) ? 'on the way' : 'singing');
  const from = Date.now(); let since = 0, wrong = 0; await sleep(3500); // slow ones have landed
  while (Date.now() - from < 80000) { if (await right()) { since ||= Date.now(); if (Date.now() - since > 4000) break; } else { since = 0; wrong = Date.now() - from; } await sleep(250); }
  assert.ok(await right(), what + ': carolers still see another house after 80 s'); console.log('      ' + what + ':', wrong ? `KNOWN GAP, right again after ${Math.round(wrong / 1000)} s` : 'right at once');
};
await flow('quick taps with the home server down', async () => {
  n.down = true; jitter = true;
  try {
    for (const [taps, gap] of [[5, 40], [4, 450], [3, 1700]]) { round = 0; for (let i = 0; i < taps; i++) { await tapFast(p); await sleep(gap); } lastTap.set(p, Date.now()); if (await asked(p)) await p.tap('#run-main'); await sleep(300); await soon(`${taps} taps, ${gap} ms apart, home server down`); }
    round = 0; await next(p); await sleep(700); await undo(p); await sleep(200); await soon('next house and Undo, home server down');
  } finally { n.down = false; jitter = false; }
}, () => p);
await flow('reload keeps the step and Undo', async () => {
  for (const at of ['on the way', 'singing']) {
    const before = await track(p); if (at === 'on the way') await next(p); else await here(p);
    const was = await face(p), marks = await track(p); await p.reload(); await p.waitForSelector('#run-main:visible'); await sleep(500); assert.deepEqual(await face(p), was, at); assert.deepEqual(await track(p), marks, at); await undo(p); await sleep(300); const now = await track(p);
    if (at === 'singing' || ONE) assert.deepEqual([now.cur, now.phase], [before.cur, before.phase], 'Undo after a reload, ' + at); if (at === 'on the way') { if (now.cur !== marks.cur) await next(p); }
  }
}, () => p);
await flow('Finish then Undo', async () => {
  await finish(p); await text(c, '#d-headline', 'done for tonight', 30000); await shot(p, '31-finished'); const said = await p.textContent('#run'); console.log('      finished screen:', said.replace(/\s+/g, ' ').slice(0, 200));
  await undo(p); await sleep(200); assert.equal(await over(p), false); await same('Finish, then Undo'); await finish(p); await sleep(700); await undo(p); await sleep(200); await same('Finish, and Undo at once'); await finish(p); await text(c, '#d-headline', 'done for tonight', 30000); await sleep(4000); await c.reload(); await text(c, '#d-headline', 'done for tonight');
}, () => p);
await flow('arrival by GPS', async () => {
  const at = (k) => p.evaluate((x) => { const h = JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.find((y) => parseInt(y.label, 10) === x); return { latitude: h.lat, longitude: h.lng, accuracy: 8 }; }, k), stand = async (k) => L.ctx.setGeolocation(await at(k)), cur = async () => { const t = await track(p); return `${t.phase} ${parseInt(await p.textContent('#run-name'), 10)}`; };
  const reach = (k) => untilTrack(p, "t.phase === 'at-stop'", null, 80000).then(async () => assert.equal(await cur(), 'at-stop ' + k));
  await begin(p); await sleep(3000); assert.equal(await cur(), 'traveling 101'); let t = Date.now(); await stand(101); await reach(101); await label('singing'); console.log('      arrived by GPS', Math.round((Date.now() - t) / 1000), 's after getting there'); await shot(p, '32-arrived');
  await next(p); await sleep(66000); assert.equal(await cur(), 'traveling 201', 'arrived while parked at the house before'); t = Date.now(); await stand(201); await reach(201); console.log('      after a longer drive', Math.round((Date.now() - t) / 1000), 's');
  await next(p); await sleep(ONE ? 50000 : 8000); assert.equal(await cur(), 'traveling 202', 'arrived at the close house at once'); await sleep(ONE ? 14000 : 0); console.log('      two houses 44 m apart, still parked at the first after a minute:', await cur()); await stand(202); await reach(202);
  if (ONE) { await sleep(700); await undo(p); await sleep(1700); assert.match(await cur(), / 201$/, 'Undo after an arrival nobody tapped goes back a house'); await next(p); }
}, () => p);
await flow('the version before and this one, both ways', async () => {
  const swap = async (k, bar) => { await down(); await up(k); await p.reload(); await p.waitForSelector('#stop-list, #run-main', { state: 'attached' }); await sleep(900); assert.equal(await ver(p), await live(), 'the page is not version ' + k); return bar; };
  const keeps = async (what, list, marks, was, bar) => { assert.deepEqual(await stored(p), list, what + ': the list'); assert.deepEqual(await track(p), marks, what + ': the run'); if (was) { await go(p, 'now', bar); assert.deepEqual([(await face(p)).label, (await face(p)).name], [was.label, was.name], what + ': the house'); } console.log('      kept:', what); };
  await swap('OLD'); await go(p, 'houses', false); let list = await stored(p); await swap('A'); await keeps('a list, before to this', list, null);
  await swap('OLD'); await keeps('a list, this to before', list, null); await start(p, false); for (let i = 0; i < 7; i++) { await p.tap('#run-main'); await sleep(120); } // two houses sung, on the way to the third or singing there
  let was = await face(p), marks = await track(p); assert.ok(Object.keys(marks.status).length >= 2); await sleep(2500);
  await swap('A'); await keeps('half a run, before to this', list, marks, was, BAR); if (marks.phase === 'traveling') await here(p); else await next(p); await addMidRun(p, 161); list = await stored(p); marks = await track(p); await go(p, 'now'); was = await face(p); await sleep(2500);
  await swap('OLD'); await keeps('half a run with a new house, this to before', list, marks, was, false); await p.tap('#run-main'); await sleep(300); if (await asked(p)) await p.tap('#run-main'); marks = await track(p); was = await face(p); await sleep(2500);
  // the phone lost everything but its access: list and run come from David's server, saved by the version before
  await down(); await up('A'); await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k !== 'carolroute.lead') localStorage.removeItem(k); }); await p.close(); p = await L.ctx.newPage(); await p.goto(O); await p.waitForFunction((k) => (JSON.parse(localStorage['carolroute.state.v1'] || '{}').routes || [{ stops: [] }])[0]?.stops.length === k, list.length); await p.locator('#run-offer-btn').tap(); await p.waitForSelector('#run-main:visible'); await sleep(500); await keeps('from the server, saved by the version before', list, marks, was, BAR);
  await finish(p); marks = await track(p); await sleep(2500); await swap('OLD'); await keeps('a finished run, this to before', list, marks); await go(p, 'houses', false); await p.waitForSelector('#stop-list li.stop:visible');
  if (BAR) { await swap('A'); await go(p, 'houses'); await add(p, '163 Fake St, Portland'); await sleep(300); const carry = p.getByRole('button', { name: /^Carry on/ }).filter({ visible: true }).first(); if (!(await carry.isVisible())) await go(p, 'now'); await carry.tap(); await sleep(400); if (await asked(p)) await p.tap('#run-main'); await sleep(2500); list = await stored(p); marks = await track(p); was = await face(p); await swap('OLD'); await keeps('a run carried on, this to before', list, marks, was, false); await finish(p); }
}, () => p);
await flow('a run of the version before, at each step, opened in this one', async () => {
  const swap = async (k) => { await sleep(1500); await down(); await up(k); await p.reload(); await p.waitForSelector('#stop-list, #run-main', { state: 'attached' }); await sleep(900); assert.equal(await ver(p), await live()); }, old = (t) => t.phase + t.cur;
  await swap('OLD'); await p.tap('#start-btn'); await text(p, '#run-main', '^Go to'); await swap('A'); await go(p, 'now'); console.log('      first question open:', (await face(p)).button); assert.match((await face(p)).button, /^Start/);
  await swap('OLD'); await begin(p, false);
  for (const step of ['on the way', 'singing', 'next question', 'on the way again', 'singing again']) {
    if (/^singing/.test(step)) await here(p, false); if (step === 'next question') { await p.tap('#run-main'); await text(p, '#run-main', '^Go to'); }
    const marks = await track(p), list = await stored(p), name = (await face(p)).name; await swap('A'); await go(p, 'now'); assert.deepEqual(await track(p), marks, step); assert.deepEqual(await stored(p), list); if (step !== 'next question') assert.equal((await face(p)).name, name); await same('from the version before, ' + step); if (step === 'singing') await shot(p, '33-from-before');
    await next(p); const t = await track(p); assert.equal(t.status[marks.cur], 'visited', step + ': the house before is not marked sung'); assert.equal(Object.keys(t.status).length, Object.keys(marks.status).length + 1); if (step !== 'singing again') { await undo(p); await sleep(300); if (!ONE && old(await track(p)) !== old(marks)) { await undo(p); await sleep(300); } const u = await track(p); assert.equal(old(u), old(marks), step + ': Undo'); }
    await swap('OLD'); await p.evaluate(() => { location.hash = '#run'; }); await p.waitForSelector('#run-main:visible'); if (/^on the way|question/.test(step) && step !== 'on the way again' && step !== 'on the way') await next(p, false);
  }
  await finish(p); await swap('A'); await go(p, 'now'); assert.ok(await over(p)); await text(c, '#d-headline', 'done for tonight', 30000);
}, () => p);
await flow('an old group link (go.html)', async () => {
  const url = await p.evaluate(async () => (await import('/js/go-page.js')).groupLinkUrl(JSON.parse(localStorage['carolroute.state.v1']).routes[0], location.origin + '/')); assert.match(url, /\/go\.html#r=/);
  const { page: g } = await phone('group link'), from = said.length, bad = () => said.slice(from).filter((x) => /^group link.*(PAGE ERROR|Error:)/.test(x)); await g.goto(url); await text(g, '#run-main', '^Start'); assert.match(await g.textContent('#run'), /14 houses/); await fits(g, 'group link'); await shot(g, '34-go');
  const step = async (sel) => { await sleep(1800); await g.tap(sel); await sleep(200); }, name = () => g.textContent('#run-name');
  await step('#run-main'); if (/^Go to/.test(await g.textContent('#run-main'))) await g.tap('#run-main'); const one = await name(); assert.match(one, /Fake/);
  if (ONE) { await step('#run-main'); const two = await name(); assert.notEqual(two, one); await step('#run-undo'); assert.equal(await name(), one); await step('#run-main'); await step('#run-here'); assert.match(await g.textContent('.run-label'), /Singing/); await g.reload(); await g.waitForSelector('#run-main:visible'); await sleep(500); assert.equal(await name(), two); assert.match(await g.textContent('.run-label'), /Singing/); await shot(g, '35-go-run');
    for (let i = 0; i < 20 && !/Route complete/.test(await name()); i++) await step('#run-main'); assert.match(await name(), /Route complete/); }
  assert.deepEqual(bad(), []); console.log('      opened, ran to the end, no page errors');
  const { page: h } = await phone('group link'); await h.goto(url); await text(h, '#run-main', '^Start'); const old = await ver(h); await down(); await up('B'); const now = await live(); assert.notEqual(now, old); await renewed(h, now, 'group link, not started'); await text(h, '#run-main', '^Start'); assert.deepEqual(bad(), []);
}, () => p);
console.log('refused hosts', [...refused].join(' ') || 'none'); console.log('errors said by pages:'); for (const x of new Set(said)) console.log('  ', x);
console.log(failed ? `${failed} FAILED` : 'ALL OK'); await b.close(); kids.forEach((k) => k.kill()); process.exit(failed ? 1 : 0);
