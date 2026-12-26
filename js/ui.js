// Small DOM helpers shared by the plan page (app.js), the run screen (run.js) and go.html.
// No window.confirm/alert/prompt anywhere: in-app browsers block them silently, so risky
// actions happen right away and offer Undo in the toast instead.

import { SITE, WORD } from './config.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'value') node.value = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export { fmtTime } from './tz.js'; // every time is shown in Pacific time
export const fmtMin = (sec) => {
  if (sec == null || !Number.isFinite(sec)) return 'n/a';
  const m = Math.max(0, Math.round(sec / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** Toast with an optional action button (e.g. Undo). Returns nothing; a new toast replaces the old. */
export function toast(msg, { action, onAction, ms } = {}) {
  const t = document.getElementById('toast');
  if (!t) return;
  clearTimeout(toast._t);
  t.innerHTML = '';
  t.append(el('span', { class: 'toast-msg' }, msg));
  if (action && onAction) {
    t.append(el('button', { type: 'button', class: 'toast-act', onclick: () => { t.classList.remove('show'); onAction(); } }, action));
    t.classList.add('has-act');
  } else t.classList.remove('has-act');
  t.classList.add('show');
  toast._t = setTimeout(() => t.classList.remove('show'), ms || (action ? 8000 : 3200));
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea', { style: 'position:fixed;opacity:0;top:0;left:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

export function metersBetween(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function openDialog(d) {
  if (!d) return;
  if (typeof d.showModal === 'function') { if (!d.open) d.showModal(); } else d.setAttribute('open', '');
}

/** The carolers' link for a route's code: always the one public address in js/config.js. A test copy on this computer links to itself. */
export const carolLink = (code) => (/^(localhost|127\.0\.0\.1)$/i.test(location.hostname)
  ? new URL('display.html?c=' + encodeURIComponent(code), location.href).href
  : `${SITE}${WORD}#${code}`);

/** From the planner to the caroling page, for a phone that is not the leader's. With a route's code, its live page opens directly. */
export const toCaroling = (code) => {
  const u = new URL(location.origin === new URL(SITE).origin ? WORD : 'display.html', new URL('./', location.href));
  if (code && /^[A-Za-z0-9_-]{20}$/.test(code)) u.hash = code;
  return location.replace(u);
};
