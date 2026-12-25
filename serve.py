#!/usr/bin/env python3
"""Self-hosted demo server for Carol Route (localhost only; reached via tailscale serve).

Static files from this folder, plus one helper the static site can't do itself:
GET /api/resolve?u=<maps short link> follows the redirect of a Google Maps share
link (maps.app.goo.gl / goo.gl only) and returns {"url": final}.
GET /api/signups returns the church sign-up form rows from n8n (key in data/signups-key.txt).
/api/planner* keeps the planner's list and every earlier version in data/planner/ (see PlannerStore).
"""
import hashlib, json, os, re, sys, threading, time, urllib.parse, urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ALLOWED = {"maps.app.goo.gl", "goo.gl"}
FINAL_OK = ("google.com", "google.", "goo.gl", "apple.com")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def resolve(url):
    opener = urllib.request.build_opener(NoRedirect)
    for _ in range(6):
        host = urllib.parse.urlsplit(url).hostname or ""
        if not any(h in host for h in FINAL_OK):
            raise ValueError("redirected off maps")
        if host not in ALLOWED:
            return url
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "carol-route/1.0"})
        try:
            r = opener.open(req, timeout=8)
            return r.geturl()
        except urllib.error.HTTPError as e:
            loc = e.headers.get("Location")
            if e.code in (301, 302, 303, 307, 308) and loc:
                url = urllib.parse.urljoin(url, loc)
                continue
            raise
    return url


DIRECTORY = ROOT / "data" / "directory.json"


def search_people(q, limit=6):
    """Private church directory (data/directory.json, git-ignored; self-hosted only)."""
    try:
        homes = json.loads(DIRECTORY.read_text())["households"]
    except Exception:  # noqa: BLE001
        return []
    words = [w for w in q.lower().replace(",", " ").split() if w]
    if not words or len(q.strip()) < 2:
        return []
    hits = []
    for h in homes:
        names = " ".join([h["name"], *h["adults"], *h["lasts"]]).lower()
        hay = names + " " + h["address"].lower()
        if all(w in hay for w in words):
            score = sum(2 if w in names else 1 for w in words)
            hits.append((-score, h["name"], h))
    hits.sort(key=lambda x: (x[0], x[1]))
    return [{"name": h["name"], "people": ", ".join(h["adults"][:4]), "address": h["address"]} for _, _, h in hits[:limit]]


KEY_FILES = [Path.home() / ".config/job-hub/env", Path.home() / "projects/job-hub/.env"]
PARSE_PROMPT = """You pull caroling stops out of messy pasted text (text threads, notes, OCR of screenshots).
Return JSON: {"houses":[{"address":"...","name":"...","earliest":"HH:MM","latest":"HH:MM","note":"..."}]}
Rules: one entry per distinct street address. "address" = a complete US street address on one line
(house number, street with direction and suffix, city, state, ZIP when known); fix obvious OCR or typing
errors and abbreviations, but never invent a house number or street. If city/state are missing assume the
Portland, Oregon metro area only when the street clearly fits it, otherwise leave them off.
Include Google/Apple Maps links as their own entries with the URL as "address".
"name" = the family or person name tied to that address if the text says it, else "".
Times are Pacific, 24h: "after 7" -> earliest "19:00"; "before 8:30pm"/"by 8:30" -> latest "20:30";
bare hours 1-11 mean pm. Omit unknown fields. "note" = a few words of any other instruction (gate code,
parking), else omit. No phone numbers, no emails. If there are no addresses return {"houses":[]}."""


