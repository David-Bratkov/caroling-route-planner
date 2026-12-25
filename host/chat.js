// Chat tab on the host page: David talks to DeepSeek, which works on this repo on the server (chat.py).
// The work runs on the server, so it keeps going when the phone sleeps; this page only polls.
// Laid out like the Claude app: his messages and DeepSeek's replies are the thread, the tool steps of a turn
// fold into one quiet "Did 6 steps" line, long replies are cut with "Show more", and only the last few turns
// are drawn until he asks for earlier ones.
const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');
const SHOW_TURNS = 4; // turns drawn when a chat opens; "Show earlier messages" draws the rest
let cid = localStorage.getItem('carol-chat') || '', total = 0, timer = 0, tick = 0, status = 'idle', loaded = false;
let msgs = [], allTurns = false, list = [], runBase = null; // runBase: { started, at } to count the working time locally

async function api(method, body, query = '') {
  const r = await fetch('api/chat' + query, method === 'GET' ? { cache: 'no-store' } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong');
  return d;
}

// ---------------------------------------------------------------- tab switching (the other tabs stay as they are)
let lastTab = 'my';
function show(on) {
  main.classList.toggle('chatting', on);
  $('p-chat').hidden = !on;
  if (on) {
    const sel = document.querySelector('.host-tabs button[aria-selected="true"]:not(#tab-chat)');
    if (sel) lastTab = sel.id.slice(4);
    for (const b of document.querySelectorAll('.host-tabs button')) b.setAttribute('aria-selected', String(b.id === 'tab-chat'));
    fit();
    if (!loaded) { loaded = true; start(); } else poll();
  } else {
    $('tab-chat').setAttribute('aria-selected', 'false');
    $('p-chat').style.height = '';
  }
}
$('tab-chat').onclick = () => { show(true); };
$('chat-back').onclick = () => { show(false); $('tab-' + lastTab).setAttribute('aria-selected', 'true'); };
for (const b of document.querySelectorAll('.host-tabs button:not(#tab-chat)')) b.addEventListener('click', () => show(false));

// iPhone keyboard: keep the box right above it (100dvh does not shrink for the keyboard)
function fit() {
  if (!main.classList.contains('chatting') || !window.visualViewport) return;
  const log = $('chat-log'), bottom = atBottom();
  $('p-chat').style.height = visualViewport.height + 'px';
  window.scrollTo(0, 0);
  if (bottom) log.scrollTop = log.scrollHeight;
}
if (window.visualViewport) visualViewport.addEventListener('resize', fit);

// ---------------------------------------------------------------- markdown, kept small and safe (everything is escaped first)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
function md(text) {
  const out = [], lines = text.replace(/\r/g, '').split('\n');
  let lst = null, para = [];
  const flush = () => { if (para.length) out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; if (lst) { out.push(`</${lst}>`); lst = null; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
      continue;
    }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { flush(); out.push(`<h3>${inline(m[2])}</h3>`); continue; }
    if ((m = l.match(/^\s*([-*]|\d+[.)])\s+(.*)/))) {
      const kind = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (para.length) { const l2 = lst; lst = null; flush(); lst = l2; }
      if (lst !== kind) { if (lst) out.push(`</${lst}>`); out.push(`<${kind}>`); lst = kind; }
      out.push('<li>' + inline(m[2]) + '</li>');
      continue;
    }
    if (!l.trim()) { flush(); continue; }
    if (lst) { out.push(`</${lst}>`); lst = null; }
    para.push(l);
  }
  flush();
  return out.join('');
}

