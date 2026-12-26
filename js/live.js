// Live-status channel for the caroling route planner.
//
// The leader's phone keeps the full route private. It publishes only a minimal
// status (route name, state, the current and next house with their public
// label, address and coordinates, and how many stops away each remaining house
// is, keyed by an opaque per-house token) as a RETAINED MQTT message over
// secure WebSocket to a public broker. Retained means a live page that opens
// later gets the latest status immediately.
//
// Anybody can list every topic on a public broker, so nothing readable goes
// there: the topic is a hash of the code in the caroling link, the message is
// encrypted (AES-GCM) with a key made from the same code, and padded so its
// length says nothing. The code itself never leaves the phones. Whoever has the
// link can read the status, and could also send a false one. Only the current house carries a name and address; the rest of
// the route (other addresses, names, coordinates) is never published.
//
// Transport: our own small service first (live/server.mjs). It takes a status only from the leader David approved.
// The public broker is the automatic backup: the same sealed message goes there
// too, and pages listen to it only while our service is down or has no status yet.
// While a page is on the backup, someone with the link could show it a false status.
//
// Backup transport: mqtt.js v5, lazily imported from vendor/ as an ES module. (ntfy.sh
// was dropped: it rejects publishes that carry an Origin header, so browsers
// cannot publish.) Tests and Node inject a client library via opts.mqttImpl.
//
// Plain ES module, no build step, no npm deps.

import { LIVE_SERVICE } from './config.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const STATES = new Set(['not-started', 'at-stop', 'traveling', 'finished']);
const MAX_LABEL = 40;
const MAX_ROUTE_NAME = 60;
const MAX_ADDRESS = 120;
export const MAX_MESSAGE_BYTES = 16384; // our status is tiny; guard against runaway input
const MAX_PLAIN_BYTES = 10239; // sealed and padded, this still fits
const MQTT_URL = new URL('../vendor/mqtt-5.10.1.esm.js', import.meta.url).href;
export const CLOCK_ALLOWANCE_MS = 5 * 60000; // phones' clocks differ a little
export const DONE_AGE_MS = 12 * 3600e3; // "finished" names no house, so it may stay up
export const MAX_AGE_MS = 90 * 60000; // nobody finished the run: stop showing its last address after this
// Tried in order; we rotate to the next one after repeated connect failures.
// Checked 2026-12-25: HiveMQ keeps retained messages. test.mosquitto.org was
// refusing connections that day. EMQX's public broker connects but did NOT
// deliver retained messages, so it is a live-updates-only last resort.
export const DEFAULT_BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081',
  'wss://broker.emqx.io:8084/mqtt',
];

function randomId(len) {
  // 64-symbol alphabet and 256 values per byte: byte & 63 is unbiased.
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 63];
  return out;
}

/** 20 url-safe chars, 120 bits of entropy. */
export function newChannelId() {
  let id = '';
  while (!/[A-Za-z0-9]$/.test(id)) id = randomId(20); // some apps cut a - or _ off the end of a link
  return id;
}

/** 10 url-safe chars, used as a per-house id in household links. */
export function newStopToken() { return randomId(10); }

function checkCode(code) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) throw new Error('invalid channelId');
}

const b64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const utf8 = (text) => new TextEncoder().encode(text);
const PAD = 2048;

const channels = new Map();
/** The broker topic and the message key for a link's code: two separate, one-way values. */
export function channelFor(code) {
  checkCode(code);
  if (!channels.has(code)) {
    channels.set(code, (async () => {
      const { subtle } = globalThis.crypto;
      const secret = await subtle.importKey('raw', utf8(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
      const use = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: utf8('carol-route-v2'), info: utf8(info) });
      const topic = 'carolroute/v2/' + b64(new Uint8Array(await subtle.deriveBits(use('topic'), secret, 256)));
      const key = await subtle.deriveKey(use('message'), secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      return { topic, key };
    })());
    channels.get(code).catch(() => channels.delete(code));
  }
  return channels.get(code);
}

export async function seal({ topic, key }, text) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12)); // new for every message
  const plain = utf8(text);
  const padded = new Uint8Array(Math.ceil((plain.length + 1) / PAD) * PAD).fill(32); // spaces: still JSON
  padded.set(plain);
  const sealed = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(topic) }, key, padded));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return b64(out);
}

