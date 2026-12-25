// The "Read sign-ups" code node of carol_leader: the church sign-ups (table carol_signups, only read here)
// for the approved leader (Decide op "signups"). Known fields only, oldest first, at most the newest 500.
function signupsReply(rows) {
  const tidy = (v, max) => String(v == null ? '' : v).slice(0, 1000).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const hhmm = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '');
  const coord = (v, lim) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= lim ? Number(v) : null);
  const signups = rows.filter((r) => r && Number.isInteger(Number(r.id)) && Number(r.id) > 0).sort((a, b) => a.id - b.id).slice(-500).map((r) => ({
    id: Number(r.id), household: tidy(r.household, 80), address: tidy(r.address, 200), lat: coord(r.lat, 90), lng: coord(r.lng, 180),
    ready_from: hhmm(r.ready_from), no_after: hhmm(r.no_after), phone: tidy(r.phone, 30), created: tidy(r.created || r.createdAt, 40),
  }));
  return { ok: true, state: 'approved', signups };
}
// n8n part

return [{ json: signupsReply($input.all().map((i) => i.json)) }];
