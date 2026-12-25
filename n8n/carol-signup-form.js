
// Public form input: validate, keep only known fields, never trust anything else.
let b = $input.first().json.body ?? {};
if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
const txt = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max + 1);
const fail = (error) => [{ json: { valid: false, bot: false, error } }];

if (String(b.website ?? '').trim() !== '') return [{ json: { valid: false, bot: true, error: '' } }];

const household = txt(b.household, 80);
const address = txt(b.address, 200);
const ready_from = String(b.ready_from ?? '').trim();
const no_after = String(b.no_after ?? '').trim();
// Optional, never a reason to refuse: "(360) 555-0123" without the country code, or another country's number as typed (js/phone.js).
const cleanPhone = (v) => {
  const s = String(typeof v === 'string' ? v : '').slice(0, 100).normalize('NFKC').replace(/[^\d\s()+.-]/g, '').replace(/\s+/g, ' ').trim();
  const all = s.replace(/\D/g, '');
  if (/^[\s(]*\+[\s(]*[02-9]/.test(s) && !/^(360|564|503|971|541|253|425|509)\d{7}$/.test(all)) return all.length >= 7 && all.length <= 15 ? ('+' + s.replace(/\+/g, '').trim()).slice(0, 30) : '';
  const d = all.replace(/^1+/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : '';
};
const phone = cleanPhone(b.phone);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

if (household.length > 80) return fail('household');
if (address.length < 5 || address.length > 200) return fail('address');
if (!HHMM.test(ready_from) || !HHMM.test(no_after)) return fail('time');

const num = (v, lim) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) && Math.abs(n) <= lim ? Math.round(n * 1e6) / 1e6 : null; };
let lat = num(b.lat, 90), lng = num(b.lng, 180);
if (lat === null || lng === null) { lat = null; lng = null; }

return [{ json: { valid: true, bot: false, row: { household, address, lat, lng, ready_from, no_after, phone, note: '', created: new Date().toISOString() } } }];
