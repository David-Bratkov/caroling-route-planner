# Carol Route on the church server (docker-01)

One small container on port 8091, for https://carol.rfgce.org:
- `/live/` the live status: phones following the carolers get the current house from here;
- everything else: the pages, as plain files. `PAGES=off` in `.env` turns them off (404) and leaves only `/live/`.

There is no Docker where this is written: GitHub builds and tests every image (see Automatic updates).

## Run

Copy `Dockerfile` and `docker-compose.yml` to `/root/carol-route/`. Put the commit you were given in `.env`:

    COMMIT=<full 40 character commit SHA of github.com/David-Bratkov/caroling-route-planner>
    PAGES=on

    cd /root/carol-route && docker compose up -d --build

The build downloads that one commit, takes only the site files named in `build.mjs`, and tags the image
`carol-route:<commit>`. Caddy:

    carol.rfgce.org {
        reverse_proxy 10.10.10.21:8091 {
            flush_interval -1
        }
    }

No read timeout and no caching in Caddy; text files are already compressed. If Caddy writes an access log,
leave this site out of it. Caddy's own `X-Forwarded-For` is used for the limits, in memory only.
Port 8091 should be reachable only from Caddy. The clock of docker-01 must be right (within a minute).

## Check

    docker compose ps                                              # healthy
    curl -s https://carol.rfgce.org/live/health                    # {"ok":true,"commit":"<the commit in .env>"}
    curl -s -o /dev/null -w '%{http_code}\n' https://carol.rfgce.org/            # 200 (404 with PAGES=off)
    curl -s -o /dev/null -w '%{http_code}\n' https://carol.rfgce.org/CLAUDE.md   # 404
    curl -s -X POST https://carol.rfgce.org/live/write -d '{}'     # {"ok":false,"error":"bad request"}
    curl -sN --max-time 40 https://carol.rfgce.org/live/stream/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
                                                                   # {"message":null} at once, a ping every 15 seconds

## Automatic updates

Push to `main` -> GitHub runs the unit tests (`.github/workflows/release.yml`) -> if they pass, the
branch `release` moves to that commit -> `update.sh` on docker-01, run by cron every minute, takes it ->
open pages reload by themselves. Separately and never blocking the release, `.github/workflows/image-check.yml`
builds the image and runs `ci-test.sh` and the updater tests with real Docker; a red run there means the
current release is suspect.

**Whoever can push to `main` can run code in this container and in its image build.** That is all they can
reach: nothing from the repo runs on the host, and `update.sh`, `Dockerfile`, `docker-compose.yml` and `.env`
(except COMMIT) are never updated from the repo. Changes to those are copied by hand, after reading them.

Install, as root (needs `git`; `wget`, `flock` and `timeout` are part of Alpine):

    cp update.sh /root/carol-route/update.sh && chmod 700 /root/carol-route/update.sh
    /root/carol-route/update.sh; cat /root/carol-route/update/log     # nothing or one line
    echo '* * * * * /root/carol-route/update.sh' >> /etc/crontabs/root   # and crond must be running

- It takes only a full commit of this repo's `release` that comes after the running one. The new image is first
  tested in a container of its own (`127.0.0.1:18091`, throwaway state), then swapped in and tested again. If
  that fails, the old one comes back and that commit is never tried again. A failed build is tried 3 times,
  5 minutes apart. The next push is a new chance.
- **Never during a run.** It asks `/live/run`, which answers only inside the container: "yes" from the leader's
  first update until he finishes or ends the run, at most 90 minutes after his last update. Without a clear "no"
  it waits.
- Pause: `touch /root/carol-route/update/pause`, delete the file to go on. Off for good: remove the cron line.
- Log: `update/log` (short), `update/build.log` (the last build). `update/failed` lists refused commits.
- By hand: `update.sh now` (does not ask about a run, tries failed ones again), `update.sh try <branch>` (a test
  branch of the repo), `update.sh rollback <full commit>` (an image still here, and it stays there until the
  next push).
- It keeps the last 3 images and deletes only `carol-route:<commit>` by exact name. Docker's own build cache is
  not touched.
- David's host page says whether the church runs the newest version.

Stop: `docker compose down` (updates then leave it alone). Phones that have the caroling page open go to the
encrypted backup within seconds.

### Open pages

`build.mjs` gives every page a version made from the site's files. Pages look at `/version.json` every 30
seconds and reload once per version, up to 25 seconds apart, after checking that the new page loads. They wait
while someone types, has something unsaved or open, or leads a run (`js/reload.js`).

## How it is locked down

- Base image pinned by digest, no packages installed, nothing fetched when it runs.
- User `node` (not root), read-only filesystem, no capabilities, no new privileges,
  `restart: unless-stopped`, health check on `/live/health`.
- No memory or process limit in the compose file: docker-01 has no cgroup controllers and would not start
  a container that sets one. Node itself is held to a 64 MB heap (about 70 MB in all with 300 phones), and
  the limits further down cap connections and message sizes.
- Only files on the list made at build time can be served. No .git, notes, tests or server code.
- No secret in the image, in `.env` or on docker-01.

## What it knows and keeps

Nothing readable. The status is encrypted on the leader's phone with a key made from the code in the
caroling link, and that code never comes here: the carolers' link is `https://carol.rfgce.org/2026#<code>`,
and browsers never send what is after the `#`. The topic in the path is a one-way hash of the code.
It keeps only the newest status of a run (at most 5 runs, 12 hours), in memory and in `/state/last.json`
on the Docker volume `state` (mode 0600). After a restart it reads that file and goes on; phones
reconnect by themselves. If the file is lost, phones use the backup until the leader's next update.
Next to the encrypted message it knows only whether the run is over, so an update does not interrupt one.
It logs one line at start, never addresses, codes, passes or IPs.

## Who can write

David's server signs a pass for the phone he approved, tied to one topic. This service checks it with
`public-key.pem`, which comes with the repo. The private key is only on David's server, so **nothing
secret has to be moved to docker-01**, by chat or otherwise.

- A pass counts for 2 minutes and the phone gets a new one for every update. A removed leader gets no
  new one, so he is out within 2 minutes.
- David's server down: this service checks that itself (it posts a fixed, empty question to `HOME_URL`,
  only for a genuine pass older than 2 minutes). Then a pass up to 3 hours old counts, so a run goes on.
  Meanwhile nobody can be approved or removed, and a phone without a pass uses the backup.
- Reading never needs David's server.

Limits: 16 KB a message, 60 writes and 3000 reads a minute and 200 open streams per network address,
600 streams in all.

## The carolers' link

`/2026` is the caroling page. The word is `WORD` in `js/config.js`, read when the image is built. The page
takes the code from after the `#`; without it (or with a cut-off one) it only says the next house is not selected yet. `/` goes there too,
except on the approved leader's phone.
The clean names `/lead`, `/helper`, `/signup` and `/qr` work too. Unknown names give a plain 404 page.

## Caching

- Pages, scripts and styles: `Cache-Control: no-cache` with an ETag. Phones ask on every load and get a
  short "304 not changed", or the new file at once. A fix is there at the next reload.
- `vendor/`: a year, because the version is in the name. The text reader (about 7 MB) is loaded only
  when someone uses Upload image.
- `/live/`: `no-store`.
