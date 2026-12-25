// Live-status channel for the caroling route planner.
//
// The leader's phone keeps the full route private. It publishes only a minimal
// status (route name, state, current and next public labels, and how many stops
// away each remaining house is, keyed by an opaque per-house token) to a public
// ntfy.sh topic named `carol-<channelId>`. Household pages subscribe and render
// only what concerns them. Addresses and coordinates are never published.
//
// Plain ES module, no dependencies. Works in browsers; in Node pass fetchImpl /
// EventSourceImpl through options.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const STATES = new Set(['not-started', 'at-stop', 'traveling', 'finished']);
const MAX_LABEL = 40;
const MAX_ROUTE_NAME = 60;
export const MAX_MESSAGE_BYTES = 4096; // ntfy turns bigger bodies into attachments
export const DEFAULT_BASE = 'https://ntfy.sh';

function randomId(len) {
  // 64-symbol alphabet and 256 values per byte: byte & 63 is unbiased.
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 63];
  return out;
}

/** 20 url-safe chars, 120 bits of entropy. */
export function newChannelId() { return randomId(20); }

/** 10 url-safe chars, used as a per-house id in household links. */
export function newStopToken() { return randomId(10); }

export function topicFor(channelId) {
  if (typeof channelId !== 'string' || !/^[A-Za-z0-9_-]{1,58}$/.test(channelId)) {
    throw new Error('invalid channelId');
  }
  return 'carol-' + channelId;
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
 */
export function buildStatus({ routeName, stops, currentIndex = -1, state, etaNextMs, now } = {}) {
  if (!STATES.has(state)) throw new Error('invalid state: ' + state);
  const list = Array.isArray(stops) ? stops : [];
  const updatedAt = typeof now === 'number' ? now : Date.now();
  const pick = (s) => ({ token: String(s.token), label: cleanText(s.publicLabel, MAX_LABEL) });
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
      current = { token: c.token, label: c.label, eta: state === 'traveling' ? eta : null };
      away[c.token] = 0;
    }
    for (let i = ci + 1; i < list.length; i++) away[String(list[i].token)] = i - ci;
    if (ci + 1 < list.length) {
      const n = pick(list[ci + 1]);
      next = { token: n.token, label: n.label, eta: state === 'traveling' ? null : eta };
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
  };
}

// ---------------------------------------------------------------- publish

const publishers = new Map(); // key base|topic -> coalescing state

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * POST the status JSON as the plain-text message body to base/carol-<id>.
 * Calls within `coalesceMs` (2s) of the previous send are merged: only the
 * latest status is sent, and every merged caller gets that send's result.
 * Failed sends retry with exponential backoff unless a newer status supersedes.
 * Resolves {ok:true, id, attempts} or {ok:false, error, attempts}; never rejects
 * for network errors (throws synchronously-ish only for invalid input).
 */
