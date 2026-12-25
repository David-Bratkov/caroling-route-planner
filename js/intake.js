// "Find addresses in messages or a screenshot" panel for the admin bulk-add box.
// Builds its own UI above #bulk-text, OCRs images in the browser (Tesseract.js,
// loaded only when an image is chosen), lists what it found as an editable
// checklist, then hands the ticked lines to the existing bulk lookup (#bulk-go).
import { extractAddresses } from './extract.js';

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

const bulkText = document.getElementById('bulk-text');
const bulkGo = document.getElementById('bulk-go');
if (bulkText && bulkGo && !document.getElementById('intake-panel')) init();

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && typeof v !== 'string') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
}

const fmt12 = (hhmm) => {
  const [hh, mm] = hhmm.split(':').map(Number);
  return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
};
const timeLabel = (t) => [t.earliest && `after ${fmt12(t.earliest)}`, t.latest && `by ${fmt12(t.latest)}`].filter(Boolean).join(', ');

function injectStyle() {
  const css = `
#intake-panel{border:1px solid var(--c-border,rgba(127,127,127,.4));border-radius:var(--radius-sm,10px);padding:12px;margin:0 0 14px;color:inherit;font:inherit}
#intake-panel[data-drag]{outline:2px dashed var(--c-focus,currentColor);outline-offset:2px}
#intake-panel h3{font:inherit;font-weight:600;margin:0 0 6px}
#intake-panel .ci-hint{opacity:.8;font-size:.875em;margin:4px 0}
#intake-panel textarea,#intake-panel input[type=text]{font:inherit;font-size:16px;color:inherit;background:var(--c-input-bg,transparent);border:1px solid var(--c-field-border,var(--c-border,rgba(127,127,127,.5)));border-radius:var(--radius-sm,8px);padding:8px 10px;width:100%;box-sizing:border-box;min-height:44px}
#intake-panel .ci-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
#intake-panel .ci-btn{min-height:44px;min-width:44px;cursor:pointer}
#intake-panel .ci-file{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}
#intake-panel .ci-file:focus-visible + label{outline:2px solid var(--c-focus,currentColor);outline-offset:2px}
#intake-panel label.ci-btn{display:inline-flex;align-items:center;justify-content:center}
#intake-panel progress{width:100%;height:8px;accent-color:var(--c-accent,currentColor)}
#intake-panel ul{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:6px}
#intake-panel li{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
#intake-panel li .ci-check{display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:44px;cursor:pointer}
#intake-panel li .ci-check input{width:22px;height:22px;margin:0;accent-color:var(--c-accent,currentColor)}
#intake-panel li input[type=text]{flex:1 1 220px;width:auto}
#intake-panel .ci-tag{font-size:.8em;border:1px solid currentColor;border-radius:999px;padding:1px 8px;opacity:.85;white-space:nowrap}`;
  document.head.append(h('style', { id: 'intake-style' }, css));
}

