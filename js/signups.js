// Church sign-up form rows -> the planner (self-hosted copy only).
// serve.py's GET /api/signups returns the rows people sent from signup.html (stored in n8n).
// Shows "3 new sign-ups. Add them" above the house list; the button feeds them through the
// bulk add (addHouses in app.js). Added row ids are remembered on this device so they don't come back.
import { addHouses } from './app.js';

const SEEN_KEY = 'carol-signups-added';
const API = new URL('../api/signups', import.meta.url);

const onGithub = /github\.io$/.test(location.hostname);
const stopList = document.getElementById('stop-list');
const houses = stopList && stopList.closest('.houses');
if (!onGithub && houses && !document.getElementById('signups-line')) init();

function seen() {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]').map(String)); } catch { return new Set(); }
}
function remember(ids) {
  const s = seen();
  for (const id of ids) s.add(String(id));
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...s].slice(-2000))); } catch { /* private mode */ }
}

// Row ids can be reused after rows are deleted, so a row is known by id + created time.
const rowKey = (x) => `${x.id}|${x.created || ''}`;
const clean = (v) => String(v ?? '').replace(/[|\n\r]/g, ' ').replace(/\s+/g, ' ').trim();
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function init() {
  const style = document.createElement('style');
  style.id = 'signups-style';
  style.textContent = '#signups-line{margin:4px 2px 6px;font-size:.95rem;color:var(--c-text)}#signups-line .linklike{color:var(--c-focus);font-weight:600;padding:0 2px;min-height:36px}#signups-line .su-msg{color:var(--c-text-muted)}';
  document.head.append(style);

  const line = document.createElement('p');
  line.id = 'signups-line';
  line.hidden = true;
  line.setAttribute('aria-live', 'polite');
  const label = document.createElement('span');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'linklike';
  btn.textContent = 'Add them';
  const msg = document.createElement('span');
  msg.className = 'su-msg';
  line.append(label, ' ', btn, msg);
  houses.parentNode.insertBefore(line, houses);

  let fresh = [];

  async function load() {
    try {
      const r = await fetch(API, { cache: 'no-store' });
      if (!r.ok) return;
      const rows = (await r.json()).rows || [];
      const done = seen();
      fresh = rows.filter((x) => x && x.id != null && clean(x.address).length >= 5 && !done.has(rowKey(x)));
    } catch { return; }
    show();
  }

  function show(note = '') {
    msg.textContent = note ? ` ${note}` : '';
    if (!fresh.length) {
      label.textContent = '';
      btn.hidden = true;
      line.hidden = !note;
      return;
    }
    label.textContent = `${fresh.length} new sign-up${fresh.length > 1 ? 's' : ''}.`;
    btn.hidden = false;
    btn.disabled = false;
    line.hidden = false;
  }

  btn.addEventListener('click', async () => {
    if (!fresh.length) return;
    const chosen = fresh.map((x) => ({ row: x, address: clean(x.address), name: clean(x.household), latest: HHMM.test(x.no_after || '') ? x.no_after : '' }));
    btn.disabled = true;
    label.textContent = `Adding ${chosen.length} sign-up${chosen.length > 1 ? 's' : ''}...`;
    msg.textContent = '';
    let res;
    try { res = await addHouses(chosen); } catch { res = { added: [], failed: chosen }; }
    if (res.busy) { show('Still adding other houses, try again.'); return; }
    const addedRows = res.added.map((x) => x.row);
    remember(addedRows.map(rowKey));
    fresh = fresh.filter((x) => !addedRows.includes(x));
    const notFound = chosen.length - addedRows.length;
    show([
      `Added ${addedRows.length}.`,
      notFound ? `Not found, type by hand: ${res.failed.map((x) => x.address).join('; ')}.` : '',
    ].filter(Boolean).join(' '));
  });

  load();
  document.addEventListener('carol:list-loaded', () => { if (!btn.disabled) load(); });
  // Pick up new sign-ups when the planner comes back into view.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !btn.disabled) load(); });
}
