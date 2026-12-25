#!/usr/bin/env python3
"""Self-hosted demo server for Carol Route (localhost only; reached via tailscale serve).

Static files from this folder, plus one helper the static site can't do itself:
GET /api/resolve?u=<maps short link> follows the redirect of a Google Maps share
link (maps.app.goo.gl / goo.gl only) and returns {"url": final}.
GET /api/signups returns the church sign-up form rows from n8n (key in data/signups-key.txt).
"""
import json, sys, urllib.parse, urllib.request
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


class Handler(SimpleHTTPRequestHandler):
    def do_POST(self):
        if urllib.parse.urlsplit(self.path).path != "/api/parse":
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
