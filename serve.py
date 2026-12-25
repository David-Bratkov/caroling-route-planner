#!/usr/bin/env python3
"""Self-hosted demo server for Carol Route (localhost only; reached via tailscale serve).

Static files from this folder, plus one helper the static site can't do itself:
GET /api/resolve?u=<maps short link> follows the redirect of a Google Maps share
link (maps.app.goo.gl / goo.gl only) and returns {"url": final}.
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


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        parts = urllib.parse.urlsplit(self.path)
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
