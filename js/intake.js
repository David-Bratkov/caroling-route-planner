// "Upload image" on the plan screen: pick a screenshot or photo, read it in the browser
// (Tesseract.js, loaded only when an image is chosen), show the addresses found, add them.
// Several addresses in the address box (event carol:paste-text) use the same sheet.
import { PRIVATE } from './config.js';
import { extractAddresses, isCodeLink } from './extract.js';
import { addHouses, setAddressBox } from './app.js';
import { el, openDialog, toast } from './ui.js';

const TESSERACT = new URL('../vendor/tesseract-5.1.1', import.meta.url).href; // our own copy: nothing about a picture leaves the phone

const byId = (id) => document.getElementById(id);
if (byId('upload-image') && byId('found-dlg')) init();

const fmt12 = (hhmm) => {
  const [hh, mm] = hhmm.split(':').map(Number);
  return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
};
const timeLabel = (t) => [t.earliest && `after ${fmt12(t.earliest)}`, t.latest && `by ${fmt12(t.latest)}`].filter(Boolean).join(', ');

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Addresses in the text: the self-hosted server asks AI, everywhere else the built-in parser. */
async function findHouses(text) {
  const aiUrl = PRIVATE ? new URL('../api/parse', import.meta.url) : null;
  if (aiUrl && text.trim().length >= 8) {
    try {
      const r = await fetch(aiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 8000) }), signal: AbortSignal.timeout(25000) });
      const houses = r.ok ? (await r.json()).houses || [] : [];
      if (houses.length) return houses.map((x) => ({ address: x.address, name: x.name || '', earliest: x.earliest || '', latest: x.latest || '', ...(x.keepLast ? { keepLast: true } : {}) }));
    } catch { /* fall back to the built-in parser */ }
  }
  return extractAddresses(text).map((f) => ({ address: f.text, name: f.name || '', earliest: f.time?.earliest || '', latest: f.time?.latest || '', ...(f.keepLast ? { keepLast: true } : {}) }));
}

