// Tests for js/extract.js. Run: node --test test/extract.test.mjs
// Only public landmark / public-street addresses here (this repo is public).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractAddresses, findTimeHint } from '../js/extract.js';

const texts = (s) => extractAddresses(s).map((a) => a.text);
const one = (s) => {
  const r = extractAddresses(s);
  assert.equal(r.length, 1, `expected 1 result, got ${JSON.stringify(r)}`);
  return r[0];
};

test('lowercase, no commas, zip, time hint in the same message', () => {
  const a = one("hey we're at 1301 nw lovejoy st portland 97209, come after 7!");
  assert.equal(a.text, '1301 NW Lovejoy St, Portland 97209');
  assert.equal(a.kind, 'address');
  assert.equal(a.note, 'after 7');
  assert.deepEqual(a.time, { earliest: '19:00' });
  assert.match(a.raw, /come after 7/);
});

test('city and state without zip', () => {
  assert.equal(one('415 W 6th St, Vancouver WA').text, '415 W 6th St, Vancouver, WA');
});

test('full address with commas', () => {
  assert.equal(one('City hall is 415 W 6th St, Vancouver, WA 98660').text, '415 W 6th St, Vancouver, WA 98660');
});

test('multi-line block with United States on its own line', () => {
  const a = one('Pioneer Courthouse\n700 SW 6th Ave\nPortland, OR 97204\nUnited States');
  assert.equal(a.text, '700 SW 6th Ave, Portland, OR 97204');
  assert.equal(a.raw, '700 SW 6th Ave\nPortland, OR 97204\nUnited States');
});

test('multi-line block with unit line', () => {
  assert.equal(one('1000 SW Broadway\nSuite 2200\nPortland, OR 97205').text, '1000 SW Broadway, Suite 2200, Portland, OR 97205');
  assert.equal(one('1120 SW 5th Ave\nSuite 1100\nPortland, OR 97204').text, '1120 SW 5th Ave, Suite 1100, Portland, OR 97204');
});

test('unit numbers: Apt, #, Unit', () => {
  assert.equal(one('901 SE Main St Apt 4, Portland OR 97214').text, '901 SE Main St, Apt 4, Portland, OR 97214');
  assert.equal(one('901 SE Main St #12 portland').text, '901 SE Main St, #12');
  assert.equal(one('901 se main st unit 3b').text, '901 SE Main St, Unit 3B');
});

test('OCR noise: "S E", "St.", O for 0 in house number and zip', () => {
  assert.equal(one('9O1 S E Main St. Portland, OR 972l4').text, '901 SE Main St, Portland, OR 97214');
  assert.equal(one('9O1 S.E. Main St.').text, '901 SE Main St');
});

test('numbered street "SE 122nd Ave" style', () => {
  assert.equal(one('we are off 2000 SE 122nd Ave portland').text, '2000 SE 122nd Ave');
});

test('full suffix words and post-directional', () => {
  assert.equal(one('1120 SW Fifth Avenue, Portland, Oregon 97204').text, '1120 SW Fifth Avenue, Portland, Oregon 97204');
  assert.equal(one('500 Main Street NE').text, '500 Main Street NE');
});

test('lowercase state code accepted only at the end or before a zip', () => {
  assert.equal(one('901 se main st, portland or').text, '901 SE Main St, Portland, OR');
  assert.equal(one('901 se main st portland or 97214').text, '901 SE Main St, Portland, OR 97214');
});

test('highway addresses', () => {
  assert.equal(one('16000 SE Hwy 212, Clackamas OR').text, '16000 SE Hwy 212, Clackamas, OR');
});

test('Google Maps short link is a link, punctuation trimmed', () => {
  const r = extractAddresses('here you go https://maps.app.goo.gl/AbC123xyz. see you!');
  assert.deepEqual(r.map((x) => [x.kind, x.text]), [['link', 'https://maps.app.goo.gl/AbC123xyz']]);
});

