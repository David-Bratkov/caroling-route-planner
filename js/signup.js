// Sign-up form for families who want the carolers to visit (signup.html).
// Address (autofill), home-from time, please-come-before time, phone, and a name if they like.
// Sends JSON to the n8n webhook, which validates it and stores a row in the carol_signups data table.
import { suggestHouses, findHouse } from './geo.js';
import { phoneField, readPhone } from './phone.js';
import { holdReload } from './reload.js';

const ENDPOINT = 'https://n8n.bratkov.digital/webhook/carol-signup';
const BIAS = { lat: 45.52, lng: -122.68 }; // Portland area
const LANG_KEY = 'carol-lang';

const T = {
  en: {
    title: 'Carolers at your home',
    address: 'Your address',
    addressPh: 'Start typing your street',
    when: '',
    from: 'Home from',
    to: 'Please come before',
    name: 'Name',
    optional: '(optional)',
    namePh: 'Bratkov',
    phone: 'Phone',
    phonePh: '(360) 555-0123',
    send: 'Send',
    sending: 'Sending...',
    thanks: "Thank you! We'll see you soon.",
    glad: 'We would love to visit and sing.',
    again: 'Send another',
    errAddress: 'Please write your address.',
    errTime: 'The second time should be later than the first.',
    errNoTime: 'Please choose both times.',
    askMorning: 'You chose {time}. Is that right?',
    yes: 'Yes, send',
    change: 'Change',
    errPhone: 'Please check the phone number. It should have 10 digits.',
    errNoPhone: 'Please add your phone number.',
    errSend: 'Could not send. Check your internet and try again.',
    lang: 'Русский',
    docTitle: 'Carolers at your home',
    wheel: { hour: 'Hour', minute: 'Minutes', half: 'AM or PM', done: 'Done', cancel: 'Cancel' },
  },
  ru: {
    title: 'Колядки у вашего дома',
    address: 'Ваш адрес',
    addressPh: 'Начните вводить улицу',
    when: 'Когда к вам прийти?',
    from: 'С какого времени',
    to: 'До какого времени',
    name: 'Фамилия',
    optional: '(необязательно)',
    namePh: 'Братковы',
    phone: 'Телефон',
    phonePh: '(360) 555-0123',
    send: 'Отправить',
    sending: 'Отправляем...',
    thanks: 'Спасибо! До скорой встречи.',
    glad: 'Мы будем рады прийти и спеть.',
    again: 'Заполнить ещё раз',
    errAddress: 'Пожалуйста, укажите ваш адрес.',
    errTime: 'Второе время должно быть позже первого.',
    errNoTime: 'Пожалуйста, укажите время в обоих полях.',
    askMorning: 'Вы выбрали {time}. Всё верно?',
    yes: 'Да, отправить',
    change: 'Изменить',
    errPhone: 'Пожалуйста, проверьте номер телефона: нужно 10 цифр.',
    errNoPhone: 'Укажите номер телефона.',
    errSend: 'Не удалось отправить. Проверьте интернет и попробуйте ещё раз.',
    lang: 'English',
    docTitle: 'Колядки у вашего дома',
    wheel: { hour: 'Часы', minute: 'Минуты', half: 'AM или PM', done: 'Готово', cancel: 'Отмена' },
  },
};

const $ = (id) => document.getElementById(id);
const form = $('su-form');
const addr = $('su-address');
const list = $('su-address-list');
const from = $('su-from');
const to = $('su-to');
const nameIn = $('su-name');
const phone = $('su-phone');
const hp = $('su-website');
const send = $('su-send');
const thanks = $('su-thanks');
const sure = $('su-sure');
const SPOTS = {
  address: { p: $('su-address-error'), fields: [addr] },
  times: { p: $('su-times-error'), fields: [from, to] },
  phone: { p: $('su-phone-error'), fields: [phone] },
  send: { p: $('su-error'), fields: [] },
};

let lang = pickLang();
let picked = null; // {label, lat, lng} from the suggestion list
let busy = false;
// A new version of the site never reloads this page once someone began: touched, focused or filled
// anything in the form. That also covers the morning question, sending, and "Thank you" afterwards.
let begun = false;
for (const t of ['pointerdown', 'touchstart', 'click', 'focusin', 'keydown', 'input', 'change', 'submit']) form.addEventListener(t, () => { begun = true; }, { capture: true, passive: true });
holdReload(() => begun || busy || form.hidden || !thanks.hidden || [addr, from, to, nameIn, phone].some((x) => x.value !== x.defaultValue));