function init() {
  injectStyle();
  const status = h('p', { class: 'ci-hint', id: 'intake-status', 'aria-live': 'polite' });
  const progress = h('progress', { max: 100, value: 0, hidden: true, 'aria-label': 'Reading screenshot' });
  const paste = h('textarea', { id: 'intake-text', rows: 4, placeholder: 'Paste a text thread here, or paste or drop a screenshot', autocomplete: 'off', spellcheck: false });
  const file = h('input', { type: 'file', id: 'intake-file', class: 'ci-file', accept: 'image/*', multiple: true });
  const list = h('ul', { id: 'intake-list', 'aria-label': 'Addresses found' });
  const addBtn = h('button', { type: 'button', class: 'btn btn-primary ci-btn', id: 'intake-add', hidden: true }, 'Add selected');
  const findBtn = h('button', { type: 'button', class: 'btn ci-btn', id: 'intake-find' }, 'Find addresses');

  const panel = h('div', { id: 'intake-panel', role: 'group', 'aria-labelledby': 'intake-title' },
    h('h3', { id: 'intake-title' }, 'Find addresses in messages'),
    h('label', { for: 'intake-text' }, 'Paste messages'),
    paste,
    h('div', { class: 'ci-row' },
      findBtn,
      file,
      h('label', { for: 'intake-file', class: 'btn ci-btn' }, 'Screenshot'),
    ),
    progress,
    status,
    list,
    h('div', { class: 'ci-row' }, addBtn),
  );
  const anchor = bulkText.closest('.field') || bulkText;
  anchor.parentNode.insertBefore(panel, anchor);

  let items = []; // [{text, kind, time, note, checked}]

  function render() {
    list.innerHTML = '';
    items.forEach((it, i) => {
      const id = `intake-item-${i}`;
      const box = h('input', { type: 'checkbox', checked: it.checked, 'aria-label': `Include ${it.text}`, onchange: (e) => { it.checked = e.target.checked; sync(); } });
      const edit = h('input', { type: 'text', id, value: it.text, 'aria-label': `Address ${i + 1}`, oninput: (e) => { it.text = e.target.value; } });
      list.append(h('li', {},
        h('label', { class: 'ci-check' }, box),
        edit,
        it.kind === 'link' ? h('span', { class: 'ci-tag' }, 'map link') : null,
        it.time ? h('span', { class: 'ci-tag', title: it.note ? `From "${it.note}"` : null }, timeLabel(it.time)) : null,
      ));
    });
    sync();
  }
  function sync() {
    const n = items.filter((x) => x.checked && x.text.trim()).length;
    addBtn.hidden = !items.length;
    addBtn.disabled = !n;
    addBtn.textContent = n ? `Add ${n} selected` : 'Add selected';
  }

  // Self-hosted demo: the server asks DeepSeek to read the text (better with messy chat).
  // On github.io there is no server, so only the built-in parser runs.
  const aiUrl = /github\.io$/.test(location.hostname) ? null : new URL('../api/parse', import.meta.url);
  let aiSeq = 0;
  async function runAI() {
    const text = paste.value.trim();
    if (!aiUrl || text.length < 8) return;
    const seq = ++aiSeq;
    status.textContent = (status.textContent ? status.textContent + ' ' : '') + 'Double-checking with AI…';
    try {
      const r = await fetch(aiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      if (!r.ok || seq !== aiSeq) { if (seq === aiSeq) runExtract(true); return; }
      const houses = (await r.json()).houses || [];
      if (!houses.length) { runExtract(true); return; }
      items = houses.map((x) => {
        const time = (x.earliest || x.latest) ? { ...(x.earliest ? { earliest: x.earliest } : {}), ...(x.latest ? { latest: x.latest } : {}) } : null;
        const kind = /^https?:\/\//.test(x.address) ? 'link' : 'address';
        return { text: x.address, orig: x.address, kind, time, note: x.note || '', name: x.name || '', checked: true };
      });
      render();
      status.textContent = `Found ${items.length} address${items.length > 1 ? 'es' : ''} (checked by AI). Untick or fix any, then add.`;
    } catch { if (seq === aiSeq) runExtract(true); }
  }

  function runExtract(skipAI = false) {
    const found = extractAddresses(paste.value);
    // Keep edits and unticks for items still present.
    const old = new Map(items.map((x) => [x.orig, x]));
    items = found.map((f) => old.get(f.text) || { ...f, orig: f.text, checked: true });
    render();
    status.textContent = paste.value.trim()
      ? (items.length ? `Found ${items.length} address${items.length > 1 ? 'es' : ''}. Untick or fix any, then add.` : 'No addresses found. You can type them straight into the box below.')
      : '';
    if (!skipAI) { clearTimeout(aiTimer); aiTimer = setTimeout(runAI, 900); }
  }

  let t = null, aiTimer = null;
  paste.addEventListener('input', () => { clearTimeout(t); t = setTimeout(runExtract, 350); });
  findBtn.addEventListener('click', () => runExtract());
  // Let the app hand pasted text over (a paste into the main address box with several lines).
  document.addEventListener('carol:paste-text', (e) => { paste.value = e.detail || ''; runExtract(); });

  // ---------------------------------------------------------------- images
  let busy = false;
  async function ocrFiles(files) {
    const imgs = [...files].filter((f) => f && f.type && f.type.startsWith('image/'));
    if (!imgs.length || busy) return;
    busy = true;
    findBtn.disabled = true;
    progress.hidden = false;
    try {
      for (let k = 0; k < imgs.length; k++) {
        const pre = imgs.length > 1 ? `Image ${k + 1} of ${imgs.length}: ` : '';
        const text = await ocr(imgs[k], (label, p) => {
          progress.value = Math.round(p * 100);
          status.textContent = `${pre}${label} ${Math.round(p * 100)}%`;
        });
        paste.value = (paste.value.trim() ? paste.value.trimEnd() + '\n\n' : '') + text.trim();
      }
      runExtract();
    } catch (e) {
      status.textContent = `Could not read the screenshot (${e && e.message ? e.message : 'error'}). Check your connection, or paste the text instead.`;
    } finally {
      busy = false;
      findBtn.disabled = false;
      progress.hidden = true;
      file.value = '';
    }
  }
  file.addEventListener('change', () => ocrFiles(file.files));
  panel.addEventListener('paste', (e) => {
    const fs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (fs.length) { e.preventDefault(); ocrFiles(fs); }
  });
  panel.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); panel.dataset.drag = '1'; }
  });
  panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) delete panel.dataset.drag; });
  panel.addEventListener('drop', (e) => {
    delete panel.dataset.drag;
    if (e.dataTransfer?.files?.length) { e.preventDefault(); ocrFiles(e.dataTransfer.files); }
  });

  // ---------------------------------------------------------------- add
  addBtn.addEventListener('click', async () => {
    const chosen = items.filter((x) => x.checked && x.text.trim());
    if (!chosen.length) return;
    if (bulkGo.disabled) { status.textContent = 'A lookup is already running. Try again when it finishes.'; return; }
    const lines = chosen.map((x) => { const a = x.text.replace(/[|\n]/g, ' ').trim(); const n = (x.name || '').replace(/[|\n]/g, ' ').trim(); return n ? `${a} | ${n}` : a; });
    const prior = bulkText.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const stopList = document.getElementById('stop-list');
    const idsBefore = new Set(stopIds(stopList));
    bulkText.value = [...prior, ...lines].join('\n');
    const sent = new Set(chosen);
    items = items.filter((x) => !sent.has(x));
    render();
    status.textContent = `Sent ${lines.length} to the lookup below.`;
    bulkGo.click();

    // Apply time hints once the bulk lookup finishes, if the stop list has time fields.
    const timed = chosen.filter((x) => x.time);
    if (!timed.length || !stopList) return;
    await waitEnabled(bulkGo);
    const failed = bulkText.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const all = [...prior, ...lines];
    const okIdx = []; // positions in `all` that were added, in order
    all.forEach((l, i) => { const j = failed.indexOf(l); if (j >= 0) failed.splice(j, 1); else okIdx.push(i); });
    const newIds = stopIds(stopList).filter((id) => !idsBefore.has(id));
    if (newIds.length !== okIdx.length) { status.textContent = `Time notes not applied automatically: ${timed.map((x) => `${x.text} (${timeLabel(x.time)})`).join('; ')}.`; return; }
    let applied = 0;
    const missed = [];
    timed.forEach((x) => {
      const j = okIdx.indexOf(prior.length + chosen.indexOf(x));
      const id = j >= 0 ? newIds[j] : null;
      const li = id && stopList.querySelector(`li[data-id="${CSS.escape(id)}"]`);
      let done = false;
      for (const k of ['earliest', 'latest']) {
        if (!x.time[k]) continue;
        const input = li && li.querySelector(`input[data-field="${k}"]`);
        if (!input) continue;
        input.value = x.time[k];
        input.dispatchEvent(new Event('change', { bubbles: true }));
        done = true;
      }
      if (done) applied++; else missed.push(`${x.text} (${timeLabel(x.time)})`);
    });
    status.textContent = (applied ? `Set arrival times on ${applied} house${applied > 1 ? 's' : ''} from the messages.` : '') +
      (missed.length ? ` Set these times by hand: ${missed.join('; ')}.` : '');
  });
}

