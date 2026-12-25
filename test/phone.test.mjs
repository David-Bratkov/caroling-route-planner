// Phone numbers: the form's formatting, what the server stores, and where numbers must never go. Made-up numbers.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { phoneField, readPhone, telOf, typePhone } from '../js/phone.js';
import { mergeSignups } from '../js/signups.js';

const US = '(360) 555-0123';
const same = ['3605550123', '360 555 0123', '360-555-0123', '360.555.0123', US, '(360)555-0123', '+13605550123', '+1 360 555 0123', '+1 (360) 555-0123', '1 360 555 0123', '13605550123', '1-360-555-0123',
  '+ 1 360 555 0123', '\u202a+1 (360) 555\u20110123\u202c', '  360 555 0123  ', '+1\u00a0360\u00a0555\u00a00123', '３６０５５５０１２３', '+1 +1 360 555 0123', '+3605550123', '+ (360) 555-0123'];
const validate = (body) => new Function('$input', readFileSync(new URL('../n8n/carol-signup-form.js', import.meta.url), 'utf8'))({ first: () => ({ json: { body } }) })[0].json;
const form = (x) => ({ address: '1 Fake St, Testville', household: 'Fake', ready_from: '18:00', no_after: '21:00', lat: null, lng: null, website: '', ...x });

test('every way of typing a number ends up the same, on the phone and on the server', () => {
  for (const s of same) {
    assert.deepEqual(readPhone(s), { text: US, ok: true }, s);
    assert.equal(telOf(s), '+13605550123', s);
    assert.equal(validate(form({ phone: s })).row.phone, US, `server ${s}`);
  }
});

test('empty is fine, a wrong length is not, other countries are kept', () => {
  for (const s of ['', ' ', '+', '1', '+1', undefined, null]) assert.deepEqual([readPhone(s).ok, readPhone(s).text], [true, ''], String(s));
  for (const s of ['555-0123', '360 555 012', '360 555 0123 4', '+1 360 555', 'call me', '+7 916', '+12345678901234567']) { assert.equal(readPhone(s).ok, false, s); assert.equal(telOf(s), ''); }
  for (const [s, t] of [['+7 916  123-45-67', '+7 916 123-45-67'], ['+380501234567', '+380501234567'], ['+971 50 123 4567', '+971 50 123 4567'], ['+7 (916) 123 45 67', '+7 (916) 123 45 67']]) {
    assert.deepEqual(readPhone(s), { text: t, ok: true });
    assert.equal(validate(form({ phone: s })).row.phone, t);
  }
});

test('the server never refuses a sign-up because of the phone', () => {
  const before = validate(form({}));
  assert.deepEqual([before.valid, before.row.phone, before.row.address], [true, '', '1 Fake St, Testville']);
  for (const phone of [null, 5, {}, [], '<script>', '555', 'x'.repeat(1e5), '9'.repeat(1e5), '+7'.repeat(1e4)]) { const r = validate(form({ phone })); assert.equal(r.valid, true); assert.ok(r.row.phone.length <= 30); }
  assert.equal(validate(form({ website: 'x', phone: US })).bot, true);
});

/** A pretend input. */
function field() {
  const on = {};
  const x = { value: '', selectionStart: 0, addEventListener: (t, f) => { on[t] = f; }, setSelectionRange(a) { x.selectionStart = a; } };
  phoneField(x);
  const fire = (inputType) => { globalThis.document = { activeElement: x }; on.input({ inputType }); };
  return {
    x, blur: () => on.blur(),
    type(s) { for (const c of s) { const a = x.selectionStart; x.value = x.value.slice(0, a) + c + x.value.slice(a); x.selectionStart = a + 1; fire('insertText'); } },
    back(kind = 'deleteContentBackward') { const a = x.selectionStart; if (!a) return; x.value = x.value.slice(0, a - 1) + x.value.slice(a); x.selectionStart = a - 1; fire(kind); },
    del() { const a = x.selectionStart; x.value = x.value.slice(0, a) + x.value.slice(a + 1); fire('deleteContentForward'); },
    put(v) { x.value = v; x.selectionStart = v.length; fire('insertFromPaste'); },
  };
}

test('typing, deleting and editing in the middle', () => {
  for (const s of same.slice(0, 13)) { const f = field(); f.type(s); assert.equal(f.x.value, US, s); }
  for (const s of same) { const f = field(); f.put(s); f.blur(); assert.equal(f.x.value, US, `pasted ${s}`); }
  const f = field();
  const seen = [];
  for (const c of '+13605') { f.type(c); seen.push(f.x.value); }
  assert.deepEqual(seen, ['+', '+1', '(3', '(36', '(360', '(360) 5']);
  f.type('550123');
  for (const kind of ['deleteContentBackward', '']) {
    const g = field(); g.type('3605550123');
    for (let i = 10; i > 0; i--) g.back(kind);
    assert.equal(g.x.value, '', `ten backspaces empty it (${kind})`);
  }
  f.x.selectionStart = 5; f.back(); // over ")"
  assert.deepEqual([f.x.value, f.x.selectionStart], ['(365) 550-123', 3]);
  f.type('0');
  assert.deepEqual([f.x.value, f.x.selectionStart], [US, 4]);
  f.x.selectionStart = 10; f.back(); // over "-"
  assert.deepEqual([f.x.value, f.x.selectionStart], ['(360) 550-123', 8]);
  f.type('5');
  assert.deepEqual([f.x.value, f.x.selectionStart], [US, 9]);
  f.del(); // forward over "-" takes the 0 after it
  assert.deepEqual([f.x.value, f.x.selectionStart], ['(360) 555-123', 9]);
  f.x.selectionStart = 0; f.type('1');
  assert.equal(f.x.value, '(360) 555-123', 'a 1 put in front goes away');
  const h = field(); h.type('2125550123'); h.x.selectionStart = 2; h.back();
  assert.equal(h.x.value, '(125) 550-123', 'nothing else disappears while he edits');
  assert.equal(typePhone('+7916', 5).text, '+7916');
});

