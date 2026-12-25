// This phone's access as the leader. lead.html asks to join; David approves on his host page
// (/approve in serve.py, tailnet only). The long random secret stays in localStorage and is only
// ever sent in a request body. Everything the server allows is decided in n8n/carol-leader.js.
const API = 'https://n8n.bratkov.digital/webhook/carol-leader';
const KEY = 'carolroute.lead';
export const HOST = 'https://server.tailc426bf.ts.net:8946/';

/** { secret, name, state: 'new'|'waiting'|'approved', code, said } or null. */
export function readAccess() {
  try { const a = JSON.parse(localStorage.getItem(KEY)); return a && typeof a.secret === 'string' ? a : null; } catch { return null; }
}
export function saveAccess(a) {
  try { localStorage.setItem(KEY, JSON.stringify(a)); return true; } catch { return false; }
}
export const newSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** What the server says when this phone is not (or no longer) the leader's. */
export const ENDED = {
  closed: 'Someone is already leading. If that should be you, tell David, then ask again.',
  declined: 'David did not approve this request. You can ask again.',
  removed: 'Your access was removed. If that is a mistake, tell David, then ask again.',
  over: 'Caroling is over. Thank you!',
};

export async function call(body, { signal, keepalive = false } = {}) {
  const text = JSON.stringify(body);
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text, signal, keepalive: keepalive && text.length < 60000, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error('offline');
  return r.json();
}

const PASS = 'carolroute.pass';
/** Gets the pass that lets this phone write to the live service (live/server.mjs): a new one for every
    send, or the last one while the server cannot be reached. '' when this phone is not the leader. */
export const passFor = (secret, send = call) => async (topic) => {
  let last = null;
  try { last = JSON.parse(localStorage.getItem(PASS)); } catch { /* none */ }
  try {
    const d = await send({ a: 'pass', secret, topic }, { signal: AbortSignal.timeout(6000) });
    if (d.ok && d.state === 'approved' && d.pass) {
      try { localStorage.setItem(PASS, JSON.stringify({ topic, pass: d.pass })); } catch { /* this time only */ }
      return d.pass;
    }
    if (d.ok) { try { localStorage.removeItem(PASS); } catch { /* nothing kept */ } return ''; }
  } catch { /* the server is away */ }
  if (last && last.topic === topic) return last.pass;
  throw new Error('no pass');
};

/** The line between js/sync.js and the server. onEnded(state) when the server says access is over. */
export function leaderTransport(secret, onEnded, send = call, screen = () => null, onReply = () => {}) {
  return async (path, body, opts) => {
    const [what, query] = path.split('?');
    const a = { planner: body ? 'save' : 'get', 'planner/progress': 'progress', 'planner/history': 'history', 'planner/version': 'version' }[what];
    const id = query ? { id: Number(new URLSearchParams(query).get('id')) } : {};
    const d = await send({ ...body, ...id, a, secret, ...(a === 'get' ? { seen: screen() } : {}) }, opts);
    if (d.ok && ENDED[d.state]) onEnded(d.state);
    if (!d.ok || d.state !== 'approved') throw new Error(d.error || d.state || 'refused');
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
