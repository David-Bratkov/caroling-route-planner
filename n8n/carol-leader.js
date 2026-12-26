// The "Decide" code node of the n8n workflow carol_leader. Paste changes there by hand (or redeploy).
// Table carol_leader, one row per rid:
//   access    who may open the list: hash (sha256 of the approved phone's secret), state open|locked
//   r:<hash>  one request to join: name, code, state waiting|approved|declined|removed
//   v:<slot>  one saved list: ver = its id (save time), at = when it was changed, code = houses,
//             state latest|old. The current list is the newest "latest". Old slots are reused.
//   lead      the leader's run progress
//   log       debugging log on or off (David's switch); log:<session>-<n> one batch of events, moved to
//             David's server by serve.py within seconds
//   seen      when his phone last asked, and the screen he was on
// Only ONE hash fits in the access row, so two phones can never both be let in.
// Public calls can only ask, and once approved read and save the list. Everything else needs the owner key and must come
// straight from this server: a call through the Cloudflare tunnel is always refused.
const KEY_HASH = '__KEY_HASH__';
const END = Date.parse('2026-12-28T08:00:00Z'); // everything is deleted after this

function sha256(text) {
  const K = [], H = [];
  const frac = (x) => ((x - Math.floor(x)) * 4294967296) | 0;
  for (let n = 2; K.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (H.length < 8) H.push(frac(Math.pow(n, 1 / 2)));
    K.push(frac(Math.pow(n, 1 / 3)));
  }
  const b = [];
  for (const c of unescape(encodeURIComponent(text))) b.push(c.charCodeAt(0));
  const bits = b.length * 8;
  b.push(128);
  while (b.length % 64 !== 56) b.push(0);
  for (let i = 7; i >= 0; i--) b.push(Math.floor(bits / Math.pow(2, i * 8)) & 255);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let p = 0; p < b.length; p += 64) {
    const w = [];
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = (b[p + i * 4] << 24) | (b[p + i * 4 + 1] << 16) | (b[p + i * 4 + 2] << 8) | b[p + i * 4 + 3];
      else {
        const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
    }
    let [a, e2, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & e2) ^ (a & c) ^ (e2 & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = e2; e2 = a; a = (t1 + t2) | 0;
    }
    [a, e2, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) | 0; });
  }
  return H.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

const say = (reply, op = 'none', row = null) => ({ reply, op, row });
const no = (error) => say({ ok: false, error });
const row = (rid, x = {}) => ({ rid, hash: x.hash || '', name: x.name || '', code: x.code || '', state: x.state || '', at: Number(x.at) || 0, ip: x.ip || '', ver: Number(x.ver) || 0, body: x.body || '' });

const VERSIONS = 60;
const text = (v, max) => typeof v === 'string' && v.length <= max;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const tok = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v);
const age = (v, now) => (typeof v === 'number' && Number.isFinite(v) ? now - Math.max(0, v) : 0); // 0: not known

/** One saved step of a run (history): known fields only, or null. */
function cleanSnap(t) {
  const st = t && t.status;
  if (!t || !['not-started', 'traveling', 'at-stop', 'finished'].includes(t.phase) || !tok(t.cur) || !st || typeof st !== 'object' || Array.isArray(st)) return null;
  const keys = Object.keys(st);
  if (keys.length > 300 || !keys.every((k) => tok(k) && (st[k] === 'visited' || st[k] === 'skipped'))) return null;
  const order = Array.isArray(t.order) ? Array.from(new Set(t.order.filter(tok))).slice(0, 300) : [];
  return { phase: t.phase, cur: t.cur, from: tok(t.from) ? t.from : null, since: num(t.since) || 0, firstLegSec: num(t.firstLegSec), firstFor: tok(t.firstFor) ? t.firstFor : null, firstFixed: t.firstFixed === true, status: { ...st }, ...(order.length ? { order } : {}) };
}