/** The text inside a message, or null for anything not sealed with this link's code. */
export async function unseal({ topic, key }, message) {
  if (typeof message !== 'string' || message.length < 40 || message.length > MAX_MESSAGE_BYTES || !/^[A-Za-z0-9_-]+$/.test(message)) return null;
  try {
    const raw = unb64(message);
    const plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: utf8(topic) }, key, raw.subarray(12));
    return new TextDecoder().decode(plain).trimEnd();
  } catch { return null; }
}

function cleanText(s, max) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Build the public status. currentIndex is the stop the carolers are at or
 * heading to (-1 before start):
 *   'at-stop'   they are at stops[currentIndex] now,
 *   'traveling' they are on the way to stops[currentIndex] now.
 * In both, current is that stop (away 0) and next is the stop after it (away 1).
 * etaNextMs is a duration (ms from now) until the next arrival: arrival at
 * current while traveling (current.eta), arrival at next while at a stop
 * (next.eta). Both become absolute epoch ms so stale messages stay correct.
 * Each stop may carry address, lat, lng; only the current stop publishes them.
 * route: every house in order as { name, state: 'done'|'now'|'todo'|'skipped' }. Names only, for the
 * carolers' list: never an address or a time.
 * path: only once finished, for the map of the route they took: { start: { lat, lng }, stops: [{ name, lat, lng }] }
 * in the order they sang. Names and points, never an address. Before the end it is left out, whatever is passed.
 * sinceMs (epoch ms) is when they reached current; published as current.since
 * while at a stop.
 */
export function buildStatus({ routeName, stops, currentIndex = -1, state, etaNextMs, sinceMs, route, path, now } = {}) {
  if (!STATES.has(state)) throw new Error('invalid state: ' + state);
  const list = Array.isArray(stops) ? stops : [];
  const updatedAt = typeof now === 'number' ? now : Date.now();
  const coord = (n) => (Number.isFinite(Number(n)) && n !== null && n !== '' ? Math.round(Number(n) * 1e5) / 1e5 : null);
  const pick = (s) => ({
    token: String(s.token),
    label: cleanText(s.publicLabel, MAX_LABEL),
    address: cleanText(s.address, MAX_ADDRESS),
    lat: coord(s.lat),
    lng: coord(s.lng),
  });
  let ci = Number.isInteger(currentIndex) ? currentIndex : -1;
  if (state === 'not-started') ci = -1;
  ci = Math.max(-1, Math.min(ci, list.length - 1));
  const eta = Number.isFinite(etaNextMs) && etaNextMs >= 0 ? Math.round(updatedAt + etaNextMs) : null;

  let current = null;
  let next = null;
  const away = {};
  if (state !== 'finished') {
    if (ci >= 0) {
      const c = pick(list[ci]);
      const since = state === 'at-stop' && Number.isFinite(sinceMs) ? Math.round(sinceMs) : null;
      current = { ...c, eta: state === 'traveling' ? eta : null, since };
      away[c.token] = 0;
    }
    for (let i = ci + 1; i < list.length; i++) away[String(list[i].token)] = i - ci;
    if (ci + 1 < list.length) {
      // Only the next house's token and ETA go out (for "You are next!"); never its name or address.
      next = { token: String(list[ci + 1].token), eta: state === 'traveling' ? null : eta };
    }
  }
  return {
    v: 1,
    routeName: cleanText(routeName, MAX_ROUTE_NAME),
    state,
    updatedAt,
    current,
    next,
    away,
    ...(Array.isArray(route) && route.length && state !== 'finished' ? { route: route.slice(0, 60).map((h) => [listName(h.name), ROUTE_STATES.indexOf(h.state)]) } : {}),
    ...(state === 'finished' ? packPath(path, coord) : {}),
  };
}

