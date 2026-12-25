// The leader's way in (lead.html): type a name, ask, wait for David. Once this phone is approved the
// planner itself (index.html) opens, now and every time this link is opened again.
import { ENDED, call, newSecret, readAccess, saveAccess } from './access.js';
import { $ } from './ui.js';

const PLANNER = './';
let me = readAccess();
let timer = null;
let fails = 0;
let asking = false;

function show(id) { for (const x of ['ask', 'wait']) $('#' + x).hidden = x !== id; }
const keep = (more) => { me = { ...me, ...more }; if (!saveAccess(me)) $('#ask-error').textContent = 'This browser cannot remember you. Turn off private browsing and try again.'; };

function showAsk(state) {
  clearTimeout(timer);
  $('#ask-say').textContent = ENDED[state] || 'Type your name and ask to join. David lets you in, then you add and arrange the houses.';
  if (!$('#ask-name').value && me) $('#ask-name').value = me.name || '';
  show('ask');
}

function handle(d) {
  if (d.state === 'approved') { keep({ state: 'approved', said: '' }); location.replace(PLANNER); return; }
  if (d.state === 'waiting') {
    keep({ state: 'waiting', code: d.code, said: '' });
    $('#wait-code').textContent = d.code;
    $('#wait-hint').textContent = 'David sees the same code. You can close this page and come back.';
    show('wait');
    clearTimeout(timer);
    timer = setTimeout(check, 4000);
    return;
  }
  keep({ state: 'new', said: ENDED[d.state] ? d.state : '' });
  showAsk(d.state);
}

async function check() {
  if (!me || me.state !== 'waiting' || document.hidden) return;
  try {
    const d = await call({ a: 'status', secret: me.secret }, { signal: AbortSignal.timeout(15000) });
    if (!d.ok) throw new Error(d.error);
    fails = 0;
    handle(d);
  } catch {
    $('#wait-hint').textContent = 'No connection. Still trying.';
    clearTimeout(timer);
    timer = setTimeout(check, Math.min(30000, 4000 * ++fails));
  }
}

async function onAsk(e) {
  e.preventDefault();
  if (asking) return;
  const name = $('#ask-name').value.replace(/\s+/g, ' ').trim();
  const err = $('#ask-error');
  err.textContent = '';
  if (!name) { err.textContent = 'Type your name first.'; $('#ask-name').focus(); return; }
  asking = true;
  $('#ask-btn').textContent = 'Asking';
  keep({ secret: (me && me.secret) || newSecret(), name, state: 'new' });
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const d = await call({ a: 'ask', name, secret: me.secret }, { signal: AbortSignal.timeout(15000) });
    if (d.ok) handle(d);
    else err.textContent = d.error === 'busy' ? 'Too many people are asking right now. Tell David, then try again.' : 'That did not work. Try again.';
  } catch { err.textContent = 'No connection. Try again.'; }
  asking = false;
  $('#ask-btn').textContent = 'Ask to join';
}

$('#ask').addEventListener('submit', onAsk);
document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
addEventListener('online', check);
if (me && me.state === 'approved') location.replace(PLANNER);
else if (me && me.state === 'waiting') { $('#wait-code').textContent = me.code || ''; show('wait'); check(); } else showAsk(me && me.said);