// ---------------------------------------------------------------- one turn = his message, the folded steps, the reply
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
const short = (s, n = 70) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '...' : s; };
const base = (p) => String(p || '').replace(/^\/tmp\/[^/]+\//, '').replace(/^\.\//, '') || 'the app';
function stepLabel(name, args) {
  let a = {};
  try { a = JSON.parse(args || '{}'); } catch { /* shown plain */ }
  if (name === 'run_command') {
    const c = String(a.command || '').replace(/^cd \S+ && /, '');
    if (/node --test/.test(c)) return 'Ran the tests';
    if (/git push/.test(c)) return 'Pushed to GitHub';
    if (/git commit/.test(c)) return 'Saved a commit';
    if (/git worktree add/.test(c)) return 'Made a work copy of a branch';
    return 'Ran ' + short(c, 60);
  }
  if (name === 'read_file') return 'Read ' + base(a.path) + (a.start ? ` (lines ${a.start}-${a.end || ''})` : '');
  if (name === 'grep') return 'Searched for ' + short(a.pattern, 40);
  if (name === 'edit_file') return 'Edited ' + base(a.path);
  if (name === 'write_file') return 'Wrote ' + base(a.path);
  if (name === 'list_files') return 'Looked in ' + base(a.path || '.');
  if (name === 'restart_server') return 'Restarted the server';
  return name.replace(/_/g, ' ');
}
const failed = (s) => /^(error|BLOCKED|David did not)/.test(s) || /^exit [1-9-]/.test(s);

let turn = null; // the turn being drawn
const pending = {}; // tool call id -> its <li>, so the result lands in the right place
function newTurn(m) {
  const t = { el: el('div', 'turn'), steps: null, ol: null, n: 0, bad: 0, last: '' };
  if (m) {
    const u = el('div', 'msg msg-user'); u.textContent = m.content;
    t.el.append(u);
    clampLater(u);
  }
  $('chat-log').append(t.el);
  turn = t;
  return t;
}
function stepsOf(t) {
  if (!t.steps) {
    t.steps = el('details', 'steps');
    t.steps.append(el('summary'));
    t.ol = el('ol');
    t.steps.append(t.ol);
    const u = t.el.querySelector('.msg-user');
    const after = u && u.nextElementSibling && u.nextElementSibling.classList.contains('chat-more') ? u.nextElementSibling : u;
    if (after) after.after(t.steps); else t.el.prepend(t.steps);
  }
  return t.steps;
}
function summary(t) {
  if (!t.steps) return;
  t.steps.querySelector('summary').textContent = `Did ${t.n} step${t.n === 1 ? '' : 's'}` + (t.bad ? `, ${t.bad} hit a snag` : '');
}
function add(m) {
  if (m.role === 'user') { newTurn(m); return; }
  const t = turn || newTurn(null);
  if (m.role === 'assistant') {
    const calls = m.tool_calls || [];
    const text = (m.content || '').trim();
    if (calls.length) {
      stepsOf(t);
      if (text) t.ol.append(el('li', 'say', esc(short(text, 300))));
      for (const c of calls) {
        const li = el('li'), b = el('button');
        b.type = 'button';
        b.textContent = t.last = stepLabel(c.function.name, c.function.arguments);
        li.append(b);
        li._call = c;
        b.onclick = () => openStep(li);
        t.ol.append(li);
        pending[c.id] = li;
        t.n++;
      }
      summary(t);
    } else if (text) {
      const a = el('div', 'msg msg-ai', md(text));
      t.el.append(a);
      clampLater(a);
    }
  } else if (m.role === 'tool') {
    const li = pending[m.tool_call_id];
    if (!li) return;
    delete pending[m.tool_call_id];
    li._out = m.content;
    if (failed(m.content)) { li.classList.add('bad'); li.firstChild.textContent = 'Snag: ' + li.firstChild.textContent; t.bad++; summary(t); }
  }
}
function openStep(li) {
  const pre = li.querySelector('pre');
  if (pre) { pre.remove(); return; }
  const p = el('pre');
  let what = '';
  try {
    const a = JSON.parse(li._call.function.arguments || '{}');
    if (li._call.function.name === 'run_command') what = '$ ' + a.command + '\n\n';
    if (li._call.function.name === 'edit_file') what = '- ' + short(a.old, 600) + '\n+ ' + short(a.new, 600) + '\n\n';
  } catch { /* skip */ }
  p.textContent = what + (li._out == null ? '(still running)' : li._out.slice(0, 4000));
  li.append(p);
}
// long messages: cut to a few lines with "Show more" (measured once they are on the page)
function clampLater(node) {
  requestAnimationFrame(() => {
    const max = node.classList.contains('msg-user') ? 140 : 300;
    if (node.scrollHeight <= max + 40) return;
    const bottom = atBottom();
    node.classList.add('clamp');
    const b = el('button', 'chat-more');
    b.type = 'button';
    b.textContent = 'Show more';
    b.onclick = () => { const on = node.classList.toggle('clamp'); b.textContent = on ? 'Show more' : 'Show less'; };
    node.after(b);
    if (bottom) toBottom();
  });
}

// ---------------------------------------------------------------- drawing a whole chat, and what changes while it works
function draw() {
  const log = $('chat-log');
  log.replaceChildren();
  turn = null;
  for (const k in pending) delete pending[k];
  if (!msgs.length) { log.append(el('p', 'chat-empty', 'Ask DeepSeek to build or fix something in the app.')); return; }
  const starts = msgs.map((m, i) => (m.role === 'user' ? i : -1)).filter((i) => i >= 0);
  let from = 0;
  if (!allTurns && starts.length > SHOW_TURNS) {
    from = starts[starts.length - SHOW_TURNS];
    const b = el('button', 'chat-earlier');
    b.type = 'button';
    b.textContent = `Show earlier messages (${starts.length - SHOW_TURNS} more)`;
    b.onclick = () => { allTurns = true; const h = log.scrollHeight; draw(); log.scrollTop = log.scrollHeight - h; };
    log.append(b);
  }
  for (let i = from; i < msgs.length; i++) add(msgs[i]);
}
function atBottom() { const log = $('chat-log'); return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }
function toBottom() { const log = $('chat-log'); log.scrollTop = log.scrollHeight; $('chat-jump').hidden = true; }
$('chat-log').addEventListener('scroll', () => { if (atBottom()) $('chat-jump').hidden = true; }, { passive: true });
$('chat-jump').onclick = toBottom;

const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function work(d) {
  let w = $('chat-work');
  const busy = status === 'running' || status === 'waiting';
  if (!busy) { if (w) w.remove(); clearInterval(tick); tick = 0; return; }
  if (!w) { w = el('div', '', '<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span><b></b><span class="now"></span></span>'); w.id = 'chat-work'; }
  $('chat-log').append(w); // always last
  const t = turn;
  const ing = { Ran: 'running', Read: 'reading', Searched: 'searching', Edited: 'editing', Wrote: 'writing', Looked: 'looking', Pushed: 'pushing', Saved: 'saving', Made: 'making', Restarted: 'restarting' };
  const now = t && t.last ? 'Now ' + t.last.replace(/^(Snag: )?(\w+)/, (x, s, v) => ing[v] || v.toLowerCase()) : 'Thinking';
  w.querySelector('.now').textContent = status === 'waiting' ? 'Waiting for your OK below' : now;
  const paint = () => { w.querySelector('b').textContent = 'Working ' + (runBase ? clock(Date.now() - runBase.at + runBase.since) : ''); };
  paint();
  if (!tick) tick = setInterval(paint, 1000);
}
function state(d) {
  status = d.status;
  const busy = status === 'running' || status === 'waiting';
  runBase = busy && d.run_started ? { at: Date.now(), since: d.now - d.run_started } : null;
  $('chat-stop').hidden = !busy;
  $('chat-send').hidden = busy;
  $('chat-ask').hidden = !d.approve;
  if (d.approve) $('chat-cmd').textContent = d.approve.command;
  $('chat-name').textContent = d.title && d.title !== 'New chat' ? d.title : 'New chat';
  const others = (d.others || []).filter((o) => o.id !== cid);
  $('chat-warn').hidden = !others.length;
  if (others.length) $('chat-warn').textContent = `"${short(others[0].title, 32)}" is also working. Only one chat edits the app at a time.`;
  const log = $('chat-log');
  const old = log.querySelector('.chat-note');
  if (old) old.remove();
  if (!busy && d.note) (turn ? turn.el : log).append(el('p', 'chat-note', esc(d.note)));
  work(d);
}

// ---------------------------------------------------------------- the chat list (tap the title)
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }); };
async function chats() {
  const d = await api('GET');
  list = d.chats;
  if (!list.some((c) => c.id === cid)) cid = list[0] ? list[0].id : '';
  drawList();
}
function drawList() {
  const box = $('chat-list');
  box.replaceChildren(...list.map((c) => {
    const b = el('button');
    b.type = 'button';
    b.setAttribute('aria-current', String(c.id === cid));
    const on = c.status !== 'idle';
    b.innerHTML = `<b>${esc(c.title && c.title !== 'New chat' ? c.title : short(c.first, 40) || 'New chat')}</b><small class="${on ? 'on' : ''}">${on ? 'Working now' : esc(ago(c.updated))}</small>`;
    b.onclick = () => { menu(false); open(c.id); };
    return b;
  }));
}
function menu(on) {
  $('chat-list').hidden = !on;
  $('chat-title').setAttribute('aria-expanded', String(on));
  if (on) chats().catch(() => {});
}
$('chat-title').onclick = () => menu($('chat-list').hidden);
$('chat-log').addEventListener('pointerdown', () => menu(false));

