// Church sign-up form rows -> the planner (self-hosted copy only).
// serve.py's GET /api/signups returns the rows people sent from signup.html (stored in n8n).
// Shows "3 new sign-ups. Add them" above the house list; the button feeds them through the
// existing bulk add (#bulk-text "address | name" lines, then #bulk-go) and applies the times
// the same way intake.js does. Added row ids are remembered on this device so they don't come back.
const SEEN_KEY = 'carol-signups-added';
const API = new URL('../api/signups', import.meta.url);

const onGithub = /github\.io$/.test(location.hostname);
const bulkText = document.getElementById('bulk-text');
const bulkGo = document.getElementById('bulk-go');
const stopList = document.getElementById('stop-list');
const houses = stopList && stopList.closest('.houses');
if (!onGithub && bulkText && bulkGo && houses && !document.getElementById('signups-line')) init();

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
const fmt12 = (hhmm) => {
  const [hh, mm] = hhmm.split(':').map(Number);
  return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
};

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
    if (bulkGo.disabled) { show('A lookup is already running. Try again when it finishes.'); return; }
    const chosen = fresh.slice();
    const lines = chosen.map((x) => { const a = clean(x.address); const n = clean(x.household); return n ? `${a} | ${n}` : a; });
    const prior = bulkText.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const idsBefore = new Set(stopIds());
    bulkText.value = [...prior, ...lines].join('\n');
    btn.disabled = true;
    label.textContent = `Adding ${chosen.length} sign-up${chosen.length > 1 ? 's' : ''}...`;
    msg.textContent = '';
    bulkGo.click();
    await waitEnabled(bulkGo);

    // Which lines went in: the bulk add leaves failed lines in the box.
    const failed = bulkText.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const all = [...prior, ...lines];
    const okIdx = [];
    all.forEach((l, i) => { const j = failed.indexOf(l); if (j >= 0) failed.splice(j, 1); else okIdx.push(i); });
    const addedRows = chosen.filter((_, k) => okIdx.includes(prior.length + k));
    remember(addedRows.map(rowKey));
    fresh = fresh.filter((x) => !addedRows.includes(x));

    // Times: "home from" -> earliest, "please come before" -> latest (fields that exist on the stop).
    const newIds = stopIds().filter((id) => !idsBefore.has(id));
    const missed = [];
    if (newIds.length === okIdx.length) {
      addedRows.forEach((x) => {
        const j = okIdx.indexOf(prior.length + chosen.indexOf(x));
        const id = j >= 0 ? newIds[j] : null;
        const li = id && stopList.querySelector(`li[data-id="${CSS.escape(id)}"]`);
        const want = { earliest: x.ready_from, latest: x.no_after };
        for (const k of ['earliest', 'latest']) {
          if (!HHMM.test(want[k] || '')) continue;
          const input = li && li.querySelector(`input[data-field="${k}"]`);
          if (!input) { if (k === 'latest') missed.push(`${clean(x.address)} (by ${fmt12(want[k])})`); continue; }
          input.value = want[k];
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    } else {
      for (const x of addedRows) if (HHMM.test(x.no_after || '')) missed.push(`${clean(x.address)} (by ${fmt12(x.no_after)})`);
    }
    const notFound = chosen.length - addedRows.length;
    show([
      `Added ${addedRows.length}.`,
      notFound ? `${notFound} not found, left in Add many houses to fix.` : '',
      missed.length ? `Set these times by hand: ${missed.join('; ')}.` : '',
    ].filter(Boolean).join(' '));
  });

  load();
  // Pick up new sign-ups when the planner comes back into view.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !btn.disabled) load(); });
}

function stopIds() {
  return stopList ? [...stopList.querySelectorAll('li[data-id]')].map((li) => li.dataset.id) : [];
}

function waitEnabled(b, maxMs = 10 * 60 * 1000) {
  return new Promise((resolve) => {
    if (!b.disabled) return resolve();
    const done = () => { obs.disconnect(); clearTimeout(timer); resolve(); };
    const obs = new MutationObserver(() => { if (!b.disabled) done(); });
    obs.observe(b, { attributes: true, attributeFilter: ['disabled'] });
    const timer = setTimeout(done, maxMs);
  });
}
