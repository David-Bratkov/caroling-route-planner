// The sign-up form's script (js/signup.js) against a pretend page. Made-up address, nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';

test('address and name cannot be changed while the form is being sent, and can be again after an error', async () => {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, value: '', defaultValue: '', hidden: false, dataset: {}, on: {}, addEventListener(t, f) { (this.on[t] ??= []).push(f); }, setAttribute() {}, removeAttribute() {}, focus() {}, append() {} });
    return nodes.get(id);
  };
  const sent = [];
  let answer;
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  set('document', { getElementById: node, querySelectorAll: () => [], querySelector: () => null, documentElement: {}, activeElement: null });
  set('location', { search: '?lang=en', hostname: 'x.invalid' });
  set('localStorage', { getItem: () => null, setItem() {} });
  set('navigator', { userAgent: 'test', platform: '', maxTouchPoints: 0 });
  set('fetch', async (u, o) => {
    if (!String(u).includes('carol-signup')) throw new Error('offline');
    sent.push(JSON.parse(o.body));
    return new Promise((r) => { answer = r; });
  });
  node('su-sure').hidden = true;
  await import('../js/signup.js');
  Object.assign(node('su-address'), { value: '1 Fake St, Testville' });
  Object.assign(node('su-name'), { value: 'Fake' });
  node('su-from').value = '18:00';
  node('su-to').value = '21:00';
  const job = node('su-form').on.submit.at(-1)({ preventDefault() {} });
  assert.equal(node('su-address').readOnly, true, 'already during the address lookup');
  assert.equal(node('su-name').readOnly, true);
  while (!sent.length) await new Promise((r) => setTimeout(r, 20));
  assert.equal(node('su-address').readOnly, true);
  assert.deepEqual([sent[0].address, sent[0].household, sent[0].ready_from, sent[0].no_after], ['1 Fake St, Testville', 'Fake', '18:00', '21:00']);
  answer(new Response('{}', { status: 500 }));
  await job;
  assert.deepEqual([node('su-address').readOnly, node('su-name').readOnly], [false, false]);
});
