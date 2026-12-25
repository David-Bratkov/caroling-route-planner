// Debugging log for the leader's phone only (started by js/app.js after approval, switched on and
// off by David on his host page). Taps, screens, list changes by house id, run steps and errors.
// Never typed text, addresses, pictures, the access secret or the phone's location.
//
// It must never get in the way: listeners are passive and only push to an array, everything else
// happens later in idle time, and any failure in here is swallowed.
//
// Event: [ms since the batch's t0, kind, data]. The kinds and fields allowed are in n8n/carol-leader.js.
const FLUSH_MS = 6000;
const MAX_WAITING = 2000; // events kept while offline; older ones are dropped
const MAX_BATCH = 300;

const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 50));
const safe = (fn) => (...a) => { try { return fn(...a); } catch { return undefined; } };

/** A name for what was tapped, from ids and data attributes only (labels can hold addresses). */
function control(t) {
  if (!t || !t.closest) return '';
  const house = t.closest('li.stop');
  const act = t.closest('[data-act]');
  if (house) return `${act ? act.dataset.act : t.closest('input') ? 'field' : 'row'}@${house.dataset.id}`;
  const n = t.closest('[id]:is(button,a,input,select,textarea,label,summary)') || t.closest('button,a,input,select,textarea,summary') || t.closest('[id]');
  if (!n) return t.localName;
  if (n.dataset.tok) return `pick@${n.dataset.tok}`;
  return n.id || (n.localName === 'a' && /^#\w+$/.test(n.getAttribute('href') || '') ? n.getAttribute('href') : `${n.localName}.${String(n.className.baseVal ?? n.className).split(' ')[0]}`);
}

// An error's own words can hold a name or an address, so only its type, a few standard phrases of
// the browsers and the places in our code are kept.
const PHRASES = /Cannot read properties of (?:undefined|null)|Cannot set properties of (?:undefined|null)|(?:undefined|null) is not an object|is not a function|is not defined|is not iterable|Can't find variable|Maximum call stack size exceeded|ResizeObserver loop|Script error|Load failed|Failed to fetch|quota/i;
export function describeError(e, message = '') {
  const type = /^[A-Za-z]{1,40}$/.test((e && e.name) || '') ? e.name : 'Error';
  const known = PHRASES.exec(String((e && e.message) || message || ''));
  const at = [...String((e && e.stack) || '').matchAll(/([\w-]+\.js)(?:\?[^:\s]*)?:(\d+):(\d+)/g)].slice(0, 3).map((m) => `${m[1]}:${m[2]}:${m[3]}`).join('..').slice(0, 80);
  return { m: known ? `${type}: ${known[0]}` : type, at };
}

/**
 * o: { send(batch, { keepalive }) -> reply, now() -> { screen, sheet, step }, list() -> stops,
 *      track() -> run progress or null, version() -> saved list id or null }
 */
export function startActivity(o) {
  const sid = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('');
  let waiting = []; // [epoch ms, kind, data]
  let pending = null; // the batch on its way; tried again unchanged, so it is never stored twice
  let n = 0, allowed = null, stopped = false, sending = false, retryAt = 0;
  const last = {};
  let marks = new Map();
  const undo = [];
  const listen = (target, type, fn) => {
    const f = safe(fn);
    target.addEventListener(type, f, { passive: true, capture: true });
    undo.push(() => target.removeEventListener(type, f, { capture: true }));
  };
  const add = safe((kind, data) => {
    if (stopped) return;
    if (waiting.length >= MAX_WAITING) { waiting.splice(0, 500); waiting.unshift([Date.now(), 'lost', { n: 500 }]); }
    waiting.push([Date.now(), kind, data]);
  });

  // ---- what changed since the last look (after a tap or a change, never during it)
  let looking = null;
  function look() { if (!looking && !stopped) looking = setTimeout(() => { looking = null; idle(safe(compare)); }, 120); }
  const differs = (key, value) => { const s = JSON.stringify(value); if (last[key] === s) return false; last[key] = s; return true; };
  function compare() {
    if (stopped) return;
    const at = o.now();
    if (differs('screen', at)) add('screen', at);
    const stops = o.list();
    const next = new Map(stops.map((s) => [s.id, [s.label, s.publicName, s.latest, s.minutes].join('|')]));
    const ids = [...next.keys()];
    const was = [...marks.keys()];
    const op = !last.ids ? 'open' : ids.some((i) => !marks.has(i)) ? 'add' : was.some((i) => !next.has(i)) ? 'delete' : 'reorder';
    const edited = ids.filter((i) => marks.has(i) && marks.get(i) !== next.get(i));
    if (differs('ids', ids)) add('list', { op, ids });
    for (const id of edited.slice(0, 5)) add('edit', { id });
    marks = next;
    const t = o.track();
    // Not the first leg's time: that one is worked out from the phone's location.
    const run = t && { phase: t.phase, cur: t.cur, from: t.from, since: t.since, status: t.status };
    if (differs('run', run || null)) add('run', run || { phase: 'none' });
    const v = o.version();
    if (v && differs('version', v)) add('saved', { v });
  }

  // ---- listeners
  let down = null;
  listen(window, 'pointerdown', (e) => { down = e.isPrimary ? { x: e.clientX, y: e.clientY, c: e.target } : null; });
  listen(window, 'pointerup', (e) => {
    if (!down || !e.isPrimary) return;
    if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) < 14) add('tap', { x: Math.round(e.clientX), y: Math.round(e.clientY), c: control(down.c) });
    down = null;
    look();
  });
  let scrolling = null;
  listen(window, 'scroll', (e) => {
    if (scrolling || (e.target !== document && e.target !== window)) return;
    scrolling = setTimeout(safe(() => { scrolling = null; add('scroll', { y: Math.round(scrollY) }); }), 400);
  });
  const size = () => add('size', { w: innerWidth, h: innerHeight });
  let sizing = null;
  listen(window, 'resize', () => { clearTimeout(sizing); sizing = setTimeout(size, 400); });
  listen(window, 'hashchange', look);
  listen(window, 'error', (e) => { if (e instanceof ErrorEvent) add('error', describeError(e.error, e.message)); });
  listen(window, 'unhandledrejection', (e) => add('error', describeError(e.reason)));
  listen(window, 'online', () => add('net', { on: true }));
  listen(window, 'offline', () => add('net', { on: false }));
  listen(document, 'visibilitychange', () => { add('visible', { on: !document.hidden }); if (document.hidden) flush(true); });
  listen(window, 'pagehide', () => flush(true));

  // ---- requests that failed or were slow: host, result and time only
  const plainFetch = window.fetch;
  const watched = function (...a) {
    const t0 = Date.now();
    const p = plainFetch.apply(this, a);
    p.then((r) => { const ms = Date.now() - t0; if (!r.ok || ms > 5000) add('request', { host: hostOf(a[0]), r: String(r.status), ms }); }, (e) => { if (!e || e.name !== 'AbortError') add('request', { host: hostOf(a[0]), r: 'failed', ms: Date.now() - t0 }); });
    return p;
  };
  const hostOf = (u) => { try { return new URL(u && u.url ? u.url : u, location.href).host; } catch { return ''; } };
  window.fetch = watched;
  undo.push(() => { if (window.fetch === watched) window.fetch = plainFetch; });

  // ---- sending
  async function flush(leaving = false) {
    if (stopped || allowed !== true || !(pending || waiting.length)) return;
    if (!leaving && (sending || Date.now() < retryAt)) return;
    if (leaving && sending) return; // that batch is on its way; the rest goes when he comes back
    const part = pending || (pending = waiting.splice(0, MAX_BATCH));
    const t0 = part[0][0];
    const batch = { sid, n, t0, now: Date.now(), app: Date.parse(document.lastModified) || 0, w: innerWidth, h: innerHeight, ev: part.map(([t, k, d]) => [t - t0, k, d]) };
    sending = true;
    try {
      const r = await o.send(batch, { keepalive: leaving });
      if (r && r.log === false) { stop(); return; }
      if (!r || !r.ok) throw new Error('refused');
      n++;
      pending = null;
      retryAt = 0;
    } catch { retryAt = Date.now() + 30000; } finally { sending = false; }
  }
  const timer = setInterval(() => { look(); if ((pending || waiting.length) && allowed === true) idle(() => { flush(); }); }, FLUSH_MS);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearTimeout(looking);
    undo.forEach((f) => { try { f(); } catch { /* ignore */ } });
    waiting = [];
    pending = null;
  }

  safe(size)();
  look();
  return {
    look,
    stop,
    /** The server says whether David has the log switched on. Nothing is sent before that. */
    allow(on) { if (on === false) stop(); else if (on === true) allowed = true; },
    stopped: () => stopped,
  };
}