// ---------------------------------------------------------------- loading and polling
function open(id) {
  cid = id; total = 0; msgs = []; allTurns = false;
  localStorage.setItem('carol-chat', cid);
  $('chat-log').replaceChildren();
  turn = null;
  state({ status: 'idle', title: (list.find((c) => c.id === id) || {}).title });
  if (cid) poll(true); else draw();
}
async function poll(jump) {
  clearTimeout(timer);
  if (!cid) return;
  try {
    const id = cid;
    const d = await api('GET', null, `?id=${id}&since=${total}`);
    if (id !== cid || d.id !== cid) return;
    const bottom = atBottom();
    if (total === 0) { msgs = d.messages; draw(); } else { msgs.push(...d.messages); for (const m of d.messages) add(m); }
    const grew = d.messages.length > 0;
    total = d.total;
    const was = status;
    state(d);
    if (jump || (bottom && grew) || (bottom && was !== status)) toBottom();
    else if (grew) $('chat-jump').hidden = false;
    if (was !== status || (jump && list.length)) chats().catch(() => {});
  } catch (e) {
    showError(e.message);
  }
  if (main.classList.contains('chatting') && !document.hidden) timer = setTimeout(poll, status === 'idle' ? 15000 : 1500);
}
function showError(text) {
  const log = $('chat-log');
  const p = el('p', 'chat-note', esc(text));
  log.append(p);
  if (atBottom()) toBottom();
  setTimeout(() => p.remove(), 8000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && main.classList.contains('chatting')) poll(); });