test('google.com/maps, maps.google.com, goo.gl/maps and Apple Maps links', () => {
  const r = extractAddresses([
    'https://www.google.com/maps/place/Pittock+Mansion/@45.525,-122.716,17z',
    'maps.google.com/?q=45.5,-122.6',
    'https://goo.gl/maps/xyz987',
    'apple: https://maps.apple.com/?address=1000%20SW%20Broadway&ll=45.51,-122.68)',
  ].join('\n'));
  assert.deepEqual(r.map((x) => x.kind), ['link', 'link', 'link', 'link']);
  assert.equal(r[1].text, 'https://maps.google.com/?q=45.5,-122.6');
  assert.equal(r[3].text, 'https://maps.apple.com/?address=1000%20SW%20Broadway&ll=45.51,-122.68');
});

test('non-map links are ignored', () => {
  assert.deepEqual(extractAddresses('look https://example.com/123 and https://google.com/search?q=main+st'), []);
});

test('mixed thread keeps order and dedupes', () => {
  const thread = [
    'Mom: 415 W 6th St Vancouver WA 98660',
    'Me: got it',
    'Sam: https://maps.app.goo.gl/QwErTy',
    'Mom: again, 415 W 6th St',
    'Lee: 1301 NW Lovejoy St, Portland, OR 97209',
    'Sam: https://maps.app.goo.gl/QwErTy',
  ].join('\n');
  assert.deepEqual(texts(thread), ['415 W 6th St, Vancouver, WA 98660', 'https://maps.app.goo.gl/QwErTy', '1301 NW Lovejoy St, Portland, OR 97209']);
});

test('dedupe keeps the fuller version in the first position', () => {
  assert.deepEqual(texts('meet at 415 W 6th St\nactually it is 415 W 6th St, Vancouver, WA 98660'), ['415 W 6th St, Vancouver, WA 98660']);
});

test('two addresses on one line', () => {
  assert.deepEqual(texts('either 901 SE Main St or 1301 NW Lovejoy St works'), ['901 SE Main St', '1301 NW Lovejoy St']);
});

test('trap: phone numbers', () => {
  assert.deepEqual(extractAddresses('call me at 503 555 1234 or (360) 555-0199'), []);
  assert.deepEqual(extractAddresses('text 503-555-1234 when you get here'), []);
});

test('trap: counts, money, dates, times', () => {
  assert.deepEqual(extractAddresses('I have 3 kids and 2 dogs'), []);
  assert.deepEqual(extractAddresses('$20 for cocoa, 12/24 at 7:30pm, Dec 24 2026'), []);
  assert.deepEqual(extractAddresses('we will be 20 minutes late, about 5 houses left'), []);
  assert.deepEqual(extractAddresses('see you at 7 tonight!'), []);
});

test('trap: chat words before a suffix word', () => {
  assert.deepEqual(extractAddresses('we have 2 dogs way too loud'), []);
  assert.deepEqual(extractAddresses('meet 5 at the St Johns bridge'), []);
  assert.deepEqual(extractAddresses('we are 2 blocks past 5th ave'), []);
});

test('small house number with capitalized street is accepted', () => {
  assert.equal(one('Party at 7 Main St!').text, '7 Main St');
});

test('time hint from the rest of the message block', () => {
  const a = one('Hi! We live at 1301 NW Lovejoy St, Portland\nplease come before 8:30pm, baby sleeps');
  assert.deepEqual(a.time, { latest: '20:30' });
});

test('no time hint stolen from another message block', () => {
  const r = extractAddresses('415 W 6th St, Vancouver WA\n\nAnd 1301 NW Lovejoy St, Portland\ncome by 7:15');
  assert.equal(r[0].time, undefined);
  assert.deepEqual(r[1].time, { latest: '19:15' });
});

test('time hint on a link message', () => {
  const a = one('https://maps.app.goo.gl/AbC123 come after 6:30');
  assert.deepEqual(a.time, { earliest: '18:30' });
});

test('empty and junk input', () => {
  assert.deepEqual(extractAddresses(''), []);
  assert.deepEqual(extractAddresses(null), []);
  assert.deepEqual(extractAddresses('lol ok \u{1F384}\u{1F384}'), []);
});

test('CRLF and non-breaking spaces', () => {
  assert.equal(one('415\u00a0W 6th St\r\nVancouver, WA 98660\r\n').text, '415 W 6th St, Vancouver, WA 98660');
});

test('mixed case names are kept, all-caps are title-cased', () => {
  assert.equal(one('1500 SE MCLOUGHLIN BLVD').text, '1500 SE Mcloughlin Blvd');
  assert.equal(one('1500 SE McLoughlin Blvd').text, '1500 SE McLoughlin Blvd');
});

