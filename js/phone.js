// Phone numbers on the sign-up form and for the leader: "(360) 555-0123" however it was typed.
// n8n/carol-signup-form.js cleans the same way again before anything is stored.
const digitsOf = (s) => s.replace(/\D/g, '');
const plain = (v) => String(v ?? '').normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim();
const foreign = (s) => /^[\s(]*\+[\s(]*[02-9]/.test(s); // a plus and another country's code
const tidy = (s) => '+' + s.replace(/[^\d\s().-]/g, '').replace(/\s+/g, ' ').trimStart();
// "+360 555 0123": the plus without the 1. Only area codes from around here that no other country's number looks like.
const plusOnly = (s) => /^(360|564|503|971|541|253|425|509)\d{7}$/.test(digitsOf(s));

/** Digits as far as they were typed: "(360) 555-01". More than ten stay visible, so a mistake can be seen. */
function shape(d) {
  if (d.length < 4) return d ? `(${d}` : '';
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}${d.length > 6 ? `-${d.slice(6)}` : ''}`;
}

/**
 * The finished number: { text, ok }. Empty (or only "+1") is fine: the field is optional.
 * text is "(360) 555-0123", or another country's number as it was typed.
 */
export function readPhone(value) {
  const s = plain(value);
  if (foreign(s) && !plusOnly(s)) {
    const n = digitsOf(s).length;
    return { text: tidy(s).trim().slice(0, 30), ok: n >= 7 && n <= 15 };
  }
  const d = digitsOf(s).replace(/^1+/, ''); // no area code starts with 1
  return { text: shape(d), ok: d.length === 10 || (!d && !/[^\s()+.\d-]/.test(s)) };
}

/** For a tap-to-call link; '' when it is not a whole number. */
export function telOf(value) {
  const { text, ok } = readPhone(value);
  return !ok || !text ? '' : text[0] === '+' ? `+${digitsOf(text)}` : `+1${digitsOf(text)}`;
}

/** What the field shows while typing: { text, at: where the cursor goes }. deleting: a digit was just taken away. */
export function typePhone(value, at = value.length, deleting = false) {
  const s = value.normalize('NFKC');
  if (foreign(plain(s))) {
    const text = tidy(plain(s).replace(/^[\s(]+/, '')).slice(0, 30);
    return { text, at: at >= value.length ? text.length : Math.min(at, text.length) };
  }
  const all = digitsOf(s);
  if (/^1?$/.test(all) && !deleting) { const text = (/\+/.test(s) ? '+' : '') + all; return { text, at: text.length }; } // "+1": the rest is coming
  const d = deleting ? all : all.replace(/^1+/, '');
  const text = shape(d);
  if (at >= value.length) return { text, at: text.length };
  const n = Math.max(0, digitsOf(value.slice(0, at)).length - (all.length - d.length));
  let k = text ? 1 : 0;
  for (let seen = 0; seen < n && k < text.length; k++) if (/\d/.test(text[k])) seen++;
  return { text, at: k };
}

/** Keeps a phone field formatted while someone types, pastes, or the phone fills it in. */
export function phoneField(input) {
  let before = input.value;
  const run = (e) => {
    if (e.isComposing) return;
    let v = input.value, at = input.selectionStart ?? v.length;
    const kind = e.inputType || '';
    const gone = kind.startsWith('delete') || (!kind && v.length === before.length - 1);
    // Only a ")" or "-" was deleted: take the digit next to it, or the key would seem dead.
    if (gone && before[0] === '(' && v.length < before.length && digitsOf(v) === digitsOf(before)) {
      if (kind.endsWith('Forward')) v = v.slice(0, at) + v.slice(at).replace(/\d/, '');
      else { const left = v.slice(0, at).replace(/\d(\D*)$/, '$1'); v = left + v.slice(at); at = left.length; }
    }
    const next = typePhone(v, at, gone);
    if (next.text !== input.value) {
      input.value = next.text;
      if (document.activeElement === input) input.setSelectionRange(next.at, next.at);
    }
    before = next.text;
  };
  const settle = () => { const { text } = readPhone(input.value); if (text !== input.value) input.value = text; before = text; };
  input.addEventListener('input', run);
  input.addEventListener('compositionend', run);
  input.addEventListener('focus', () => { before = input.value; });
  input.addEventListener('blur', settle);
  input.addEventListener('change', settle); // some autofill sends only this
}
