// The main flows on an iPhone-sized page: BROWSER=webkit (Safari's engine) or chromium. Fake houses, a fake n8n, the
// built package at its real name through a local proxy: nothing here reaches the real site. Every server takes a free port.
import { chromium, webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fakeN8n, KEYS } from '../test/fake-n8n.mjs';

const kind = process.env.BROWSER || 'webkit', ROOT = new URL('..', import.meta.url).pathname, OUT = process.env.OUT || ROOT + 'shots';
const W = mkdtempSync(tmpdir() + '/carol-'), O = 'https://carol.rfgce.org/', M = 'The next house is not selected yet.';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const until = async (url) => { for (let i = 0; i < 60; i++) { try { await fetch(url); return; } catch { await sleep(150); } } throw new Error('not up: ' + url); };

// ---- servers: the package in versions A and B, n8n, David's host page
for (const k of ['A', 'B', 'C', 'D']) {
  cpSync(ROOT, `${W}/src${k}`, { recursive: true, filter: (f) => !/\/(\.git|node_modules|shots|data)(\/|$)/.test(f) });
  if (k !== 'A') for (const f of ['app', 'home', 'access', 'sync', 'run', 'live', 'ui', 'display']) appendFileSync(`${W}/src${k}/js/${f}.js`, `\nglobalThis.__ver = '${k}';\n`);
  mkdirSync(`${W}/${k}`); execSync(`node ${W}/src${k}/live/build.mjs ${W}/src${k} ${W}/${k}`); writeFileSync(`${W}/${k}/public-key.pem`, KEYS.publicKey);
}
const n = await fakeN8n('k').start(0), kids = [], signups = [], refused = new Set();
let app = 0, pr = null, jitter = false, writes = 0, round = 0, dropped = 0, late = 0;
const up = async (k) => { app = await free(); pr = spawn('node', ['server.mjs'], { cwd: `${W}/${k}`, env: { PATH: process.env.PATH, PORT: String(app), PAGES: 'on', STATE_FILE: W + '/last.json', SITES: O.slice(0, -1), HOME_URL: n.url }, stdio: 'ignore' }); kids.push(pr); await until(`http://127.0.0.1:${app}/`); };
const down = async () => { pr.kill(); await sleep(300); };
await up('A');
mkdirSync(W + '/srcA/data'); writeFileSync(W + '/srcA/data/leader-key.txt', 'k');
const hostPort = await free(), HOST = `http://127.0.0.1:${hostPort}/`;
kids.push(spawn('python3', ['serve.py', String(hostPort)], { cwd: W + '/srcA', env: { ...process.env, CAROL_LEADER_URL: n.url + '-owner' }, stdio: 'ignore' })); await until(HOST);