const packPath = (path, coord) => {
  const at = (p) => (p && coord(p.lat) !== null && coord(p.lng) !== null ? [coord(p.lat), coord(p.lng)] : null);
  const stops = (Array.isArray(path && path.stops) ? path.stops : []).slice(0, 60).map((s) => at(s) && [listName(s.name), ...at(s)]).filter(Boolean);
  return stops.length ? { path: { start: at(path.start), stops } } : {};
};
/** The route they took, for the page: { start: { lat, lng } | null, stops: [{ n, name, lat, lng }] }, or null. */
export function pathOf(status) {
  const p = status && status.state === 'finished' && status.path;
  if (!p || !Array.isArray(p.stops)) return null;
  const ok = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const stops = p.stops.filter((s) => Array.isArray(s) && ok(s[1], s[2])).slice(0, 60).map(([name, lat, lng], i) => ({ n: i + 1, name: cleanText(name, 30) || `House ${i + 1}`, lat, lng }));
  if (!stops.length) return null;
  return { start: Array.isArray(p.start) && ok(p.start[0], p.start[1]) ? { lat: p.start[0], lng: p.start[1] } : null, stops };
}

export const ROUTE_STATES = ['todo', 'now', 'done', 'skipped'];
/** A name for the list, or '' when it is really a street address (the page then says "House 3"). */
const listName = (name) => { const t = cleanText(name, 30); return /^\d+\s*\S*\s+\S/.test(t) ? '' : t; };

/** The list for the page: [{ n, name, state }]; [] when the status has none. */
export function routeOf(status) {
  if (!status || !Array.isArray(status.route)) return [];
  return status.route.filter(Array.isArray).slice(0, 60).map(([name, k], i) => ({ n: i + 1, name: cleanText(name, 30) || `House ${i + 1}`, state: ROUTE_STATES[k] || 'todo' }));
}

// -------------------------------------------------------------- transport

let mqttLibPromise = null;
let loadTries = 0;
async function loadMqtt(opts) {
  if (opts.mqttImpl) return opts.mqttImpl;
  if (!mqttLibPromise) {
    mqttLibPromise = import(/* @vite-ignore */ opts.mqttUrl || MQTT_URL + (loadTries++ ? '?again=' + loadTries : '')) // some browsers remember a failed load
      .then((m) => {
        const lib = m && typeof m.connect === 'function' ? m : m.default;
        if (!lib || typeof lib.connect !== 'function') throw new Error('mqtt library has no connect()');
        return lib;
      })
      .catch((e) => { mqttLibPromise = null; throw e; });
  }
  return mqttLibPromise;
}

const toText = (payload) => {
  if (typeof payload === 'string') return payload;
  try { return new TextDecoder().decode(payload); } catch { return String(payload ?? ''); }
};

/**
 * One MQTT connection with broker failover. mqtt.js auto-reconnects to the
 * same broker; after `failoverAfter` consecutive failed attempts we close it
 * and move on to the next broker in the list (cycling).
 * hooks: onConnect(client), onDown(failCount), onMessage(topic, text)
 */
