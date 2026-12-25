// The time picker of the sign-up form on iPhone and iPad (js/signup.js loads it only there): three wheels,
// always 12-hour with AM/PM. Apple's own picker follows the phone's region, and a page cannot change that.
// The real <input type="time"> stays in the form and keeps the value ("HH:MM", 24-hour); a button that
// shows it as "6:00 PM" stands in its place. Without this file the input works as before.

/** "18:05" -> { h: 6, m: 5, pm: true }; null when it is not a time. */
export function to12(hhmm) {
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  return t ? { h: (Number(t[1]) + 11) % 12 + 1, m: Number(t[2]), pm: Number(t[1]) >= 12 } : null;
}
const two = (n) => String(n).padStart(2, '0');
/** 12 AM is 00, 12 PM is 12. */
export const to24 = ({ h, m, pm }) => `${two(h % 12 + (pm ? 12 : 0))}:${two(m)}`;
export const text12 = (hhmm) => { const t = to12(hhmm); return t ? `${t.h}:${two(t.m)} ${t.pm ? 'PM' : 'AM'}` : ''; };

const HOURS = Array.from({ length: 12 }, (_, i) => i + 1);
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);

function make(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}

/** One wheel: a list that scrolls and snaps. Also works with arrow keys, and a tap on any row picks it. */
function wheel(id, items) {
  const rows = items.map((t, i) => make('div', { role: 'option', id: `${id}-${i}`, 'aria-selected': 'false', class: 'tw-row' }, t));
  const node = make('div', { role: 'listbox', tabindex: '0', id, class: 'tw-wheel' }, ...rows);
  let at = -1;
  const mark = (i) => {
    if (i === at) return;
    if (rows[at]) rows[at].setAttribute('aria-selected', 'false');
    at = i;
    rows[at].setAttribute('aria-selected', 'true');
    node.setAttribute('aria-activedescendant', rows[at].id);
  };
  const clamp = (i) => Math.max(0, Math.min(rows.length - 1, i));
  const go = (i) => { mark(clamp(i)); node.scrollTop = at * rows[0].offsetHeight; };
  node.addEventListener('scroll', () => { const h = rows[0].offsetHeight; if (h) mark(clamp(Math.round(node.scrollTop / h))); }, { passive: true });
  rows.forEach((r, i) => r.addEventListener('click', () => go(i)));
  node.addEventListener('keydown', (e) => {
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: rows.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  });
  return { node, go, at: () => at };
}

let sheet = null; // one for both boxes
function build() {
  const hour = wheel('tw-hour', HOURS.map(String)), minute = wheel('tw-minute', MINUTES.map(two)), half = wheel('tw-half', ['AM', 'PM']);
  const title = make('h2', { id: 'tw-title', class: 'tw-title' });
  const cancel = make('button', { type: 'button', class: 'tw-cancel' });
  const done = make('button', { type: 'button', class: 'btn btn-primary tw-done' });
  const dlg = make('dialog', { class: 'tw', 'aria-labelledby': 'tw-title' },
    make('div', { class: 'tw-in' }, make('div', { class: 'tw-head' }, title, cancel), make('div', { class: 'tw-wheels' }, hour.node, minute.node, half.node), done));
  document.body.append(dlg);
  const s = { dlg, hour, minute, half, title, cancel, done, use: null, back: null };
  const root = document.documentElement;
  cancel.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // outside the sheet: nothing changes
  done.addEventListener('click', () => {
    s.use(to24({ h: HOURS[hour.at()], m: MINUTES[minute.at()], pm: half.at() === 1 }));
    dlg.close();
  });
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.tw-wheel')) { e.preventDefault(); done.click(); } });
  dlg.addEventListener('close', () => { root.classList.remove('tw-open'); if (s.back) s.back.focus({ preventScroll: true }); });
  // Only the wheels move under a finger, never the page behind.
  dlg.addEventListener('touchmove', (e) => { if (!e.target.closest || !e.target.closest('.tw-wheel')) e.preventDefault(); }, { passive: false });
  return s;
}

/**
 * Put the wheels behind one <input type="time">. words() -> { title, hour, minute, half, done, cancel } in the
 * page's language. Returns false, and changes nothing, on a phone too old for it.
 */
export function wheelFor(input, words) {
  if (typeof HTMLDialogElement !== 'function' || !HTMLDialogElement.prototype.showModal) return false;
  const label = input.labels[0];
  const btn = make('button', { type: 'button', id: `${input.id}-btn`, class: `${input.className} tw-box`, 'aria-haspopup': 'dialog' });
  if (!label.id) label.id = `${input.id}-label`;
  btn.setAttribute('aria-labelledby', `${label.id} ${btn.id}`);
  const show = () => { btn.textContent = text12(input.value) || '--:--'; };
  btn.addEventListener('click', () => {
    if (!sheet) sheet = build();
    const s = sheet, w = words(), now = to12(input.value) || { h: 6, m: 0, pm: true };
    if (s.dlg.open) return;
    s.title.textContent = w.title;
    s.done.textContent = w.done;
    s.cancel.textContent = w.cancel;
    for (const k of ['hour', 'minute', 'half']) s[k].node.setAttribute('aria-label', w[k]);
    s.back = btn;
    s.use = (v) => {
      if (v === input.value) return;
      input.value = v;
      show();
      for (const t of ['input', 'change']) input.dispatchEvent(new Event(t, { bubbles: true }));
    };
    s.dlg.showModal();
    document.documentElement.classList.add('tw-open');
    s.hour.go(now.h - 1);
    s.minute.go(Math.floor(now.m / 5));
    s.half.go(now.pm ? 1 : 0);
    s.hour.node.focus({ preventScroll: true });
  });
  // Safari outlines what a tap focuses. The outline is only for people with a keyboard.
  const keys = (on) => () => document.documentElement.classList.toggle('tw-keys', on);
  document.addEventListener('keydown', keys(true), true);
  document.addEventListener('pointerdown', keys(false), true);
  input.form.addEventListener('reset', () => setTimeout(show));
  show();
  input.after(btn);
  input.hidden = true;
  label.htmlFor = btn.id;
  input.focus = (o) => btn.focus(o); // the form sends people to the box that needs a look
  return true;
}