// ---- the internet, as far as these pages may see it
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=carol.rfgce.org -keyout ${W}/k.pem -out ${W}/c.pem 2>/dev/null`);
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const pass = (q, r, port, path = q.url) => { const u = http.request({ port, host: '127.0.0.1', method: q.method, path, headers: { ...q.headers, 'x-forwarded-for': '5.5.5.5' } }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); a.on('error', () => r.destroy()); }); u.on('error', () => { if (!r.headersSent) r.writeHead(502); r.end(); }); q.pipe(u); r.on('close', () => u.destroy()); };
const web = https.createServer({ key: readFileSync(W + '/k.pem'), cert: readFileSync(W + '/c.pem') }, async (q, r) => {
  const u = new URL(q.url, 'https://' + q.headers.host), json = (o) => r.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(o));
  if (u.hostname === 'carol.rfgce.org') {
    // Slow phone signal: the first status of a round takes longer than the ones after it. One the phone gave up on never arrives.
    if (jitter && u.pathname === '/live/write') { const mine = ++writes, slowFirst = !round++; let gone = false; r.on('close', () => { gone = true; }); await sleep(slowFirst ? 1800 : 150); if (gone) { dropped++; return; } if (writes > mine) late++; }
    return pass(q, r, app);
  }
  if (q.method === 'OPTIONS') return r.writeHead(204, cors).end();
  if (u.pathname === '/webhook/carol-signup') { let t = ''; for await (const c of q) t += c; signups.push(JSON.parse(t)); return json({ ok: true }); }
  if (u.hostname === 'n8n.bratkov.digital') return pass(q, r, new URL(n.url).port);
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
const b = await { chromium, webkit }[kind].launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: '127.0.0.1' } });
console.log(kind, b.version());
const said = [];
const phone = async (name) => {
  const ctx = await b.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'America/Los_Angeles' });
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
const ready = async () => { await p.waitForSelector('#stop-list li.stop:visible'); await sleep(300); };
/** Set a time on the sign-up form as a person does: iPhones have the 12-hour wheels (5-minute steps), others the browser's own input. */
const WHEELS = existsSync(ROOT + 'js/time-wheel.js') && /iPhone|iPad/.test(devices['iPhone 15'].userAgent);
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
const flow = async (name, f, p) => { if ((ONLY && !name.includes(ONLY)) || (process.env.SKIP && new RegExp(process.env.SKIP).test(name))) return; const t = Date.now(); try { await f(); console.log('ok  ', name, Date.now() - t, 'ms'); } catch (e) { failed++; console.log('FAIL', name, e.message.slice(0, 500), (e.stack.match(/flow\.mjs:\d+/g) || []).slice(0, 2).join()); if (p && p()) await shot(p(), 'FAIL-' + name.replace(/\W+/g, '-')).catch(() => {}); } };

let L = await phone('leader'), p = L.page, D = await phone('host'), d = D.page, C = await phone('caroler'), c = C.page, code = '';
await flow('sign-up form', async () => {
  const { page: s } = await phone('family');
  await s.goto(O + 'signup'); await text(s, 'h1', 'Колядки'); if (WHEELS) await s.waitForSelector('#su-to-btn'); await fits(s, 'form'); await shot(s, '01-signup');
  assert.deepEqual([await s.inputValue('#su-from'), await s.inputValue('#su-to')], ['18:00', '21:00']);
  const box = await s.$$eval('.su-times label, .su-times input, .su-times button', (a) => a.filter((x) => x.checkVisibility()).map((x) => { const r = x.getBoundingClientRect(); return [r.top, r.height, r.left, r.right].map(Math.round); }));
  console.log('      labels and time boxes [top, height, left, right]', JSON.stringify(box)); assert.equal(box[1][0], box[3][0]); assert.ok(box[1][3] <= box[3][2]);
  await s.fill('#su-address', '104 Fake St'); await s.waitForSelector('#su-address-list li'); await s.tap('#su-address-list li'); assert.match(await s.inputValue('#su-address'), /104 Fake St/);
  await setTime(s, '#su-from', '06:00'); await s.tap('#su-send'); await text(s, '#su-sure-text', '6:00 утра'); await shot(s, '02-morning'); assert.equal(signups.length, 0);
  await s.tap('#su-change'); await setTime(s, '#su-from', '18:30'); await setTime(s, '#su-to', '18:15'); await s.tap('#su-send'); await text(s, '#su-error', 'позже');
  await setTime(s, '#su-to', '20:15'); await s.tap('#lang'); await text(s, 'h1', 'Carolers at'); await s.tap('#su-send'); await s.waitForSelector('#su-thanks:visible');
  assert.deepEqual([signups[0].ready_from, signups[0].no_after], ['18:30', '20:15']); assert.ok(signups[0].lat); await s.reload(); await text(s, 'h1', 'Carolers at');
});
await flow('leader asks and is approved', async () => {
  await d.goto(HOST + 'approve'); await text(d, '#say', '^Open'); await p.goto(O + 'lead'); await p.fill('#ask-name', 'Sam'); await shot(p, '03-ask'); await p.tap('#ask-btn'); await p.waitForSelector('#wait:visible');
  await d.waitForSelector('#asks .btn-primary'); await d.tap('#asks .btn-primary'); await text(d, '#say', '^Locked: only Sam$'); await p.waitForSelector('#stop-address:visible');
}, () => p);
await flow('adds houses', async () => { for (const k of [104, 107, 112, 118]) await add(p, k + ' Fake St, Portland'); await text(p, '#save-status', '^Saved$'); await fits(p, 'planner'); await shot(p, '04-list'); }, () => p);
await flow('closes and comes back', async () => { const was = await houses(p); await p.close(); p = await L.ctx.newPage(); await p.goto(O); await p.waitForSelector('#stop-list li.stop:visible'); assert.deepEqual(await houses(p), was); }, () => p);
await flow('reorders by dragging', async () => {
  const was = await houses(p); await p.locator('#stop-list .handle').first().scrollIntoViewIfNeeded(); const h = await p.locator('#stop-list .handle').first().boundingBox(), x = h.x + h.width / 2, y = h.y + h.height / 2;
  await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x, y + 30, { steps: 4 }); await p.mouse.move(x, y + 100, { steps: 6 }); await shot(p, '05-drag'); await p.mouse.up(); await sleep(400);
  const now = await houses(p); assert.notDeepEqual(now, was); assert.deepEqual([...now].sort(), [...was].sort());
}, () => p);
await flow('map', async () => {
  await p.tap('.tabs a[href="#map"]'); await p.waitForSelector('.pin-todo'); await p.waitForFunction(() => document.querySelector('.route-line')); await sleep(1200); await shot(p, '06-map'); await fits(p, 'map');
  const was = await houses(p); await p.locator('.pin-todo', { hasText: /^3$/ }).tap(); await text(p, '#map-pick-name', '^3\\.'); await p.tap('#map-earlier'); await sleep(400); assert.equal((await houses(p))[1], was[2]); await shot(p, '07-map-pick'); await p.tap('.tabs a[href="#admin"]');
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
  await check(); await text(p, '#signup-box', 'New sign-ups'); assert.equal(await p.locator('#signup-box li.signup').count(), 4); await fits(p, 'sign-ups'); await p.locator('#signup-box').scrollIntoViewIfNeeded(); await shot(p, '08b-signups');
  const len = (k) => p.waitForFunction((x) => document.querySelectorAll('#stop-list li.stop').length === x, k);
  await card('Family One').getByText('Add', { exact: true }).tap(); await len(before + 1); await card('Family Two').getByText('Not now').tap(); await text(p, '#signup-box', 'Not now \\(1\\)');
  await p.locator('#signup-box .signup-all').tap(); await len(before + 3); await sleep(500); await p.locator('#signup-box summary').tap(); await card('Family Two').getByText('Add', { exact: true }).tap(); await len(before + 4);
  n.signups.push(row(5, 131, 'Family One', '19:15', '20:45', 0)); await check(); await text(p, '#signup-box', 'Times changed'); await shot(p, '08c-times'); await card('Family One').getByText('Update', { exact: true }).tap(); await p.waitForFunction(() => /7:15 PM to 8:45 PM/.test(document.querySelector('#stop-list').textContent)); await fits(p, 'list with times');
  await sleep(3000); await p.reload(); await ready(); await sleep(1500); assert.equal((await houses(p)).length, before + 4); assert.ok(await p.isHidden('#signup-box'), 'nothing left to decide after a reload');
}, () => p);
await flow('several houses at once, page closed halfway', async () => {
  const more = [151, 153, 155, 157], had = await houses(p), stored = () => p.evaluate(() => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.length);
  const g = await b.newPage({ viewport: { width: 390, height: 500 }, deviceScaleFactor: 3 });
  await g.setContent('<body style="font:17px sans-serif;background:#fff;margin:12px">' + more.map((k) => `<div style="background:#e5e5ea;border-radius:18px;padding:10px 14px;margin:0 10px 10px 0">${k} Fake Street, Portland, OR 97267</div>`).join('')); await g.screenshot({ path: W + '/more.png' }); await g.close();
  const upload = async () => { await p.setInputFiles('#image-file', W + '/more.png'); await text(p, '#found-h', 'Found|No addr|Could not', 90000); assert.match(await p.textContent('#found-h'), /Found 4/); await p.tap('#found-add'); };
  await upload(); await p.waitForFunction((k) => JSON.parse(localStorage['carolroute.state.v1']).routes[0].stops.length >= k, had.length + 1, { polling: 20 }); const kept = await stored(); await p.close();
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
  const { page: s, ctx } = await phone('stranger');
  for (const w of ['', '2026', '2026#cut', 'lead']) { await s.goto('about:blank'); await s.goto(O + w); await s.waitForURL('**/2026*'); await text(s, '#d-headline', M); assert.equal(await s.$$eval('a,button,input', (a) => a.filter((x) => x.checkVisibility()).length), 0); }
  await shot(s, '11-standby'); await ctx.close();
});
const label = (w, ms = 45000) => c.waitForFunction((x) => !document.querySelector('#d-now').hidden && document.querySelector('#d-now-label').textContent.includes(x), w, { timeout: ms });
await flow('run: start, arrive, next house', async () => {
  await p.tap('#start-btn'); await p.tap('#run-main'); await label('on the way'); await shot(p, '12-run'); await shot(c, '13-caroler'); await fits(p, 'run'); await fits(c, 'caroler');
  const one = await c.textContent('#d-now-name'); await p.tap('#run-main'); await label('singing'); await p.tap('#run-main'); await shot(p, '14-next'); await p.tap('#run-main'); await label('on the way'); assert.notEqual(await c.textContent('#d-now-name'), one);
  await c.goto('about:blank'); await c.goto(O); await label('on the way');
}, () => p);
await flow('new version mid-run', async () => { const at = await p.textContent('#run-name'); await down(); await up('B'); await p.reload(); await p.waitForSelector('#run-main:visible'); assert.equal(await p.evaluate(() => window.__ver), 'B'); assert.equal(await p.textContent('#run-name'), at); await p.close(); p = await L.ctx.newPage(); await p.goto(O); await p.waitForSelector('#run-main:visible'); assert.equal(await p.textContent('#run-name'), at); await p.tap('#run-main'); await label('singing'); }, () => p);
await flow('church service down and back', async () => { await down(); await sleep(800); const t = Date.now(); await p.tap('#run-main'); await p.tap('#run-main'); await label('on the way'); console.log('      by the backup after', Date.now() - t, 'ms'); await up('B'); await p.reload(); await p.waitForSelector('#run-main:visible'); await sleep(9000); await p.tap('#run-main'); await label('singing'); await c.reload(); await label('singing'); }, () => p);
await flow('home server down', async () => { n.down = true; try { await p.reload(); await p.waitForSelector('#run-main:visible'); await p.tap('#run-main'); await p.tap('#run-main'); await label('on the way'); } finally { n.down = false; } }, () => p);
await flow('quick taps on a slow signal', async () => {
  const same = async (what) => { // the caroler's page ends on what the leader's phone says, stays there, and so does a page opened later
    const name = await p.textContent('#run-name'), w = /Heading/.test(await p.textContent('.run-label')) ? 'on the way' : 'singing', ok = () => c.waitForFunction(([x, y]) => !document.querySelector('#d-now').hidden && document.querySelector('#d-now-label').textContent.includes(x) && document.querySelector('#d-now-name').textContent === y, [w, name], { timeout: 30000 });
    const t = Date.now(); await ok(); const ms = Date.now() - t; await sleep(5000); assert.equal(await c.textContent('#d-now-name'), name); assert.ok((await c.textContent('#d-now-label')).includes(w)); await c.reload(); await ok(); await sleep(1500); assert.equal(await c.textContent('#d-now-name'), name); console.log('      ' + what + ': carolers end on', w, name, 'after', ms, 'ms');
  };
  jitter = true; writes = dropped = late = 0;
  try {
    // Taps close together give up before sending; taps a little apart give up halfway. Both must end on the newest.
    for (const [taps, gap, slow, what] of [[6, 40, 250, 'two houses in one go'], [4, 450, 20, 'half a second between taps'], [2, 450, 20, 'done here, next house']]) { n.delay = slow; round = 0; for (let i = 0; i < taps; i++) { await p.tap('#run-main'); await sleep(gap); } await same(what); }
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
  await p.tap('#run-main'); await label('singing');
}, () => p);
await flow('finish, tapped quickly', async () => {
  jitter = true; n.delay = 250;
  try { for (let i = 0; i < 60 && !/Back to plan/.test(await p.textContent('#run-main')); i++) { await p.tap('#run-main'); await sleep(40); } await text(c, '#d-headline', 'done for tonight', 30000); await sleep(6000); } finally { jitter = false; n.delay = 0; }
  await text(c, '#d-headline', 'done for tonight', 500); await c.reload(); await text(c, '#d-headline', 'done for tonight'); await shot(c, '15-done'); await shot(p, '16-finished'); }, () => p);
await flow('hot reload on the finished list', async () => {
  await p.tap('#run-main'); await p.waitForSelector('#stop-list li.stop:visible'); const was = await houses(p);
  const t2 = await L.ctx.newPage(); await t2.goto(O); await t2.waitForSelector('#stop-list li.stop:visible'); await t2.fill('#stop-address', '150 Fa');
  for (const x of [p, t2]) count(x);
  await down(); await up('D'); const now = await live(), t = Date.now(); await renewed(p, now, 'leader, list untouched'); await sleep(Math.max(0, 95000 - (Date.now() - t)));
  console.log('      versions this tab reloaded for', await p.evaluate(() => sessionStorage['carolroute.reloaded'])); assert.deepEqual([counts.get(p), counts.get(t2)], [1, 0], 'reloads: list untouched, leader typing'); await p.waitForSelector('#stop-list li.stop:visible'); assert.deepEqual(await houses(p), was); assert.equal(await t2.inputValue('#stop-address'), '150 Fa'); await shot(p, '17-reloaded');
}, () => p);
console.log('refused hosts', [...refused].join(' ') || 'none'); console.log('errors said by pages:'); for (const x of new Set(said)) console.log('  ', x);
console.log(failed ? `${failed} FAILED` : 'ALL OK'); await b.close(); kids.forEach((k) => k.kill()); process.exit(failed ? 1 : 0);