function openConnection(lib, brokers, hooks, { reconnectMs = 3000, connectTimeoutMs = 8000, failoverAfter = 3 } = {}) {
  let idx = 0;
  let client = null;
  let fails = 0;
  let closed = false;
  let connected = false;

  const start = () => {
    if (closed) return;
    const url = brokers[idx % brokers.length];
    fails = 0;
    const c = lib.connect(url, {
      clientId: 'carol_' + randomId(12),
      clean: true,
      keepalive: 30,
      reconnectPeriod: reconnectMs,
      connectTimeout: connectTimeoutMs,
      protocolVersion: 4,
    });
    client = c;
    c.on('connect', () => {
      if (closed || c !== client) return;
      fails = 0;
      connected = true;
      hooks.onConnect?.(c, url);
    });
    c.on('message', (topic, payload) => {
      if (!closed && c === client) hooks.onMessage?.(topic, toText(payload));
    });
    const down = () => {
      if (closed || c !== client) return;
      if (connected) { connected = false; fails = 0; }
      fails++;
      hooks.onDown?.(fails);
      if (fails >= failoverAfter && brokers.length > 1) {
        client = null;
        try { c.end(true); } catch { /* ignore */ }
        idx++;
        start();
      }
    };
    c.on('close', down);
    c.on('error', () => {}); // 'close' follows; keep errors from throwing
  };

  start();
  return {
    get client() { return client; },
    get connected() { return connected && !!client && client.connected !== false; },
    end() {
      closed = true;
      if (client) { try { client.end(true); } catch { /* ignore */ } }
      client = null;
    },
  };
}

// ---------------------------------------------------------------- publish

const publishers = new Map(); // key channelId -> coalescing state
const connections = new Map(); // key broker list -> shared publisher connection

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function publisherConnection(opts) {
  const brokers = opts.brokers || DEFAULT_BROKERS;
  const key = brokers.join('|') + (opts.mqttImpl ? '|injected' : '');
  let entry = connections.get(key);
  if (!entry) {
    const lib = await loadMqtt(opts);
    entry = connections.get(key);
    if (!entry) {
      const waiters = new Set();
      const conn = openConnection(lib, brokers, {
        onConnect: () => { for (const w of waiters) w(); waiters.clear(); },
      }, opts);
      entry = { lib, conn, waiters };
      connections.set(key, entry);
    }
  }
  return entry;
}

function waitConnected(entry, timeoutMs) {
  if (entry.conn.connected) return Promise.resolve(entry.conn.client);
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(t); resolve(entry.conn.client); };
    const t = setTimeout(() => { entry.waiters.delete(done); reject(new Error('not connected to broker')); }, timeoutMs);
    entry.waiters.add(done);
  });
}

/** Close the shared publisher connection(s). Mostly for tests and page unload. */
export function closePublisher() {
  for (const e of connections.values()) e.conn.end();
  connections.clear();
  for (const p of publishers.values()) if (p.timer) clearTimeout(p.timer);
  publishers.clear();
  ownSends.clear();
}

/**
 * Publish the status, sealed, as a retained, QoS 1 message. Calls within `coalesceMs` (2s) of the previous
 * send are merged: only the latest status is sent, and every merged caller
 * gets that send's result. Failed sends retry with exponential backoff unless
 * a newer status supersedes. Resolves {ok:true, attempts} or
 * {ok:false, error, attempts}; rejects only for invalid input.
 */
