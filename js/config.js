// The two public addresses of the app, one setting each.

/** Where the pages live, with the slash at the end. A new address also has to be allowed in the
    n8n workflows carol_leader and carol sign-up before it is changed here. */
export const SITE = 'https://carol.rfgce.org/';

/** The word in the carolers' link: SITE + WORD + '#' + the code. The code stays after the #, so it never
    reaches a server. The church server reads this word when its image is built (live/build.mjs). */
export const WORD = '2026';

/** Only David's own copy (his tailnet, or this computer) has the server features and the host pages.
    Every other address, whichever it is, is the public site. */
export const PRIVATE = /\.ts\.net$|^(localhost|127\.0\.0\.1)$/i.test(globalThis.location ? location.hostname : '');

/** Our own live status service (live/server.mjs), no slash at the end.
    '' = off: only the encrypted backup is used. */
export const LIVE_SERVICE = 'https://carol.rfgce.org/live';