function init() {
  const file = byId('image-file'), dlg = byId('found-dlg'), title = byId('found-h');
  const progress = byId('found-progress'), list = byId('found-list'), addBtn = byId('found-add'), retry = byId('found-retry');
  let items = [];
  let job = 0; // a newer job, or closing the sheet, drops an older one
  let adding = false;
  let fromBox = false; // the text is still in the address box, until its houses are added

  function busy(text, pct) {
    title.textContent = text;
    progress.hidden = false;
    if (pct == null) progress.removeAttribute('value'); else progress.value = pct;
    list.replaceChildren();
    addBtn.hidden = retry.hidden = true;
    if (!dlg.open) openDialog(dlg);
  }

  function show(heading, canRetry = false) {
    title.textContent = heading;
    progress.hidden = true;
    retry.hidden = !canRetry;
    list.replaceChildren(...items.map((it) => {
      const input = el('input', { type: 'text', autocomplete: 'off', 'aria-label': 'Address' });
      input.value = it.address;
      input.addEventListener('input', () => { it.address = input.value; sync(); });
      const remove = el('button', { type: 'button', class: 'btn btn-ghost icon-btn', 'aria-label': `Remove ${it.address}` }, '\u00d7');
      const note = [it.name, timeLabel(it)].filter(Boolean).join(', ');
      const li = el('li', {}, el('div', { class: 'found-main' }, note ? el('span', { class: 'found-note' }, note) : '', input), remove);
      remove.addEventListener('click', () => { items = items.filter((x) => x !== it); li.remove(); sync(); if (!items.length) dlg.close(); });
      return li;
    }));
    sync();
    if (!dlg.open) openDialog(dlg);
  }

  function sync() {
    const n = items.filter((x) => x.address.trim()).length;
    addBtn.hidden = !n;
    addBtn.textContent = items.some((x) => x.anyway && x.anyway === x.address) ? 'Add anyway' : `Add ${plural(n, 'house')}`;
  }

  async function readText(text, my) {
    const found = await findHouses(text);
    if (my !== job) return;
    items = found;
    show(items.length ? `Found ${plural(items.length, 'house')}` : 'No addresses found', !items.length);
  }

  async function readImages(files) {
    const imgs = [...files].filter((f) => f.type.startsWith('image/'));
    if (!imgs.length || adding) return;
    const my = ++job;
    fromBox = false;
    const label = imgs.length > 1 ? 'Reading images' : 'Reading image';
    busy(label, 0);
    try {
      const texts = [];
      for (let k = 0; k < imgs.length; k++) {
        texts.push(await ocr(imgs[k], (_, p) => { if (my === job) progress.value = Math.round(((k + p) / imgs.length) * 100); }));
        if (my !== job) return;
      }
      busy(label);
      await readText(texts.join('\n\n'), my);
    } catch (e) {
      console.warn('Image reading failed', e);
      if (my !== job) return;
      items = [];
      show('Could not read that image', true);
    }
  }

  const pick = () => file.click();
  byId('upload-image').addEventListener('click', pick);
  retry.addEventListener('click', pick);
  file.addEventListener('change', () => { const fs = [...file.files]; file.value = ''; readImages(fs); });
  dlg.addEventListener('close', () => { if (!adding) job++; });
  document.addEventListener('carol:paste-text', (e) => { if (adding) return; const my = ++job; fromBox = true; busy('Finding addresses'); readText(e.detail || '', my); });
  // An image can also be pasted or dropped anywhere on the plan screen (computers).
  const onPlan = () => document.body.dataset.view === 'admin';
  document.addEventListener('paste', (e) => {
    const fs = [...(e.clipboardData?.files || [])];
    if (onPlan() && fs.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); readImages(fs); }
  });
  document.addEventListener('dragover', (e) => { if (onPlan() && [...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => { if (onPlan() && e.dataTransfer?.files?.length) { e.preventDefault(); readImages(e.dataTransfer.files); } });

  addBtn.addEventListener('click', async () => {
    const chosen = items.filter((x) => x.address.trim());
    if (!chosen.length || adding) return;
    for (const x of chosen) x.anyway = x.anyway === x.address; // an edited address is checked again
    adding = true;
    busy(`Adding ${plural(chosen.length, 'house')}`, 0);
    let res;
    try {
      res = await addHouses(chosen, (i, n) => { progress.value = Math.round((i / n) * 100); });
    } catch (e) { console.warn('Adding houses failed', e); res = { added: [], failed: chosen, already: [] }; }
    adding = false;
    items = res.failed;
    if (fromBox && !res.busy) setAddressBox(items.map((x) => [x.name, x.address].filter(Boolean).join(' ')).join('\n'));
    const n = (res.already || []).length;
    const had = n ? `${n === 1 ? res.already[0].name || res.already[0].address : plural(n, 'house')} ${n === 1 ? 'is' : 'are'} already on the list. ` : '';
    if (res.busy) { show('Still adding other houses, try again'); return; }
    const orderNote = res.ordered ? 'Order set from your list. ' : '';
    const done = res.added.length ? `Added ${plural(res.added.length, 'house')}. ` : '';
    const isLink = (x) => /^https?:/i.test(x.address);
    const names = (list) => list.map((x) => x.name || (isLink(x) ? 'a map link' : x.address)).join(', ');
    if (items.length) {
      const maybe = items.filter((x) => x.maybe), lost = items.filter((x) => !x.maybe);
      show([orderNote + done + had, lost.length && (lost.every(isLink) ? `${lost.length === 1 ? 'One map link has' : `${lost.length} map links have`} no address the app can read. ${lost.some((x) => isCodeLink(x.address)) ? 'Google left the address out of it. ' : ''}Type the street address here instead, or remove it. ` : `Not found: ${names(lost)}. Check the number and street. `), maybe.length && `Maybe already on the list: ${names(maybe)}. Check the address.`].filter(Boolean).join('').trim());
      return;
    }
    const msg = [had.replace(/\.\s*$/, ''), res.added.length ? `Added ${plural(res.added.length, 'house')}` : '', res.ordered ? 'Order set from your list' : ''].filter(Boolean).join('. ');
    dlg.close();
    toast(msg, had || res.ordered ? { ms: 7000 } : {});
  });
}

// ---------------------------------------------------------------- OCR
let tessLoad = null;
let workerP = null;

function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tessLoad ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `${TESSERACT}/tesseract.min.js`;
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
    workerPath: `${TESSERACT}/worker.min.js`, corePath: TESSERACT, langPath: TESSERACT,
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
