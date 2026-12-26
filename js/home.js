// The first thing index.html runs: the planner is only for the approved leader's phone (and David's own
// copy). An approved run helper's phone opens its run-only page. Everyone else gets the caroling page,
// which only shows. Phones join as the leader at /lead, or as the run helper at /lead?run.
import { PRIVATE } from './config.js';
import { readAccess, readRunAccess } from './access.js';
import { toCaroling } from './ui.js';

const TRIES = 'carolroute.tries';
const me = readAccess();
const run = readRunAccess();
if (PRIVATE || window.CAROL_VIEW || (me && me.state === 'approved')) {
  document.title = 'Leader: plan the route (Carol Route)';
  // Hidden until the buttons work: no flash of the wrong page, no tap that does nothing. index.html shows it after 3 seconds anyway.
  const show = () => document.documentElement.classList.remove('deciding');
  import('./app.js').then(() => { show(); sessionStorage.removeItem(TRIES); }).catch((e) => { // the server was just being updated: try again once it answers
    console.error(e);
    show();
    const n = Number(sessionStorage.getItem(TRIES)) || 0;
    if (n >= 10) return;
    sessionStorage.setItem(TRIES, n + 1);
    setInterval(() => fetch('js/app.js', { cache: 'no-store' }).then((r) => { if (r.ok) location.reload(); }).catch(() => {}), 3000);
  });
} else if (run && run.state === 'approved') location.replace('./helper.html');
else toCaroling();
