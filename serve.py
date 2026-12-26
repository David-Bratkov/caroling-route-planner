#!/usr/bin/env python3
"""Self-hosted demo server for Carol Route (localhost only; reached via tailscale serve).

Static files from this folder, plus one helper the static site can't do itself:
GET /api/resolve?u=<maps short link> follows the redirect of a Google Maps share
link (maps.app.goo.gl / goo.gl only) and returns {"url": final}.
GET /api/signups returns the church sign-up form rows from n8n (key in data/signups-key.txt).
/approve and /api/leader: David is the host. He lets one leader's phone in and can hand over houses
he already has (see Leader). Tailnet only. The leader plans on the public site; every version he
saves is also copied to data/planner/ (see PlannerStore).
"""
import hashlib, json, os, re, sys, threading, time, urllib.parse, urllib.request
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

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
Return JSON: {"houses":[{"address":"...","name":"...","earliest":"HH:MM","latest":"HH:MM","note":"...","keepLast":true}]}
Rules: keep the houses in the same order they appear in the text (the caroling order comes from the list).
One entry per distinct street address, except when the SAME address is listed under two DIFFERENT names
(a normal stop and a Fellowship house): return BOTH entries, one per name, and set "keepLast": true on the one
whose name has "Fellowship" (or on the later one if neither does). "address" = a complete US street address on one line
(house number, street with direction and suffix, city, state, ZIP when known); fix obvious OCR or typing
errors and abbreviations, but never invent a house number or street. Copy a house number exactly as written,
except a 7-digit number whose first two digits repeat ("1212345" has a glued "12" and is "12345"). Write street
names in full (write "Mount" in a street name, not "Mt"). If the same address is listed again under the same (or
just a fuller) name, return it once with the fuller name (the longer of the two names). Omit "keepLast" unless true. Drop heading lines like "Caroling"
and trailing ", United States". If city/state are missing assume the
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


def split_names(a, b):
    """Two names on the same address are two stops only when both are real names, or one says Fellowship."""
    a, b = re.sub(r"\s+", " ", (a or "").strip().lower()), re.sub(r"\s+", " ", (b or "").strip().lower())
    return a != b and ((bool(a) and bool(b)) or "fellowship" in a + " " + b)


def tidy_text(text):
    """Fix before the model reads it: "Mt" -> "Mount", a 7-digit house number that starts with
    the same two digits twice ("1212345" -> "12345"), and the same address listed twice under the
    same name (keep the line with the fuller name), so the model copies the right number and name.
    The same address under two real names (a normal stop and a Fellowship house) is left as two lines."""
    text = re.sub(r"\bMt\.?(?=\s)", "Mount", text)
    def num(m):
        d = m.group(0)
        return d[2:] if d[:2] == d[2:4] else d
    text = re.sub(r"\b[0-9]{7}\b", num, text)
    lines, kept = text.split("\n"), []
    out = []
    for line in lines:
        m = re.search(r"(?<![\d-])\d{1,6}[A-Za-z]?\s+(?:(?:N|S|E|W|NE|NW|SE|SW)\.?\s+)?[A-Za-z][^,\n]*\d{5}\b.*$", line)
        if m:
            key = re.sub(r"[^a-z0-9]", "", m.group(0).lower())
            name = line[:m.start()].strip(" -,:\t")
            prev = next((p for p in kept if p[0] == key and not split_names(p[1], name)), None)
            if prev:
                if len(name) > len(prev[1]):
                    out[prev[2]] = ""
                    prev[1], prev[2] = name, len(out)
                    out.append(line)
                else:
                    out.append("")
                continue
            kept.append([key, name, len(out)])
        out.append(line)
    return "\n".join(out)