function publishBackup(channelId, status, opts = {}) {
  const {
    coalesceMs = 2000,
    retries = 4,
    retryBaseMs = 1000,
    sendTimeoutMs = 10000,
  } = opts;
  try { checkCode(channelId); } catch (e) { return Promise.reject(e); }
  const body = JSON.stringify(status);
  if (utf8(body).length > MAX_PLAIN_BYTES) {
    return Promise.reject(new Error('status too large'));
  }

  let p = publishers.get(channelId);
  if (!p) {
    p = { lastSentAt: -Infinity, timer: null, pending: null, waiters: [], inFlight: false, opts };
    publishers.set(channelId, p);
  }
  p.pending = body;
  p.opts = opts;
  const result = new Promise((resolve) => p.waiters.push(resolve));

  const sendOnce = async (text) => {
    const channel = await channelFor(channelId);
    const payload = await seal(channel, text);
    const entry = await publisherConnection(p.opts);
    const client = await waitConnected(entry, sendTimeoutMs);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('publish timed out')), sendTimeoutMs);
      client.publish(channel.topic, payload, { qos: 1, retain: true }, (err) => {
        clearTimeout(t);
        if (err) reject(err); else resolve();
      });
    });
  };

  const flush = async () => {
    p.timer = null;
    if (p.inFlight || p.pending == null) return;
    const sendBody = p.pending;
    const waiters = p.waiters;
    p.pending = null;
    p.waiters = [];
    p.inFlight = true;
    p.lastSentAt = Date.now();
    let res;
    for (let attempt = 1; ; attempt++) {
      try {
        await sendOnce(sendBody);
        res = { ok: true, attempts: attempt };
        break;
      } catch (err) {
        const msg = String(err?.message || err);
        if (attempt > retries || p.pending != null) {
          res = { ok: false, error: msg, attempts: attempt, superseded: p.pending != null };
          break;
        }
        await sleep(retryBaseMs * 2 ** (attempt - 1));
        if (p.pending != null) { res = { ok: false, error: msg, attempts: attempt, superseded: true }; break; }
      }
    }
    p.inFlight = false;
    p.lastSentAt = Date.now();
    if (res.superseded) p.waiters.unshift(...waiters); // they get the newer send's result
    else for (const w of waiters) w(res);
    if (p.pending != null) schedule();
  };

  const schedule = () => {
    if (p.timer || p.inFlight) return;
    const wait = Math.max(0, p.lastSentAt + coalesceMs - Date.now());
    if (wait === 0) flush();
    else p.timer = setTimeout(flush, wait);
  };

  schedule();
  return result;
}

const ownSends = new Map(); // code -> { ctrl } of the newest send; an older one stops, also halfway, so it cannot land after the newer one