export function publishStatus(channelId, status, opts = {}) {
  const {
    base = DEFAULT_BASE,
    fetchImpl = globalThis.fetch,
    coalesceMs = 2000,
    retries = 4,
    retryBaseMs = 1000,
  } = opts;
  const url = base.replace(/\/+$/, '') + '/' + topicFor(channelId);
  const body = JSON.stringify(status);
  if (new TextEncoder().encode(body).length > MAX_MESSAGE_BYTES) {
    return Promise.reject(new Error('status exceeds ntfy message size limit'));
  }

  let p = publishers.get(url);
  if (!p) {
    p = { lastSentAt: -Infinity, timer: null, pending: null, waiters: [], inFlight: false };
    publishers.set(url, p);
  }
  p.pending = body;
  const result = new Promise((resolve) => p.waiters.push(resolve));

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
        const r = await fetchImpl(url, {
          method: 'POST',
          // text/plain keeps it a CORS "simple request" (no preflight).
          headers: { 'Content-Type': 'text/plain' },
          body: sendBody,
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        let id = null;
        try { id = (await r.json())?.id ?? null; } catch { /* body optional */ }
        res = { ok: true, id, attempts: attempt };
        break;
      } catch (err) {
        if (attempt > retries || p.pending != null) {
          // Out of retries, or a newer status will be sent instead.
          res = { ok: false, error: String(err?.message || err), attempts: attempt, superseded: p.pending != null };
          break;
        }
        await sleep(retryBaseMs * 2 ** (attempt - 1));
        if (p.pending != null) {
          res = { ok: false, error: String(err?.message || err), attempts: attempt, superseded: true };
          break;
        }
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

// -------------------------------------------------------------- subscribe

function parseStatus(raw) {
  // raw is an ntfy message object; our payload is JSON in raw.message.
  if (!raw || raw.event !== 'message' || typeof raw.message !== 'string') return null;
  let s;
  try { s = JSON.parse(raw.message); } catch { return null; }
  if (!s || s.v !== 1 || typeof s.updatedAt !== 'number' || !STATES.has(s.state)) return null;
  if (typeof s.away !== 'object' || s.away === null) return null;
  return s;
}

/**
 * Subscribe to a channel. Fetches the latest cached message first
 * (?poll=1&since=latest), then streams via EventSource on /sse. After
 * `maxSseErrors` consecutive errors it polls every `pollMs` (10s), retrying
 * SSE every `sseRetryMs`. Returns an unsubscribe function.
 */
export function subscribe(channelId, onStatus, opts = {}) {
  const {
    base = DEFAULT_BASE,
    onState = () => {},
    fetchImpl = globalThis.fetch,
    EventSourceImpl = globalThis.EventSource,
    pollMs = 10000,
    maxSseErrors = 3,
    sseRetryMs = 120000,
  } = opts;
  const root = base.replace(/\/+$/, '') + '/' + topicFor(channelId);
  let closed = false;
  let lastUpdatedAt = -Infinity;
  let lastId = null;
  let es = null;
  let sseErrors = 0;
  let pollTimer = null;
  let polling = false;
  let pollingSince = 0;
  let state = null;

  const setState = (s) => { if (s !== state && !closed) { state = s; onState(s); } };

  const handle = (raw) => {
    if (closed || !raw) return;
    if (raw.id) lastId = raw.id;
    const s = parseStatus(raw);
    if (!s || s.updatedAt <= lastUpdatedAt) return;
    lastUpdatedAt = s.updatedAt;
    onStatus(s);
  };

  const pollOnce = async () => {
    const since = lastId ? encodeURIComponent(lastId) : 'latest';
    const r = await fetchImpl(`${root}/json?poll=1&since=${since}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { handle(JSON.parse(line)); } catch { /* skip bad line */ }
    }
  };

  const openSse = () => {
    if (closed) return;
    if (typeof EventSourceImpl !== 'function') { startPolling(); return; }
    setState('connecting');
    sseErrors = 0;
    es = new EventSourceImpl(`${root}/sse`);
    es.onopen = () => { sseErrors = 0; stopPolling(); setState('live'); };
    es.onmessage = (ev) => {
      sseErrors = 0;
      if (state !== 'live') { stopPolling(); setState('live'); }
      try { handle(JSON.parse(ev.data)); } catch { /* ignore */ }
    };
    es.onerror = () => {
      if (closed) return;
      sseErrors++;
      if (sseErrors >= maxSseErrors) {
        try { es.close(); } catch { /* ignore */ }
        es = null;
        startPolling();
      } else {
        setState('connecting');
      }
    };
  };

  const pollTick = async () => {
    pollTimer = null;
    if (closed || !polling) return;
    try {
      await pollOnce();
      setState('polling');
    } catch {
      setState('offline');
    }
    if (closed || !polling) return;
    if (typeof EventSourceImpl === 'function' && Date.now() - pollingSince >= sseRetryMs) {
      stopPolling();
      openSse();
      return;
    }
    pollTimer = setTimeout(pollTick, pollMs);
  };

  function startPolling() {
    if (polling || closed) return;
    polling = true;
    pollingSince = Date.now();
    setState('polling');
    pollTimer = setTimeout(pollTick, 0);
  }
  function stopPolling() {
    polling = false;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  setState('connecting');
  pollOnce()
    .catch(() => setState('offline'))
    .finally(() => openSse());

  return function unsubscribe() {
    closed = true;
    stopPolling();
    if (es) { try { es.close(); } catch { /* ignore */ } es = null; }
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

/** General screen: current and next labels only. */
export function viewForPublic(status, { now = Date.now() } = {}) {
  if (!status) return { headline: 'Waiting for the carolers', current: null, next: null, currentEtaMinutes: null, nextEtaMinutes: null, state: null };
  const headline = {
    'not-started': 'Carolers have not started yet',
    'at-stop': status.current ? `Singing for ${status.current.label}` : 'Singing now',
    traveling: status.current ? `On the way to ${status.current.label}` : 'On the move',
    finished: 'Caroling is done for tonight',
  }[status.state] || '';
  return {
    headline,
    current: status.current ? status.current.label : null,
    next: status.next ? status.next.label : null,
    currentEtaMinutes: status.current ? etaMinutes(status.current.eta, now) : null,
    nextEtaMinutes: status.next ? etaMinutes(status.next.eta, now) : null,
    state: status.state,
  };
}
