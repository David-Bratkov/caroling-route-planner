// Find US street addresses and map links in messy pasted text (chat threads,
// OCR output of screenshots). Pure functions, no DOM: runs in Node and the browser.
//
//   extractAddresses(text) -> [{ text, raw, kind: 'address'|'link', name?, note?, time? }]
//   findTimeHint(snippet)  -> { earliest?: 'HH:MM', latest?: 'HH:MM' } or null

const STATE_CODES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const STATE_NAMES = ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'];
const STATE_RE = `(?:${STATE_NAMES.join('|').replace(/ /g, '\\s+')}|${STATE_CODES.join('|')})`;

const SUFFIXES = 'Street|St|Avenue|Ave|Av|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Place|Pl|Terrace|Terr|Ter|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Loop|Trail|Trl|Square|Sq|Crescent|Cres|Pike|Alley|Aly|Run|Path|Plaza|Plz|Expressway|Expy|Freeway|Fwy';
const DIRS = 'Northeast|Northwest|Southeast|Southwest|North|South|East|West|NE|NW|SE|SW|N|S|E|W';
// Words that never belong in a street or city name; they mean a chat sentence, not an address.
const STOP = new Set('a an and or but the at to in on of for from by with me my we our us you your i im is are was be been have has had will can could would should it its this that these those about after before around near pm am come call text kids people dogs cats minutes mins hours blocks miles if so just also then when there here what who how please thanks thank see'.split(' '));

// One token of a house number or zip, tolerating OCR letter/digit swaps (O->0, l/I->1).
const NUM_TOK = '[0-9][0-9OolI]{0,6}[A-Za-z]?'; // 7 digits: a glued "12" + 5-digit house number is fixed in buildAddress
const WORD = "[A-Za-z0-9][A-Za-z0-9.'-]*";

// num, preDir, name, suffix, postDir  |  num, preDir, highway
const STREET = new RegExp(
  `(?<![\\w$#.,:/-])(${NUM_TOK})\\s+(?:(${DIRS})\\.?\\s+)?` +
  `(?:((?:${WORD}\\s+){0,4}?${WORD})\\s+(${SUFFIXES})\\.?(?![A-Za-z0-9])(?:\\s+(${DIRS})\\.?(?![A-Za-z0-9]))?` +
  `|(Broadway|(?:Highway|Hwy|State\\s+Route|State\\s+Hwy|Route|Rte|US)\\.?\\s*\\d{1,4}[A-Za-z]?)(?![A-Za-z0-9]))`,
  'gi');
