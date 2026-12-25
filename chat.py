"""Chat tab on /approve: David builds this app with DeepSeek when Claude is not available.

Each chat is one JSON file in data/chat/ (git-ignored). A send starts a thread that runs the
agent loop on this server, so it keeps going when the phone sleeps; the page polls for news.
Tools are confined to this repo. data/ is private: only HANDOFF.md, TODO notes and data/chat
can be read, and key, pem and directory files never reach DeepSeek.
"""
import json, os, re, subprocess, sys, threading, time, uuid, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TMP = Path("/tmp").resolve()
CHAT_DIR = ROOT / "data" / "chat"
MODEL = "deepseek-v4-pro"
FALLBACK_MODEL = "deepseek-chat"
API = "https://api.deepseek.com/chat/completions"
MAX_STEPS = 40
OUT_LIMIT = 4000
RESUME_AGE = 30 * 60 * 1000  # a restart picks up runs that were active this recently
CMD_TIMEOUT = 300
APPROVE_WAIT = 30 * 60
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".claude"}
SECRET_NAME = re.compile(r"(\.pem$|key|secret|token|password|\.env$|^env$|directory\.json$|pco-raw|credential)", re.I)

_key_fn = None  # set by serve.py (deepseek_key), so the key is loaded one way only
_lock = threading.Lock()
_runs = {}  # chat id -> {"stop": Event, "approve": {...} or None}
_restart = {"want": False}
_editor = {"cid": None}  # the one chat allowed to change files in this checkout right now (others use a /tmp worktree)


def setup(key_fn):
    global _key_fn
    _key_fn = key_fn
    CHAT_DIR.mkdir(parents=True, exist_ok=True)
    now = int(time.time() * 1000)
    for f in CHAT_DIR.glob("*.json"):  # a restart picks up a run that was going (restart_server, or a crash)
        try:
            c = json.loads(f.read_text())
            if c.get("status") in ("running", "waiting"):
                if now - c.get("updated", 0) < RESUME_AGE:
                    c["status"], c["note"] = "running", ""
                    c.setdefault("run_started", now)
                    _save(c)
                    _runs[c["id"]] = {"stop": threading.Event(), "approve": None, "seen": {}}
                    threading.Thread(target=_run, args=(c["id"],), daemon=True).start()
                else:
                    c["status"], c["note"] = "idle", "Stopped by a server restart. Send a message to carry on."
                    _save(c)
            if not c.get("named") and c.get("messages"):
                threading.Thread(target=_name_chat, args=(c["id"],), daemon=True).start()
        except (OSError, ValueError, KeyError):
            pass


# ---------------------------------------------------------------- storage
def _path(cid):
    if not re.fullmatch(r"[a-z0-9]{8,40}", cid or ""):
        raise ValueError("bad chat id")
    return CHAT_DIR / f"{cid}.json"


def _save(c):
    c["updated"] = int(time.time() * 1000)
    p = _path(c["id"])
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(c))
    os.replace(tmp, p)


def _load(cid):
    return json.loads(_path(cid).read_text())


def list_chats():
    out = []
    for f in CHAT_DIR.glob("*.json"):
        try:
            c = json.loads(f.read_text())
            out.append({"id": c["id"], "title": c.get("title", ""), "updated": c.get("updated", 0), "status": c.get("status", "idle"),
                        "first": next((m["content"][:80] for m in c.get("messages", []) if m["role"] == "user"), "")})
        except (OSError, ValueError, KeyError):
            pass
    return sorted(out, key=lambda c: -c["updated"])


def get_chat(cid, since=0):
    with _lock:
        c = _load(cid)
    msgs = c["messages"]
    run = _runs.get(cid)
    ask = run and run.get("approve")
    others = [{"id": k, "title": _title_of(k)} for k in list(_runs) if k != cid]
    return {"id": cid, "title": c.get("title", ""), "status": c.get("status", "idle"), "note": c.get("note", ""),
            "total": len(msgs), "messages": [{k: v for k, v in m.items() if k != "reasoning_content"} for m in msgs[since:]],
            "approve": {"command": ask["command"]} if ask and not ask["event"].is_set() else None,
            "run_started": c.get("run_started") if cid in _runs else None, "now": int(time.time() * 1000),
            "others": others, "editor": _editor["cid"] if _editor["cid"] in _runs else None}


