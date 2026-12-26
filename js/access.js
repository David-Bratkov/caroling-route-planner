// This phone's access as the leader. lead.html asks to join; David approves on his host page
// (/approve in serve.py, tailnet only). The long random secret stays in localStorage and is only
// ever sent in a request body. Everything the server allows is decided in n8n/carol-leader.js.
const API = 'https://n8n.bratkov.digital/webhook/carol-leader';
const KEY = 'carolroute.lead';
const RUN_KEY = 'carolroute.run'; // the run helper's phone (Tim): controls the run only
export const PHONES_KEY = 'carolroute.phones'; // families' numbers (js/phonebook.js), gone when the access ends

/** { secret, name, state: 'new'|'waiting'|'approved', code, said } or null. */
export function readAccess() {
  try { const a = JSON.parse(localStorage.getItem(KEY)); return a && typeof a.secret === 'string' ? a : null; } catch { return null; }
}
export function saveAccess(a) {
  if (a.state !== 'approved') { try { localStorage.removeItem(PHONES_KEY); } catch { /* nothing kept */ } }
  try { localStorage.setItem(KEY, JSON.stringify(a)); return true; } catch { return false; }
}
/** The run helper's own access (asked for at /lead?run, approved by David as Run helper). */
export function readRunAccess() {
  try { const a = JSON.parse(localStorage.getItem(RUN_KEY)); return a && typeof a.secret === 'string' ? a : null; } catch { return null; }
}
export function saveRunAccess(a) {
  try { localStorage.setItem(RUN_KEY, JSON.stringify(a)); return true; } catch { return false; }
}
export const newSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The link that lets one more phone lead: it carries this leader's own key after the #, which browsers never send
    to a server. The server sees all such phones as the same leader, so removing the leader removes them all. */
export const joinLink = (site, secret) => `${site}lead#join=${secret}`;
export const joinSecret = (hash) => (/^#join=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(String(hash).replace(/^#?%23/, '#')) || [])[1] || '';

/** What /lead says to a phone that asked before and was turned down, once David lets someone ask again. */
export const ENDED = {
  declined: 'David did not approve this request. You can ask again.',
  removed: 'Your access was removed. If that is a mistake, tell David, then ask again.',
};
/** The only answer that ends the leader's access. Anything else (no answer, an odd one, "someone else is
    leading", "it is over") changes nothing on his phone: he keeps his list and it tries again later. */
const isRemoved = (d) => !!d && d.ok === true && d.state === 'removed';

export async function call(body, { signal, keepalive = false } = {}) {
  const text = JSON.stringify(body);
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text, signal, keepalive: keepalive && text.length < 60000, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error('offline');
  return r.json();
}

/** The church sign-ups, oldest first, one per time the form was sent (js/signups.js makes homes of them).
    Only for the approved leader. Throws when offline or not (or no longer) the leader. */
export async function fetchSignups(secret, send = call) {
  const d = await send({ a: 'signups', secret }, { signal: AbortSignal.timeout(10000) });
  if (!d.ok || d.state !== 'approved' || !Array.isArray(d.signups)) throw new Error(d.error || d.state || 'refused');
  return d.signups;
}

const PASS = 'carolroute.pass';
/** Gets the pass that lets this phone write to the live service (live/server.mjs): a new one for every
    send, or the last one while the server gives no good answer. '' only when David removed this phone. */
export const passFor = (secret, send = call) => async (topic) => {
  let last = null;
  try { last = JSON.parse(localStorage.getItem(PASS)); } catch { /* none */ }
  try {
    const d = await send({ a: 'pass', secret, topic }, { signal: AbortSignal.timeout(6000) });
    if (d.ok === true && d.state === 'approved' && /^\d+\.[A-Za-z0-9+/=]+$/.test(d.pass)) {
      try { localStorage.setItem(PASS, JSON.stringify({ topic, pass: d.pass })); } catch { /* this time only */ }
      return d.pass;
    }
    if (isRemoved(d)) { try { localStorage.removeItem(PASS); } catch { /* nothing kept */ } return ''; }
  } catch { /* the server is away */ }
  if (last && last.topic === topic) return last.pass;
  throw new Error('no pass');
};

const isList = (v) => !!v && Number.isFinite(v.id) && !!v.state && Array.isArray(v.state.routes) && !!v.state.routes[0] && Array.isArray(v.state.routes[0].stops);
/** Is this a whole answer to that question? A broken one counts as no answer. */
const whole = {
  get: (d) => Number.isFinite(d.now) && (d.latest === null || isList(d.latest)),
  save: (d) => typeof d.accepted === 'boolean' && isList(d.latest),
  progress: (d) => typeof d.accepted === 'boolean',
  history: (d) => Array.isArray(d.versions),
  version: (d) => isList(d.version) && Number.isFinite(d.latestId),
};

/** The line between js/sync.js and the server. onEnded('removed') when David removed this phone. */
export function leaderTransport(secret, onEnded, send = call, screen = () => null, onReply = () => {}) {
  return async (path, body, opts) => {
    const [what, query] = path.split('?');
    const a = { planner: body ? 'save' : 'get', 'planner/progress': 'progress', 'planner/history': 'history', 'planner/version': 'version' }[what];
    const id = query ? { id: Number(new URLSearchParams(query).get('id')) } : {};
    const d = await send({ ...body, ...id, a, secret, ...(a === 'get' ? { seen: screen() } : {}) }, opts);
    if (isRemoved(d)) onEnded('removed');
    if (!d || d.ok !== true || d.state !== 'approved') throw new Error((d && (d.error || d.state)) || 'refused');
    if (!whole[a](d)) throw new Error('odd answer');
    onReply(d);
    return d;
  };
}

// ------------------------------------------------------------------ David's houses, once
// A list travels to the host page in the link's fragment, which browsers never send to a server.

export async function packLink(packed) {
  let bytes = new TextEncoder().encode(JSON.stringify(packed));
  let kind = 'j';
  if (typeof CompressionStream === 'function') {
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    kind = 'z';
  }
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return kind + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
