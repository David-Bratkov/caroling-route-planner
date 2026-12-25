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
                if self.ready():
                    self.copy_all(self._rows())
            except Exception:  # noqa: BLE001
                pass  # n8n is away: next round
            time.sleep(60)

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

    def view(self):
        rows = self._rows()
        a = rows["access"]
        vs, top = self._lists(rows)
        out = {"ok": True, "locked": a["state"] == "locked", "leader": None, "list": None, "versions": [{"at": r["ver"], "houses": int(r["code"])} for r in vs],
               "requests": sorted(({"id": k, "name": r["name"], "code": r["code"], "at": r["at"]} for k, r in rows.items()
                                   if k.startswith("r:") and r["state"] == "waiting" and a["state"] != "locked"), key=lambda r: r["at"])}
        if a["hash"]:
            out["leader"] = {"name": a["name"], "code": a["code"], "at": a["at"], "progress": self._progress(rows)}
        if top:
            if self.shown[0] != top["ver"]:
                self.shown = (top["ver"], self._names(json.loads(self._call("read", row={"rid": top["rid"]})["row"]["body"])))
            out["list"] = {"at": top["ver"], "houses": self.shown[1]}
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
                if a["state"] == "locked":
                    raise Refused("Someone already has access.")
                # This one write lets the new phone in, locks, and shuts out any earlier phone.
                self._set("access", hash=req["hash"], name=req["name"], code=req["code"], at=now_ms(), state="locked")
                self._set(rid, **{**req, "state": "approved"})
                self._removed(rows, a["hash"])
            elif do == "remove":
                self._removed(rows, a["hash"])  # first, so his page says "removed" and not "someone else leads"
                self._set("access", hash="", state="locked", at=now_ms())
            elif do in ("reopen", "lock"):
                self._set("access", **keep, state="open" if do == "reopen" else "locked")
                if do == "reopen":  # start with an empty waiting list
                    for k, r in rows.items():
                        if k.startswith("r:") and r["hash"] != a["hash"] and r["state"] != "removed":
                            self._call("del", row={"rid": k})
            else:
                raise BadInput("bad action")

    def _removed(self, rows, old):
        if old and "r:" + old in rows:
            self._set("r:" + old, **{**rows["r:" + old], "state": "removed"})


leader = Leader(ROOT / "data" / "leader-key.txt", os.environ.get("CAROL_LEADER_URL", "http://127.0.0.1:5678/webhook/carol-leader-owner"))

