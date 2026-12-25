// The two public addresses of the app, one setting each.

/** Where the pages live, with the slash at the end. A new address also has to be allowed in the
    n8n workflows carol_leader and carol sign-up before it is changed here. */
export const SITE = 'https://david-bratkov.github.io/caroling-route-planner/';

/** Only David's own copy (his tailnet, or this computer) has the server features and the host pages.
    Every other address, whichever it is, is the public site. */
export const PRIVATE = /\.ts\.net$|^(localhost|127\.0\.0\.1)$/i.test(globalThis.location ? location.hostname : '');

/** Our own live status service (live/server.mjs), no slash at the end.
    '' = off: only the encrypted backup is used. On the church server: 'https://carol.rfgce.org/live' */
export const LIVE_SERVICE = '';
