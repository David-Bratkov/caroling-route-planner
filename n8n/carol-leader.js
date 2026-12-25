// The "Decide" code node of the n8n workflow carol_leader. Paste changes there by hand (or redeploy).
// Table carol_leader, one row per rid:
//   access    who may open the list: hash (sha256 of the approved phone's secret), state open|locked
//   r:<hash>  one request to join: name, code, state waiting|approved|declined|removed
//   list      the houses, written only by serve.py    lead   the leader's order and progress
// Only ONE hash fits in the access row, so two phones can never both be let in.
// Public calls can only ask, get and put. Everything else needs the owner key and must come
// straight from this server: a call through the Cloudflare tunnel is always refused.
const KEY_HASH = '__KEY_HASH__';
const END = Date.parse('2026-12-29T08:00:00Z'); // everything is deleted after this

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

/** Keep only the known fields of the leader's order and progress, or null. */
function cleanLead(d) {
  const tok = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (!d || typeof d !== 'object' || !tok(d.channelId) || !Array.isArray(d.order) || d.order.length > 300 || !d.order.every(tok)) return null;
  const out = { channelId: d.channelId, order: d.order, track: null };
  const t = d.track;
  if (t) {
    const st = t.status;
    if (!['not-started', 'traveling', 'at-stop', 'finished'].includes(t.phase) || !tok(t.cur) || !st || typeof st !== 'object') return null;
    const keys = Object.keys(st);
    if (keys.length > 300 || !keys.every((k) => tok(k) && (st[k] === 'visited' || st[k] === 'skipped'))) return null;
    out.track = { phase: t.phase, cur: t.cur, from: tok(t.from) ? t.from : null, since: num(t.since) || 0, firstLegSec: num(t.firstLegSec), firstFor: tok(t.firstFor) ? t.firstFor : null, firstFixed: t.firstFixed === true, status: { ...st }, history: [] };
  }
  return out;
}

function decide({ owner, body, headers, rows, now }) {
  const b = body && typeof body === 'object' ? body : {};
  const h = headers || {};
  const at = {};
  for (const r of rows) if (r && r.rid) at[r.rid] = r;

  if (owner) {
    if (h['cf-ray'] || h['cf-connecting-ip'] || h['x-forwarded-for']) return no('not found');
    if (sha256(String(h['x-carol-key'] || '')) !== KEY_HASH) return no('not found');
    if (b.a === 'all') return say({ ok: true, rows: rows.filter((r) => r && r.rid).map((r) => (r.rid === 'list' ? row(r.rid, { ver: r.ver, at: r.at }) : row(r.rid, r))) });
    const rid = b.row && b.row.rid;
    if (typeof rid !== 'string' || !/^(access|list|lead|r:[0-9a-f]{64})$/.test(rid)) return no('bad row');
    if (b.a === 'set') return say({ ok: true }, 'set', row(rid, b.row));
    if (b.a === 'del') return say({ ok: true }, 'del', row(rid));
    return no('not found');
  }

  if (now > END) return say({ ok: true, state: 'over' });
  if (JSON.stringify(b).length > 60000) return no('too large');
  if (typeof b.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(b.secret)) return no('bad request');
  const hash = sha256(b.secret);
  const rid = 'r:' + hash;
  const mine = at[rid];
  const access = at.access || row('access', { state: 'open' });
  const inside = !!access.hash && access.hash === hash;

  if (b.a === 'put') {
    if (!inside) return no('no access');
    const lead = cleanLead(b.data);
    return lead ? say({ ok: true, state: 'approved' }, 'set', row('lead', { hash, at: now, body: JSON.stringify(lead) })) : no('bad request');
  }
  if (b.a !== 'ask' && b.a !== 'get') return no('bad request');

  if (inside) {
    const list = at.list;
    const reply = { ok: true, state: 'approved', ver: list ? Number(list.ver) : 0 };
    if (list && Number(b.have) !== Number(list.ver)) reply.list = JSON.parse(list.body);
    if (b.first === true && at.lead && at.lead.body) reply.lead = JSON.parse(at.lead.body);
    return say(reply);
  }
  if (access.state === 'locked') return say({ ok: true, state: mine && mine.state === 'removed' ? 'removed' : 'closed' });
  if (b.a === 'get') return say(mine ? { ok: true, state: mine.state, code: mine.code } : { ok: true, state: 'none' });

  if (mine && mine.state === 'waiting') return say({ ok: true, state: 'waiting', code: mine.code });
  const name = String(b.name == null ? '' : b.name).slice(0, 200).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return no('name');
  const ip = h['cf-connecting-ip'] ? sha256(KEY_HASH + h['cf-connecting-ip']).slice(0, 16) : '';
  const asks = Object.values(at).filter((r) => r.rid.startsWith('r:'));
  const waiting = asks.filter((r) => r.state === 'waiting');
  if (waiting.length >= 10 || asks.length >= 100 || asks.filter((r) => now - r.at < 3600e3).length >= 30 || (ip && waiting.filter((r) => r.ip === ip).length >= 3)) return no('busy');
  const code = String(1000 + (parseInt(hash.slice(0, 8), 16) % 9000));
  return say({ ok: true, state: 'waiting', code }, 'set', row(rid, { hash, name, code, state: 'waiting', at: now, ip }));
}
// n8n part
