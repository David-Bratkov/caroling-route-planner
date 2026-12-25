// The 12-hour wheels on the sign-up form: iPhone in Russian (24-hour region). BROWSER=webkit|chromium. Nothing real is reached.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { extname } from 'node:path';
const { default: pw } = await import(process.env.PW || 'playwright');
const { devices } = pw, kind = process.env.BROWSER || 'webkit', ROOT = new URL('..', import.meta.url).pathname, OUT = process.env.OUT || 'shots';
mkdirSync(OUT, { recursive: true });
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const web = createServer(async (q, r) => { const f = new URL(q.url, 'http://x').pathname; try { r.writeHead(200, { 'content-type': T[extname(f)] || 'application/octet-stream' }).end(await readFile(ROOT + f)); } catch { r.writeHead(404).end(); } });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${web.address().port}/signup.html`;
const b = await pw[kind].launch(); let failed = 0; const errors = [];
async function phone(device, { path = '', noWheel = false, ...more } = {}) {
  const sent = [], ctx = await b.newContext({ ...devices[device], locale: 'ru-RU', timezoneId: 'America/Los_Angeles', ...more });
  ctx.setDefaultTimeout(8000);
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (r.request().url().endsWith('/webhook/carol-signup')) { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true }, headers: cors }); }
    return r.abort();
  });
  if (noWheel) await ctx.route('**/time-wheel.js', (r) => r.abort());
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + path); await p.waitForTimeout(600);
  p.sent = sent; p.val = () => p.$$eval('#su-from, #su-to', (a) => a.map((x) => x.value).join());
  p.box = () => p.$$eval('.tw-box', (a) => a.map((x) => x.textContent).join());
  p.wheel = () => p.$$eval('.tw-row[aria-selected="true"]', (a) => a.map((x) => x.textContent).join(' '));
  p.pick = async (w, t) => { await p.$eval(w, (n, t) => { const i = [...n.children].findIndex((x) => x.textContent === t); n.scrollTop = i * n.children[0].offsetHeight + 9; }, t); await p.waitForTimeout(350); };
  p.open = async (id) => { await p.tap(id); await p.waitForTimeout(400); };
  p.shot = (f) => p.screenshot({ path: `${OUT}/${kind}-${f}.png` });
  p.isOpen = () => p.$eval('dialog.tw', (d) => d.open);
  return p;
}
const flow = async (name, f) => { try { await f(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.slice(0, 500), (e.stack.match(/wheel\.mjs:\d+/g) || [])[0]); } };

for (const lang of ['ru', 'en']) await flow(`iPhone ${lang}`, async () => {
  const p = await phone('iPhone 15', { path: '?lang=' + lang });
  assert.equal(await p.box(), '6:00 PM,9:00 PM'); assert.equal(await p.val(), '18:00,21:00'); await p.shot(lang + '-1-form');
  await p.open('#su-from-btn'); assert.equal(await p.wheel(), '6 00 PM'); await p.shot(lang + '-2-sheet'); assert.equal(await p.$eval('#tw-hour', (n) => getComputedStyle(n).boxShadow + getComputedStyle(n).outlineStyle), 'nonenone');
  assert.equal(await p.textContent('.tw-done'), lang === 'ru' ? 'Готово' : 'Done'); assert.equal(await p.textContent('#tw-title'), lang === 'ru' ? 'С какого времени' : 'Home from');
  const g = await p.evaluate(() => { const c = (n) => { const r = n.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }; const d = document.querySelector('dialog.tw').getBoundingClientRect(); return { mid: [...document.querySelectorAll('.tw-row[aria-selected="true"]')].map(c), wheel: c(document.querySelector('.tw-wheel')), bottom: Math.round(d.bottom), h: innerHeight, wide: document.documentElement.scrollWidth - innerWidth }; });
  assert.ok(g.mid.every((y) => Math.abs(y - g.wheel) <= 1), JSON.stringify(g)); assert.ok(Math.abs(g.bottom - g.h) <= 1, JSON.stringify(g)); assert.ok(g.wide <= 0);
  await p.pick('#tw-hour', '7'); await p.pick('#tw-minute', '35'); assert.equal(await p.wheel(), '7 35 PM');
  assert.equal(await p.$eval('#tw-hour', (n) => n.scrollTop % n.children[0].offsetHeight), 0, 'snaps'); await p.shot(lang + '-3-moved');
  await p.touchscreen.tap(200, 60); await p.waitForTimeout(200); assert.equal(await p.isOpen(), false); assert.equal(await p.val(), '18:00,21:00', 'a tap outside changes nothing');
  await p.open('#su-from-btn'); assert.equal(await p.wheel(), '6 00 PM'); await p.tap('.tw-cancel'); assert.equal(await p.val(), '18:00,21:00');
  await p.open('#su-from-btn'); await p.tap('#tw-hour-7'); await p.tap('#tw-minute-1'); await p.tap('.tw-done'); await p.shot(lang + '-3b-done'); assert.equal(await p.box(), '8:05 PM,9:00 PM'); assert.equal(await p.val(), '20:05,21:00');
  await p.open('#su-to-btn'); await p.pick('#tw-hour', '12'); await p.pick('#tw-half', 'AM'); await p.tap('.tw-done'); assert.equal(await p.val(), '20:05,00:00');
  await p.fill('#su-address', '104 Fake St'); await p.tap('#su-send'); assert.match(await p.textContent('#su-error'), lang === 'ru' ? /позже/ : /later/); assert.equal(await p.evaluate(() => document.activeElement.id), 'su-to-btn');
  await p.open('#su-to-btn'); await p.pick('#tw-half', 'PM'); await p.tap('.tw-done'); assert.equal(await p.box(), '8:05 PM,12:00 PM'); assert.equal(await p.textContent('#su-error'), '');
  await p.open('#su-to-btn'); await p.pick('#tw-hour', '9'); await p.tap('.tw-done');
  await p.open('#su-from-btn'); await p.pick('#tw-hour', '6'); await p.pick('#tw-half', 'AM'); await p.tap('.tw-done');
  await p.tap('#su-send'); await p.waitForSelector('#su-sure:visible'); assert.match(await p.textContent('#su-sure-text'), lang === 'ru' ? /6:05 утра/ : /6:05 AM/); await p.shot(lang + '-4-morning'); assert.equal(p.sent.length, 0);
  await p.tap('#su-change'); assert.equal(await p.evaluate(() => document.activeElement.id), 'su-from-btn');
  await p.open('#su-from-btn'); await p.pick('#tw-half', 'PM'); await p.tap('.tw-done'); assert.equal(await p.isVisible('#su-sure'), false);
  await p.tap('#su-send'); await p.waitForSelector('#su-thanks:visible'); assert.deepEqual([p.sent[0].ready_from, p.sent[0].no_after], ['18:05', '21:00']);
  await p.tap('#su-again'); await p.waitForTimeout(100); assert.equal(await p.box(), '6:00 PM,9:00 PM'); assert.equal(await p.val(), '18:00,21:00');
});
await flow('keyboard and names', async () => {
  const p = await phone('iPhone 15'); await p.focus('#su-from-btn'); await p.keyboard.press('Enter'); await p.waitForTimeout(400);
  assert.equal(await p.evaluate(() => document.activeElement.id), 'tw-hour');
  await p.keyboard.press('ArrowDown'); await p.keyboard.press('Tab'); await p.keyboard.press('End'); await p.keyboard.press('Tab'); await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowUp'); await p.waitForTimeout(150);
  assert.equal(await p.wheel(), '7 55 AM'); await p.shot('key'); assert.notEqual(await p.$eval('#tw-half', (n) => getComputedStyle(n).boxShadow), 'none'); await p.keyboard.press('Escape'); await p.waitForTimeout(150); assert.equal(await p.isOpen(), false); assert.equal(await p.val(), '18:00,21:00'); assert.equal(await p.evaluate(() => document.activeElement.id), 'su-from-btn');
  await p.keyboard.press('Enter'); await p.waitForTimeout(300); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await p.waitForTimeout(100); assert.equal(await p.val(), '19:00,21:00');
  assert.equal(await p.getByRole('button', { name: 'С какого времени 7:00 PM' }).count(), 1);
  await p.keyboard.press('Enter'); await p.waitForTimeout(300); for (const n of ['Часы', 'Минуты', 'AM или PM']) assert.equal(await p.getByRole('listbox', { name: n, exact: true }).count(), 1, n);
  assert.equal(await p.getByRole('dialog', { name: 'С какого времени' }).count(), 1);
});
await flow('the page behind stays put, light and small', async () => {
  const p = await phone('iPhone SE'); await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; scrollTo(0, 60); }); const y = await p.evaluate(() => scrollY);
  await p.open('#su-to-btn'); await p.shot('se-light');
  if (kind === 'chromium') { // real fingers: on the page behind, then on two wheels
    const c = await p.context().newCDPSession(p), touch = (type, x, y) => c.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const swipe = async (x, y, dy) => { await touch('touchStart', x, y); for (let k = 1; k <= 10; k++) { await touch('touchMove', x, y + dy * k / 10); await p.waitForTimeout(16); } await p.waitForTimeout(80); await touch('touchEnd'); await p.waitForTimeout(700); };
    await swipe(60, 100, -80); assert.equal(await p.isOpen(), true); assert.equal(await p.wheel(), '9 00 PM');
    await swipe(160, 440, -110); await swipe(60, 300, 110); const w = await p.wheel(); console.log('      after real swipes:', w); assert.match(w, /^[67] (10|15) PM$/);
    for (let k = 0; k < 3; k++) await swipe(280, 440, -110); // past the end of a wheel
  }
  assert.equal(await p.evaluate(() => scrollY), y); await p.tap('.tw-done'); assert.equal(await p.evaluate(() => scrollY), y);
  assert.ok(await p.$$eval('.tw-box', (a) => a.every((x) => x.scrollWidth <= x.clientWidth)));
});
await flow('sideways', async () => { const p = await phone('iPhone 15 landscape'); await p.open('#su-from-btn'); await p.shot('landscape'); const r = await p.$eval('dialog.tw', (d) => [d.getBoundingClientRect().top, d.scrollHeight - d.clientHeight]); assert.ok(r[0] >= 0 && r[1] <= 0, r.join()); });
await flow('no script: the phone\'s own picker', async () => { const p = await phone('iPhone 15', { noWheel: true }); await p.shot('native'); assert.equal(await p.locator('.tw-box').count(), 0); await p.fill('#su-from', '18:30'); await p.fill('#su-address', '104 Fake St'); await p.tap('#su-send'); await p.waitForSelector('#su-thanks:visible'); assert.equal(p.sent[0].ready_from, '18:30'); });
await flow('Android and computers keep theirs', async () => { for (const d of ['Pixel 7', 'Desktop Chrome']) { const p = await phone(d); assert.equal(await p.locator('.tw-box').count(), 0); assert.ok(await p.isVisible('#su-from')); } });
await flow('no page errors', async () => assert.deepEqual(errors, []));
await b.close(); web.close(); process.exit(failed ? 1 : 0);
