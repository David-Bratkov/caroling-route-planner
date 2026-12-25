// Household / TV screen. Shows only what live.js publishes: no addresses, never the full route.
import { subscribe, viewForHousehold, viewForPublic } from './live.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const channel = params.get('c');
const token = params.get('h');

let last = null;

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function render() {
  const s = last;
  $('d-route').textContent = s && s.routeName ? s.routeName : '';
  if (token) {
    const v = viewForHousehold(s, token);
    $('display').dataset.tone = v.tone;
    $('d-headline').textContent = v.headline;
    $('d-detail').textContent = v.detail;
  } else {
    const v = viewForPublic(s);
    $('display').dataset.tone = s ? (s.state === 'at-stop' ? 'here' : s.state === 'finished' ? 'done' : s.state === 'traveling' ? 'coming' : 'idle') : 'waiting';
    $('d-headline').textContent = v.headline;
    const eta = v.state === 'traveling' ? v.currentEtaMinutes : v.nextEtaMinutes;
    $('d-detail').textContent = eta ? `${v.state === 'traveling' ? 'Arriving' : 'Next stop'} in about ${eta} minute${eta === 1 ? '' : 's'}.` : (s ? '' : 'This page updates by itself. Keep it open.');
    $('d-public').hidden = !s || s.state === 'finished' || s.state === 'not-started';
    $('d-cur-label').textContent = v.state === 'traveling' ? 'On the way to' : 'Singing for';
    $('d-current').textContent = v.current || 'None';
    $('d-next').textContent = v.next || 'None';
  }
  $('d-updated').textContent = s ? `Updated ${ago(s.updatedAt)}` : '';
}

function setChan(state) {
  const text = { live: 'Live', polling: 'Live (slow mode)', connecting: 'Connecting...', offline: 'Offline, retrying' }[state] || state;
  const el = $('d-chan');
  el.dataset.state = state === 'polling' ? 'live' : state;
  el.querySelector('.chan-text').textContent = text;
}

// Keep the screen awake (TVs, phones propped on a windowsill).
let lock = null;
async function wake() {
  if (!('wakeLock' in navigator) || document.hidden || lock) return;
  try {
    lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { lock = null; });
  } catch { lock = null; }
}

if (!channel) {
  $('d-headline').textContent = 'This link is missing its code';
  $('d-detail').textContent = 'Ask the organizer to send the link again.';
  setChan('offline');
} else {
  try {
    subscribe(channel, (s) => { last = s; render(); }, { onState: setChan });
  } catch {
    $('d-headline').textContent = 'This link does not look right';
    $('d-detail').textContent = 'Ask the organizer to send the link again.';
  }
  render();
  setInterval(render, 15000); // keep ETA minutes and "updated" fresh
  wake();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { wake(); render(); } });
}
