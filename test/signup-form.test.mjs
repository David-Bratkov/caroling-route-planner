// The sign-up form's script (js/signup.js) against a pretend page. Made-up address, nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';

test('address, name and phone cannot be changed while the form is being sent, and can be again after an error', async () => {
  const nodes = new Map();
  let focused = '';
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, value: '', defaultValue: '', hidden: false, dataset: {}, on: {}, addEventListener(t, f) { (this.on[t] ??= []).push(f); }, setAttribute() {}, removeAttribute() {}, focus() { focused = id; }, closest: () => null, scrollIntoView() {}, append() {} });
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
  const said = (x) => node(`su-${x}-error`).dataset.key;
  for (const [typed, key] of [['', 'errNoPhone'], ['+1', 'errNoPhone'], ['+1 360 555', 'errPhone']]) {
    node('su-phone').value = typed;
    focused = '';
    await node('su-form').on.submit.at(-1)({ preventDefault() {} });
    assert.deepEqual([said('phone'), said('address'), said('times'), focused], [key, '', '', 'su-phone'], `"${typed}" is asked about, not sent`);
    node('su-phone').on.input.forEach((f) => f({ inputType: '' }));
    assert.equal(said('phone'), '', 'gone while typing');
  }
  assert.equal(sent.length, 0);
  node('su-phone').value = '+1 360 555 0123';
  const job = node('su-form').on.submit.at(-1)({ preventDefault() {} });
  assert.equal(node('su-address').readOnly, true, 'already during the address lookup');
  assert.equal(node('su-name').readOnly, true);
  assert.equal(node('su-phone').readOnly, true);
  while (!sent.length) await new Promise((r) => setTimeout(r, 20));
  assert.equal(node('su-address').readOnly, true);
  assert.equal(sent[0].phone, '(360) 555-0123');
  assert.deepEqual([sent[0].address, sent[0].household, sent[0].ready_from, sent[0].no_after], ['1 Fake St, Testville', 'Fake', '18:00', '21:00']);
  answer(new Response('{}', { status: 500 }));
  await job;
  assert.deepEqual([node('su-address').readOnly, node('su-name').readOnly, node('su-phone').readOnly], [false, false, false]);
  assert.deepEqual([node('su-phone').value, node('su-error').dataset.key], ['+1 360 555 0123', 'errSend'], 'kept after a failed send');
});
