// The first thing index.html runs: the planner is only for the approved leader's phone (and David's own
// copy). Everyone else gets the caroling page, which only shows. Phones join as the leader at /lead.
import { PRIVATE } from './config.js';
import { readAccess } from './access.js';
import { toCaroling } from './ui.js';

const TRIES = 'carolroute.tries';
const me = readAccess();
if (PRIVATE || window.CAROL_VIEW || (me && me.state === 'approved')) {
  document.documentElement.classList.remove('deciding'); // until here the page stays blank: no flash of the wrong one
  document.title = 'Leader: plan the route (Carol Route)';
  import('./app.js').then(() => sessionStorage.removeItem(TRIES)).catch((e) => { // the server was just being updated: try again
    console.error(e);
    const n = Number(sessionStorage.getItem(TRIES)) || 0;
    if (n < 10) { sessionStorage.setItem(TRIES, n + 1); setTimeout(() => location.reload(), 3000); }
  });
} else toCaroling();