APPROVE_PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Host: approve the leader (Carol Route)</title><meta name="robots" content="noindex"><link rel="icon" href="icons/icon.svg">
<script>try{document.documentElement.dataset.theme=localStorage.getItem("carol-theme")==="light"?"light":"dark"}catch(e){}</script>
<link rel="stylesheet" href="css/style.css"><link rel="stylesheet" href="css/lead.css"></head>
<body><main class="lead"><p class="page-role">Host: approve the leader</p>
<p class="lead-say" id="say" role="status">Loading...</p><div id="hand"></div><div id="who"></div><ul class="ask-list" id="asks"></ul><div class="lead-acts" id="acts"></div>
<p class="form-error" id="err" role="alert"></p>
<div id="houses"></div>
<h2>Link for the leader</h2><p class="hint">He opens it, types his name and taps Ask to join. Check that the code on his phone matches. Then he adds and arranges the houses.</p>
<code class="share-url" id="link">https://david-bratkov.github.io/caroling-route-planner/lead</code><button type="button" class="btn btn-big" id="copy">Copy link</button>
<div id="signups"></div>
</main><script>
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
const when = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const day = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const count = (n) => n + (n === 1 ? ' house' : ' houses');
const copy = async (text, b, done) => { try { await navigator.clipboard.writeText(text); b.textContent = done; } catch { b.textContent = 'Could not copy'; } };
let busy = false, shown = '', mine = null, handed = '';
async function send(body) {
  if (busy) return null;
  busy = true; $('err').textContent = '';
  document.querySelectorAll('#asks button, #acts button, #hand button').forEach((b) => { b.disabled = true; });
  let out = null;
  try {
    const r = await fetch('api/leader', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (r.ok) out = d; else $('err').textContent = d.error;
  } catch { $('err').textContent = 'No connection. Try again.'; }
  busy = false; shown = ''; load();
  return out;
}
function button(cls, text, what, id, sure) {
  const b = el('button', 'btn ' + cls, text);
  let armed = !sure;
  b.onclick = () => { if (armed) return send({ do: what, id }); armed = true; b.textContent = sure; setTimeout(() => { armed = false; b.textContent = text; }, 5000); };
  return b;
}
function houseList(houses, title) {
  const d = el('details'), ol = el('ol', 'host-list');
  d.append(el('summary', '', title));
  houses.forEach((h) => ol.append(el('li', '', (h.name ? h.name + ', ' : '') + h.label)));
  d.append(ol);
  return d;
}
// Houses David already has: sent along in the link (#houses=...), on this phone, or saved on this server.
async function findMine() {
  try {
    const m = /^#houses=([zj])([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) {
      let bytes = Uint8Array.from(atob(m[2].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      if (m[1] === 'z') bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      return JSON.parse(new TextDecoder().decode(bytes));
    }
  } catch { $('err').textContent = 'That link is damaged. Go back and tap the button again.'; }
  try {
    const st = JSON.parse(localStorage.getItem('carolroute.state.v1')), r = st.routes.find((x) => x.id === st.activeRouteId) || st.routes[0];
    const { matrix, result, track, provider, ...route } = r;
    return route.stops.length ? { version: 2, routes: [route], seenStarters: [] } : null;
  } catch { return null; }
}
function handCard(houses, where, body) {
  const c = el('div', 'card'), b = el('button', 'btn btn-primary btn-big', 'Hand them to the leader');
  c.append(el('p', 'ask-name', count(houses.length) + ' ' + where), houseList(houses, 'Show them'), b);
  b.onclick = async () => {
    const d = await send({ do: 'handover', ...body });
    if (!d) return;
    handed = d.accepted ? 'Done. The leader has these ' + count(houses.length) + '.' : 'The leader already has a list, so it was not replaced. Yours is in his planner under More, Earlier versions.';
    history.replaceState(null, '', location.pathname); shown = ''; load();
  };
  return c;
}
function draw(d) {
  const L = d.leader;
  $('say').textContent = L && d.locked ? 'Locked. Nobody else can ask.' : d.locked ? 'Locked. Nobody has access.' : L ? 'Waiting for the new phone. The old one works until you approve.' : d.requests.length ? 'Someone is asking to join.' : 'Nobody has asked yet. This page updates by itself.';
  const same = (a, b) => JSON.stringify(a.map((h) => h.label).sort()) === JSON.stringify(b.map((h) => h.label).sort());
  const cards = [], has = d.list ? d.list.houses : [];
  if (handed) cards.push(el('p', 'card', handed));
  else {
    const own = mine && mine.routes[0].stops.map((s) => ({ name: s.publicName || '', label: s.label }));
    if (own && !same(own, has)) cards.push(handCard(own, 'on this phone', { state: mine }));
    if (d.saved && !(own && same(own, d.saved.houses))) cards.push(handCard(d.saved.houses, 'saved here ' + day(d.saved.at), {}));
  }
  $('hand').replaceChildren(...cards);
  $('who').replaceChildren();
  if (L) {
    const c = el('div', 'card'), p = L.progress;
    c.append(el('p', 'ask-name', L.name), el('p', 'hint', 'Has access since ' + when(L.at) + ', code ' + L.code));
    if (p && p.phase !== 'not-started') c.append(el('p', '', (p.phase === 'finished' ? 'Finished, ' : 'Caroling, ') + p.sung + ' sung (' + when(p.at) + ')'));
    $('who').append(c);
  }
  $('asks').replaceChildren(...d.requests.map((r) => {
    const li = el('li', 'card'), row = el('div', 'ask-row');
    li.append(el('p', 'ask-name', r.name), el('p', '', 'Asked at ' + when(r.at)));
    const code = el('p', 'ask-code', r.code); code.prepend(el('span', 'hint', 'Code on his phone')); li.append(code);
    row.append(button('btn-primary', 'Approve', 'approve', r.id), button('', 'Decline', 'decline', r.id)); li.append(row);
    return li;
  }));
  const acts = [];
  if (d.locked) acts.push(button('btn-big', L ? 'Let in a different phone' : 'Let someone ask again', 'reopen'));
  else if (L) acts.push(button('btn-big', 'Never mind, stay locked', 'lock'));
  if (L) acts.push(button('btn-big btn-danger-ghost', 'Remove access', 'remove', null, 'Tap again to remove ' + L.name));
  $('acts').replaceChildren(...acts);
  $('houses').replaceChildren(el('h2', '', "The leader's list"));
  if (!d.list) { $('houses').append(el('p', 'hint', 'No houses yet.')); return; }
  $('houses').append(el('p', '', count(has.length) + ', saved ' + day(d.list.at)), houseList(has, 'Show the houses'));
  const old = el('details'), ul = el('ul', 'host-list');
  old.append(el('summary', '', 'Earlier versions'), ul);
  d.versions.forEach((v) => ul.append(el('li', '', day(v.at) + ', ' + count(v.houses))));
  $('houses').append(old);
}
async function load() {
  if (busy) return;
  try {
    const r = await fetch('api/leader', { cache: 'no-store' }), d = await r.json();
    if (!r.ok) throw new Error(d.error);
    if (!busy && JSON.stringify(d) !== shown) { shown = JSON.stringify(d); draw(d); }
    if ($('err').dataset.net) { $('err').textContent = ''; delete $('err').dataset.net; }
  } catch (e) { $('err').textContent = 'Cannot check right now. Trying again.'; $('err').dataset.net = '1'; }
}
// Church sign-ups are only visible here. David can send them to the leader, who pastes them in.
async function signups() {
  try {
    const r = await fetch('api/signups', { cache: 'no-store' }), rows = r.ok ? (await r.json()).rows.filter((x) => x.address) : [];
    if (!rows.length) return;
    const b = el('button', 'btn btn-big', 'Copy the sign-ups');
    b.onclick = () => copy(rows.map((x) => x.address + (x.no_after ? ' before ' + x.no_after : '')).join('\\n'), b, 'Copied');
    $('signups').append(el('h2', '', 'Church sign-ups'), el('p', 'hint', 'Copy them and text them to the leader. He pastes the text into the address box.'), houseList(rows.map((x) => ({ name: x.household || '', label: x.address })), count(rows.length)), b);
  } catch { /* not available */ }
}
$('copy').onclick = () => copy($('link').textContent, $('copy'), 'Link copied');
findMine().then((x) => { mine = x && x.routes && x.routes[0] && x.routes[0].stops.length ? x : null; load(); });
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
signups(); setInterval(() => { if (!document.hidden) load(); }, 4000); document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
</script></body></html>
"""


class Handler(SimpleHTTPRequestHandler):
    def _same_site(self, post):
        """Only our own host page may use /api/leader: another website cannot read or change it."""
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

    def _leader_get(self, path):
        if not self._same_site(False) and path != "/approve":
            return self._json(403, {"error": "not allowed"})
        if not leader.ready():
            return self._json(404, {"error": "not set up"})
        if path == "/approve":
            body = APPROVE_PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
            self.end_headers()
            return self.wfile.write(body)
        try:
            return self._json(200, leader.view())
        except Exception:  # noqa: BLE001
            return self._json(502, {"error": "could not reach n8n"})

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
        if path == "/api/leader":
            return self._leader_post()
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
        if parts.path in ("/approve", "/api/leader"):
            return self._leader_get(parts.path)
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
    threading.Thread(target=leader.keep_fresh, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(ROOT))).serve_forever()