function stopIds(list) {
  return list ? [...list.querySelectorAll('li[data-id]')].map((li) => li.dataset.id) : [];
}

function waitEnabled(btn, maxMs = 10 * 60 * 1000) {
  return new Promise((resolve) => {
    if (!btn.disabled) return resolve();
    const done = () => { obs.disconnect(); clearTimeout(timer); resolve(); };
    const obs = new MutationObserver(() => { if (!btn.disabled) done(); });
    obs.observe(btn, { attributes: true, attributeFilter: ['disabled'] });
    const timer = setTimeout(done, maxMs);
  });
}

// ---------------------------------------------------------------- OCR
let tessLoad = null;
let workerP = null;

function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tessLoad ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = TESSERACT_URL;
    s.crossOrigin = 'anonymous';
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('OCR library missing')));
    s.onerror = () => { tessLoad = null; reject(new Error('could not load the OCR library')); };
    document.head.append(s);
  });
  return tessLoad;
}

const STATUS_LABEL = {
  'loading tesseract core': 'Loading reader',
  'initializing tesseract': 'Starting reader',
  'loading language traineddata': 'Loading English',
  'initializing api': 'Starting reader',
  'recognizing text': 'Reading text',
};

let onProgress = () => {};
async function getWorker() {
  const T = await loadTesseract();
  workerP ??= T.createWorker('eng', 1, {
    logger: (m) => { if (typeof m.progress === 'number') onProgress(STATUS_LABEL[m.status] || 'Working', m.progress); },
  }).catch((e) => { workerP = null; throw e; });
  return workerP;
}

/** Upscale small images: Tesseract reads phone-sized text much better at 2x. */
async function prepImage(fileOrBlob) {
  try {
    const bmp = await createImageBitmap(fileOrBlob);
    const scale = bmp.width < 1200 ? 2 : 1;
    if (scale === 1) { bmp.close?.(); return fileOrBlob; }
    const c = document.createElement('canvas');
    c.width = bmp.width * scale;
    c.height = bmp.height * scale;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return c;
  } catch {
    return fileOrBlob;
  }
}

async function ocr(fileOrBlob, progress) {
  onProgress = progress;
  progress('Loading reader', 0);
  const worker = await getWorker();
  const img = await prepImage(fileOrBlob);
  const { data } = await worker.recognize(img);
  progress('Reading text', 1);
  return data.text || '';
}
