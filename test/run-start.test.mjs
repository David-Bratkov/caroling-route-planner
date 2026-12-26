// Start sets the route's date and start time to the moment of the tap (Pacific, js/tz.js),
// whatever date or time the saved route held, and every arrival time is computed from then.
import test from 'node:test';
import assert from 'node:assert/strict';

class Node {
  constructor(text) { this.kids = []; this.dataset = {}; this.on = {}; this.attrs = {}; this.text = text || ''; this.hidden = false; }
  append(...k) { this.kids.push(...k.map((x) => (x instanceof Node ? x : new Node(String(x))))); }
  addEventListener(t, fn) { this.on[t] = fn; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'id') this.id = v; }
  get lastChild() { return this.kids.at(-1); }
  get textContent() { return this.text + this.kids.map((k) => k.textContent).join(''); }
  set textContent(t) { this.kids = []; this.text = String(t); }
  set innerHTML(t) { this.textContent = t; }
  find(id) { if (this.id === id) return this; for (const k of this.kids) { const f = k.find(id); if (f) return f; } return null; }
  removeAttribute(k) { delete this.attrs[k]; }
  replaceChildren(...k) { this.kids = []; this.text = ''; this.append(...k); }
  click() { this.on.click({ target: this }); }
}
const kept = new Map();
Object.assign(globalThis, {
  Node,
  localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) },
  document: { hidden: false, createElement: () => new Node(), createTextNode: (t) => new Node(t), addEventListener() {}, removeEventListener() {}, getElementById: () => null },
});
const { mountRun, startStamp } = await import('../js/run.js');

test('startStamp gives the Pacific date and time at any moment (PST and PDT)', () => {
  // 2026-12-26 00:43 UTC = Dec 25, 4:43 PM PST
  assert.deepEqual(startStamp(Date.UTC(2026, 11, 26, 0, 43)), { date: '2026-12-25', time: '16:43' });
  // 2026-12-26 08:00 UTC = Dec 26, 12:00 AM PST
  assert.deepEqual(startStamp(Date.UTC(2026, 11, 26, 8, 0)), { date: '2026-12-26', time: '00:00' });
  // 2026-07-04 06:05 UTC = Jul 3, 11:05 PM PDT
  assert.deepEqual(startStamp(Date.UTC(2026, 6, 4, 6, 5)), { date: '2026-07-03', time: '23:05' });
});

test('Start stamps the route with tonight and computes every arrival from the tap', (t) => {
  kept.clear();
  const clock = Date.UTC(2026, 11, 26, 0, 43); // 4:43 PM PST, Dec 25
  const realNow = Date.now;
  let now = clock;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });
  const house = (n) => ({ token: 't' + n, publicName: 'House ' + n, label: n + ' Fake St', lat: 45 + n / 100, lng: -122, serviceSec: 300, latest: null });
  const trip = { name: 'Test', channelId: 'c', start: { lat: 45, lng: -122 }, startLegs: [600, 900], stops: [house(1), house(2)], durations: [[0, 480], [480, 0]] };
  const route = { date: '2026-12-24', time: '18:00' };
  const starts = [];
  const root = new Node();
  const run = mountRun(root, {
    trip, viewOnly: true,
    onStart: (s) => { starts.push(s); route.date = s.date; route.time = s.time; },
  });
  t.after(() => run.destroy());
  const main = () => root.find('run-main');

  // Before Start the preview leaves now (tonight), not the stale Dec 24 / 6 PM.
  assert.match(root.textContent, /If you leave now, you'll finish around 5:11/);
  assert.equal(main().textContent, 'Start');

  main().click();
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0], { date: '2026-12-25', time: '16:43', at: clock });
  assert.deepEqual(route, { date: '2026-12-25', time: '16:43' });
  assert.equal(run.progress().track.since, clock);
  const first = run.schedule();
  assert.equal(first[0].arrive, clock + 600e3, 'first house: 10 minutes from the tap');
  assert.equal(first[1].arrive, clock + 600e3 + 300e3 + 480e3, 'next house: singing plus the drive, from the tap');
  assert.match(root.textContent, /Arrive about 4:53 PM/);

  // Moving on later keeps arrival times from that later moment.
  now += 5000;
  main().click();
  assert.equal(starts.length, 1, 'only Start stamps the route');
  const second = run.schedule();
  assert.equal(run.progress().track.since, clock + 5000);
  assert.equal(second[0].arrive, clock + 5000 + 480e3);
});
