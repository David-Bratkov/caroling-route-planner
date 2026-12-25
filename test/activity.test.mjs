import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { describeError } from '../js/activity.js';

test('an error keeps its type, standard phrases and code places, never its own words', () => {
  for (const s of ['Not found: 4210 SE Fakewood Ave', 'The Fakes are away', 'Bad "Fakewood Ave"', 'at 45.4088,-122.6279', 'GET https://x.org/?q=Fakewood']) {
    const d = describeError(new RangeError(s));
    assert.equal(d.m, 'RangeError');
    assert.ok(!/Fake|45\.4|122\.6/.test(JSON.stringify(d)));
    assert.equal(describeError(s).m, 'Error', 'a thrown string');
  }
  assert.equal(describeError(new TypeError("Cannot read properties of undefined (reading 'Fakewood')")).m, 'TypeError: Cannot read properties of undefined');
  const e = new Error('x');
  e.stack = 'Error: 12 Fake St\n at f (https://a.b/js/app.js:10:5)\n at https://a.b/js/run.js:7:1';
  assert.equal(describeError(e).at, 'app.js:10:5..run.js:7:1');
});

test('only the planner can load the log, and only after approval', () => {
  const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  for (const f of ['display.html', 'go.html', 'signup.html', 'qr.html', 'lead.html', 'index.html', 'js/display.js', 'js/go-page.js', 'js/signup.js', 'js/lead.js', 'js/run.js']) assert.ok(!/activity\.js/.test(read(f)), f);
  assert.ok(!/from '\.\/activity/.test(read('js/app.js')), 'never loaded up front');
});
