// Picks out the files the public site needs and prepares them for server.mjs:
//   node build.mjs <repo folder> <empty output folder>
// Anything not named here is left out: .git, CLAUDE.md, TODO.md, tests, docs, serve.py, host/, n8n/.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const [src, out] = process.argv.slice(2).map((x) => resolve(x));
const PAGES = ['index.html', 'helper.html', 'display.html', 'go.html', 'lead.html', 'signup.html', 'qr.html', 'manifest.webmanifest', 'favicon.ico', '404.html'];
const FOLDERS = ['css', 'js', 'vendor', 'icons', 'assets'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.gz': 'application/octet-stream',
};
const files = PAGES.concat(FOLDERS.flatMap((f) => { try { return readdirSync(join(src, f), { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => relative(src, join(x.parentPath, x.name))); } catch { return []; } }))
  .filter((f) => TYPES[extname(f)] && !/(^|\/)\./.test(f) && f !== 'js/view-boot.js' && f !== 'css/view.css').sort(); // the last two belong to David's own page

// Exactly the addresses the pages use. Inline scripts only by their hash.
const policy = (html) => [
  "default-src 'self'",
  `script-src 'self' 'wasm-unsafe-eval' ${[...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ')} https://unpkg.com/leaflet@1.9.4/ https://geocoding.geo.census.gov https://maps.googleapis.com https://maps.gstatic.com`,
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data: blob: https:",
  "connect-src 'self' data: blob: https://n8n.bratkov.digital https://photon.komoot.io https://geocoding.geo.census.gov https://nominatim.openstreetmap.org https://router.project-osrm.org https://valhalla1.openstreetmap.de https://*.googleapis.com wss://broker.hivemq.com:8884 wss://test.mosquitto.org:8081 wss://broker.emqx.io:8084",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'",
  "frame-ancestors 'self' https://server.tailc426bf.ts.net:8946", // David's page shows the caroling page inside
].join('; ');

// The version open pages compare (js/reload.js): changes only when a file phones load changes.
const all = createHash('sha256');
for (const f of files) all.update(f + '\0').update(createHash('sha256').update(readFileSync(join(src, f))).digest());
const version = all.digest('hex').slice(0, 16);
const HEAD = '<meta charset="utf-8">';

const list = {};
for (const f of files) {
  const type = TYPES[extname(f)];
  let body = readFileSync(join(src, f));
  if (extname(f) === '.html' && f !== '404.html') { // the not-found page opens at any address and has nothing to reload
    if (!body.includes(HEAD)) throw new Error('no ' + HEAD + ' in ' + f);
    body = Buffer.from(body.toString().replace(HEAD, `${HEAD}<meta name="carol-version" content="${version}"><script type="module" src="js/reload.js"></script>`));
  }
  mkdirSync(dirname(join(out, 'site', f)), { recursive: true });
  writeFileSync(join(out, 'site', f), body);
  const x = { type, etag: createHash('sha256').update(body).digest('hex').slice(0, 24), size: body.length };
  if (/text|manifest|svg/.test(type)) { const gz = gzipSync(body, { level: 9 }); writeFileSync(join(out, 'site', f + '.gzip'), gz); x.gzip = gz.length; }
  if (extname(f) === '.html') x.policy = policy(body.toString());
  list['/' + f] = x;
}
const { WORD } = await import(pathToFileURL(join(src, 'js/config.js')));
if (!/^[a-z0-9-]{2,30}$/.test(WORD) || list['/' + WORD]) throw new Error('bad WORD in js/config.js');
list['/' + WORD] = { ...list['/display.html'], file: '/display.html' }; // the carolers' link
const now = JSON.stringify({ version });
writeFileSync(join(out, 'site', 'version.json'), now);
list['/version.json'] = { type: 'application/json', etag: version, size: now.length };
writeFileSync(join(out, 'site.json'), JSON.stringify(list));
for (const f of ['server.mjs', 'public-key.pem', 'package.json']) cpSync(join(src, 'live', f), join(out, f));
if (/^[0-9a-f]{40}$/.test(process.env.COMMIT || '')) writeFileSync(join(out, 'commit'), process.env.COMMIT); // shown in /live/health
console.log(`${files.length} files`);