/** Keep only the known fields of the run progress (order and up to 20 Undo steps too), or null. */
function cleanTrack(t) {
  const base = cleanSnap(t);
  if (!base) return null;
  const history = Array.isArray(t.history) ? t.history.map(cleanSnap).filter(Boolean).slice(-20) : [];
  return { ...base, history };
}

/** The role a request asked for: 'run' for the run helper, '' for the leader. */
function roleOf(r) {
  try { return (JSON.parse((r && r.body) || '{}') || {}).role === 'run' ? 'run' : ''; } catch { return ''; }
}

/** Newest progress wins; the reply says when it was taken so both phones can tell newer from older. */
function saveProgress(at, b, now, hash) {
  const track = cleanTrack(b.track);
  if (!track || !tok(b.channelId)) return no('bad request');
  const when = age(b.changedAgoMs, now);
  const old = at.lead && at.lead.body ? JSON.parse(at.lead.body) : null;
  if (old && old.channelId === b.channelId && Number(at.lead.at) > when) return say({ ok: true, state: 'approved', accepted: false, at: Number(at.lead.at) });
  return say({ ok: true, state: 'approved', accepted: true, at: when }, 'set', row('lead', { hash, at: when, body: JSON.stringify({ channelId: b.channelId, track }) }));
}

/** Keep only the known fields of a list (one route, 1 to 300 houses), or null. */
function cleanState(s) {
  const r = s && Array.isArray(s.routes) && s.routes.length === 1 && s.routes[0];
  if (!r || typeof r !== 'object' || !tok(r.id) || !tok(r.channelId) || !Array.isArray(r.stops) || !r.stops.length || r.stops.length > 300) return null;
  const coord = (v, lim) => v === null || (num(v) !== null && Math.abs(v) <= lim);
  const hhmm = (v) => (typeof v === 'string' && /^\d\d:\d\d$/.test(v) ? v : '');
  const stops = [];
  for (const x of r.stops) {
    if (!x || !tok(x.id) || !tok(x.token) || !text(x.label, 300) || !coord(x.lat, 90) || !coord(x.lng, 180)) return null;
    stops.push({ id: x.id, label: x.label, lat: x.lat, lng: x.lng, publicName: text(x.publicName, 120) ? x.publicName : '', earliest: hhmm(x.earliest), latest: hhmm(x.latest), minutes: num(x.minutes), token: x.token, ...(x.keepLast === true ? { keepLast: true } : {}) });
  }
  const st = r.start;
  const start = st && num(st.lat) !== null && num(st.lng) !== null && text(st.label, 300) ? { ...(text(st.name, 120) ? { name: st.name } : {}), label: st.label, lat: st.lat, lng: st.lng } : null;
  // Church sign-ups he added or hid. Left out when there are none, so older lists keep their hash.
  const signups = (Array.isArray(r.signups) ? r.signups : []).filter((x) => x && text(x.k, 200) && x.k && (x.s === 'added' || x.s === 'hidden') && text(x.at, 40)).slice(0, 300).map((x) => ({ k: x.k, s: x.s, at: x.at }));
  return { version: 2, routes: [{ id: r.id, name: text(r.name, 120) ? r.name : 'Caroling', start, endMode: 'none', end: null, date: text(r.date, 10) ? r.date : '', time: hhmm(r.time), minutesPerHouse: num(r.minutesPerHouse) || 5, channelId: r.channelId, stops, ...(signups.length ? { signups } : {}) }], seenStarters: [] };
}

/** Which screen the leader is on, for David's host page. Known words and ids only. */
function sawHim(b, now, hash) {
  const s = b.seen;
  if (!s || typeof s !== 'object' || !['list', 'map', 'run', 'compare', 'away'].includes(s.screen)) return [];
  const step = s.step && typeof s.step === 'object' ? { tok: tok(s.step.tok) ? s.step.tok : null, picking: s.step.picking === true } : null;
  return ['set', row('seen', { hash, at: now, body: JSON.stringify({ screen: s.screen, sheet: tok(s.sheet) ? s.sheet : '', step }) })];
}