def ai_parse(text):
    key = deepseek_key()
    if not key:
        raise RuntimeError("no DeepSeek key on this server")
    body = json.dumps({
        "model": "deepseek-chat",
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": PARSE_PROMPT}, {"role": "user", "content": tidy_text(text)[:8000]}],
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
        c = {k: str(h[k])[:200] for k in ("address", "name", "earliest", "latest", "note") if h.get(k)}
        if h.get("keepLast") is True or str(h.get("keepLast")).lower() == "true":
            c["keepLast"] = True
        clean.append(c)
    return tidy_houses(clean)[:60]


def tidy_houses(houses):
    """Fix what the model slips on: "Mt" -> "Mount", a glued "12" in front of a 5-digit house number,
    and the same street address listed twice under the same name (keep the fuller name and address).
    The same address under different names stays twice: the Fellowship one is kept last, else the later one."""
    out = []
    for h in houses:
        h = dict(h)
        addr = re.sub(r"\bMt\.?(?=\s)", "Mount", h["address"].strip())
        m = re.match(r"^(\d{7})(\s.*)$", addr)
        if m and m.group(1)[:2] == m.group(1)[2:4]:
            addr = m.group(1)[2:] + m.group(2)
        key = re.sub(r"[^a-z0-9]", "", addr.split(",")[0].lower())
        name = str(h.get("name", ""))
        prev = next((p for p in out if p["_key"] == key and not split_names(p["_name"], name)), None)
        if prev:
            if len(h.get("name", "")) > len(prev.get("name", "")):
                prev["name"] = h["name"]
            if len(addr) > len(prev["address"]):
                prev["address"] = addr
            for k in ("earliest", "latest", "note"):
                if not prev.get(k) and h.get(k):
                    prev[k] = h[k]
            continue
        h["address"] = addr
        h["_key"] = key
        h["_name"] = str(h.get("name", ""))
        out.append(h)
    for h in out:
        h.pop("_key", None)
        h.pop("_name", None)
        h.pop("keepLast", None)
    key_of = lambda o: re.sub(r"[^a-z0-9]", "", o["address"].split(",")[0].lower())  # noqa: E731
    seen = set()
    for i, h in enumerate(out):
        if i in seen:
            continue
        k = key_of(h)
        group = [out[j] for j in range(len(out)) if key_of(out[j]) == k]
        seen.update(j for j in range(len(out)) if key_of(out[j]) == k)
        if len(group) > 1:
            (next((o for o in group if "fellowship" in o.get("name", "").lower()), None) or group[-1])["keepLast"] = True
    return out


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
    """This server's own copy of every version of the list, so nothing is lost when n8n is cleaned up.
    One file each, v<id>.json, never changed afterwards. The id is the save time in ms. "latest" says
    whether that save became the current list."""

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

    def ids(self):
        with self.lock:
            return set(self._scan())

    def keep_copy(self, i, changed, latest, state):
        houses = check_state(state)
        digest = hashlib.sha256(json.dumps(state["routes"], sort_keys=True, allow_nan=False).encode()).hexdigest()
        with self.lock:
            self._scan()
            if i in self.meta:
                return
            rec = {"id": i, "savedAt": i, "changedAt": changed, "houses": houses, "hash": digest, "latest": latest, "state": state}
            write_atomic(self._path(i), rec)
            self.meta[i] = {k: v for k, v in rec.items() if k != "state"}
            self._prune()

    def _prune(self):
        top = self._latest_id()
        for i in sorted(self.meta)[:max(0, len(self.meta) - self.keep)]:
            if i != top:
                self._path(i).unlink(missing_ok=True)
                self.meta.pop(i, None)


planner = PlannerStore(PLANNER_DIR)


# ---------------------------------------------------------------- the leader's access

class Refused(Exception):
    pass


class Leader:
    """The leader is not on the tailnet, so his phone talks to the n8n workflow carol_leader
    (n8n/carol-leader.js). Only this class can let someone in: it holds the owner key, and the
    workflow refuses owner calls that come from the internet. The access row has room for one phone."""

    def __init__(self, key_file, url):
        self.key_file, self.url = key_file, url
        self.lock = threading.Lock()
        self.shown = (None, [])

    def ready(self):
        return self.key_file.exists()

    def _call(self, a, **more):
        req = urllib.request.Request(self.url, data=json.dumps({"a": a, **more}).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "x-carol-key": self.key_file.read_text().strip()})
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.load(r)
        if not data.get("ok"):
            raise Refused("n8n did not take it (" + str(data.get("error"))[:40] + "). Try again.")
        return data

    def _rows(self):
        rows = {r["rid"]: r for r in self._call("all")["rows"]}
        rows.setdefault("access", {"rid": "access", "hash": "", "state": "open", "name": "", "at": 0})
        return rows

    def _set(self, key, **row):
        self._call("set", row={**row, "rid": key})

    def _lists(self, rows):
        vs = sorted((r for k, r in rows.items() if k.startswith("v:")), key=lambda r: -r["ver"])
        return vs, next((r for r in vs if r["state"] == "latest"), None)

    def keep_fresh(self):
        """Background: copy the leader's versions to this server."""
        while True:
            try:
                activity.expire()
                if self.ready():
                    rows = self._rows()
                    self.copy_all(rows)  # the lists first: the log must never hold them up
                    self.copy_log(rows)
            except Exception:  # noqa: BLE001
                pass  # n8n is away: next round
            time.sleep(30)

    def copy_log(self, rows):
        """Move the debugging log out of n8n: written here first, then deleted there."""
        for k in sorted(k for k in rows if k.startswith("log:")):
            activity.add(json.loads(rows[k]["body"]))
            self._call("del", row={"rid": k})

    def copy_all(self, rows):
        have = planner.ids()
        for r in self._lists(rows)[0]:
            if r["ver"] not in have:
                body = self._call("read", row={"rid": r["rid"]})["row"]
                if body["ver"] == r["ver"]:
                    planner.keep_copy(int(r["ver"]), int(r["at"]), r["state"] == "latest", json.loads(body["body"]))

    @staticmethod
    def _names(state):
        return [{"name": s.get("publicName") or "", "label": s["label"]} for s in state["routes"][0]["stops"]]

    @staticmethod
    def _role(req):
        """What a request asked for: 'run' for the run helper, '' for the leader."""
        try:
            return "run" if json.loads(req.get("body") or "{}").get("role") == "run" else ""
        except Exception:  # noqa: BLE001
            return ""

    def _slot(self, rows, key):
        default = {"rid": key, "hash": "", "state": "open", "name": "", "code": "", "at": 0}
        return rows.get(key) or default

    def view(self, have=""):
        rows = self._rows()
        a = rows["access"]
        h = self._slot(rows, "helper")
        vs, top = self._lists(rows)
        reqs = []
        for k, r in rows.items():
            if not k.startswith("r:") or r["state"] != "waiting":
                continue
            role = self._role(r)
            if (h if role == "run" else a)["state"] == "locked":
                continue
            reqs.append({"id": k, "name": r["name"], "code": r["code"], "at": r["at"], "role": role})
        out = {"ok": True, "locked": a["state"] == "locked", "leader": None, "helper": None, "helperLocked": h["state"] == "locked",
               "list": None, "versions": [{"at": r["ver"], "houses": int(r["code"])} for r in vs],
               "requests": sorted(reqs, key=lambda r: r["at"])}
        out["log"] = rows.get("log", {}).get("state") != "off"
        out["track"] = json.loads(rows["lead"]["body"]) if rows.get("lead") else None
        if a["hash"]:
            seen = rows.get("seen")
            out["seen"] = {"at": seen["at"], **json.loads(seen["body"])} if seen and seen["hash"] == a["hash"] else None
            out["leader"] = {"name": a["name"], "code": a["code"], "at": a["at"], "progress": self._progress(rows)}
        if h["hash"]:
            out["helper"] = {"name": h["name"], "code": h["code"], "at": h["at"]}
        if top:
            if self.shown[0] != top["ver"]:
                self.shown = (top["ver"], json.loads(self._call("read", row={"rid": top["rid"]})["row"]["body"]))
            out["list"] = {"at": top["ver"], "houses": self._names(self.shown[1])}
            if have != str(top["ver"]):
                out["list"]["state"] = self.shown[1]
        else:  # houses this server saved before the leader had a list
            old = planner.latest()
            if old:
                out["saved"] = {"at": old["savedAt"], "houses": self._names(old["state"])}
        return out

    @staticmethod
    def _progress(rows):
        lead = rows.get("lead")
        if not lead:
            return None
        t = json.loads(lead["body"])["track"]
        return {"at": lead["at"], "phase": t["phase"], "sung": sum(v == "visited" for v in t["status"].values())}

    def hand_over(self, state):
        """David's houses go to the leader. They never replace a list the leader already has: then
        they only show up in his Earlier versions. Returns whether they became the current list."""
        if state is None:
            old = planner.latest()
            if not old:
                raise Refused("There are no saved houses on this server.")
            state = old["state"]
        check_state(state)
        with self.lock:
            return self._call("save", state=state, changedAgoMs=0)["accepted"]

    def act(self, do, rid):
        with self.lock:  # one at a time: a second Approve sees the lock the first one left
            rows = self._rows()
            a = rows["access"]
            keep = {k: a.get(k, "") for k in ("hash", "name", "code", "at")}
            if do in ("approve", "decline"):
                req = rows.get(rid) if isinstance(rid, str) and rid.startswith("r:") else None
                if not req or req["state"] != "waiting":
                    raise Refused("That request is gone.")
                if do == "decline":
                    return self._set(rid, **{**req, "state": "declined"})
                role = self._role(req)
                key = "helper" if role == "run" else "access"
                slot = self._slot(rows, key)
                if slot["state"] == "locked":
                    raise Refused("The run helper already has access." if role == "run" else "Someone already has access.")
                # This one write lets the new phone in, locks that slot, and shuts out the earlier phone there.
                self._set(key, hash=req["hash"], name=req["name"], code=req["code"], at=now_ms(), state="locked")
                self._set(rid, **{**req, "state": "approved"})
                self._removed(rows, slot["hash"])
            elif do == "remove":
                self._removed(rows, a["hash"])  # first, so his page says "removed" and not "someone else leads"
                self._set("access", hash="", state="locked", at=now_ms())
            elif do in ("helper-remove", "helper-reopen", "helper-lock"):
                h = self._slot(rows, "helper")
                if do == "helper-remove":
                    self._removed(rows, h["hash"])
                    self._set("helper", hash="", state="locked", at=now_ms())
                elif do == "helper-lock":
                    self._set("helper", **{k: h.get(k, "") for k in ("hash", "name", "code", "at")}, state="locked")
                else:
                    self._set("helper", **{k: h.get(k, "") for k in ("hash", "name", "code", "at")}, state="open")
                    for k, r in rows.items():
                        if k.startswith("r:") and r["hash"] != h["hash"] and r["state"] != "removed" and self._role(r) == "run":
                            self._call("del", row={"rid": k})
            elif do in ("reopen", "lock"):
                self._set("access", **keep, state="open" if do == "reopen" else "locked")
                if do == "reopen":  # start with an empty leader waiting list
                    for k, r in rows.items():
                        if k.startswith("r:") and r["hash"] != a["hash"] and r["state"] != "removed" and self._role(r) != "run":
                            self._call("del", row={"rid": k})
            elif do in ("log-on", "log-off"):
                self._set("log", state=do[4:], at=now_ms())
            else:
                raise BadInput("bad action")

    def _removed(self, rows, old):
        if old and "r:" + old in rows:
            self._set("r:" + old, **{**rows["r:" + old], "state": "removed"})


leader = Leader(ROOT / "data" / "leader-key.txt", os.environ.get("CAROL_LEADER_URL", "http://127.0.0.1:5678/webhook/carol-leader-owner"))


VIEWER_POLICY = "; ".join((
    "default-src 'self'", "script-src 'self' 'unsafe-inline' https://unpkg.com/leaflet@1.9.4/", "img-src 'self' data: https:",
    "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com", "font-src https://fonts.gstatic.com",
    "connect-src https://router.project-osrm.org https://valhalla1.openstreetmap.de", "form-action 'none'", "frame-ancestors 'self'"))


class Activity:
    """The leader's debugging log: taps, screens and errors, houses by id only. data/activity/ is
    private, and everything in it is deleted a week after the event (2026-12-25)."""

    END = 1798790400  # 2027-01-01 00:00 Pacific
    MAX_BYTES = 20_000_000

    def __init__(self, folder):
        self.file = folder / "events.jsonl"
        self.lock = threading.RLock()

    def expire(self):
        if time.time() > self.END:
            with self.lock:
                self.file.unlink(missing_ok=True)

    def batches(self):
        with self.lock:
            try:
                lines = self.file.read_text().splitlines()
            except FileNotFoundError:
                return []
        out = {}
        for line in lines:
            try:
                b = json.loads(line)
                out.setdefault((b["sid"], b["n"]), b)
            except (ValueError, KeyError):
                continue  # half a line after a crash
        return sorted(out.values(), key=lambda b: (b["t0"], b["n"]))

    def add(self, batch):
        if time.time() > self.END:
            return
        with self.lock:
            self.file.parent.mkdir(parents=True, exist_ok=True)
            if self.file.exists() and self.file.stat().st_size > self.MAX_BYTES:
                return
            with open(self.file, "a", opener=lambda p, f: os.open(p, f, 0o600)) as f:
                f.write("\n" + json.dumps(batch, separators=(",", ":")) + "\n")

    def sessions(self):
        out = {}
        for b in self.batches():
            s = out.setdefault(b["sid"], {"sid": b["sid"], "from": b["t0"], "to": 0, "events": 0, "errors": 0})
            s["to"] = max(s["to"], b["t0"] + b["ev"][-1][0] if b["ev"] else 0)
            s["events"] += len(b["ev"])
            s["errors"] += sum(e[1] == "error" or (e[1] == "request" and e[2].get("r") != "200") for e in b["ev"])
        return sorted(out.values(), key=lambda s: -s["from"])

    def session(self, sid):
        """One session's events with the houses they mention, taken from the saved lists."""
        bs = [b for b in self.batches() if b["sid"] == sid]
        if not bs:
            return None
        used = {e[2].get("v") for b in bs for e in b["ev"] if e[1] == "saved"}
        houses, lists, route = {}, {}, None
        for i in sorted(planner.ids()):
            state = planner._read(i)["state"]
            route = {**state["routes"][0], "stops": []}
            stops = {h["id"]: h for h in state["routes"][0]["stops"]}
            houses.update(stops)
            if i in used:
                lists[i] = stops
        return {"ok": True, "app": bs[-1]["app"], "w": bs[0]["w"], "h": bs[0]["h"], "route": route, "houses": houses, "lists": lists,
                "events": [[b["t0"] + e[0], e[1], self._shift(e, b)] for b in bs for e in b["ev"]]}

    @staticmethod
    def _shift(e, b):
        if e[1] == "run" and e[2].get("since"):
            return {**e[2], "since": e[2]["since"] + b.get("shift", 0)}
        return e[2]

    def text(self, sid):
        """The same as plain text, one line per event, for reading or giving to Claude."""
        tz = ZoneInfo("America/Los_Angeles")
        out = []
        for b in self.batches():
            if sid and b["sid"] != sid:
                continue
            if b["n"] == 0:
                app = datetime.fromtimestamp(b["app"] / 1000, tz).strftime("%m-%d %H:%M")
                out.append(f"--- session {b['sid']} {datetime.fromtimestamp(b['t0'] / 1000, tz):%Y-%m-%d} screen {b['w']}x{b['h']} app {app}")
            for t, kind, d in b["ev"]:
                at = datetime.fromtimestamp((b["t0"] + t) / 1000, tz).strftime("%H:%M:%S.%f")[:-5]
                out.append(f"{at} {kind} " + " ".join(f"{k}={json.dumps(v, separators=(',', ':')) if isinstance(v, (dict, list)) else v}" for k, v in d.items() if v not in (None, "", {})))
        return "\n".join(out) + "\n"


activity = Activity(ROOT / "data" / "activity")


class Handler(SimpleHTTPRequestHandler):
    def _same_site(self, post):
        """Only our own pages may use /api/: another website cannot read or change it."""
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

    def _leader_get(self, path, query=""):
        if not self._same_site(False) and path.startswith("/api/leader"):
            return self._json(403, {"error": "not allowed"})
        if not leader.ready():
            return self._json(404, {"error": "not set up"})
        if path == "/approve":
            return self._page((ROOT / "host" / "approve.html").read_bytes(), "frame-ancestors 'none'")
        if path == "/viewer":
            # The planner itself, only to look at: js/view-boot.js gives it a memory of its own, and
            # this policy keeps the browser from reaching the live channel, n8n or this server's API.
            boot = b'<head>\n  <script src="js/view-boot.js"></script>\n  <link rel="stylesheet" href="css/view.css">'
            return self._page((ROOT / "index.html").read_bytes().replace(b"<head>", boot, 1), VIEWER_POLICY)
        if path == "/api/leader/log":
            q = urllib.parse.parse_qs(query)
            sid = q.get("sid", [""])[0]
            try:
                rows = leader._rows()
                leader.copy_log(rows)
                if sid:
                    leader.copy_all(rows)  # the houses the events are about
            except Exception:  # noqa: BLE001
                pass  # n8n is away: show what is here
            if q.get("text"):
                body = activity.text(sid).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                return self.wfile.write(body)
            if sid:
                one = activity.session(sid)
                return self._json(200 if one else 404, one or {"error": "not found"})
            return self._json(200, {"ok": True, "sessions": activity.sessions()})
        try:
            have = urllib.parse.parse_qs(query).get("have", [""])[0]
            return self._json(200, leader.view(have))
        except Exception:  # noqa: BLE001
            return self._json(502, {"error": "could not reach n8n"})

    def _page(self, body, policy):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Security-Policy", policy)
        self.send_header("X-Frame-Options", "SAMEORIGIN" if "'self'" in policy else "DENY")
        self.end_headers()
        self.wfile.write(body)

    def _leader_post(self):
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
            if not leader.ready():
                return self._json(404, {"error": "not set up"})
            if data.get("do") == "handover":
                return self._json(200, {"ok": True, "accepted": leader.hand_over(data.get("state"))})
            leader.act(data.get("do"), data.get("id"))
            return self._json(200, {"ok": True})
        except Refused as e:
            return self._json(409, {"error": str(e)})
        except OSError:
            return self._json(502, {"error": "Could not reach n8n. Try again."})
        except (ValueError, RecursionError):
            return self._json(400, {"error": "that list could not be read"})
        except Exception:  # noqa: BLE001
            return self._json(500, {"error": "could not save"})

    def send_head(self):
        """data/ and hidden files are private however the path is spelled (%64ata, //data, ./data)."""
        try:
            real = Path(self.translate_path(self.path)).resolve()
        except (OSError, ValueError):
            return self.send_error(404)
        parts = real.relative_to(ROOT).parts if real.is_relative_to(ROOT) else (".",)
        if parts[:1] == ("data",) or any(p.startswith(".") for p in parts):
            return self.send_error(404)
        return super().send_head()

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/leader":
            return self._leader_post()
        if path != "/api/parse":
            return self._json(404, {"error": "not found"})
        if not self._same_site(True):
            return self._json(403, {"error": "not allowed"})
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
        if parts.path in ("/approve", "/viewer", "/api/leader", "/api/leader/log"):
            return self._leader_get(parts.path, parts.query)
        if parts.path.startswith("/api/") and not self._same_site(False):
            return self._json(403, {"error": "not allowed"})
        if parts.path == "/api/signups":
            try:
                return self._json(200, {"rows": fetch_signups()})
            except Exception:  # noqa: BLE001
                return self._json(502, {"error": "could not load sign-ups"})
        if parts.path == "/api/people":
            q = urllib.parse.parse_qs(parts.query).get("q", [""])[0][:80]
            return self._json(200, {"results": search_people(q)})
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
    threading.Thread(target=leader.keep_fresh, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(ROOT))).serve_forever()
