# Carol Route on the church server (docker-01)

One small container on port 8091, for https://carol.rfgce.org:
- `/live/` the live status: phones following the carolers get the current house from here;
- everything else: the pages, as plain files. `PAGES=off` in `.env` turns them off (404) and leaves only `/live/`.

There is no Docker where this is written: changes are tested with plain Node 22 and first built on
docker-01, where it has run since 2026-12-25. Check every new image as described below.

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

## Update and roll back

Update: put the new commit in `.env`, then `docker compose up -d --build`. Older images stay.
Roll back: put the previous commit in `.env`, then `docker compose up -d` (no build, the image is there).
Stop: `docker compose down`. Phones that have the caroling page open go to the encrypted backup within
seconds.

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
The clean names `/lead`, `/signup` and `/qr` work too. Unknown names give a plain 404 page.

## Caching

- Pages, scripts and styles: `Cache-Control: no-cache` with an ETag. Phones ask on every load and get a
  short "304 not changed", or the new file at once. A fix is there at the next reload.
- `vendor/`: a year, because the version is in the name. The text reader (about 7 MB) is loaded only
  when someone uses Upload image.
- `/live/`: `no-store`.
