// New version of the site: open pages load it by themselves, nobody has to refresh.
// Only on the church server: live/build.mjs puts the version in each page's <head>, adds this script
// there and writes version.json. Everywhere else this file does nothing.
//
// A page reloads once per version, at a random moment, and only while nothing would be lost: not while
// someone types, has something unsaved, a dialog, a list being dragged or an Undo on screen, and not on
// the phone that leads a run. Until then it waits and looks again.
const MARK = 'carolroute.reloaded'; // sessionStorage: versions this tab reloaded for already
const PLACE = 'carolroute.place'; // sessionStorage: where the page was scrolled to
const LOOK_MS = 30000; // time between looks at version.json
const SPREAD_MS = 25000; // phones reload somewhere in this time, not all at once
const QUIET_MS = 8000; // nobody touched the page for this long
const PICKER_MS = 3 * 60000;
// Fields the planner saves with every change; all others count as unsaved until they are empty again.
const SAVED = '#stop-list *, #route-name, #route-mins, #route-provider';

const holds = [], before = [];
/** Pages say when they must not be reloaded: fn() is true while there is something to lose. */
export const holdReload = (fn) => { holds.push(fn); };
/** fn() runs right before a reload, to note what should come back. */
export const beforeReload = (fn) => { before.push(fn); };

const mine = (typeof document !== 'undefined' && document.querySelector('meta[name="carol-version"]') || {}).content || '';
let touched = 0, down = false, picking = 0;
const typed = new Set();

const visible = (n) => n.isConnected && n.getClientRects().length > 0;
function somethingToLose() {
  if (document.hidden || down || Date.now() - touched < QUIET_MS || Date.now() < picking) return true;
  const on = document.activeElement;
  if (on && on.matches('input, textarea, select, [contenteditable]')) return true;
  if (document.querySelector('dialog[open], .is-sorting, #toast.show.has-act')) return true;
  for (const n of typed) {
    if (!n.isConnected || !n.value) typed.delete(n);
    else if (visible(n)) return true;
  }
  return holds.some((fn) => { try { return fn(); } catch { return true; } });
}

function marks() { try { return JSON.parse(sessionStorage.getItem(MARK)) || []; } catch { return []; } }

/** Is the whole new page there? Its own HTML says so, and its scripts and styles load. */
async function canLoad(version) {
  const get = async (url) => {
    const r = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('not there');
    return r.text();
  };
  const page = new DOMParser().parseFromString(await get(location.pathname + location.search), 'text/html');
  if ((page.querySelector('meta[name="carol-version"]') || {}).content !== version) return false;
  const parts = [...page.querySelectorAll('script[src], link[rel="stylesheet"]')].map((n) => new URL(n.getAttribute('src') || n.getAttribute('href'), location.href));
  await Promise.all(parts.filter((u) => u.origin === location.origin).map((u) => get(u.href)));
  return true;
}

async function reloadFor(version) {
  if (somethingToLose() || !(await canLoad(version)) || somethingToLose()) return;
  const done = marks();
  if (done.includes(version)) return;
  try {
    sessionStorage.setItem(MARK, JSON.stringify([...done, version].slice(-50)));
    sessionStorage.setItem(PLACE, String(Math.round(scrollY)));
  } catch { return; } // a tab that cannot remember could reload again and again
  if (!marks().includes(version)) return;
  for (const fn of before) try { fn(); } catch { /* only comfort */ }
  location.reload();
}

function watch() {
  const touch = () => { touched = Date.now(); };
  for (const t of ['pointerdown', 'pointermove', 'touchmove', 'keydown', 'wheel', 'scroll', 'paste', 'drop']) addEventListener(t, touch, { capture: true, passive: true });
  addEventListener('pointerdown', () => { down = true; }, { capture: true, passive: true });
  for (const t of ['pointerup', 'pointercancel', 'blur']) addEventListener(t, () => { down = false; touch(); }, { capture: true, passive: true });
  addEventListener('input', (e) => { touch(); if (e.target.matches && e.target.matches('input, textarea, select') && !e.target.matches(SAVED)) typed.add(e.target); }, { capture: true, passive: true });
  // The phone's own photo picker is not visible to the page.
  const file = (e) => e.target.matches && e.target.matches('input[type="file"]');
  addEventListener('click', (e) => { if (file(e)) picking = Date.now() + PICKER_MS; }, true);
  for (const t of ['change', 'cancel']) addEventListener(t, (e) => { if (file(e)) { picking = 0; touch(); } }, true);

  let next = '', due = 0, looked = 0, busy = false;
  const look = async () => {
    looked = Date.now();
    const r = await fetch(new URL('../version.json', import.meta.url), { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    const v = r.ok ? (await r.json()).version : '';
    if (!/^[0-9a-f]{16}$/.test(v) || v === mine || marks().includes(v)) { next = ''; return; }
    if (v !== next) { next = v; due = Date.now() + 1000 + Math.random() * SPREAD_MS; }
  };
  const first = Math.random() * LOOK_MS; // spread from the start
  setInterval(async () => {
    if (busy || document.hidden) return;
    busy = true;
    try {
      if (Date.now() - looked > LOOK_MS) await look();
      if (next && Date.now() > due) { due = Date.now() + 3000; await reloadFor(next); }
    } catch { /* offline or restarting: next time */ }
    busy = false;
  }, 1000);
  looked = Date.now() - first;
}

function comeBack() {
  let y = null;
  try { y = sessionStorage.getItem(PLACE); sessionStorage.removeItem(PLACE); } catch { /* top of the page */ }
  if (y) setTimeout(() => scrollTo(0, Number(y)), 50);
}

if (mine) {
  watch();
  if (document.readyState === 'complete') comeBack(); else addEventListener('load', comeBack);
}