def deepseek_key():
    for f in KEY_FILES:
        try:
            for line in f.read_text().splitlines():
                if line.startswith("DEEPSEEK_API_KEY="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
        except OSError:
            continue
    return ""


def ai_parse(text):
    key = deepseek_key()
    if not key:
        raise RuntimeError("no DeepSeek key on this server")
    body = json.dumps({
        "model": "deepseek-chat",
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": PARSE_PROMPT}, {"role": "user", "content": text[:8000]}],
    }).encode()
    req = urllib.request.Request("https://api.deepseek.com/chat/completions", data=body, method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=45) as r:
        data = json.load(r)
    out = json.loads(data["choices"][0]["message"]["content"]).get("houses", [])
    clean = []
    for h in out if isinstance(out, list) else []:
        if not isinstance(h, dict) or not str(h.get("address", "")).strip():
            continue
        clean.append({k: str(h[k])[:200] for k in ("address", "name", "earliest", "latest", "note") if h.get(k)})
    return clean[:60]


SIGNUPS_URL = "https://n8n.bratkov.digital/webhook/carol-signups"
SIGNUPS_KEY = ROOT / "data" / "signups-key.txt"


def fetch_signups():
    """Rows from the n8n carol_signups table (sign-up form). Key read fresh each request."""
    key = SIGNUPS_KEY.read_text().strip()
    req = urllib.request.Request(SIGNUPS_URL, headers={"x-carol-key": key, "User-Agent": "carol-route/1.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        data = json.load(r)
    rows = data.get("rows", []) if isinstance(data, dict) else []
    keep = ("id", "household", "address", "lat", "lng", "ready_from", "no_after", "created")
    return [{k: row.get(k) for k in keep} for row in rows if isinstance(row, dict)]


# ---------------------------------------------------------------- saved planner lists

PLANNER_DIR = ROOT / "data" / "planner"
PLANNER_MAX_BODY = 512 * 1024
PLANNER_HOSTS = {"127.0.0.1", "localhost", "server.tailc426bf.ts.net"}
MAX_AGE_MS = 400 * 86400 * 1000


class BadInput(ValueError):
    pass


def now_ms():
    return int(time.time() * 1000)


def _reject(_):
    raise BadInput("bad number")


def _text(v, limit, empty=True):
    return isinstance(v, str) and len(v) <= limit and (empty or bool(v))


def _coord(v):
    return v is None or (isinstance(v, (int, float)) and not isinstance(v, bool) and -180 <= v <= 180)


def check_state(state):
    """The planner state must be one route with 1 to 300 houses. Returns the house count."""
    if not isinstance(state, dict) or set(state) - {"version", "routes", "seenStarters", "starterDeleted", "signupsAdded"}:
        raise BadInput("bad state")
    for k in ("seenStarters", "starterDeleted", "signupsAdded"):
        v = state.get(k, [])
        if not isinstance(v, list) or len(v) > 5000 or not all(_text(x, 200) for x in v):
            raise BadInput("bad " + k)
    routes = state.get("routes")
    if not isinstance(routes, list) or len(routes) != 1 or not isinstance(routes[0], dict):
        raise BadInput("bad route")
    route = routes[0]
    stops = route.get("stops")
    if not _text(route.get("id"), 100, False) or not _text(route.get("channelId"), 100) or not isinstance(stops, list):
        raise BadInput("bad route")
    if not 1 <= len(stops) <= 300:
        raise BadInput("needs 1 to 300 houses")
    for s in stops:
        if not isinstance(s, dict) or not _text(s.get("id"), 100, False) or not _text(s.get("label"), 500) \
                or not _coord(s.get("lat")) or not _coord(s.get("lng")):
            raise BadInput("bad house")
    return len(stops)


def write_atomic(path, obj):
    data = json.dumps(obj, allow_nan=False, separators=(",", ":")).encode()
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    d = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(d)
    finally:
        os.close(d)


class PlannerStore:
    """Every saved list is one file, v<id>.json, never changed afterwards. The id is the save time
    in ms. "latest" in the file says whether that save became the current list; the current list is
    the newest file that did. A save that lost to a newer one is kept as history only."""

    def __init__(self, folder, keep=500):
        self.dir, self.keep = Path(folder), keep
        self.lock = threading.Lock()
        self.meta = {}

    def _scan(self):
        self.dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        ids = {int(m[1]) for m in (re.fullmatch(r"v(\d{13,16})\.json", n) for n in os.listdir(self.dir)) if m}
        for i in set(self.meta) - ids:
            del self.meta[i]
        for i in ids - set(self.meta):
            try:
                rec = json.loads(self._path(i).read_text())
                check_state(rec["state"])
                self.meta[i] = {k: rec[k] for k in ("id", "savedAt", "changedAt", "houses", "hash", "latest")}
            except (OSError, ValueError, KeyError, TypeError):
                continue  # an unreadable file is skipped, never deleted
        return self.meta

    def _path(self, i):
        return self.dir / f"v{i:013d}.json"

    def _latest_id(self):
        return max((i for i, m in self.meta.items() if m["latest"]), default=None)

    def _read(self, i):
        return None if i is None else json.loads(self._path(i).read_text())

    def latest(self):
        with self.lock:
            self._scan()
            return self._read(self._latest_id())

    def history(self):
        with self.lock:
            top = (self._scan(), self._latest_id())[1]
            return [{"id": i, "savedAt": m["savedAt"], "houses": m["houses"], "latest": i == top}
                    for i, m in sorted(self.meta.items(), reverse=True)]

    def version(self, i):
        with self.lock:
            self._scan()
            return (self._read(i) if i in self.meta else None), self._latest_id()

    def save(self, state, base, age_ms, edited):
        """Returns (accepted, current list). base: the version this phone started from. age_ms: how
        long ago someone changed the phone's list (None: not known, so it never beats a saved list)."""
        houses = check_state(state)
        digest = hashlib.sha256(json.dumps(state["routes"], sort_keys=True, allow_nan=False).encode()).hexdigest()
        with self.lock:
            self._scan()
            now = now_ms()
            top = self._latest_id()
            cur = self.meta.get(top)
            if cur and cur["hash"] == digest:
                return True, self._read(top)
            changed = 0 if age_ms is None else now - age_ms
            known = any(m["hash"] == digest for m in self.meta.values())
            if not cur:
                wins = True
            elif base == top:
                wins, changed = True, max(changed, cur["changedAt"] + 1)
            else:
                wins = changed > cur["changedAt"] and (edited or not known)
            if wins or not known:
                i = max([now, *(k + 1 for k in self.meta)])
                rec = {"id": i, "savedAt": now, "changedAt": changed, "houses": houses, "hash": digest, "latest": wins, "state": state}
                write_atomic(self._path(i), rec)
                self.meta[i] = {k: v for k, v in rec.items() if k != "state"}
                self._prune()
            return wins, self._read(self._latest_id())

    def _prune(self):
        top = self._latest_id()
        for i in sorted(self.meta)[:max(0, len(self.meta) - self.keep)]:
            if i != top:
                self._path(i).unlink(missing_ok=True)
                self.meta.pop(i, None)

    # Run progress (which houses are done) is kept apart from the lists, so restoring a list never
    # touches it. Per live channel, the newest wins.
    def progress(self):
        try:
            p = json.loads((self.dir / "progress.json").read_text())
            return p if isinstance(p, dict) else {}
        except (OSError, ValueError):
            return {}

    def save_progress(self, channel, track, age_ms):
        if not _text(channel, 100, False) or not isinstance(track, dict) or not isinstance(track.get("status"), dict) \
                or track.get("phase") not in ("not-started", "traveling", "at-stop", "finished"):
            raise BadInput("bad progress")
        at = 0 if age_ms is None else now_ms() - age_ms
        with self.lock:
            self.dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            allp = self.progress()
            old = allp.get(channel)
            if old and old["at"] > at:
                return False
            allp[channel] = {"at": at, "track": track}
            newest = sorted(allp.items(), key=lambda kv: -kv[1]["at"])[:5]
            write_atomic(self.dir / "progress.json", dict(newest))
            return True


planner = PlannerStore(PLANNER_DIR)


class Handler(SimpleHTTPRequestHandler):
    def _same_site(self, post):
        """Only our own pages may use /api/planner: another website cannot read or change it."""
        host = (self.headers.get("Host") or "").lower()
        if urllib.parse.urlsplit("//" + host).hostname not in PLANNER_HOSTS:
            return False
        origin = self.headers.get("Origin")
        if origin is None:
            if post:
                return False
        elif urllib.parse.urlsplit(origin.lower()).netloc != host:
            return False
        site = self.headers.get("Sec-Fetch-Site")
        return site in ((None, "same-origin") if post else (None, "same-origin", "none"))

    def _planner_get(self, parts):
        if not self._same_site(False):
            return self._json(403, {"error": "not allowed"})
        try:
            if parts.path == "/api/planner":
                return self._json(200, {"ok": True, "now": now_ms(), "latest": planner.latest(), "progress": planner.progress()})
            if parts.path == "/api/planner/history":
                return self._json(200, {"ok": True, "versions": planner.history()})
            if parts.path == "/api/planner/version":
                raw = urllib.parse.parse_qs(parts.query).get("id", [""])[0]
                rec, top = planner.version(int(raw)) if re.fullmatch(r"[0-9]{13,16}", raw) else (None, None)
                if rec:
                    return self._json(200, {"ok": True, "version": rec, "latestId": top})
        except Exception:  # noqa: BLE001
            return self._json(500, {"error": "could not read the saved lists"})
        return self._json(404, {"error": "not found"})

    def _planner_post(self, path):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n > PLANNER_MAX_BODY:
            left = min(n, 4 * PLANNER_MAX_BODY)  # read it off so the browser sees the answer
            while left > 0 and (chunk := self.rfile.read(min(65536, left))):
                left -= len(chunk)
            return self._json(413, {"error": "too large"})
        body = self.rfile.read(n) if n > 0 else b""
        if not self._same_site(True):
            return self._json(403, {"error": "not allowed"})
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return self._json(415, {"error": "json only"})
        try:
            data = json.loads(body, parse_constant=_reject)
            if not isinstance(data, dict):
                raise BadInput("bad body")
            age = data.get("changedAgoMs")
            if age is not None:
                if isinstance(age, bool) or not isinstance(age, (int, float)):
                    raise BadInput("bad age")
                age = int(min(MAX_AGE_MS, max(0, age)))
            if path == "/api/planner":
                won, cur = planner.save(data.get("state"), data.get("base"), age, data.get("edited") is True)
                return self._json(200, {"ok": True, "accepted": won, "latest": cur})
            if path == "/api/planner/progress":
                return self._json(200, {"ok": True, "accepted": planner.save_progress(data.get("channelId"), data.get("track"), age)})
            return self._json(404, {"error": "not found"})
        except (ValueError, RecursionError):
            return self._json(400, {"error": "that list could not be read"})
        except Exception:  # noqa: BLE001
            return self._json(500, {"error": "could not save"})

    def send_head(self):
        """data/ is private however the path is spelled (%64ata, //data, ./data)."""
        try:
            real = Path(self.translate_path(self.path)).resolve()
        except (OSError, ValueError):
            return self.send_error(404)
        if real.is_relative_to(ROOT / "data") and real != ROOT / "data" / "starter.json":
            return self.send_error(404)
        return super().send_head()

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/planner" or path.startswith("/api/planner/"):
            return self._planner_post(path)
        if path != "/api/parse":
            return self._json(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > 20000:
                return self._json(400, {"error": "text too long or empty"})
            text = json.loads(self.rfile.read(n)).get("text", "")
            self._json(200, {"houses": ai_parse(str(text))})
        except Exception as e:  # noqa: BLE001
            self._json(502, {"error": str(e)[:200]})

    def do_GET(self):
        parts = urllib.parse.urlsplit(self.path)
        if parts.path == "/api/planner" or parts.path.startswith("/api/planner/"):
            return self._planner_get(parts)
        if parts.path == "/api/signups":
            try:
                return self._json(200, {"rows": fetch_signups()})
            except Exception:  # noqa: BLE001
                return self._json(502, {"error": "could not load sign-ups"})
        if parts.path == "/api/people":
            q = urllib.parse.parse_qs(parts.query).get("q", [""])[0][:80]
            return self._json(200, {"results": search_people(q)})
        if parts.path.startswith("/data/") and parts.path != "/data/starter.json":
            return self._json(404, {"error": "not found"})
        if parts.path != "/api/resolve":
            return super().do_GET()
        u = urllib.parse.parse_qs(parts.query).get("u", [""])[0]
        host = urllib.parse.urlsplit(u).hostname or ""
        if urllib.parse.urlsplit(u).scheme != "https" or host not in ALLOWED:
            return self._json(400, {"error": "only maps.app.goo.gl or goo.gl links"})
        try:
            self._json(200, {"url": resolve(u)})
        except Exception as e:  # noqa: BLE001
            self._json(502, {"error": str(e)[:200]})

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8797
    ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(ROOT))).serve_forever()