function pickLang() {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'ru' || q === 'en') return q;
  try { const s = localStorage.getItem(LANG_KEY); if (s === 'ru' || s === 'en') return s; } catch { /* ignore */ }
  return 'ru'; // for everyone, whatever the phone's language; signup.html itself is written in Russian too
}

// ---------------------------------------------------------------- times
// The phone's own time picker, any minute, except on iPhone and iPad (below). The value is always 24-hour "HH:MM". A tap anywhere in
// the box opens it.
for (const box of [from, to]) {
  box.addEventListener('click', () => { try { box.showPicker(); } catch { /* the phone opens it itself */ } });
  box.addEventListener('input', () => { clearError('times'); askSure(false); });
}
// Apple's picker shows 24-hour time when the phone's region does, so there we use our own 12-hour wheels.
// Until they are loaded, or if they cannot be, the phone's own picker works.
const apple = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (apple) {
  import('./time-wheel.js').then(({ wheelFor }) => {
    for (const box of [from, to]) {
      const swap = () => wheelFor(box, () => ({ title: T[lang][box === from ? 'from' : 'to'], ...T[lang].wheel }));
      if (document.activeElement === box) box.addEventListener('blur', swap, { once: true }); else swap();
    }
  }).catch(() => { /* the phone's own picker stays */ });
}
const show = (hhmm) => {
  const [h, mm] = hhmm.split(':').map(Number);
  if (lang === 'ru') return `${h}:${String(mm).padStart(2, '0')}${h < 4 ? ' ночи' : h < 12 ? ' утра' : ''}`;
  return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
/** The first thing wrong with the times: [message, field], or null. */
function timeProblem() {
  for (const box of [from, to]) if (!box.value) return ['errNoTime', box];
  return to.value <= from.value ? ['errTime', to] : null;
}
// A morning time is fine, but it is often AM picked instead of PM: ask once, then send.
const isMorning = (box) => box.value !== '' && box.value < '12:00';
function askSure(on) {
  sure.hidden = !on;
  send.hidden = on;
  if (!on) return;
  const times = [from, to].filter(isMorning).map((b) => show(b.value));
  $('su-sure-text').textContent = T[lang].askMorning.replace('{time}', times.length < 2 ? times[0] : lang === 'ru' ? `время с ${times[0]} до ${times[1]}` : `${times[0]} to ${times[1]}`);
}
$('su-change').addEventListener('click', () => { askSure(false); from.focus(); });

// ---------------------------------------------------------------- language
function applyLang() {
  const t = T[lang];
  document.documentElement.lang = lang;
  document.title = t.docTitle;
  for (const n of document.querySelectorAll('[data-t]')) n.textContent = t[n.dataset.t];
  for (const n of document.querySelectorAll('[data-ph]')) n.placeholder = t[n.dataset.ph];
  const b = $('lang');
  b.textContent = t.lang;
  b.lang = lang === 'en' ? 'ru' : 'en';
  if (busy) send.textContent = t.sending;
  $('su-when').hidden = !t.when;
  if (!sure.hidden) askSure(true);
  for (const s of Object.values(SPOTS)) s.p.textContent = s.p.dataset.key ? t[s.p.dataset.key] : '';
}
$('lang').addEventListener('click', () => {
  lang = lang === 'en' ? 'ru' : 'en';
  try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
  applyLang();
});

// One message per field, right under it; "could not send" stands above the button.
function setError(spot, key) {
  const { p, fields } = SPOTS[spot];
  p.dataset.key = key;
  p.textContent = key ? T[lang][key] : '';
  for (const x of fields) if (key) x.setAttribute('aria-invalid', 'true'); else x.removeAttribute('aria-invalid');
}
const showError = (key) => setError({ errAddress: 'address', errTime: 'times', errNoTime: 'times', errPhone: 'phone', errNoPhone: 'phone' }[key] || 'send', key);
const clearError = (...spots) => spots.forEach((s) => setError(s, ''));
const clearErrors = () => clearError(...Object.keys(SPOTS));
function goTo(field) {
  (field.closest('.su-field') || field).scrollIntoView({ block: 'center' });
  field.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- address autofill
let acTimer = null, acCtl = null, results = [], active = -1;
function closeList() { list.hidden = true; list.innerHTML = ''; addr.setAttribute('aria-expanded', 'false'); addr.removeAttribute('aria-activedescendant'); active = -1; }
function renderList() {
  list.innerHTML = '';
  results.forEach((r, i) => {
    const li = document.createElement('li');
    li.id = `su-opt-${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === active));
    li.textContent = r.label;
    li.addEventListener('pointerdown', (e) => { e.preventDefault(); choose(i); });
    list.append(li);
  });
  list.hidden = !results.length;
  addr.setAttribute('aria-expanded', String(!!results.length));
  if (active >= 0) addr.setAttribute('aria-activedescendant', `su-opt-${active}`); else addr.removeAttribute('aria-activedescendant');
}
function choose(i) {
  const r = results[i];
  if (!r) return;
  addr.value = r.label;
  picked = r.lat == null ? null : { label: r.label, lat: r.lat, lng: r.lng }; // null: looked up on send
  closeList();
  clearError('address');
}
addr.addEventListener('input', () => {
  clearError('address');
  picked = null;
  clearTimeout(acTimer);
  const q = addr.value.trim();
  if (q.length < 3) { closeList(); return; }
  acTimer = setTimeout(async () => {
    acCtl?.abort();
    acCtl = new AbortController();
    try {
      results = (await suggestHouses(q, { bias: BIAS, signal: acCtl.signal, limit: 5 })).filter((r) => r && r.label);
      active = -1;
      if (addr.value.trim() === q && document.activeElement === addr) renderList();
    } catch { /* offline or aborted: typed text still works */ }
  }, 250);
});
addr.addEventListener('keydown', (e) => {
  if (list.hidden) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(results.length - 1, active + 1); renderList(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(-1, active - 1); renderList(); }
  else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
  else if (e.key === 'Escape') closeList();
});
addr.addEventListener('blur', () => setTimeout(closeList, 150));

// ---------------------------------------------------------------- phone
phoneField(phone);
phone.addEventListener('input', () => clearError('phone'));
// "Next" on the keyboard goes on to the name instead of sending.
phone.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); nameIn.focus(); } });

// ---------------------------------------------------------------- send
async function locate(text) {
  if (picked && picked.label === text) return picked;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 9000);
  try { return await findHouse(text, { bias: BIAS, signal: ctl.signal }); } catch { return null; } finally { clearTimeout(timer); }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  const address = addr.value.replace(/\s+/g, ' ').trim();
  const tel = readPhone(phone.value);
  const wrong = [address.length < 5 && ['errAddress', addr], timeProblem(), !(tel.ok && tel.text) && [tel.ok ? 'errNoPhone' : 'errPhone', phone]].filter(Boolean);
  clearErrors();
  if (wrong.length) { askSure(false); wrong.forEach(([key]) => showError(key)); goTo(wrong[0][1]); return; }
  if (sure.hidden && (isMorning(from) || isMorning(to))) { askSure(true); $('su-yes').focus(); return; }
  askSure(false);
  busy = true;
  for (const x of [addr, nameIn, phone]) x.readOnly = true; // a correction typed now would not be sent, or not be checked
  send.disabled = true;
  send.textContent = T[lang].sending;
  closeList();
  try {
    const place = await locate(address);
    const body = {
      address: address.slice(0, 200),
      household: nameIn.value.replace(/\s+/g, ' ').trim().slice(0, 80),
      phone: tel.text,
      ready_from: from.value,
      no_after: to.value,
      lat: place && Number.isFinite(+place.lat) ? +place.lat : null,
      lng: place && Number.isFinite(+place.lng) ? +place.lng : null,
      website: hp.value,
    };
    const r = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) {
      showError(data.error === 'address' ? 'errAddress' : data.error === 'time' ? 'errTime' : 'errSend');
      return;
    }
    form.hidden = true;
    thanks.hidden = false;
    thanks.focus();
    window.scrollTo(0, 0);
  } catch {
    showError('errSend');
  } finally {
    busy = false;
    for (const x of [addr, nameIn, phone]) x.readOnly = false;
    send.disabled = false;
    send.textContent = T[lang].send;
  }
});

$('su-again').addEventListener('click', () => {
  form.reset();
  picked = null;
  clearErrors();
  askSure(false);
  thanks.hidden = true;
  form.hidden = false;
  addr.focus();
});

applyLang();
