// The leader's way in (lead.html): type a name, ask, wait for David. Once this phone is approved the
// planner itself (index.html) opens, now and every time this link is opened again. The run helper uses
// the same page at /lead?run: once approved, the run-only page (helper.html) opens instead.
import { ENDED, call, joinSecret, newSecret, readAccess, readRunAccess, saveAccess, saveRunAccess } from './access.js';
import { $, toCaroling } from './ui.js';
import { holdReload } from './reload.js';

const RUN = new URLSearchParams(location.search).has('run');
const PLANNER = RUN ? './helper.html' : './';
const readMine = RUN ? readRunAccess : readAccess;
const saveMine = RUN ? saveRunAccess : saveAccess;
const ROLE = RUN ? { role: 'run' } : {};
let me = null;
let timer = null;
let fails = 0;
let asking = false;
let shown = '';
holdReload(() => asking);

function show(id) {
  shown = id;
  document.title = RUN ? 'Run helper: ask to join (Carol Route)' : 'Leader: ask to join (Carol Route)';
  for (const x of ['ask', 'wait']) $('#' + x).hidden = x !== id;
  document.documentElement.classList.remove('deciding');
}
function later(ms) { clearTimeout(timer); timer = setTimeout(check, ms); }
const ask = (body) => call(body, { signal: AbortSignal.timeout(15000) });

/** Is this phone in already, maybe through another tab? Then nothing here may write over that. */
function isIn() {
  me = readMine() || me;
  if (!me || me.state !== 'approved') return false;
  clearTimeout(timer);
  location.replace(PLANNER);
  return true;
}
function keep(more) {
  if (isIn()) return;
  me = { ...me, ...more };
  if (!saveMine(me)) $('#ask-error').textContent = 'This browser cannot remember you. Turn off private browsing and try again.';
}

function showAsk(state) {
  $('#ask-say').textContent = ENDED[state] || (RUN
    ? 'Type your name and ask to join. David lets you in. Then tap Next house and Undo, pick Go here next, and see the houses and map.'
    : 'Type your name and ask to join. David lets you in, then you add and arrange the houses.');
  if (shown !== 'ask' && !$('#ask-name').value && me) $('#ask-name').value = me.name || '';
  show('ask');
  later(10000); // closes by itself once someone is let in
}

/** The server's answer for this phone's own request. False: it has none that counts. */
function handle(d) {
  if (d.state === 'approved') { keep({ state: 'approved', said: '' }); isIn(); return true; }
  if (d.state !== 'waiting') return false;
  keep({ state: 'waiting', code: d.code, said: '' });
  $('#wait-code').textContent = d.code;
  $('#wait-hint').textContent = 'David sees the same code. You can close this page and come back.';
  show('wait');
  later(4000);
  return true;
}

async function check() {
  clearTimeout(timer);
  if (isIn() || asking || document.hidden) return;
  try {
    const mine = me ? await ask({ a: 'status', secret: me.secret, ...ROLE }) : null;
    if (mine && !mine.ok) throw new Error(mine.error);
    if (asking || (mine && handle(mine))) { fails = 0; return; }
    // Can anyone ask right now? A made-up phone gets "none" only while David has it open.
    const any = await ask({ a: 'status', secret: newSecret(), ...ROLE });
    if (!any.ok || !any.state) throw new Error(any.error);
    fails = 0;
    if (asking || isIn()) return;
    if (any.state !== 'none') { if (me) keep({ state: 'new' }); if (!isIn()) toCaroling(); return; }
    if (me && me.state !== 'new') keep({ state: 'new' });
    showAsk(mine && mine.state);
  } catch {
    fails++;
    if (!shown && fails >= 3) { toCaroling(); return; }
    if (shown === 'wait') $('#wait-hint').textContent = 'No connection. Still trying.';
    later(shown ? Math.min(30000, 4000 * fails) : 1500);
  }
}

async function onAsk(e) {
  e.preventDefault();
  if (asking) return;
  const name = $('#ask-name').value.replace(/\s+/g, ' ').trim();
  const err = $('#ask-error');
  err.textContent = '';
  if (!name) { err.textContent = 'Type your name first.'; $('#ask-name').focus(); return; }
  if (isIn()) return;
  asking = true;
  $('#ask-btn').textContent = 'Asking';
  keep({ secret: (me && me.secret) || newSecret(), name, state: 'new' });
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const d = await ask({ a: 'ask', name, secret: me.secret, ...ROLE });
    if (!d.ok) err.textContent = d.error === 'busy' ? 'Too many people are asking right now. Tell David, then try again.' : 'That did not work. Try again.';
    else if (!handle(d)) { if (d.state === 'closed' || d.state === 'removed' || d.state === 'over') toCaroling(); else err.textContent = 'That did not work. Try again.'; }
  } catch { err.textContent = 'No connection. Try again.'; }
  asking = false;
  $('#ask-btn').textContent = 'Ask to join';
  if (shown === 'ask') later(10000);
}

if (RUN) {
  document.querySelector('.page-role').textContent = 'Run helper: ask to join';
  document.querySelector('#ask h1').textContent = 'Help with the run';
  document.title = 'Run helper: ask to join (Carol Route)';
}
$('#ask').addEventListener('submit', onAsk);
document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
addEventListener('online', check);
addEventListener('storage', isIn);

/** Opened from "Add another leader": the key in the link makes this phone a leader, once the server says it is good. */
async function join(secret, tries = 0) {
  asking = true;
  show('wait');
  $('#wait h1').textContent = 'Joining as a leader';
  $('#wait .lead-say').hidden = $('#wait-code').hidden = true;
  $('#wait-hint').textContent = 'One moment.';
  let d = null;
  try { d = await ask({ a: 'status', secret }); } catch { /* no connection */ }
  if (d && d.ok && d.state === 'approved') {
    if (saveAccess({ secret, name: 'Leader', state: 'approved', said: '' })) { location.replace('./'); return; }
    $('#wait-hint').textContent = 'This browser cannot remember you. Turn off private browsing and open the link again.';
  } else if (d && d.ok) $('#wait-hint').textContent = 'This link does not work any more. Ask the leader for a new one.';
  else { $('#wait-hint').textContent = 'No connection. Still trying.'; setTimeout(join, Math.min(15000, 2000 * (tries + 1)), secret, tries + 1); }
}
const invited = RUN ? '' : joinSecret(location.hash);
if (location.hash) history.replaceState(null, '', location.pathname + location.search); // the key does not stay in the address bar
if (invited) join(invited); else check();
