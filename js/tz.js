// Every time in Carol Route is shown and entered in Pacific time (America/Los_Angeles,
// PST in winter, PDT in summer), whatever time zone the phone is set to.
export const TZ = 'America/Los_Angeles';

const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** "7:05 PM" in Pacific time. */
export const fmtTime = (ms) => timeFmt.format(new Date(ms));

function parts(ms) {
  const o = {};
  for (const p of partsFmt.formatToParts(new Date(ms))) o[p.type] = p.value;
  return o;
}

/** Today's date in Pacific time as "YYYY-MM-DD". */
export function pacificToday(now = Date.now()) {
  const p = parts(now);
  return `${p.year}-${p.month}-${p.day}`;
}

/** "HH:MM" on a Pacific date ("YYYY-MM-DD", default today) -> epoch ms. Handles PST/PDT. */
export function pacificTimeToMs(hhmm, dateISO = pacificToday()) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const [y, mo, d] = dateISO.split('-').map(Number);
  if (![h, m, y, mo, d].every(Number.isFinite)) return NaN;
  const guess = Date.UTC(y, mo - 1, d, h, m);
  // Offset of Pacific time at that instant (negative hours), applied twice to settle DST edges.
  const off = (ms) => { const p = parts(ms); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms; };
  let t = guess - off(guess);
  t = guess - off(t);
  return t;
}

/** epoch ms -> "HH:MM" (24h) in Pacific time, for time inputs. */
export function msToPacificHHMM(ms) {
  const p = parts(ms);
  return `${p.hour}:${p.minute}`;
}
