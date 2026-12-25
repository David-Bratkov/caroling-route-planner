// Keeps a copy of the planner's list on the self-hosted server (serve.py /api/planner), with every
// earlier version. localStorage stays the working copy: nothing here blocks or can break the planner
// when the server is missing, slow or too old to know /api/planner. Never used on GitHub Pages.
//
// Rules: the newer list wins and the other one is always in the server's history first. An empty
// list is never sent. A phone with a run underway keeps its own list. Run progress is saved apart
// from the lists and only comes back when someone taps "Continue".
import { TZ } from './tz.js';

const META_KEY = 'carolroute.sync';
const PROGRESS_KEY = 'carolroute.go.'; // + channelId, written by run.js
const SAVE_MS = 1500;
const TIMEOUT_MS = 10000;
const RUN_FRESH_MS = 12 * 3600e3;

const ROUTE_KEYS = ['id', 'name', 'start', 'endMode', 'end', 'date', 'time', 'minutesPerHouse', 'channelId'];
const STOP_KEYS = ['id', 'label', 'lat', 'lng', 'publicName', 'earliest', 'latest', 'minutes', 'token', 'fromStarter', 'note'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** What goes to the server: the route and its houses. No Google key, no device settings, no caches. */
export function packState(state, extras = {}) {
  const r = state.routes[0];
  return {
    version: state.version,
    routes: r ? [{ ...pick(r, ROUTE_KEYS), stops: r.stops.map((s) => pick(s, STOP_KEYS)) }] : [],
    seenStarters: state.seenStarters || [],
    ...extras,
  };
}

const housesIn = (p) => (p.routes[0] ? p.routes[0].stops.length : 0);

/** Short fingerprint of the route, to tell whether anything a person sees has changed. */
export function fingerprint(packed) {
  const s = JSON.stringify(packed.routes);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return `${s.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const versionDate = (ms) => dayFmt.format(new Date(ms));

/**
 * o: { url, getState(), extras(), running(), busy(), adopt(state), onStatus(kind), onAdopt(info),
 *      onRun(info|null), fetch, storage }
 * kinds: 'off' (no such server), 'saved', 'unsaved', 'cleared' (houses removed here, list still saved)
 */
export function createSync(o) {
  const doFetch = o.fetch || ((...a) => fetch(...a));
  const storage = o.storage || localStorage;
  const pack = () => packState(o.getState(), o.extras ? o.extras() : {});

  let meta = null;
  try { meta = JSON.parse(storage.getItem(META_KEY)); } catch { /* start over */ }
  let packed = pack();
  let print = fingerprint(packed);
  if (!meta || typeof meta !== 'object') {
    // First time here. An existing list was last changed about when its drive times were fetched.
    const r = o.getState().routes[0];
    const mine = r && r.stops.some((s) => !s.fromStarter);
    meta = { base: null, changedAt: (mine && r.matrix && r.matrix.at) || 0, savedPrint: '', fresh: !housesIn(packed), cleared: false, progSent: '', progAt: 0, progSeen: '' };
  }
  const keep = () => { try { storage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* private mode */ } };
  keep();

  let supported = null; // null: not asked yet
  let failed = false;
  let orphan = null; // a list that was removed before it was saved: goes to history first
  let auto = false;
  let adopting = false;
  let timer = null;
  let dueAt = 0;
  let backoff = 0;
  let chain = Promise.resolve();
  let queued = false;

  const dirty = () => housesIn(packed) > 0 && print !== meta.savedPrint;

  function status() {
    if (!supported && !(failed && supported === null) && meta.base == null) return o.onStatus('off');
    if (!housesIn(packed)) return o.onStatus(meta.cleared && meta.base != null && !orphan ? 'cleared' : 'off');
    o.onStatus(dirty() || orphan || progressRaw() ? 'unsaved' : 'saved');
  }

  function later(ms) {
    const at = Date.now() + ms;
    if (timer && dueAt <= at) return;
    clearTimeout(timer);
    dueAt = at;
    timer = setTimeout(() => { timer = null; sync(); }, ms);
    if (timer.unref) timer.unref();
  }

  async function call(path, body, keepalive) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const text = body ? JSON.stringify(body) : undefined;
      const r = await doFetch(new URL(path, o.url), {
        method: body ? 'POST' : 'GET', cache: 'no-store', signal: ctrl.signal, body: text,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        keepalive: !!(keepalive && text.length < 60000),
      });
      let data = null;
      try { data = await r.json(); } catch { /* not our server */ }
      if (r.ok && data && data.ok === true) { supported = true; return data; }
      const e = new Error('server said ' + r.status);
      // An older serve.py (or a plain file server) does not know these addresses.
      e.missing = r.status === 404 || r.status === 405 || r.status === 501 || (r.ok && !data);
      throw e;
    } finally { clearTimeout(t); }
  }

  // ---- run progress of this phone (only while it leads)
  function readProgress() {
    const r = o.getState().routes[0];
    if (!r || !r.channelId) return null;
    try {
      const raw = storage.getItem(PROGRESS_KEY + r.channelId);
      const p = JSON.parse(raw);
      return p && p.track ? { raw, leader: !!p.leader, track: p.track, channelId: r.channelId } : null;
    } catch { return null; }
  }
  /** This phone's progress if it still has to be sent, else null. */
  function progressRaw() {
    const p = readProgress();
    if (!p || !p.leader || p.raw === meta.progSent) return null;
    if (p.raw !== meta.progSeen) { meta.progSeen = p.raw; meta.progAt = Date.now(); keep(); }
    return p;
  }
  async function sendProgress(keepalive) {
    const p = progressRaw();
    if (!p) return;
    await call('planner/progress', { channelId: p.channelId, track: p.track, changedAgoMs: Date.now() - meta.progAt }, keepalive);
    meta.progSent = p.raw;
    keep();
  }
  function offerRun(all) {
    const r = o.getState().routes[0];
    const p = r && all && all.map[r.channelId];
    const on = p && p.track && (p.track.phase === 'traveling' || p.track.phase === 'at-stop') && all.now - p.at < RUN_FRESH_MS;
    if (!on || readProgress() || !r.stops.some((s) => s.token === p.track.cur)) { o.onRun(null); return null; }
    const sung = r.stops.filter((s) => p.track.status[s.token] === 'visited').length;
    o.onRun({ sung, houses: r.stops.length });
    return { track: p.track, channelId: r.channelId };
  }

  // ---- lists
  const post = (list, changedAt, edited, keepalive) => call('planner', {
    state: list, base: meta.base, edited, changedAgoMs: changedAt && !(meta.fresh && meta.base == null) ? Math.max(0, Date.now() - changedAt) : null,
  }, keepalive);

  function adopt(rec, asRestore) {
    const had = housesIn(packed);
    adopting = true;
    try { o.adopt(rec.state); } finally { adopting = false; }
    packed = pack();
    print = fingerprint(packed);
    Object.assign(meta, asRestore ? { savedPrint: '', changedAt: Date.now() } : { savedPrint: print, base: rec.id, changedAt: rec.changedAt }, { cleared: false, fresh: false });
    keep();
    if (!asRestore) o.onAdopt({ houses: housesIn(packed), replaced: had > 0 });
  }

  /** Send the list on this phone. False: a newer list is waiting but this phone cannot take it yet. */
  async function pushList(keepalive) {
    const sent = print;
    const res = await post(packed, meta.changedAt, dirty(), keepalive);
    meta.savedPrint = sent;
    if (res.accepted) { meta.base = res.latest.id; meta.fresh = false; keep(); return true; }
    keep(); // the phone's list is in the history now
    if (print !== sent) return true; // changed again meanwhile: the next round decides
    if (o.running()) return true;
    if (o.busy()) return false;
    adopt(res.latest);
    return true;
  }

  async function round(keepalive) {
    if (orphan) {
      const x = orphan;
      const res = await post(x.packed, x.changedAt, true, keepalive);
      if (res.accepted) { meta.base = res.latest.id; meta.savedPrint = x.print; meta.fresh = false; }
      if (orphan === x) orphan = null;
      keep();
    }
    await sendProgress(keepalive);
    let settled = true;
    if (supported && dirty()) settled = await pushList(keepalive);
    else if (!(supported && o.running())) {
      const got = await call('planner');
      const n = housesIn(packed);
      const cur = got.latest;
      if (!n) {
        if (cur && !(meta.cleared && cur.id === meta.base)) { if (o.busy()) settled = false; else adopt(cur); }
      } else if (dirty() || !cur || cur.id !== meta.base) settled = await pushList(keepalive);
      offerRun({ map: got.progress || {}, now: got.now });
    }
    return settled;
  }

  /** One pass at a time. Never throws. */
  function sync({ keepalive = false } = {}) {
    if (queued) return chain;
    queued = true;
    chain = chain.then(async () => {
      queued = false;
      try {
        const settled = await round(keepalive);
        failed = false;
        backoff = 0;
        if (!settled) later(3000);
        else if (dirty() || orphan) later(SAVE_MS);
      } catch (e) {
        failed = true;
        if (e.missing) { supported = false; later(120000); } else {
          backoff = Math.min(60000, backoff ? backoff * 2 : 5000);
          later(backoff);
        }
      }
      status();
    });
    return chain;
  }

  return {
    sync,
    /** Call after every local save. Works out by itself whether the list really changed. */
    changed() {
      const before = { packed, print };
      packed = pack();
      print = fingerprint(packed);
      if (adopting || print === before.print) return;
      const n = housesIn(packed), had = housesIn(before.packed);
      if (n) meta.cleared = false;
      else if (had) {
        meta.cleared = true;
        if (before.print !== meta.savedPrint) orphan = { ...before, changedAt: meta.changedAt };
      }
      if (!auto) meta.changedAt = Date.now();
      keep();
      status();
      if (supported !== false) later(SAVE_MS);
    },
    /** Changes the page makes by itself (starter houses) do not count as somebody's newer edit. */
    setAuto(v) { auto = v; },
    /** The run moved on: save its progress soon. */
    poke() { if (progressRaw()) { status(); if (supported) later(SAVE_MS); } },
    /** The page is going away: send what is left right now. */
    flush() { if (supported && (dirty() || orphan || progressRaw())) sync({ keepalive: true }); },
    supported: () => supported === true,
    async history() { return (await call('planner/history')).versions; },
    /** Is this version what the planner shows right now? */
    isCurrent: (id) => housesIn(packed) > 0 && !dirty() && id === meta.base,
    /** Bring back an old list. The current one is put in the history first, or nothing happens. */
    restore(id) {
      const job = chain.then(async () => {
        if (o.running()) return 'running';
        if (housesIn(packed)) {
          const sent = print;
          const res = await post(packed, meta.changedAt, dirty());
          meta.savedPrint = sent;
          if (res.accepted) meta.base = res.latest.id;
          keep();
        }
        const before = print;
        const got = await call('planner/version?id=' + encodeURIComponent(id));
        if (o.running()) return 'running';
        if (print !== before || (housesIn(packed) && dirty())) return 'busy';
        meta.base = got.latestId;
        adopt(got.version, true);
        return 'ok';
      }).catch(() => 'offline');
      chain = job.then(() => { status(); });
      job.then((r) => { if (r === 'ok') sync(); });
      return job;
    },
    /** Take over a run whose progress is on the server. Only ever called from a tap. */
    async continueRun() {
      try {
        const got = await call('planner');
        const p = offerRun({ map: got.progress || {}, now: got.now });
        if (!p) return false;
        storage.setItem(PROGRESS_KEY + p.channelId, JSON.stringify({ leader: true, track: { history: [], ...p.track } }));
        o.onRun(null);
        return true;
      } catch { return false; }
    },
  };
}