def _title_of(cid):
    try:
        return _load(cid).get("title", "")
    except (OSError, ValueError):
        return ""


def _short_title(text):
    t = re.sub(r"\s+", " ", text).strip()
    t = re.split(r"(?<=[.!?])\s", t)[0]
    return t if len(t) <= 40 else t[:38].rsplit(" ", 1)[0] + "..."


def _name_chat(cid):
    """A 2 to 5 word title from the first message, like the Claude app. Falls back to its first words."""
    try:
        with _lock:
            c = _load(cid)
        first = next((m["content"] for m in c["messages"] if m["role"] == "user"), "")
        if not first:
            return
        title = _short_title(first)
        try:
            key = _key_fn() if _key_fn else ""
            body = json.dumps({"model": FALLBACK_MODEL, "max_tokens": 20, "temperature": 0, "messages": [
                {"role": "system", "content": "Give a 2 to 5 word title for this chat request, plain words, no quotes, no punctuation at the end."},
                {"role": "user", "content": first[:1500]}]}).encode()
            req = urllib.request.Request(API, data=body, method="POST", headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as r:
                t = json.load(r)["choices"][0]["message"]["content"].strip().strip('"\'.').replace("\u2014", ",")
            if 2 <= len(t) <= 60:
                title = t
        except Exception:  # noqa: BLE001
            pass
        with _lock:
            c = _load(cid)
            c["title"], c["named"] = title, True
            _save(c)
    except (OSError, ValueError, KeyError):
        pass


def new_chat():
    with _lock:
        return new_chat_unlocked()


def send(cid, text):
    text = str(text or "").strip()[:20000]
    if not text:
        raise ValueError("empty message")
    with _lock:
        if not cid:
            cid = new_chat_unlocked()
        c = _load(cid)
        if cid in _runs:
            raise ValueError("still working on the last message")
        c["messages"].append({"role": "user", "content": text, "at": int(time.time() * 1000)})
        first = c.get("title") in ("", "New chat")
        if first:
            c["title"] = _short_title(text)
        c["status"], c["note"], c["run_started"] = "running", "", int(time.time() * 1000)
        _save(c)
        _runs[cid] = {"stop": threading.Event(), "approve": None, "seen": {}}
    if first:
        threading.Thread(target=_name_chat, args=(cid,), daemon=True).start()
    threading.Thread(target=_run, args=(cid,), daemon=True).start()
    return cid


def new_chat_unlocked():
    c = {"id": uuid.uuid4().hex[:16], "title": "New chat", "created": int(time.time() * 1000), "status": "idle", "messages": []}
    _save(c)
    return c["id"]


def stop(cid):
    run = _runs.get(cid)
    if run:
        run["stop"].set()
        if run.get("approve"):
            run["approve"]["ok"] = False
            run["approve"]["event"].set()


def answer(cid, ok):
    run = _runs.get(cid)
    if not run or not run.get("approve"):
        raise ValueError("nothing is waiting for approval")
    run["approve"]["ok"] = bool(ok)
    run["approve"]["event"].set()


def delete_chat(cid):
    if cid in _runs:
        raise ValueError("stop it first")
    with _lock:
        _path(cid).unlink(missing_ok=True)


# ---------------------------------------------------------------- the agent loop
def system_prompt(cid=None):
    others = ", ".join(repr(_title_of(k)) for k in list(_runs) if k != cid)

    def read(p):
        try:
            return (ROOT / p).read_text()
        except OSError:
            return "(missing)"
    return (
        "You are the main developer of this app now (Carol Route, a caroling route planner). David (the owner) talks to you "
        "from a chat tab on his iPhone. Claude is not available, so you do the work yourself with your tools: read code, edit it, "
        "run tests, commit. Follow CLAUDE.md below. Ignore its parts about subagents, dispatcher chats, board updates and token "
        "rules for Claude: you have no subagents.\n\n"
        "HOW TO REPLY (David reads on a phone and often listens by text to speech):\n"
        "- Your final reply comes after your tool steps. Start with the result in one sentence (done / not done / question). "
        "Then at most 3 short bullets. Under 120 words unless David asks for detail. No headings, no tables, no code blocks, "
        "no file dumps, no lists of every file you touched. Plain words, he is not technical about code.\n"
        "- If you need a decision, end with ONE clear question he can answer in a few words.\n"
        "- Never use em dashes. Do not narrate between tool calls; just call the tools.\n\n"
        "HOW TO WORK:\n"
        "- Make a short plan in your head first, then go straight at it. Aim to finish in under 25 steps.\n"
        "- Find the spot with grep, then read_file with a narrow line range (under 80 lines). Never page through files with "
        "sed/cat/head in run_command, never read a whole big file.\n"
        "- If the same thing fails twice, stop and tell David what is blocking you instead of trying variations.\n"
        "- Never repeat a tool call you already made; its result is above.\n"
        "- Ask David before big decisions (anything public, pushing to main or release, deleting things, changing how the app "
        "works for the carolers). Pushing to main or release needs his tap on Approve.\n"
        "- Run `node --test test/*.test.mjs` after code changes.\n"
        "- Do not switch branches in this checkout (the server serves it). For other branches use `git worktree add /tmp/<name> ...`; "
        "read_file, grep, edit_file and write_file also work on paths under /tmp/.\n"
        "- After changing serve.py or chat.py, call restart_server (the server restarts right after your reply ends).\n"
        "- data/ is private: never print names, addresses or phone numbers from it, never commit it.\n"
        "- Times are Pacific. Today is " + time.strftime("%Y-%m-%d") + ".\n"
        + ("\nANOTHER CHAT IS WORKING RIGHT NOW (" + others + "). It may be changing files in this checkout. Do your edits in a "
           "git worktree under /tmp, or tell David you will wait.\n" if others else "")
        + "\n===== CLAUDE.md =====\n" + read("CLAUDE.md") + "\n\n===== data/HANDOFF.md =====\n" + read("data/HANDOFF.md")
    )


def _tool(name, desc, props, req=()):
    return {"type": "function", "function": {"name": name, "description": desc,
            "parameters": {"type": "object", "properties": props, "required": list(req)}}}


S = {"type": "string"}
I = {"type": "integer"}
TOOLS = [
    _tool("list_files", "List files in a folder of the repo (not recursive unless deep=true).", {"path": S, "deep": {"type": "boolean"}}),
    _tool("read_file", "Read a text file, with line numbers. Use start/end (1-based) for big files.", {"path": S, "start": I, "end": I}, ["path"]),
    _tool("grep", "Search the repo for a regex. Returns file:line: text. Optional path (folder or file) and glob like *.js.", {"pattern": S, "path": S, "glob": S}, ["pattern"]),
    _tool("write_file", "Create or overwrite a whole file.", {"path": S, "content": S}, ["path", "content"]),
    _tool("edit_file", "Replace exact text in a file. old must appear exactly once unless all=true.", {"path": S, "old": S, "new": S, "all": {"type": "boolean"}}, ["path", "old", "new"]),
    _tool("run_command", "Run a bash command in the repo folder (timeout 5 min, output cut). sudo, docker, systemctl, caddy, tailscale, ufw, /etc and "
          "branch switching are blocked; git push to main or release waits for David's Approve.", {"command": S}, ["command"]),
    _tool("restart_server", "Restart serve.py (to load changes to serve.py or chat.py). It restarts right after your reply ends.", {}),
]


def _call_api(messages, tools=True):
    key = _key_fn() if _key_fn else ""
    if not key:
        raise RuntimeError("no DeepSeek key on this server")
    last = None
    for model in (MODEL, FALLBACK_MODEL):
        req_body = {"model": model, "messages": messages, "max_tokens": 8000}
        if tools:
            req_body["tools"] = TOOLS
        body = json.dumps(req_body).encode()
        req = urllib.request.Request(API, data=body, method="POST",
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                return json.load(r)["choices"][0]["message"]
        except urllib.error.HTTPError as e:
            last = RuntimeError(f"DeepSeek {e.code}: {e.read()[:300].decode('utf-8', 'replace')}")
            if e.code in (400, 401, 402):
                raise last
        except Exception as e:  # noqa: BLE001
            last = e
    raise last


def _api_messages(msgs, cid=None):
    """What DeepSeek sees: every tool call answered (a restart can leave one open), reasoning only for the turn in progress."""
    out, open_calls = [], {}
    last_user = max((i for i, m in enumerate(msgs) if m["role"] == "user"), default=-1)
    for i, m in enumerate(msgs):
        if m["role"] != "tool" and open_calls:
            out += [{"role": "tool", "tool_call_id": t, "content": "(interrupted)"} for t in open_calls]
            open_calls = {}
        if m["role"] == "user":
            out.append({"role": "user", "content": m["content"]})
        elif m["role"] == "assistant":
            a = {"role": "assistant", "content": m.get("content") or ""}
            if m.get("tool_calls"):
                a["tool_calls"] = m["tool_calls"]
                open_calls = {t["id"]: 1 for t in m["tool_calls"]}
            if m.get("reasoning_content") and i > last_user:
                a["reasoning_content"] = m["reasoning_content"]
            out.append(a)
        elif m["role"] == "tool" and m.get("tool_call_id") in open_calls:
            open_calls.pop(m["tool_call_id"])
            out.append({"role": "tool", "tool_call_id": m["tool_call_id"], "content": m["content"]})
    out += [{"role": "tool", "tool_call_id": t, "content": "(interrupted)"} for t in open_calls]
    return [{"role": "system", "content": system_prompt(cid)}] + out


def _append(cid, msg, **state):
    with _lock:
        c = _load(cid)
        if msg:
            msg.setdefault("at", int(time.time() * 1000))
            c["messages"].append(msg)
        c.update(state)
        _save(c)


def _final(cid, why):
    """Out of steps: one last call without tools, so the turn always ends with a plain reply."""
    with _lock:
        msgs = _load(cid)["messages"]
    ask = _api_messages(msgs, cid) + [{"role": "user", "content": why + " Reply to David now, no tools: in under 80 words say "
                                       "what is done, what is left, and what he should say to continue."}]
    m = _call_api(ask, tools=False)
    _append(cid, {"role": "assistant", "content": m.get("content") or "I ran out of steps. Send 'go on' to continue."})


def _run(cid):
    run = _runs[cid]
    seen = run.setdefault("seen", {})
    try:
        for step in range(MAX_STEPS):
            if run["stop"].is_set():
                _append(cid, None, note="Stopped.")
                break
            with _lock:
                msgs = _load(cid)["messages"]
            m = _call_api(_api_messages(msgs, cid))
            if run["stop"].is_set():
                _append(cid, None, note="Stopped.")
                break
            a = {"role": "assistant", "content": m.get("content") or ""}
            if m.get("reasoning_content"):
                a["reasoning_content"] = m["reasoning_content"][:20000]
            calls = [{"id": t["id"], "type": "function", "function": {"name": t["function"]["name"], "arguments": t["function"].get("arguments") or "{}"}}
                     for t in (m.get("tool_calls") or [])]
            if calls:
                a["tool_calls"] = calls
            _append(cid, a)
            if not calls:
                break
            for t in calls:
                key = t["function"]["name"] + t["function"]["arguments"]
                if run["stop"].is_set():
                    out = "(stopped by David)"
                elif seen.get(key, 0) >= 1 and t["function"]["name"] in ("read_file", "grep", "list_files"):
                    out = "You already did exactly this; the result is above. Do something different or reply to David."
                else:
                    seen[key] = seen.get(key, 0) + 1
                    try:
                        args = json.loads(t["function"]["arguments"] or "{}")
                        out = run_tool(cid, t["function"]["name"], args if isinstance(args, dict) else {})
                    except Exception as e:  # noqa: BLE001
                        out = f"error: {e}"
                _append(cid, {"role": "tool", "tool_call_id": t["id"], "name": t["function"]["name"], "content": _cut(_scrub(str(out)))})
        else:
            _final(cid, f"You used all {MAX_STEPS} steps for this message.")
            _append(cid, None, note="Paused after many steps. Say 'go on' to continue.")
    except Exception as e:  # noqa: BLE001
        _append(cid, None, note=_scrub(f"Error: {e}")[:400])
    finally:
        with _lock:
            _runs.pop(cid, None)
            if _editor["cid"] == cid:
                _editor["cid"] = None
            try:
                c = _load(cid)
                c["status"] = "idle"
                _save(c)
            except (OSError, ValueError):
                pass
        _maybe_restart()


def _claim_checkout(cid):
    """One chat at a time may change files in this checkout; the other is told to use a worktree."""
    with _lock:
        if _editor["cid"] in _runs and _editor["cid"] != cid:
            raise ValueError(f"another chat ({_title_of(_editor['cid'])!r}) is changing files in this checkout right now. "
                             "Work in a git worktree under /tmp instead, or tell David you are waiting for it.")
        _editor["cid"] = cid


# ---------------------------------------------------------------- restart
def _maybe_restart():
    if not _restart["want"] or _runs:
        return
    _restart["want"] = False

    def go():
        time.sleep(1.5)
        os.chdir(ROOT)
        os.execv(sys.executable, [sys.executable] + sys.argv)
    threading.Thread(target=go, daemon=True).start()


def request_restart():
    r = subprocess.run([sys.executable, "-m", "py_compile", str(ROOT / "serve.py"), str(ROOT / "chat.py")],
                       capture_output=True, text=True, timeout=60)
    if r.returncode:
        return "Not restarting: serve.py or chat.py does not compile.\n" + r.stderr[-2000:]
    _restart["want"] = True
    return "OK. serve.py restarts right after this reply ends (about 2 seconds)."


# ---------------------------------------------------------------- tools
def _cut(s, n=OUT_LIMIT):
    return s if len(s) <= n else s[: n // 2] + f"\n... ({len(s) - n} characters cut; use grep or a narrower range) ...\n" + s[-n // 2:]


def _scrub(s):
    key = _key_fn() if _key_fn else ""
    if key and len(key) > 8:
        s = s.replace(key, "[key]")
    return re.sub(r"sk-[A-Za-z0-9]{20,}", "[key]", s)


def _data_ok(rel):
    """Inside data/ only these: HANDOFF.md, TODO-style notes, chat history."""
    p = rel.parts
    if not p or p[0] != "data":
        return True
    if len(p) == 1:
        return True  # the folder itself (listing is filtered)
    if p[1] == "chat":
        return True
    return len(p) == 2 and (p[1] == "HANDOFF.md" or re.fullmatch(r"(?i)(todo|notes?)[\w.-]*\.md", p[1]) is not None)


def _safe(path, write=False):
    path = str(path or ".").strip() or "."
    real = (ROOT / path).resolve()
    if real.is_relative_to(TMP) and not real.is_relative_to(ROOT):
        if SECRET_NAME.search(real.name):
            raise ValueError("secret file, not allowed")
        return real, real  # worktrees under /tmp
    if not real.is_relative_to(ROOT):
        raise ValueError("outside the repo (only the repo and /tmp/)")
    rel = real.relative_to(ROOT)
    if not _data_ok(rel):
        raise ValueError("private (data/ allows only HANDOFF.md, TODO notes and data/chat)")
    if rel.parts and SECRET_NAME.search(rel.name):
        raise ValueError("secret file, not allowed")
    if write and rel.parts[:1] == (".git",):
        raise ValueError("use git commands for .git")
    return real, rel


def _visible(rel):
    return not any(x in SKIP_DIRS for x in rel.parts) and _data_ok(rel) and not SECRET_NAME.search(rel.name)


def t_list_files(path=".", deep=False, **_):
    real, rel = _safe(path)
    if not real.is_dir():
        raise ValueError("not a folder")
    out = []
    it = real.rglob("*") if deep else real.iterdir()
    base = ROOT if real.is_relative_to(ROOT) else TMP
    for f in sorted(it):
        r = f.relative_to(base)
        if not _visible(r):
            continue
        out.append(str(r) + ("/" if f.is_dir() else f"  ({f.stat().st_size} B)"))
        if len(out) >= 400:
            out.append("... (more)")
            break
    return "\n".join(out) or "(empty)"


def t_read_file(path, start=None, end=None, **_):
    real, rel = _safe(path)
    lines = real.read_text(errors="replace").splitlines()
    s = max(1, int(start or 1))
    e = min(len(lines), int(end or s + 399))
    body = "\n".join(f"{i}\t{lines[i - 1]}" for i in range(s, e + 1))
    more = f"\n(lines {s}-{e} of {len(lines)})" if e < len(lines) or s > 1 else ""
    return (body or "(empty)") + more


def t_grep(pattern, path=".", glob=None, **_):
    import fnmatch
    rx = re.compile(pattern)
    real, rel = _safe(path)
    files = [real] if real.is_file() else (f for f in real.rglob("*") if f.is_file())
    out = []
    base = ROOT if real.is_relative_to(ROOT) else TMP
    for f in files:
        r = f.relative_to(base)
        if not _visible(r) or (glob and not fnmatch.fnmatch(f.name, glob)) or f.stat().st_size > 2_000_000:
            continue
        if r.parts[:1] == ("vendor",) and not str(path).startswith("vendor"):
            continue
        try:
            for i, line in enumerate(f.read_text(errors="strict").splitlines(), 1):
                if rx.search(line):
                    out.append(f"{r}:{i}: {line[:300]}")
                    if len(out) >= 150:
                        return "\n".join(out) + "\n... (more matches, narrow it)"
        except (UnicodeDecodeError, OSError):
            continue
    return "\n".join(out) or "(no matches)"


def t_write_file(cid, path, content, **_):
    real, rel = _safe(path, write=True)
    if real.is_relative_to(ROOT):
        _claim_checkout(cid)
    real.parent.mkdir(parents=True, exist_ok=True)
    real.write_text(content)
    return f"wrote {rel} ({len(content)} characters)"


def t_edit_file(cid, path, old, new, all=False, **_):
    real, rel = _safe(path, write=True)
    if real.is_relative_to(ROOT):
        _claim_checkout(cid)
    text = real.read_text()
    n = text.count(old)
    if n == 0:
        raise ValueError("old text not found")
    if n > 1 and not all:
        raise ValueError(f"old text found {n} times; add more context or set all=true")
    real.write_text(text.replace(old, new) if all else text.replace(old, new, 1))
    return f"edited {rel} ({n if all else 1} place{'s' if all and n > 1 else ''})"


BLOCKED = [
    (r"\bsudo\b|\bsu\s|\bdoas\b", "sudo is not allowed"),
    (r"\bdocker\b|\bpodman\b|\bcompose\b", "docker is not allowed here"),
    (r"\bsystemctl\b|\bjournalctl\b|\bservice\s", "systemctl is not allowed"),
    (r"\bcaddy\b", "caddy is not allowed"),
    (r"\btailscale\b", "tailscale is not allowed"),
    (r"\bufw\b|\biptables\b|\bnft\b", "firewall commands are not allowed"),
    (r"/etc\b", "/etc is off limits"),
    (r"\bcrontab\b|\bshutdown\b|\breboot\b|\bmkfs\b|\bdd\s", "not allowed"),
    (r"\b(pkill|killall)\b|\bkill\b.*serve", "use restart_server instead of killing processes"),
    (r"job-hub|\.ssh\b|\.config\b|\.env\b|\.pem\b|leader-key|signups-key|live-key|directory\.json|pco-raw|DEEPSEEK|printenv|\benv\b\s*$", "secrets are off limits"),
    (r"\bgit\s+(checkout|switch)\b(?!.*\s--\s)", "do not switch branches in this checkout; use git worktree add elsewhere"),
    (r"\bgit\s+(stash|rebase|filter-branch)\b", "not allowed in this checkout"),
]
NEEDS_OK = [
    (r"\bgit\s+push\b", lambda c: re.search(r"\b(main|release|master)\b|\bHEAD\b(?!:)|--all|--mirror|--force|\s-f\b|\+", c)
     or not re.search(r"\bgit\s+push\s+\S+\s+\S+", c)),  # bare `git push` pushes main here
    (r"\bgit\s+(reset\s+--hard|clean\b|branch\s+-D)", lambda c: True),
    (r"\bgh\s+(pr\s+merge|release|repo\s+(delete|edit)|api\b.*-X\s*(POST|PATCH|PUT|DELETE)|workflow\s+run)", lambda c: True),
]
DELETERS = r"\b(rm|rmdir|mv|shred|truncate|unlink)\b|-delete\b|--delete\b|(?<![0-9&])>\s*/(?!dev/null|tmp/)"


def check_command(cmd):
    for rx, why in BLOCKED:
        if re.search(rx, cmd):
            return "blocked", why
    for tok in re.findall(r"(?<![\w.])(\.\./\S*|~\S*|/\S+)", cmd):
        if tok.startswith("~") or tok.startswith(".."):
            outside = not (ROOT / os.path.expanduser(tok)).resolve().is_relative_to(ROOT)
        else:
            outside = not Path(tok).resolve().is_relative_to(ROOT) and not tok.startswith(("/dev/null", "/tmp/"))
        if outside and re.search(DELETERS, cmd):
            return "blocked", "deleting or moving outside the repo is not allowed"
    if True:
        for m in re.finditer(r"(?<![\w./-])data(/\S*)?(?=\s|$|/|;|\||&)", cmd):
            rest = m.group(1) or ""
            if not re.match(r"/(HANDOFF\.md|chat\b|(?i:todo|notes?)[\w.-]*\.md)", rest):
                return "blocked", "data/ is private; only data/HANDOFF.md, TODO notes and data/chat"
    for rx, test in NEEDS_OK:
        if re.search(rx, cmd) and test(cmd):
            return "ask", "needs David's approval"
    return "ok", ""


PRIVATE_LINE = re.compile(r"(^|[\s./:'\"])data/(?!HANDOFF\.md|chat/|(?i:todo|notes?)[\w.-]*\.md)")


def t_run_command(cid, command, **_):
    command = str(command or "").strip()
    verdict, why = check_command(command)
    if verdict == "blocked":
        return f"BLOCKED: {why}. Ask David to do it himself if it is really needed."
    if re.search(r"\bgit\s+(add|commit|merge|cherry-pick|revert|restore)\b", command) and not re.match(r"\s*cd\s+/tmp/", command):
        _claim_checkout(cid)
    if verdict == "ask":
        run = _runs.get(cid)
        if not run:
            return "BLOCKED: no one to approve"
        ask = {"command": command, "event": threading.Event(), "ok": False}
        run["approve"] = ask
        _append(cid, None, status="waiting")
        ask["event"].wait(APPROVE_WAIT)
        run["approve"] = None
        _append(cid, None, status="running")
        if not ask["ok"]:
            return "David did not approve this command. Do not try again unless he asks."
    env = {k: v for k, v in os.environ.items() if not re.search(r"KEY|TOKEN|SECRET|PASS", k, re.I)}
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        r = subprocess.run(["bash", "-c", command], cwd=ROOT, capture_output=True, text=True, timeout=CMD_TIMEOUT,
                           env=env, stdin=subprocess.DEVNULL, errors="replace")
        out = (r.stdout + ("\n[stderr]\n" + r.stderr if r.stderr.strip() else "")).strip()
        code = r.returncode
    except subprocess.TimeoutExpired as e:
        out, code = ((e.stdout or "") if isinstance(e.stdout, str) else "") + "\n(timed out after 5 min)", -1
    kept = [ln for ln in out.splitlines() if not PRIVATE_LINE.search(ln)]
    hidden = out.count("\n") + 1 - len(kept) if out else 0
    return f"exit {code}\n" + "\n".join(kept) + (f"\n({hidden} private data/ lines hidden)" if hidden else "")


def run_tool(cid, name, args):
    if name == "run_command":
        return t_run_command(cid, **args)
    if name == "restart_server":
        return request_restart()
    if name in ("write_file", "edit_file"):
        return (t_write_file if name == "write_file" else t_edit_file)(cid, **args)
    fn = {"list_files": t_list_files, "read_file": t_read_file, "grep": t_grep}.get(name)
    if not fn:
        return f"unknown tool {name}"
    return fn(**args)