/** To our own service, until it is there or a newer status takes over. onTry(true | false) after each try. */
async function publishOwn(service, channelId, status, opts, onTry) {
  const older = ownSends.get(channelId), me = { ctrl: null };
  ownSends.set(channelId, me);
  if (older && older.ctrl) older.ctrl.abort();
  const channel = await channelFor(channelId);
  const topic = channel.topic.split('/').pop();
  const message = await seal(channel, JSON.stringify(status));
  for (let wait = 1000; ownSends.get(channelId) === me && Date.now() - status.updatedAt < MAX_AGE_MS; wait = Math.min(wait * 2, 8000)) {
    let timer;
    try {
      const pass = await opts.getPass(topic); // '' when this phone is not the leader (any more)
      if (!pass || ownSends.get(channelId) !== me) break;
      const ctrl = me.ctrl = new AbortController();
      timer = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(service + '/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pass, topic, message, done: status.state === 'finished' || status.state === 'not-started' }), cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true, signal: ctrl.signal });
      onTry(r.ok);
      if (r.ok || r.status === 400) return;
    } catch { onTry(false); } finally { clearTimeout(timer); }
    await sleep(wait);
  }
  onTry(false);
}

/** Send the status to our own service (opts.getPass: the approved leader's pass for a topic) and to the backup. Same result as above. */
export async function publishStatus(channelId, status, opts = {}) {
  const service = opts.service ?? (opts.mqttImpl ? '' : LIVE_SERVICE);
  const backup = publishBackup(channelId, status, opts);
  if (!service || !opts.getPass) return backup;
  backup.catch(() => {});
  const own = await new Promise((resolve) => { setTimeout(resolve, 4000, false); publishOwn(service, channelId, status, opts, resolve).catch(() => resolve(false)); });
  return own ? { ok: true, attempts: 1 } : backup;
}

// -------------------------------------------------------------- subscribe

/** Too old to trust (nobody finished the run), or from the future. */
export const isStale = (s, now = Date.now()) => !s || now - s.updatedAt > (s.state === 'finished' ? DONE_AGE_MS : MAX_AGE_MS) || s.updatedAt - now > CLOCK_ALLOWANCE_MS;

// The newest status this phone has shown, kept over a reload.
const seenKey = (topic) => 'carolroute.seen.' + topic.slice(-16);
function seenBefore(topic, now) {
  try { const v = Number(globalThis.localStorage.getItem(seenKey(topic))); if (v > 0 && v - now <= CLOCK_ALLOWANCE_MS) return v; } catch { /* no storage */ }
  return -Infinity;
}
function rememberSeen(topic, at) {
  try { globalThis.localStorage.setItem(seenKey(topic), String(at)); } catch { /* no storage */ }
}

export function parseStatus(text) {
  if (typeof text !== 'string' || !text) return null; // empty = retained message cleared
  let s;
  try { s = JSON.parse(text); } catch { return null; }
  if (!s || s.v !== 1 || !Number.isFinite(s.updatedAt) || !STATES.has(s.state)) return null;
  if (typeof s.away !== 'object' || s.away === null) return null;
  return s;
}

/**
 * Subscribe to a channel. The broker delivers the retained (latest) status
 * right after subscribing, then live updates. Older or duplicate updatedAt
 * values are ignored, also after a reload, and so is anything not sealed with
 * this link's code, too old, or from the future. onState gets 'connecting' | 'live' | 'offline'; the
 * connection auto-reconnects and fails over between brokers. Throws
 * synchronously for an invalid channelId. Returns unsubscribe().
 */
function subscribeBackup(channelId, onStatus, opts = {}) {
  const { onState = () => {}, brokers = DEFAULT_BROKERS, offlineAfter = 2 } = opts;
  checkCode(channelId);
  const clock = opts.now || Date.now;
  let closed = false;
  let conn = null;
  let lastUpdatedAt = -Infinity;
  let newest = -Infinity; // the newest this phone has ever shown, so an old message sent again cannot come back
  let state = null;
  const setState = (s) => { if (s !== state && !closed) { state = s; onState(s); } };

  let retryTimer = null;
  const start = () => Promise.all([loadMqtt(opts), channelFor(channelId)]).then(([lib, channel]) => {
    if (closed) return;
    const { topic } = channel;
    newest = seenBefore(topic, clock());
    conn = openConnection(lib, brokers, {
      onConnect: (client) => {
        client.subscribe(topic, { qos: 1 }, (err) => {
          if (closed) return;
          if (err) setState('offline'); else setState('live');
        });
      },
      onDown: (fails) => setState(fails >= offlineAfter ? 'offline' : 'connecting'),
      onMessage: async (t, message) => {
        if (t !== topic) return;
        const s = parseStatus(await unseal(channel, message));
        if (closed || !s || isStale(s, clock()) || s.updatedAt <= lastUpdatedAt || s.updatedAt < newest) return;
        lastUpdatedAt = newest = s.updatedAt;
        rememberSeen(topic, newest);
        onStatus(s);
      },
    }, opts);
  }).catch(() => {
    // Library failed to load (offline phone, CDN hiccup): retry.
    setState('offline');
    if (!closed) retryTimer = setTimeout(start, opts.loadRetryMs ?? 10000);
  });

  setState('connecting');
  start();

  return function unsubscribe() {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (conn) conn.end();
    conn = null;
  };
}

/**
 * Follow a run: our own service first, the backup only while ours is down or has no
 * status yet. What our service says always wins over the backup. Same arguments and result as above.
 */
export function subscribe(channelId, onStatus, opts = {}) {
  const service = opts.service ?? (opts.mqttImpl ? '' : LIVE_SERVICE);
  if (!service) return subscribeBackup(channelId, onStatus, opts);
  checkCode(channelId);
  const { onState = () => {}, pollMs = 5000, quietMs = 25000, graceMs = 20000 } = opts;
  const clock = opts.now || Date.now;
  let closed = false, source = null, channel = null, polling = false, misses = 0, heardAt = 0, streamAt = 0;
  let stopBackup = null, backupState = 'connecting', state = null;
  let shown = null, shownFrom = '', ownText = null, held = null, turn = 0;

  const ownUp = () => misses < 2 && heardAt > 0;
  const tellState = () => {
    const s = ownUp() ? (streamAt ? 'live' : 'polling') : stopBackup ? backupState : 'connecting';
    if (s !== state && !closed) { state = s; onState(s); }
  };
  const show = (s, from) => { shown = s; shownFrom = from; onStatus(s); };
  const useBackup = (on) => {
    if (on && !stopBackup) {
      backupState = 'connecting';
      stopBackup = subscribeBackup(channelId, (s) => { if (!closed && stopBackup && (!shown || s.updatedAt > shown.updatedAt)) show(s, 'backup'); }, { ...opts, onState: (x) => { backupState = x; tellState(); } });
    } else if (!on && stopBackup) { stopBackup(); stopBackup = null; }
  };

  async function heard(text, streamed) {
    let d;
    try { d = JSON.parse(text); } catch { return; }
    if (closed || !d || typeof d !== 'object') return;
    misses = 0;
    heardAt = Date.now();
    if (streamed) streamAt = heardAt;
    const mine = ++turn;
    const s = d.message ? parseStatus(await unseal(channel, d.message)) : null;
    if (closed || mine !== turn) return;
    const good = s && !isStale(s, clock());
    useBackup(!good);
    tellState();
    if (good && d.message === ownText) return; // shown already, or about to be
    clearTimeout(held);
    ownText = null;
    if (!good) return;
    ownText = d.message;
    const take = () => { if (!closed) { rememberSeen(channel.topic, s.updatedAt); show(s, 'own'); } };
    // Back after an outage: the leader's phone sends its newest again within seconds. Do not jump back meanwhile.
    if (shownFrom === 'backup' && s.updatedAt < shown.updatedAt) held = setTimeout(take, graceMs);
    else if (!shown || s.updatedAt !== shown.updatedAt) take();
    else shownFrom = 'own';
  }

  function openStream() {
    if (typeof EventSource !== 'function') return;
    if (source) source.close();
    const es = source = new EventSource(`${service}/stream/${channel.topic.split('/').pop()}`);
    es.onmessage = (e) => { if (es === source) heard(e.data, true); };
    es.addEventListener('ping', () => { if (es === source) { misses = 0; heardAt = streamAt = Date.now(); tellState(); } });
    es.onerror = () => { if (es === source) { streamAt = 0; poll(); } };
  }

  async function poll() {
    if (closed || polling || !channel) return;
    polling = true;
    try {
      const r = await fetch(`${service}/now/${channel.topic.split('/').pop()}`, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error('down');
      const text = await r.text();
      if (!streamAt) await heard(text, false);
    } catch {
      if (!streamAt && ++misses >= 2) { ownText = null; clearTimeout(held); useBackup(true); }
      else if (!streamAt) setTimeout(poll, 800); // once more right away, for example where the name does not resolve
    }
    polling = false;
    if (!closed) tellState();
  }

  let reopenAt = 0;
  const timer = setInterval(() => {
    if (!channel) return;
    if (streamAt && Date.now() - streamAt > quietMs) streamAt = 0; // a stream that went silent
    if (streamAt) return;
    poll();
    if (Date.now() >= reopenAt) { reopenAt = Date.now() + 15000; openStream(); }
  }, pollMs);

  // Fetched early, without connecting: our service and these pages can go down together.
  let early = null;
  const fetchEarly = () => { early = setTimeout(() => loadMqtt(opts).catch(() => { if (!closed) fetchEarly(); }), early ? pollMs : 100); };
  fetchEarly();

  tellState();
  channelFor(channelId).then((c) => { if (!closed) { channel = c; reopenAt = Date.now() + 15000; openStream(); poll(); setTimeout(() => { if (!closed && !heardAt) useBackup(true); }, 3000); } }).catch(() => useBackup(true));

  return function unsubscribe() {
    closed = true;
    clearInterval(timer);
    clearTimeout(early);
    clearTimeout(held);
    if (source) source.close();
    source = null;
    if (stopBackup) stopBackup();
    stopBackup = null;
  };
}

// ------------------------------------------------------------------ views

function etaMinutes(eta, now) {
  if (typeof eta !== 'number') return null;
  return Math.max(1, Math.ceil((eta - now) / 60000));
}

/**
 * Household screen text for the house with this token.
 * tone: 'waiting' | 'idle' | 'soon' | 'next' | 'coming' | 'here' | 'visited' | 'done'
 */
export function viewForHousehold(status, token, { now = Date.now() } = {}) {
  if (!status) {
    return { headline: 'Waiting for the carolers', detail: 'This page updates by itself. Keep it open.', tone: 'waiting' };
  }
  if (status.state === 'finished') {
    return { headline: 'Caroling is done for tonight', detail: 'Thank you, and merry Christmas!', tone: 'done' };
  }
  const away = status.away && Object.prototype.hasOwnProperty.call(status.away, token) ? status.away[token] : undefined;
  if (status.state === 'not-started') {
    return {
      headline: 'Carolers have not started yet',
      detail: typeof away === 'number' ? `You are stop ${away} on the route.` : 'This page updates by itself. Keep it open.',
      tone: 'idle',
    };
  }
  const isCurrent = status.current && status.current.token === token;
  if (isCurrent && status.state === 'at-stop') {
    return { headline: 'The carolers are at your door!', detail: 'Come on out and enjoy the music.', tone: 'here' };
  }
  if (isCurrent && status.state === 'traveling') {
    const mins = etaMinutes(status.current.eta, now);
    return {
      headline: 'The carolers are on their way to you now',
      detail: mins == null ? 'Get ready, they will be there soon.' : `Arriving in about ${mins} minute${mins === 1 ? '' : 's'}.`,
      tone: 'coming',
    };
  }
  if (away === 1) {
    const mins = status.next && status.next.token === token ? etaMinutes(status.next.eta, now) : null;
    const where = status.current
      ? (status.state === 'traveling' ? `They are on the way to ${status.current.label} first.` : `They are with ${status.current.label} now.`)
      : 'They are on the move.';
    return {
      headline: 'You are next!',
      detail: mins == null ? where : `${where} Arriving in about ${mins} minute${mins === 1 ? '' : 's'}.`,
      tone: 'next',
    };
  }
  if (typeof away === 'number' && away > 1) {
    const where = status.current
      ? (status.state === 'traveling' ? `They are on the way to ${status.current.label}.` : `They are with ${status.current.label} now.`)
      : 'They are on the move.';
    return { headline: `${away} stops away`, detail: where, tone: 'soon' };
  }
  return { headline: 'Already visited, thank you', detail: 'We hope you enjoyed the carols!', tone: 'visited' };
}

/** The shared live page: the current house (label and address) only. Owner: never show the next one. */
export function viewForPublic(status, { now = Date.now() } = {}) {
  if (!status) return { headline: 'Waiting for the carolers', current: null, next: null, currentAddress: '', nextAddress: '', currentEtaMinutes: null, nextEtaMinutes: null, state: null };
  const headline = {
    'not-started': 'Carolers have not started yet',
    'at-stop': status.current ? `Singing for ${status.current.label}` : 'Singing now',
    traveling: status.current ? `On the way to ${status.current.label}` : 'On the move',
    finished: 'Caroling is done for tonight',
  }[status.state] || '';
  return {
    headline,
    current: status.current ? status.current.label : null,
    next: null,
    currentAddress: (status.current && status.current.address) || '',
    nextAddress: '',
    currentEtaMinutes: status.current ? etaMinutes(status.current.eta, now) : null,
    nextEtaMinutes: null,
    state: status.state,
  };
}