test('sign-ups of one home keep every different number, and numbers never decide what is one home', () => {
  const row = (id, phone, x = {}) => ({ id, household: 'Oak', address: '1 Fake St, Testville, OR', lat: null, lng: null, ready_from: '18:00', no_after: '21:00', created: `2026-12-25T1${id}:00:00Z`, phone, ...x });
  const [e, ...more] = mergeSignups([row(1, US), row(2, '+13605550123'), row(3, '(503) 555-0199'), row(4, ''), row(5, undefined), row(6, '555')], []);
  assert.deepEqual([more.length, e.phones], [0, [US, '(503) 555-0199']]);
  assert.equal(mergeSignups([row(1, US), row(2, US, { address: '2 Fake St, Testville, OR' })], []).length, 2);
});

test('the leader finds the number by address, also without signal, until his access ends', async () => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const { createPhonebook } = await import('../js/phonebook.js');
  const { saveAccess } = await import('../js/access.js');
  const now = Date.now;
  Date.now = () => Date.parse('2026-12-25T20:00:00Z');
  try {
    const rows = [{ id: 1, address: '1 Fake St, Testville, OR', phone: US, created: 'x' }, { id: 2, address: '1 Fake Street, Testville', phone: '(503) 555-0199', created: 'y' }, { id: 3, address: '2 Fake St, Testville, OR', phone: '', created: 'z' }];
    const stops = [{ id: 'a', label: '1 Fake St, Testville, OR 97000' }, { id: 'b', label: '2 Fake St, Testville, OR' }, { id: 'c', label: '3 Fake St, Testville, OR' }];
    const frozen = JSON.stringify(stops);
    assert.equal(createPhonebook().keep(rows), true);
    const book = createPhonebook(); // the page opened again with no signal
    assert.deepEqual(stops.map((s) => book.of(s, stops)), [[US, '(503) 555-0199'], [], []]);
    assert.equal(book.keep(rows), false);
    assert.equal(JSON.stringify(stops), frozen, 'nothing is put on the saved houses');
    saveAccess({ secret: 's', state: 'approved' });
    assert.equal(kept.has('carolroute.phones'), true);
    saveAccess({ secret: 's', state: 'new' });
    assert.equal(kept.has('carolroute.phones'), false);
    createPhonebook().keep(rows);
    Date.now = () => Date.parse('2026-12-29T00:00:00Z');
    assert.deepEqual(createPhonebook().of(stops[0], stops), []);
    assert.equal(kept.has('carolroute.phones'), false, 'gone after the event');
  } finally { Date.now = now; }
});

test('numbers stay out of the live status, the carolers\' pages, the activity log, the saved list and messages', async () => {
  const { buildStatus } = await import('../js/live.js');
  const { packState } = await import('../js/sync.js');
  const s = { id: 'a', token: 't', label: '1 Fake St', lat: 45, lng: -122, publicName: 'Fake', phone: US, phones: [US] };
  const status = JSON.stringify(buildStatus({ stops: [{ token: 't', publicLabel: 'Fake', address: '1 Fake St', lat: 45, lng: -122, phone: US }], state: 'traveling', currentIndex: 0 }));
  assert.ok(!status.includes('0123'), status);
  const packed = JSON.stringify(packState({ version: 2, routes: [{ id: 'r', name: 'x', stops: [s] }] }));
  assert.ok(packed.includes('1 Fake St') && !packed.includes('0123'), packed);
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  // Only these files know about numbers; whatever sends, logs or shows things to others does not.
  const may = new Set(['phone.js', 'phonebook.js', 'signup.js', 'signups.js', 'signup-inbox.js', 'access.js', 'run.js', 'app.js']);
  for (const f of readdirSync(new URL('../js/', import.meta.url)).filter((x) => x.endsWith('.js') && !may.has(x))) assert.ok(!/phonebook|\.phones\b|telOf|PHONES_KEY|\.phone\b/.test(read(`js/${f}`)), f);
  for (const f of ['phone.js', 'phonebook.js', 'signup.js', 'signups.js', 'signup-inbox.js']) assert.ok(!/console\./.test(read(`js/${f}`)), f);
  assert.ok(!/\.phones\b|\bphones:/.test(read('js/go-page.js') + read('js/display.js') + read('n8n/carol-leader.js')));
});