test('OCR style output of a chat screenshot', () => {
  const ocr = 'Jenny\nhey!! our address is 1301 NW\nLovejoy St Portland OR 97209 lol\n9:41\nCome after 7 ok\nTom\n415 W 6th St. Vancouver WA 98660\nwe leave at 9\n';
  // A street split across lines is not joined, but the second one is found.
  const r = extractAddresses(ocr);
  assert.ok(r.some((x) => x.text === '415 W 6th St, Vancouver, WA 98660'));
});

// ---- findTimeHint

test('findTimeHint: after / before / by', () => {
  assert.deepEqual(findTimeHint('come after 7!'), { earliest: '19:00' });
  assert.deepEqual(findTimeHint('before 8:30pm please'), { latest: '20:30' });
  assert.deepEqual(findTimeHint('be here by 7:15'), { latest: '19:15' });
  assert.deepEqual(findTimeHint('not before 6 PM'), { earliest: '18:00' });
  assert.deepEqual(findTimeHint('until 9 p.m.'), { latest: '21:00' });
});

test('findTimeHint: ranges', () => {
  assert.deepEqual(findTimeHint('anytime between 6 and 8'), { earliest: '18:00', latest: '20:00' });
  assert.deepEqual(findTimeHint('home 6-8pm'), { earliest: '18:00', latest: '20:00' });
  assert.deepEqual(findTimeHint('from 5:30 to 7'), { earliest: '17:30', latest: '19:00' });
});

test('findTimeHint: am, noon, 24h, 12', () => {
  assert.deepEqual(findTimeHint('after 11am'), { earliest: '11:00' });
  assert.deepEqual(findTimeHint('after noon'), { earliest: '12:00' });
  assert.deepEqual(findTimeHint('by 19:45'), { latest: '19:45' });
  assert.deepEqual(findTimeHint('after 12'), { earliest: '12:00' });
});

test('findTimeHint: traps', () => {
  assert.equal(findTimeHint('I have 3 kids'), null);
  assert.equal(findTimeHint('after 3 kids go to bed'), null);
  assert.equal(findTimeHint('by 2 blocks'), null);
  assert.equal(findTimeHint('call 503 555 1234'), null);
  assert.equal(findTimeHint('on 12/24'), null);
  assert.equal(findTimeHint(''), null);
});

test('chat bubble wrapped after the street joins with the next line', () => {
  const r = extractAddresses('Jenny\nhey!! we are at 1301 nw lovejoy st\nportland 97209, come after 7!\nMark\nOurs is 415 W 6th St,\nVancouver WA 98660. Before 8:30pm\nplease');
  assert.deepEqual(r.map((x) => x.text), ['1301 NW Lovejoy St, Portland 97209', '415 W 6th St, Vancouver, WA 98660']);
  assert.deepEqual(r[0].time, { earliest: '19:00' });
  assert.deepEqual(r[1].time, { latest: '20:30' });
});

test('wrapped line that is just chat is not joined', () => {
  assert.equal(one('meet at 901 SE Main St\nbring cocoa please').text, '901 SE Main St');
});

test('an address that a chat bubble wrapped anywhere is found whole', () => {
  const one = (t) => extractAddresses(t).map((x) => x.text);
  const full = ['9034 SE Sample Street, Portland, OR 97266'];
  const words = 'Please also stop at 9034 SE Sample Street, Portland, OR 97266 before 8:30'.split(' ');
  for (let i = 1; i < words.length; i++) {
    assert.deepEqual(one(words.slice(0, i).join(' ') + '\n' + words.slice(i).join(' ')), full, 'cut before ' + words[i]);
    for (let j = i + 2; j < words.length; j++) assert.deepEqual(one([words.slice(0, i), words.slice(i, j), words.slice(j)].map((w) => w.join(' ')).join('\n')), full, `cut before ${words[i]} and ${words[j]}`);
  }
  assert.deepEqual(one('The Lees\n1187 Testing Ln, Oregon City,\nOR 97045 after 7pm'), ['1187 Testing Ln, Oregon City, OR 97045']);
  assert.deepEqual(one('see you at 7\n123 Oak St\n45 Elm St, Portland, OR\n97266 SE Pine St'), ['123 Oak St', '45 Elm St, Portland, OR', '97266 SE Pine St']);
  assert.deepEqual(one('12 Oak St, Portland\nOr come after 7'), ['12 Oak St, Portland']);
});