const UNIT = /^\s*,?\s*((?:apt|apartment|unit|suite|ste|bldg|building|lot|space|spc|rm|room)\.?\s*#?\s*|#\s*)([A-Za-z0-9-]{1,6})(?![A-Za-z0-9])/i;
const ZIP = '([0-9][0-9OolI]{4}(?:-\\d{4})?)';
const CITY = "((?:[A-Za-z][A-Za-z.'-]*\\s+){0,2}[A-Za-z][A-Za-z.'-]*)";
const TAILS = [
  new RegExp(`^\\s*,?\\s*${CITY}\\s*,?\\s+(${STATE_RE})\\.?(?:\\s*,?\\s*${ZIP})?(?![A-Za-z0-9])`, 'i'),
  new RegExp(`^\\s*,?\\s*(${STATE_RE})\\.?\\s*,?\\s*${ZIP}(?![A-Za-z0-9])`, 'i'),
  new RegExp(`^\\s*,?\\s*${CITY}\\s*,?\\s+${ZIP}(?![A-Za-z0-9])`, 'i'),
  new RegExp(`^\\s*,?\\s*${ZIP}(?![A-Za-z0-9])`, 'i'),
  new RegExp(`^\\s*,\\s*${CITY}(?=\\s*(?:$|[.!?;)\\n]|,\\s*(?:United States|USA|US)\\b))`),
];
const COUNTRY = /^\s*,?\s*(?:United\s+States(?:\s+of\s+America)?|U\.?S\.?A?\.?)(?![A-Za-z])/i;

const MAP_HOST = /^(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]{2,6}\/maps|maps\.google\.[a-z.]{2,6}|maps\.apple\.com)(?:[/?#]|$)/i;
const URL_RE = /(?:https?:\/\/)?(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]{2,6}\/maps|maps\.google\.[a-z.]{2,6}|maps\.apple\.com)[^\s<>"'`]*/gi;

// A street with no word like St or Ave ("12345 SE Eagle Crest, Happy Valley, OR 97086"): only with a comma, city and state after it.
const PLAIN = new RegExp(`(?<![\\w$#.,:/-])(\\d{2,6}[A-Za-z]?)\\s+(?:(${DIRS})\\.?\\s+)?((?:${WORD}\\s+){0,3}${WORD})(?=\\s*,\\s*${CITY.replace('(', '(?:')}\\s*,?\\s+${STATE_RE}(?![A-Za-z0-9]))()()()`, 'i');

/** The stops in a Google Maps directions link (/maps/dir/first/second/...), as addresses. */
function dirStops(url) {
  const m = /\/maps\/dir\/([^?#]*)/i.exec(url);
  if (!m) return [];
  const out = [];
  for (const part of m[1].split('/')) {
    if (/^(?:@|data=|am=)/.test(part)) break;
    let t = part.replace(/\+/g, ' ');
    try { t = decodeURIComponent(t); } catch { /* as it is */ }
    t = t.replace(COUNTRY_END, '').trim();
    if (/^\d.*[A-Za-z]{2}/.test(t)) out.push(t);
  }
  return out;
}
/** A Google link with only a place code in it (/maps/place//data=...): no address can be read from it. */
export const isCodeLink = (url) => /\/maps\/place\/\/?(?:data=|\?|$)/i.test(url) && !/!3d-?\d/.test(url);
const COUNTRY_END = /,?\s*(?:United States|USA)\s*$/i;

const GLUED_ZIP = new RegExp(`(\\b${STATE_RE}\\.?,?\\s*\\d{5}(?:-\\d{4})?)(?=\\p{L}|\\d{1,5}\\s+[A-Za-z0-9])`, 'giu');
const GLUED_DOT = new RegExp(`(\\b\\d+ [^\\n,]{2,40}?\\b(?:${SUFFIXES}))\\.(?=[A-Z][a-z]{2})`, 'g');
const GLUED_STREET = new RegExp(`(\\b\\d+ [^\\n,]{2,40}?\\b(?:(?:${SUFFIXES})(?=[A-Z][a-z]{2})|(?:STREET|AVENUE|BOULEVARD)(?=[A-Z]{4})))`, 'g');

// Lines that continue an address block on the line(s) after the street.
const CONT = [
  /^\s*(?:apt|apartment|unit|suite|ste|bldg|building|lot|space|spc|#)\.?\s*#?\s*[A-Za-z0-9-]{1,6}\s*$/i,
  new RegExp(`^\\s*[A-Za-z][A-Za-z .'-]{1,30},?\\s+${STATE_RE}\\.?(?:\\s*,?\\s*[0-9][0-9OolI]{4}(?:-\\d{4})?)?\\s*$`, 'i'),
  new RegExp(`^\\s*(?:[A-Za-z][A-Za-z .'-]{1,30},?\\s+)?[0-9][0-9OolI]{4}(?:-\\d{4})?\\s*$`),
  new RegExp(`^\\s*${STATE_RE}\\s+[0-9][0-9OolI]{4}\\s*$`, 'i'),
  /^\s*(?:United\s+States(?:\s+of\s+America)?|USA|U\.S\.A?\.?)\s*$/i,
];

const fixDigits = (s) => s.replace(/[Oo]/g, '0').replace(/[lI|]/g, '1');
const isLower = (w) => w === w.toLowerCase();
const isUpper = (w) => w === w.toUpperCase();

function titleWord(w) {
  if (/^mt\.?$/i.test(w)) return 'Mount';
  if (/^\d+(?:st|nd|rd|th)$/i.test(w)) return w.toLowerCase();
  if (/\d/.test(w)) return w.toUpperCase();
  if (w.length === 1) return w.toUpperCase();
  if (!isLower(w) && !isUpper(w)) return w; // keep McLoughlin, DeWitt
  return w.split(/([-'])/).map((p) => (p.length > 1 || /[a-z]/i.test(p) ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : p)).join('');
}
const titleWords = (s) => s.trim().split(/\s+/).map(titleWord).join(' ');
const normDir = (d) => {
  const t = d.replace(/\./g, '');
  return t.length <= 2 ? t.toUpperCase() : titleWord(t);
};
function normState(s) {
  const t = s.replace(/\./g, '').replace(/\s+/g, ' ');
  return t.length === 2 ? t.toUpperCase() : titleWords(t);
}

/** Clean OCR noise that would stop the street pattern from matching. */
function prepare(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u2007\u202f\t]/g, ' ')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    // "S E", "S. E.", "S.E." after a house number -> "SE"
    .replace(/(\b[0-9][0-9OolI]{0,5}\s+)([NnSs])\.?\s?([EeWw])\.?(?=\s)/g, '$1$2$3')
    // "N.", "S." directions after a house number -> "N", "S"
    .replace(/(\b[0-9][0-9OolI]{0,5}\s+)([NnSsEeWw])\.(?=\s)/g, '$1$2')
    .replace(/ {2,}/g, ' ')
    // Lines glued together by a one-line box: "...OR 97000Zimin- 12 Fake St", "...OR 9700012 Fake St", "12 Fake StTestville"
    .replace(GLUED_ZIP, '$1\n')
    // "237th Pl.Wood Village": the city stuck to the street's dot
    .replace(GLUED_DOT, '$1, ')
    // "..., United StatesPeter 12 Fake St" and "..., United States Peter 12 Fake St": the next house starts after the country
    .replace(/(,\s*United States)[ \t]*(?=\p{Lu})/gu, '$1\n')
    .replace(GLUED_STREET, '$1, ')
    .replace(/(^|\n)(\s*(?:caroling|carolling))(?=[A-Z])/gi, (m, a, b, i, all) => (/[A-Z]/.test(all[i + m.length]) ? `${a}${b}\n` : m))
    // "Zimin-12 Fake St", "Zimin:12 Fake St": the number starts the address
    .replace(/((?:^|\n)\s*\p{L}[\p{L}.'& ]{1,40})[-:,](?=\d{1,6}\s+[A-Za-z0-9])/gu, '$1- ');
}

// Words before an address that are a title or chat, never the name of a house.
const NOT_NAME = new Set('caroling carolling carolers carols christmas address addresses house houses home list route stop stops schedule tonight today tomorrow hi hey hello yes yeah yep ok okay sure no not new next first second third last also apt unit suite usa street lets let need please pm am live lives living go going add'.split(' '));
const JOINERS = new Set(['and', 'the', 'of']);

/** The family name in the words before an address ("Zimin- " gives "Zimin"), or ''. `alone`: a line of its own. */
function nameIn(before, alone = false) {
  const s = before.split(/[!?;\n]/).pop()
    .replace(/^\s*(?:caroling|carolling)\b(?!')[\s:,-]*/i, '')
    .replace(/^[\s,.*\u2022-]*(?:\d{1,2}\s*[.)]\s*)?(?:and\s+)?/i, '')
    .replace(/[\s,:.(*-]+$/, '').trim();
  if (!s || s.length > 50 || !/^\p{L}[\p{L}.'&/+(), -]*$/u.test(s)) return '';
  const words = s.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);
  if (words.length > (alone ? 4 : 6)) return '';
  if (words.every((w) => NOT_NAME.has(w) || JOINERS.has(w))) return '';
  if (words.some((w, i) => STOP.has(w) && !JOINERS.has(w) && !(w === 'will' && i === 0))) return '';
  if (NOT_NAME.has(words[0])) return '';
  const capital = /^(?:the\s+)?\p{Lu}/iu.test(s) && /\p{Lu}/u.test(s.replace(/^the\s+/i, '').charAt(0));
  return capital || (!alone && words.length <= 2) ? s : '';
}

/** The name with the apostrophe it was typed with. */
function asTyped(name, text) {
  if (!name.includes("'")) return name;
  const re = new RegExp(name.split("'").map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '\\s+')).join("['\u2018\u2019\u02bc]"));
  const m = re.exec(text);
  return m ? m[0].replace(/\s+/g, ' ') : name;
}

function wordsOk(s) {
  return s.trim().split(/\s+/).every((w) => !STOP.has(w.toLowerCase().replace(/[.']/g, '')));
}

/** Validate a lowercase two-letter state code: only if a zip follows or the segment ends. */
function stateOk(state, after) {
  const t = state.replace(/\./g, '');
  if (t.length > 2) return true;
  if (isUpper(t)) return true;
  return /^\s*(?:,?\s*[0-9][0-9OolI]{4}|$|[.!?;,)\n])/.test(after);
}

function parseTail(rest) {
  for (let k = 0; k < TAILS.length; k++) {
    const m = TAILS[k].exec(rest);
    if (!m) continue;
    const after = rest.slice(m[0].length);
    let city = '', state = '', zip = '';
    if (k === 0) [city, state, zip] = [m[1], m[2], m[3] || ''];
    else if (k === 1) [state, zip] = [m[1], m[2]];
    else if (k === 2) [city, zip] = [m[1], m[2]];
    else if (k === 3) zip = m[1];
    else {
      city = m[1];
      if (!/^[A-Z]/.test(city)) continue; // comma-only city must look like a name
    }
    if (city && !wordsOk(city)) continue;
    if (state && k === 0 && !stateOk(state, after)) continue;
    if (zip && fixDigits(zip).replace(/\D/g, '').length < 5) continue;
    if (zip && (zip.slice(0, 5).match(/[0-9]/g) || []).length < 3) continue;
    let len = m[0].length;
    const c = COUNTRY.exec(rest.slice(len));
    if (c) len += c[0].length;
    return { city, state, zip: zip ? fixDigits(zip) : '', len, k };
  }
  return null;
}

function buildAddress(m, line) {
  const [whole, numRaw, preDir, name, suffix, postDir, hwy] = m;
  let n0 = numRaw, letter = '';
  if (/[A-Za-z]$/.test(n0) && !/[OolI]$/.test(n0)) { letter = n0.slice(-1).toUpperCase(); n0 = n0.slice(0, -1); }
  let digits = fixDigits(n0);
  // A 7-digit number that starts with the same two digits twice: the pair was typed twice ("1212592" = "12592").
  if (digits.length === 7 && digits.slice(0, 2) === digits.slice(2, 4)) digits = digits.slice(2);
  const num = digits + letter;
  if (!/^\d{1,6}[A-Z]?$/.test(num)) return null;
  if (name && !wordsOk(name)) return null;

  let end = m.index + whole.length;
  let rest = line.slice(end);
  let unit = '';
  const u = UNIT.exec(rest);
  if (u) {
    const label = u[1].replace(/\s+/g, ' ').trim().replace(/\.$/, '');
    unit = (label === '#' ? '#' : titleWord(label.replace(/#$/, '').trim()) + ' ') + u[2].toUpperCase();
    unit = unit.replace(/\s+#?/, ' ').replace(/^# /, '#');
    end += u[0].length;
    rest = line.slice(end);
  }
  const tail = parseTail(rest);
  if (tail) end += tail.len;

  // A tiny house number with a lowercase street and nothing else is usually chat ("2 dogs way").
  const n = parseInt(num, 10);
  if (n < 10 && !preDir && !unit && !tail && name && isLower(name)) return null;
  if (n === 0) return null;

  const parts = [num];
  if (preDir) parts.push(normDir(preDir));
  if (!hwy && !suffix) parts.push(titleWords(name));
  else if (hwy) parts.push(titleWords(hwy.replace(/\.$/, '').replace(/(\D)(\d)/, '$1 $2').replace(/\s+/g, ' ')).replace(/^Us\b/, 'US'));
  else {
    parts.push(titleWords(name));
    parts.push(titleWord(suffix.replace(/\.$/, '')));
    if (postDir) parts.push(normDir(postDir));
  }
  let text = parts.join(' ');
  if (unit) text += ', ' + unit;
  if (tail) {
    if (tail.city) text += ', ' + titleWords(tail.city.replace(/\s+/g, ' '));
    if (tail.state) text += ', ' + normState(tail.state);
    if (tail.zip) text += ' ' + tail.zip;
  }
  const streetKey = parts.join(' ').toLowerCase().replace(/[^a-z0-9]/g, '');
  return { text, start: m.index, end, streetKey };
}

function addressesIn(line) {
  const out = [];
  STREET.lastIndex = 0;
  let m;
  while ((m = STREET.exec(line))) {
    const a = buildAddress(m, line);
    STREET.lastIndex = a ? a.end : m.index + 1;
    if (a) out.push(a);
  }
  return out;
}

/** Did a chat bubble wrap in the middle of an address? "...at 9034 SE" / "Sample Street, Portland, OR" / "97266 before 8" */
function wraps(line, next) {
  if (!/\d/.test(line) || !next.trim()) return false;
  const a = line.trimEnd(), b = next.trim();
  const cross = addressesIn(a + ' ' + b).find((x) => x.start < a.length && x.end > a.length + 1);
  if (!cross || addressesIn(b).some((x) => x.start + a.length + 1 < cross.end)) return false;
  const before = addressesIn(a).find((x) => x.start === cross.start);
  // The street itself was cut (a lone digit is more likely chat), or the city, state and zip were.
  if (!before) return /^\d{2}/.test(a.slice(cross.start)) || new RegExp(`^\\d\\w?\\s+(?:${DIRS})\\b`, 'i').test(a.slice(cross.start));
  return cross.text.length > before.text.length && /[A-Z]{2}(?: \d{5}\S*)?$|\d{5}$/.test(cross.text);
}

/** Group lines into an address block when a street line is followed by unit/city/zip/country lines. */
function joinBlocks(lines) {
  const out = []; // { text, raw, block }
  let block = 0;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (!line.trim()) { block++; continue; }
    const raw = [line];
    while (i + 1 < lines.length && (wraps(line, lines[i + 1]) || (lines[i + 2] && lines[i + 1].trim() && lines[i + 2].trim() && !addressesIn(line).length && wraps(line, `${lines[i + 1]} ${lines[i + 2].trim()}`)))) {
      i++;
      raw.push(lines[i]);
      line = line.trimEnd() + ' ' + lines[i].trim();
    }
    let text = line;
    STREET.lastIndex = 0;
    let m, lastEnd = -1;
    while ((m = STREET.exec(line))) lastEnd = m.index + m[0].length;
    if (lastEnd >= 0) {
      const tailNow = line.slice(lastEnd);
      const streetEndsLine = /^[\s,.]*$/.test(tailNow);
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        // Only join a continuation line when the street (plus maybe unit/city) ends this line.
        let ok = CONT.some((r) => r.test(next)) && !(/[A-Za-z]{3,}\s+[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(tailNow) && !parseTail(tailNow));
        // A chat bubble that wrapped right after the street: "...lovejoy st" / "portland 97209, come after 7!"
        if (!ok && streetEndsLine && raw.length === 1) {
          const u = UNIT.exec(next);
          const rest = (u ? next.slice(u[0].length) : next).replace(/^[\s,]+/, '');
          const t = parseTail(', ' + rest);
          ok = !!(t && t.k < 4) || (!!u && !rest.trim());
        }
        if (!ok) break;
        i++;
        raw.push(lines[i]);
        text = text.replace(/[\s,]+$/, '') + ', ' + lines[i].trim();
      }
    }
    out.push({ text, raw: raw.join('\n'), block });
  }
  return out;
}

const TIME = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?|o'?clock)?`;
const NOT_TIME_NEXT = /^\s*(?:kids?|people|persons?|guests?|min|mins|minutes?|hours?|hrs?|days?|weeks?|months?|houses?|blocks?|miles?|mi|years?|yrs?|dogs?|cats?|of|st|nd|rd|th|dollars?|bucks|percent|%|\/|-\s*\d{2,})/i;
const RANGE_RES = [
  new RegExp(String.raw`\bbetween\s+${TIME}\s*(?:and|-|to|&)\s*${TIME}`, 'gi'),
  new RegExp(String.raw`\bfrom\s+${TIME}\s*(?:to|-|until|till|til)\s*${TIME}`, 'gi'),
  new RegExp(String.raw`(?<![\d/:.$])${TIME}\s*(?:-|to)\s*${TIME}`, 'gi'),
];
const AFTER_RE = new RegExp(String.raw`\b(?:any\s*time\s+after|after|not\s+before|no\s+earlier\s+than|starting(?:\s+at)?|from|since|home\s+at|back\s+at)\s+(?:about\s+|around\s+|like\s+|~\s*)?(?:${TIME}|(noon))`, 'gi');
const BEFORE_RE = new RegExp(String.raw`\b(?:before|by|until|till|til|'til|no\s+later\s+than|not\s+after|leave\s+at|leaving\s+at|gone\s+at)\s+(?:about\s+|around\s+|like\s+|~\s*)?(?:${TIME}|(noon))`, 'gi');

function toHHMM(h, m, ap, rangeAp) {
  let hour = parseInt(h, 10);
  const min = m ? parseInt(m, 10) : 0;
  if (!Number.isFinite(hour) || hour > 23 || min > 59) return null;
  const a = (ap || rangeAp || '').toLowerCase().replace(/[^apm]/g, '');
  if (a === 'pm' && hour < 12) hour += 12;
  else if (a === 'am' && hour === 12) hour = 0;
  else if (!a && hour >= 1 && hour <= 11) hour += 12; // caroling is in the evening
  if (hour === 0 && !a) return null;
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function scanTime(snippet) {
  const s = String(snippet || '');
  const out = {};
  const phrases = [];
  const taken = [];
  const overlaps = (a, b) => taken.some(([x, y]) => a < y && b > x);
  const nextOk = (idx, len) => !NOT_TIME_NEXT.test(s.slice(idx + len)) && !/^\d/.test(s.slice(idx + len));
  for (const re of RANGE_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      const [, h1, m1, a1, h2, m2, a2] = m;
      if (re === RANGE_RES[2] && !a1 && !a2) continue; // "6-8" alone could be anything
      if (!nextOk(m.index, m[0].length) || overlaps(m.index, m.index + m[0].length)) continue;
      const e = toHHMM(h1, m1, a1, a1 ? '' : a2);
      const l = toHHMM(h2, m2, a2, a1);
      if (!e || !l) continue;
      out.earliest ??= e;
      out.latest ??= l;
      phrases.push(m[0].trim());
      taken.push([m.index, m.index + m[0].length]);
    }
  }
  for (const [re, key] of [[AFTER_RE, 'earliest'], [BEFORE_RE, 'latest']]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      if (overlaps(m.index, m.index + m[0].length)) continue;
      if (!nextOk(m.index, m[0].length)) continue;
      const v = m[4] ? '12:00' : toHHMM(m[1], m[2], m[3]);
      if (!v) continue;
      if (out[key] == null) out[key] = v;
      phrases.push(m[0].trim());
      taken.push([m.index, m.index + m[0].length]);
    }
  }
  if (out.earliest == null && out.latest == null) return null;
  return { time: out, phrases };
}

/** "after 7" -> {earliest:'19:00'}; "before 8:30pm" -> {latest:'20:30'}; none -> null. */
export function findTimeHint(snippet) {
  const r = scanTime(snippet);
  return r ? r.time : null;
}

function cleanUrl(u) {
  let url = u.replace(/[.,!?;:)\]}>'"]+$/, '');
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  return url;
}

/**
 * Find addresses and map links in pasted text, in order, deduped.
 * name: the words before the address, when they look like a family name.
 * @returns {{text:string, raw:string, kind:'address'|'link', name?:string, note?:string, time?:{earliest?:string, latest?:string}}[]}
 */
export function extractAddresses(text) {
  const src = prepare(text);
  const found = []; // { pos, kind, text, raw, block, key, streetKey, ctx }

  // 1. Map links, blanked out afterwards so their paths never look like addresses.
  const lines0 = src.split('\n');
  const lines = lines0.map((line, li) => line.replace(URL_RE, (u, off) => {
    const host = u.replace(/^https?:\/\//i, '');
    if (MAP_HOST.test(host)) {
      const url = cleanUrl(u);
      const stops = dirStops(url);
      if (stops.length) {
        stops.forEach((t, i) => found.push({ li, pos: off + i / 100, kind: 'address', text: t, raw: t, key: t.toLowerCase().replace(/[^a-z0-9]/g, ''), streetKey: t.split(',')[0].toLowerCase().replace(/[^a-z0-9]/g, '') }));
        return ' '.repeat(u.length);
      }
      found.push({ li, pos: off, kind: 'link', text: url, raw: line.trim(), key: url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '') });
    }
    return ' '.repeat(u.length);
  }));

  // 2. Street addresses, after joining multi-line blocks.
  const map = []; // original line index for each joined entry
  {
    let li = 0;
    const joined = joinBlocks(lines);
    for (const j of joined) {
      while (li < lines.length && !lines[li].trim()) li++;
      map.push({ ...j, li });
      li += j.raw.split('\n').length;
    }
  }
  for (const [ji, j] of map.entries()) {
    STREET.lastIndex = 0;
    let m;
    let floor = 0;
    const plain = addressesIn(j.text).length ? null : PLAIN.exec(j.text);
    while ((m = floor ? STREET.exec(j.text) : STREET.exec(j.text) || plain)) {
      if (m === plain && !buildAddress(m, j.text)) break;
      if (m.index < floor) continue;
      const a = buildAddress(m, j.text);
      if (!a) { STREET.lastIndex = m.index + 1; continue; }
      const before = j.text.slice(floor, a.start);
      let name = nameIn(before);
      // A name on the line above, unless that line has an address of its own.
      const up = map[ji - 1];
      if (!name && !floor && !before.trim() && up && up.block === j.block && !addressesIn(up.text).length) name = nameIn(up.text, true);
      floor = a.end;
      STREET.lastIndex = a.end;
      found.push({ name, li: j.li, pos: a.start, kind: 'address', text: a.text, raw: lines0.slice(j.li, j.li + j.raw.split('\n').length).join('\n').trim(), block: j.block, key: a.text.toLowerCase().replace(/[^a-z0-9]/g, ''), streetKey: a.streetKey, span: [a.start, a.end], jtext: j.text });
    }
  }
  // Links need their block number too (for time-hint context).
  for (const f of found) if (f.block == null) f.block = (map.find((j) => f.li >= j.li && f.li < j.li + j.raw.split('\n').length) || {}).block;

  found.sort((a, b) => a.li - b.li || a.pos - b.pos);
  // Google Maps shares a place as its address with a short link under it: one house, not two.
  for (let i = found.length - 1; i > 0; i--) {
    const f = found[i], a = found[i - 1];
    if (f.kind !== 'link' || a.kind !== 'address' || !a.span) continue;
    const last = a.li + a.raw.split('\n').length - 1;
    const alone = !lines[f.li].slice(0, f.pos).trim();
    const gap = lines.slice(last + 1, f.li).every((l) => !l.trim()); // Google Search copies leave an empty line
    if (f.li === last || (f.li === last + 1 && alone) || (isCodeLink(f.text) && gap && f.li <= last + 3)) found.splice(i, 1);
  }

  // 3. Dedupe: same link, or same address with the same name (keep the fuller text at the first
  // position). The same address under two different names stays twice: one stop at the house and
  // one "Fellowship" house, which is kept last.
  const nameKey = (o) => (o.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  // Two names on the same address are two stops only when both are real names, or one says Fellowship.
  const splitNames = (a, b) => nameKey(a) !== nameKey(b) && ((!!nameKey(a) && !!nameKey(b)) || /fellowship/i.test(`${a || ''} ${b || ''}`));
  const out = [];
  for (const f of found) {
    const prev = out.find((o) => o.kind === f.kind && (o.key === f.key || (f.kind === 'address' && o.streetKey === f.streetKey)) && (f.kind !== 'address' || !splitNames(o, f)));
    if (prev) {
      if (f.name && (!prev.name || f.name.length > prev.name.length)) prev.name = f.name;
      if (f.text.length > prev.text.length) { prev.text = f.text; prev.key = f.key; }
      continue;
    }
    out.push(f);
  }
  // Same address kept twice: the Fellowship one is kept last, else the later duplicate.
  const seen = new Set();
  for (const f of out) {
    if (f.kind !== 'address' || seen.has(f)) continue;
    const group = out.filter((o) => o.kind === 'address' && (o.key === f.key || o.streetKey === f.streetKey));
    for (const o of group) seen.add(o);
    if (group.length < 2) continue;
    for (const o of group) delete o.keepLast;
    (group.find((o) => /fellowship/i.test(o.name || '')) || group[group.length - 1]).keepLast = true;
  }

  // 4. Time hints: from the address's own lines, else from its message block if it holds only this item.
  const perBlock = {};
  for (const f of out) perBlock[f.block] = (perBlock[f.block] || 0) + 1;
  const blockText = (b) => map.filter((j) => j.block === b).map((j) => j.text).join('\n');
  return out.map((f) => {
    let own = f.raw;
    if (f.kind === 'address' && f.jtext) {
      own = f.jtext.slice(0, f.span[0]) + ' ' + f.jtext.slice(f.span[1]);
      // Other items on the same line belong to them; only keep text if this line has one item.
      if (out.filter((o) => o.jtext === f.jtext).length > 1) own = f.jtext.slice(f.span[1], f.span[1] + 60);
    } else if (f.kind === 'link') own = f.raw.replace(URL_RE, ' ');
    let hint = scanTime(own);
    if (!hint && perBlock[f.block] === 1) {
      let ctx = blockText(f.block);
      if (f.jtext) ctx = ctx.replace(f.jtext.slice(f.span[0], f.span[1]), ' ');
      ctx = ctx.replace(URL_RE, ' ');
      hint = scanTime(ctx);
    }
    const item = { text: f.text, raw: f.raw, kind: f.kind };
    if (f.name) item.name = asTyped(f.name, String(text));
    if (f.keepLast) item.keepLast = true;
    if (hint) { item.note = hint.phrases.join('; '); item.time = hint.time; }
    return item;
  });
}
