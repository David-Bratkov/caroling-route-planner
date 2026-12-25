// Chat tab on the host page: David talks to DeepSeek, which works on this repo on the server (chat.py).
// The work runs on the server, so it keeps going when the phone sleeps; this page only polls.
const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');
let cid = localStorage.getItem('carol-chat') || '', total = 0, timer = 0, status = 'idle', loaded = false;

async function api(method, body, query = '') {
  const r = await fetch('api/chat' + query, method === 'GET' ? { cache: 'no-store' } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong');
  return d;
}

// ---------------------------------------------------------------- tab switching (the other tabs stay as they are)
function show(on) {
  main.classList.toggle('chatting', on);
  $('p-chat').hidden = !on;
  $('tab-chat').setAttribute('aria-selected', String(on));
  if (on) {
    for (const b of document.querySelectorAll('.host-tabs button:not(#tab-chat)')) b.setAttribute('aria-selected', 'false');
    if (!loaded) { loaded = true; start(); } else poll();
  }
}
$('tab-chat').onclick = () => { show(true); scrollTo(0, 0); };
for (const b of document.querySelectorAll('.host-tabs button:not(#tab-chat)')) b.addEventListener('click', () => show(false));

// ---------------------------------------------------------------- markdown, kept small and safe (everything is escaped first)
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
function md(text) {
  const out = [], lines = text.replace(/\r/g, '').split('\n');
  let list = null, para = [];
  const flush = () => { if (para.length) out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; if (list) { out.push(`</${list}>`); list = null; } };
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
      if (para.length) { const l2 = list; list = null; flush(); list = l2; }
      if (list !== kind) { if (list) out.push(`</${list}>`); out.push(`<${kind}>`); list = kind; }
      out.push('<li>' + inline(m[2]) + '</li>');
      continue;
    }
    if (!l.trim()) { flush(); continue; }
    if (list) { out.push(`</${list}>`); list = null; }
    para.push(l);
  }
  flush();
  return out.join('');
}

// ---------------------------------------------------------------- drawing the chat
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
function callLine(name, args) {
  let a = {};
  try { a = JSON.parse(args || '{}'); } catch { /* shown raw */ }
  if (name === 'run_command') return '$ ' + (a.command || '');
  if (name === 'read_file') return 'read ' + (a.path || '') + (a.start ? ` ${a.start}-${a.end || ''}` : '');
  if (name === 'grep') return 'grep ' + (a.pattern || '') + (a.path ? ' in ' + a.path : '');
  if (name === 'edit_file' || name === 'write_file') return (name === 'edit_file' ? 'edit ' : 'write ') + (a.path || '');
  if (name === 'list_files') return 'list ' + (a.path || '.');
  return name.replace('_', ' ');
}
const pending = {}; // tool call id -> its <details>, so the result lands in the right place
function add(m) {
  const log = $('chat-log');
  if (m.role === 'user') log.append(el('div', 'msg msg-user', esc(m.content)));
  else if (m.role === 'assistant') {
    if (m.content && m.content.trim()) log.append(el('div', 'msg msg-ai', md(m.content)));
    for (const t of m.tool_calls || []) {
      const d = el('details'), s = el('summary');
      s.textContent = callLine(t.function.name, t.function.arguments) + '  ...';
      d.append(s);
      if (t.function.name === 'edit_file' || t.function.name === 'write_file') {
        try { const a = JSON.parse(t.function.arguments); const p = el('pre'); p.textContent = a.content != null ? a.content.slice(0, 3000) : '- ' + a.old + '\n+ ' + a.new; d.append(p); } catch { /* skip */ }
      }
      pending[t.id] = d;
      log.append(d);
    }
  } else if (m.role === 'tool') {
    const d = pending[m.tool_call_id];
    if (!d) return;
    const s = d.querySelector('summary');
    s.textContent = s.textContent.replace(/  \.\.\.$/, '') + (/^(error|BLOCKED|David did not)/.test(m.content) || /^exit [1-9]/.test(m.content) ? '  (failed)' : '');
    const p = el('pre'); p.textContent = m.content; d.append(p);
    delete pending[m.tool_call_id];
  }
}
function state(d) {
  status = d.status;
  const busy = status === 'running' || status === 'waiting';
  $('chat-stop').hidden = !busy;
  $('chat-send').disabled = busy;
  $('chat-state').textContent = status === 'running' ? 'Working...' : status === 'waiting' ? 'Waiting for your OK.' : d.note || '';
  $('chat-ask').hidden = !d.approve;
  if (d.approve) $('chat-cmd').textContent = d.approve.command;
}

// ---------------------------------------------------------------- loading and polling
async function chats() {
  const d = await api('GET');
  const pick = $('chat-pick');
  pick.replaceChildren(...d.chats.map((c) => { const o = el('option'); o.value = c.id; o.textContent = (c.status !== 'idle' ? '... ' : '') + (c.title || 'Chat') + ' (' + new Date(c.updated).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ')'; return o; }));
  if (!d.chats.some((c) => c.id === cid)) cid = d.chats[0] ? d.chats[0].id : '';
  if (!cid) { const o = el('option'); o.textContent = 'New chat'; o.value = ''; pick.prepend(o); }
  pick.value = cid;
}
function open(id) {
  cid = id; total = 0;
  localStorage.setItem('carol-chat', cid);
  $('chat-log').replaceChildren();
  for (const k in pending) delete pending[k];
  state({ status: 'idle' });
  if (cid) poll(true);
}
async function poll(jump) {
  clearTimeout(timer);
  if (!cid) return;
  try {
    const d = await api('GET', null, `?id=${cid}&since=${total}`);
    if (d.id !== cid) return;
    const near = innerHeight + scrollY > document.body.scrollHeight - 160;
    for (const m of d.messages) add(m);
    total = d.total;
    state(d);
    if ((jump || near) && d.messages.length) $('chat-form').scrollIntoView({ block: 'end' });
    if (jump) $('chat-form').scrollIntoView({ block: 'end' });
  } catch (e) {
    $('chat-state').textContent = e.message;
  }
  if (main.classList.contains('chatting') && !document.hidden) timer = setTimeout(poll, status === 'idle' ? 15000 : 1500);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && main.classList.contains('chatting')) { poll(); chats().catch(() => {}); } });
async function start() {
  try { await chats(); } catch (e) { $('chat-state').textContent = e.message; }
  open(cid);
}

$('chat-pick').onchange = () => open($('chat-pick').value);
$('chat-new').onclick = async () => { const d = await api('POST', { do: 'new' }); cid = d.id; await chats(); open(cid); $('chat-text').focus(); };
$('chat-stop').onclick = () => api('POST', { do: 'stop', id: cid }).then(() => poll()).catch((e) => { $('chat-state').textContent = e.message; });
$('chat-yes').onclick = () => api('POST', { do: 'approve', id: cid }).then(() => poll()).catch((e) => { $('chat-state').textContent = e.message; });
$('chat-no').onclick = () => api('POST', { do: 'deny', id: cid }).then(() => poll()).catch((e) => { $('chat-state').textContent = e.message; });
$('chat-form').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('chat-text').value.trim();
  if (!text || status !== 'idle') return;
  $('chat-send').disabled = true;
  try {
    const d = await api('POST', { do: 'send', id: cid, text });
    $('chat-text').value = '';
    if (d.id !== cid) { cid = d.id; localStorage.setItem('carol-chat', cid); }
    status = 'running';
    await chats();
    poll(true);
  } catch (err) {
    $('chat-state').textContent = err.message;
    $('chat-send').disabled = false;
  }
};