// Made-up names and addresses, in the shape of a real pasted message.
const LIST = 'Caroling\n\nZimin Family 1234 SE 91st Ave Testville OR 97000\n\nPetrov- 20345 SE SAMPLE CT, TESTVILLE OR 97001\n\nMarina’s Neighbors- 14567 SE 82nd Dr\nFakeville OR 97002\n\nOrlova- 6789 SE Example Street Rd Testville OR 97003\n';
const NAMES = ['Zimin Family', 'Petrov', 'Marina’s Neighbors', 'Orlova'];
const ZIPS = ['97000', '97001', '97002', '97003'];

test('a pasted list: every address, with the name before it', () => {
  const r = extractAddresses(LIST);
  assert.deepEqual(r.map((x) => x.name), NAMES);
  assert.deepEqual(r.map((x) => x.text.slice(-5)), ZIPS);
  assert.equal(r[2].text, '14567 SE 82nd Dr, Fakeville, OR 97002');
});

test('the same list with its line breaks lost, as spaces or glued', () => {
  for (const gap of [' ', '']) {
    const r = extractAddresses(LIST.trim().replace(/\n+/g, gap));
    assert.deepEqual(r.map((x) => x.name), NAMES, `gap "${gap}"`);
    assert.deepEqual(r.map((x) => x.text.slice(-5)), ZIPS);
    assert.equal(r[2].text, '14567 SE 82nd Dr, Fakeville, OR 97002');
  }
  assert.deepEqual(texts('12 Fake St, Testville OR 9700034 Sample Ave, Testville OR 97001'), ['12 Fake St, Testville, OR 97000', '34 Sample Ave, Testville, OR 97001']);
});

test('a list with a heading, a glued number, Mt, a trailing country and a repeated address', () => {
  const fixture = [
    'Caroling',
    '',
    'Zimin Family 1234 SE 91st Ave Testville OR 97000',
    '',
    'Petrov- 20345 SE SAMPLE CT, TESTVILLE OR 97001',
    '',
    'Marina’s Grandparents- 14567 SE 82nd Dr',
    'Fakeville OR 97002',
    '',
    'Orlova- 6789 SE Example St,',
    'Testville OR, 97003',
    '',
    'Alex Sample 1212345 SE Mt Tabor Blvd, Testville OR 97000, United States',
    '',
    'Fellowship Testville’s House- 6789 SE Example St, Testville OR 97003',
    '',
  ].join('\n');
  const r = extractAddresses(fixture);
  assert.deepEqual(r.map((x) => x.name), ['Zimin Family', 'Petrov', 'Marina’s Grandparents', 'Orlova', 'Alex Sample', 'Fellowship Testville’s House']);
  assert.deepEqual(r.map((x) => x.text), [
    '1234 SE 91st Ave, Testville, OR 97000',
    '20345 SE Sample Ct, Testville, OR 97001',
    '14567 SE 82nd Dr, Fakeville, OR 97002',
    '6789 SE Example St, Testville, OR 97003',
    '12345 SE Mount Tabor Blvd, Testville, OR 97000',
    '6789 SE Example St, Testville, OR 97003',
  ]);
  assert.deepEqual(r.map((x) => !!x.keepLast), [false, false, false, false, false, true]);
});

test('the same address twice: kept twice only when the names differ, Fellowship or the later one kept last', () => {
  const both = extractAddresses('Mindra 7211 SE Terrace Trails Dr, Portland OR 97236\nFellowship Mindra’s House 7211 SE Terrace Trails Dr, Portland OR 97236');
  assert.equal(both.length, 2);
  assert.deepEqual(both.map((x) => x.name), ['Mindra', 'Fellowship Mindra’s House']);
  assert.deepEqual(both.map((x) => !!x.keepLast), [false, true]);
  const later = extractAddresses('Ann 10 Fake St, Testville OR 97000\nBen 10 Fake St, Testville OR 97000');
  assert.equal(later.length, 2);
  assert.deepEqual(later.map((x) => !!x.keepLast), [false, true]);
  const same = extractAddresses('Ann 10 Fake St, Testville OR 97000\nAnn 10 Fake St, Testville OR 97001');
  assert.equal(same.length, 1);
  assert.equal(same[0].keepLast, undefined);
  const fellowFirst = extractAddresses('Fellowship House 10 Fake St, Testville OR 97000\nAnn 10 Fake St, Testville OR 97000');
  assert.equal(fellowFirst.length, 2);
  assert.deepEqual(fellowFirst.map((x) => !!x.keepLast), [true, false]);
});