async function start() {
  try { await chats(); } catch (e) { showError(e.message); }
  open(cid);
}

$('chat-new').onclick = () => { menu(false); cid = ''; open(''); $('chat-text').focus(); };
$('chat-stop').onclick = () => api('POST', { do: 'stop', id: cid }).then(() => poll()).catch((e) => showError(e.message));
$('chat-yes').onclick = () => api('POST', { do: 'approve', id: cid }).then(() => poll()).catch((e) => showError(e.message));
$('chat-no').onclick = () => api('POST', { do: 'deny', id: cid }).then(() => poll()).catch((e) => showError(e.message));
$('chat-form').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('chat-text').value.trim();
  if (!text || status !== 'idle') return;
  $('chat-send').disabled = true;
  try {
    const d = await api('POST', { do: 'send', id: cid, text });
    $('chat-text').value = '';
    grow();
    if (d.id !== cid) { cid = d.id; localStorage.setItem('carol-chat', cid); total = 0; msgs = []; }
    await poll(true);
    chats().catch(() => {});
  } catch (err) {
    showError(err.message);
  } finally {
    $('chat-send').disabled = false;
  }
};

// keep the box one line until the text needs more room
function grow() {
  const ta = $('chat-text');
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 180) + 'px';
}
$('chat-text').addEventListener('input', grow);