/** One short map link to look up (op "follow"). Only Google's two short-link hosts, 20 a minute. */
function followLink(url, now, memory) {
  const m = text(url, 300) && /^https:\/\/(maps\.app\.goo\.gl\/|goo\.gl\/maps\/)([A-Za-z0-9_-]{4,64})\/?(\?[^\s#]*)?$/.exec(url);
  if (!m) return no('bad link');
  memory.links = (memory.links || []).filter((t) => now - t < 60000);
  if (memory.links.length >= 20) return no('busy');
  memory.links.push(now);
  return { ...say(null, 'follow'), url: `https://${m[1]}${m[2]}` };
}

/** A pass to write to the live service (live/server.mjs) for one topic; the "Sign pass" step signs it. */
const livePass = (topic, now) => (text(topic, 43) && /^[A-Za-z0-9_-]{43}$/.test(topic) ? { ...say({ ok: true, state: 'approved', given: now }, 'sign'), sign: `carol-live.${now}.${topic}` } : no('bad request'));

// The debugging log: known kinds and fields only. n number, i id, w short word, b yes/no.
const EVENTS = {
  tap: { x: 'n', y: 'n', c: 'w' }, scroll: { y: 'n' }, size: { w: 'n', h: 'n' }, screen: { screen: 'w', sheet: 'w', step: 'step' },
  list: { op: 'w', ids: 'ids' }, edit: { id: 'i' }, saved: { v: 'n' }, visible: { on: 'b' }, net: { on: 'b' }, lost: { n: 'n' },
  run: { phase: 'w', cur: 'i', from: 'i', since: 'n', status: 'status' },
  error: { m: 'm', at: 'w' }, request: { host: 'w', r: 'w', ms: 'n' },
};
const FIELD = {
  n: (v) => num(v), i: (v) => (tok(v) ? v : null), b: (v) => v === true, w: (v) => (text(v, 80) ? v.replace(/[^\w@#.:-]/g, '') : ''), m: (v) => (text(v, 160) ? v.replace(/[^\w .:()'-]/g, '') : ''),
  ids: (v) => (Array.isArray(v) ? v.filter(tok).slice(0, 300) : []), step: (v) => (v && typeof v === 'object' ? { tok: tok(v.tok) ? v.tok : null, picking: v.picking === true } : null),
  status: (v) => { const o = {}; for (const k of Object.keys(v && typeof v === 'object' ? v : {}).slice(0, 300)) if (tok(k) && (v[k] === 'visited' || v[k] === 'skipped')) o[k] = v[k]; return o; },
};
function saveLog(rows, l, now, hash) {
  if (rows.some((r) => r.rid === 'log' && r.state === 'off')) return say({ ok: true, state: 'approved', log: false });
  if (!l || typeof l !== 'object' || !/^[0-9a-f]{10}$/.test(l.sid) || !Number.isInteger(l.n) || l.n < 0 || l.n > 99999 || num(l.t0) === null || num(l.now) === null || !Array.isArray(l.ev) || !l.ev.length || l.ev.length > 400) return no('bad request');
  const old = rows.filter((r) => typeof r.rid === 'string' && r.rid.startsWith('log:'));
  if (old.length >= 80 || old.filter((r) => now - r.at < 60000).length >= 30) return no('busy');
  const ev = [];
  for (const e of l.ev) {
    const f = Array.isArray(e) && num(e[0]) !== null && Object.prototype.hasOwnProperty.call(EVENTS, e[1]) && EVENTS[e[1]];
    if (!f) continue;
    const d = {};
    for (const k of Object.keys(f)) if (e[2] && e[2][k] !== undefined) d[k] = FIELD[f[k]](e[2][k]);
    ev.push([Math.round(e[0]), e[1], d]);
  }
  // t0 on the server's clock, however wrong the phone's is.
  const body = JSON.stringify({ sid: l.sid, n: l.n, t0: now - (l.now - l.t0), shift: now - l.now, app: num(l.app) || 0, w: num(l.w), h: num(l.h), ev });
  return say({ ok: true, state: 'approved', log: true }, 'set', row(`log:${l.sid}-${l.n}`, { hash, at: now, body }));
}

const lists = (rows) => rows.filter((r) => r && typeof r.rid === 'string' && r.rid.startsWith('v:')).sort((a, b) => b.ver - a.ver);
const current = (rows) => lists(rows).find((r) => r.state === 'latest') || null;
const opened = (r) => (r ? { id: Number(r.ver), savedAt: Number(r.ver), changedAt: Number(r.at), houses: Number(r.code), state: JSON.parse(r.body) } : null);

/**
 * The newest change becomes the current list; the other one is always kept as a version.
 * b: { state, base: the version it was made from, changedAgoMs, edited }. onlyIfEmpty: never replace.
 */
function saveList(rows, b, now, onlyIfEmpty) {
  const state = cleanState(b.state);
  if (!state) return no('bad list');
  const all = lists(rows);
  const top = current(rows);
  const hash = sha256(JSON.stringify(state.routes));
  if (top && top.hash === hash) return say({ ok: true, state: 'approved', accepted: true, latest: opened(top) });
  const known = all.some((r) => r.hash === hash);
  let changed = age(b.changedAgoMs, now);
  let wins;
  if (!top) wins = true;
  else if (onlyIfEmpty) wins = false;
  else if (b.base === Number(top.ver)) { wins = true; changed = Math.max(changed, Number(top.at) + 1); } else wins = changed > Number(top.at) && (b.edited === true || !known);
  if (!wins && known) return say({ ok: true, state: 'approved', accepted: false, latest: opened(top) });
  if (all.filter((r) => now - r.ver < 60000).length >= 20) return no('busy');
  const used = new Set(all.map((r) => r.rid));
  let rid = '';
  for (let i = 0; i < VERSIONS && !rid; i++) if (!used.has('v:' + i)) rid = 'v:' + i;
  if (!rid) rid = all.filter((r) => r !== top).pop().rid;
  const rec = row(rid, { hash, code: String(state.routes[0].stops.length), state: wins ? 'latest' : 'old', at: changed, ver: Math.max(now, all.length ? Number(all[0].ver) + 1 : 0), body: JSON.stringify(state) });
  return say({ ok: true, state: 'approved', accepted: wins, latest: opened(wins ? rec : top) }, 'set', rec);
}

function decide({ owner, body, headers, rows, now, memory = {} }) {
  const b = body && typeof body === 'object' ? body : {};
  const h = headers || {};
  const at = {};
  for (const r of rows) if (r && r.rid) at[r.rid] = r;

  if (owner) {
    if (h['cf-ray'] || h['cf-connecting-ip'] || h['x-forwarded-for']) return no('not found');
    if (sha256(String(h['x-carol-key'] || '')) !== KEY_HASH) return no('not found');
    if (b.a === 'all') return say({ ok: true, rows: rows.filter((r) => r && r.rid).map((r) => row(r.rid, r.rid.startsWith('v:') ? { ...r, body: '' } : r)) });
    if (b.a === 'save') return saveList(rows, b, now, true); // David's houses never replace the leader's
    const rid = b.row && b.row.rid;
    if (b.a === 'pass') return livePass(b.topic, now);
    if (b.a === 'link') return followLink(b.url, now, memory);
    if (b.a === 'read') return at[rid] ? say({ ok: true, row: row(rid, at[rid]) }) : no('not found');
    if (b.a === 'del' && /^log:[0-9a-f]{10}-\d{1,5}$/.test(rid)) return say({ ok: true }, 'del', row(rid));
    if (typeof rid !== 'string' || !/^(access|helper|log|r:[0-9a-f]{64})$/.test(rid)) return no('bad row');
    if (b.a === 'set') return say({ ok: true }, 'set', row(rid, b.row));
    if (b.a === 'del') return say({ ok: true }, 'del', row(rid));
    return no('not found');
  }

  if (now > END) return say({ ok: true, state: 'over' });
  if (JSON.stringify(b).length > (b.a === 'save' ? 200000 : 60000)) return no('too large');
  if (typeof b.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(b.secret)) return no('bad request');
  const hash = sha256(b.secret);
  const rid = 'r:' + hash;
  const mine = at[rid];
  const access = at.access || row('access', { state: 'open' });
  const helper = at.helper || row('helper', { state: 'open' });
  const inside = !!access.hash && access.hash === hash;
  const helping = !inside && !!helper.hash && helper.hash === hash;

  if (inside) {
    if (b.a === 'ask' || b.a === 'status') return say({ ok: true, state: 'approved' });
    if (b.a === 'get') {
      const lead = at.lead && at.lead.body ? JSON.parse(at.lead.body) : null;
      return say({ ok: true, state: 'approved', now, log: !at.log || at.log.state !== 'off', latest: opened(current(rows)), progress: lead ? { [lead.channelId]: { at: Number(at.lead.at), track: lead.track } } : {} }, ...sawHim(b, now, hash));
    }
    if (b.a === 'pass') return livePass(b.topic, now);
    if (b.a === 'link') return followLink(b.url, now, memory);
    if (b.a === 'signups') return say({ ok: false, error: 'offline' }, 'signups'); // the "Read sign-ups" step answers
    if (b.a === 'log') return saveLog(rows, b.log, now, hash);
    if (b.a === 'seen') return say({ ok: true, state: 'approved' }, ...sawHim(b, now, hash));
    if (b.a === 'history') { const top = current(rows); return say({ ok: true, state: 'approved', versions: lists(rows).map((r) => ({ id: Number(r.ver), savedAt: Number(r.ver), houses: Number(r.code), latest: r === top })) }); }
    if (b.a === 'version') {
      const v = lists(rows).find((r) => Number(r.ver) === b.id);
      return v ? say({ ok: true, state: 'approved', version: opened(v), latestId: Number((current(rows) || v).ver) }) : no('gone');
    }
    if (b.a === 'save') return saveList(rows, b, now, false);
    if (b.a === 'progress') return saveProgress(at, b, now, hash);
    return no('bad request');
  }
  // The run helper (Tim's phone): controls the run only, never the list.
  if (helping) {
    if (b.a === 'ask' || b.a === 'status') return say({ ok: true, state: 'approved' });
    if (b.a === 'get') {
      const lead = at.lead && at.lead.body ? JSON.parse(at.lead.body) : null;
      return say({ ok: true, state: 'approved', now, latest: opened(current(rows)), progress: lead ? { [lead.channelId]: { at: Number(at.lead.at), track: lead.track } } : {} });
    }
    if (b.a === 'pass') return livePass(b.topic, now);
    if (b.a === 'progress') return saveProgress(at, b, now, hash);
    return no('not allowed');
  }
  const slot = b.role === 'run' ? helper : access;
  if (slot.state === 'locked') return say({ ok: true, state: mine && mine.state === 'removed' ? 'removed' : 'closed' });
  if (b.a !== 'ask') return say(mine ? { ok: true, state: mine.state, code: mine.code } : { ok: true, state: 'none' });

  if (mine && mine.state === 'waiting') return say({ ok: true, state: 'waiting', code: mine.code });
  const name = String(b.name == null ? '' : b.name).slice(0, 200).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return no('name');
  const ip = h['cf-connecting-ip'] ? sha256(KEY_HASH + h['cf-connecting-ip']).slice(0, 16) : '';
  const asks = Object.values(at).filter((r) => r.rid.startsWith('r:'));
  const waiting = asks.filter((r) => r.state === 'waiting');
  if (waiting.length >= 10 || asks.length >= 100 || asks.filter((r) => now - r.at < 3600e3).length >= 30 || (ip && waiting.filter((r) => r.ip === ip).length >= 3)) return no('busy');
  const code = String(1000 + (parseInt(hash.slice(0, 8), 16) % 9000));
  const role = b.role === 'run' ? 'run' : '';
  return say({ ok: true, state: 'waiting', code }, 'set', row(rid, { hash, name, code, state: 'waiting', at: now, ip, body: role ? JSON.stringify({ role }) : '' }));
}
// n8n part