test('names: above the address, numbered, or no name at all', () => {
  const name = (s) => one(s).name;
  assert.equal(name('Zimin\n12 Fake St, Testville OR 97000'), 'Zimin');
  assert.equal(name('2. Zimin: 12 Fake St, Testville OR 97000'), 'Zimin');
  assert.equal(name('Zimin-12 Fake St, Testville OR 97000'), 'Zimin');
  assert.equal(name('The Zimins, 12 Fake St'), 'The Zimins');
  for (const s of ['Caroling\n12 Fake St, Testville OR 97000', 'Caroling 12 Fake St', "hey we're at 12 Fake St", 'My address is 12 Fake St', '7:15 PM\n12 Fake St', '12 Fake St, Testville OR 97000']) assert.equal(name(s), undefined, s);
});

test('Google Maps: address with its link is one house, streets without St or Ave, directions links', () => {
  assert.deepEqual(texts('Zimin\n1234 SE Oak St, Happy Valley, OR 97086\nhttps://maps.app.goo.gl/A1\nIvanov 99 NE Elm Ave, Portland, OR 97230 https://maps.app.goo.gl/B2'), ['1234 SE Oak St, Happy Valley, OR 97086', '99 NE Elm Ave, Portland, OR 97230']);
  const r = extractAddresses('Petrov 12345 SE Eagle Crest, Happy Valley, OR 97086\n77 Oak St, Portland, OR 97230');
  assert.deepEqual(r.map((x) => [x.name || '', x.text]), [['Petrov', '12345 SE Eagle Crest, Happy Valley, OR 97086'], ['', '77 Oak St, Portland, OR 97230']]);
  assert.deepEqual(texts('https://www.google.com/maps/dir/1234+SE+Oak+St,+Happy+Valley,+OR/99+NE+Elm+Ave,+Portland,+OR/@45.4,-122.5,12z'), ['1234 SE Oak St, Happy Valley, OR', '99 NE Elm Ave, Portland, OR']);
  assert.equal(extractAddresses('https://maps.app.goo.gl/A1\nhttps://maps.app.goo.gl/B2').length, 2);
});

test('a Google link with only a place code belongs to the address above it', () => {
  const link = 'https://maps.google.com/maps/place//data=!4m2!3m1!1s0x1234:0xabcd?entry=s&sa=X&hl=en';
  assert.deepEqual(texts(`Zimin 1234 SE Oak St, Portland, OR 97236\n\n${link}\n77 Oak St, Portland, OR 97230`), ['1234 SE Oak St, Portland, OR 97236', '77 Oak St, Portland, OR 97230']);
  assert.equal(extractAddresses(link)[0].kind, 'link'); // alone it is still shown, so no house is lost quietly
});

test('a real list: city stuck to "Pl.", travel time stuck to the ZIP, a place-code link', () => {
  const list = 'Petrov- 88 NE 23rd Pl.Wood Village OR 97060\n\nIvanovs 12 SE Fake St, Portland, OR 9720221 min (https://maps.google.com/maps/place//data=!4m2!3m1!1s0x54:0xa2?entry=s&hl=en)\n\nZimin 34 SE Fake Rd, Milwaukie OR 97267, United StatesLetov 56 SE Fake Ave Portland OR 97236';
  assert.deepEqual(extractAddresses(list).map((x) => [x.name, x.text]), [['Petrov', '88 NE 23rd Pl, Wood Village, OR 97060'], ['Ivanovs', '12 SE Fake St, Portland, OR 97202'], ['Zimin', '34 SE Fake Rd, Milwaukie, OR 97267'], ['Letov', '56 SE Fake Ave, Portland, OR 97236']]);
});
