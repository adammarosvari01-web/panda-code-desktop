'use strict';
const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const input = $('#input'), msgs = $('#messages'), chat = $('#chat'), promptBox = $('#prompt'), slashBox = $('#slash');
const store = { get: k => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v) };

let py, state = {}, sessions = [], commands = [], files = [], stream = null, busy = false, menu = null, slashAt = 0, trail = [], trailAt = -1;
const send = o => py.send(JSON.stringify(o));

// ── markdown (escape first, then format) ──
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inline = s => s.split(/(`[^`]+`)/).map(p => p.length > 1 && p.startsWith('`') && p.endsWith('`') ? `<code>${p.slice(1, -1)}</code>`
  : p.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, '$1<i>$2</i>').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')).join('');
function markdown(text) {
  return text.split(/^```/m).map((part, i) => {
    if (i % 2) {
      const nl = part.indexOf('\n'), lang = part.slice(0, nl).trim(), code = part.slice(nl + 1).replace(/\n$/, '');
      return `<div class="code"><div><span>${esc(lang || 'code')}</span><button class="copy">Copy</button></div><pre><code>${esc(code)}</code></pre></div>`;
    }
    let html = '', list = null, para = [];
    const flush = () => { if (para.length) { html += `<p>${para.join('<br>')}</p>`; para = []; } if (list) { html += `</${list}>`; list = null; } };
    for (const line of esc(part).split('\n')) {
      let m;
      if (!line.trim()) flush();
      else if ((m = line.match(/^#{1,6}\s+(.*)/))) { flush(); html += `<h3>${inline(m[1])}</h3>`; }
      else if ((m = line.match(/^\s*([-*]|\d+\.)\s+(.*)/))) {
        const kind = /\d/.test(m[1]) ? 'ol' : 'ul';
        if (list !== kind) { flush(); list = kind; html += `<${kind}>`; }
        html += `<li>${inline(m[2])}</li>`;
      } else { if (list) flush(); para.push(inline(line)); }
    }
    flush();
    return html;
  }).join('');
}

// ── chat ──
const atBottom = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
function add(role, text) {
  const stick = atBottom();
  document.body.classList.remove('empty'); $('#import').hidden = true;
  const d = el('div', 'msg ' + role);
  if (role === 'assistant') d.innerHTML = markdown(text);
  else if (role === 'log') addLog(d, text);
  else d.textContent = text;
  msgs.append(d);
  if (stick || role === 'user') chat.scrollTop = chat.scrollHeight;
  return d;
}
function addLog(d, text) {
  text.split('\n').forEach((line, i) => {
    if (i) d.append('\n');
    const kind = /^[\s│⎿]*(\d+\s+)?\+ /.test(line) ? 'add' : /^[\s│⎿]*(\d+\s+)?- /.test(line) ? 'del' : '';
    d.append(kind ? el('span', kind, line) : line);
  });
}
function clearChat() { msgs.replaceChildren(); stream = null; document.body.classList.add('empty'); offerImport(); }
function offerImport() { $('#import').hidden = store.get('importDismissed') === '1' || !document.body.classList.contains('empty'); }

// ── sidebar ──
function row(label, onClick, onDelete, on) {
  const r = el('div', 'row' + (on ? ' on' : '')), b = el('button', 'name', label);
  b.title = label; b.onclick = onClick; r.append(b);
  if (onDelete) { const x = el('button', 'x', '✕'); x.title = 'Delete chat'; x.onclick = onDelete; r.append(x); }
  return r;
}
let projectFilter = null;
function drawSidebar() {
  const q = $('#search').value.toLowerCase();
  const dirs = [...new Set(sessions.map(s => s.cwd).filter(Boolean))].slice(0, 6);
  $('#projects').replaceChildren(...(dirs.length ? dirs.map(d => row(d.split(/[\\/]/).pop() || d, () => { projectFilter = projectFilter === d ? null : d; if (projectFilter) send({ t: 'cwd', path: d }); drawSidebar(); }, null, projectFilter === d)) : [el('div', 'empty', 'No projects')]));
  const list = sessions.filter(s => (!projectFilter || s.cwd === projectFilter) && (!q || s.title.toLowerCase().includes(q)));
  $('#recents').replaceChildren(...(list.length ? list.map(s => row(s.title, () => open(s.id), () => { if (confirm(`Delete "${s.title}"?`)) send({ t: 'del', id: s.id }); }, s.id === state.session)) : [el('div', 'empty', 'No chats yet')]));
}
function open(id, keepTrail) {
  if (!keepTrail) { trail = trail.slice(0, trailAt + 1); trail.push(id); trailAt = trail.length - 1; }
  send({ t: 'load', id });
}
function step(n) { if (trail[trailAt + n] && !busy) { trailAt += n; open(trail[trailAt], true); } }

// ── menus and questions from the engine ──
function showMenu(m) {
  menu = { ...m, sel: Math.min(m.current, m.items.length - 1) };
  const opts = el('div', 'opts');
  m.items.forEach((it, i) => {
    const b = el('button', 'opt'); b.append(`${i + 1}. ${it.label}`);
    if (it.desc) b.append(el('small', '', it.desc));
    b.onclick = () => choose(i); opts.append(b);
  });
  promptBox.replaceChildren(el('div', 'title', m.title.trim()), opts);
  promptBox.hidden = false; markMenu(); input.blur();
}
function markMenu() { promptBox.querySelectorAll('.opt').forEach((b, i) => { b.classList.toggle('on', i === menu.sel); if (i === menu.sel) b.scrollIntoView({ block: 'nearest' }); }); }
function choose(i) { send({ t: 'menu', id: menu.id, i }); closePrompt(); }
function showAsk(m) {
  const box = el('input'); box.placeholder = 'Type your answer, then press Enter';
  box.onkeydown = e => { if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); send({ t: 'answer', id: m.id, text: e.key === 'Enter' ? box.value : '\x1b' }); closePrompt(); } };
  promptBox.replaceChildren(el('div', 'title', m.q.trim()), box); promptBox.hidden = false; box.focus();
}
function closePrompt() { menu = null; promptBox.hidden = true; input.focus(); }

// ── composer ──
function setBusy(b) { busy = b; updateSend(); }
function updateSend() {
  const typed = input.value.trim() || files.length;
  const s = $('#send');
  s.classList.toggle('stop', busy && !typed); s.title = busy && !typed ? 'Stop (Esc)' : 'Send';
  s.disabled = !busy && !typed;
}
function grow() { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; updateSend(); }
function drawChips() {
  $('#chips').replaceChildren(...files.map((f, i) => {
    const c = el('span', 'chip', f.split(/[\\/]/).pop()), x = el('button', '', '✕');
    c.title = f; x.onclick = () => { files.splice(i, 1); drawChips(); }; c.append(x); return c;
  }));
  updateSend();
}
function submit(text = input.value) {
  text = text.trim();
  if (!text && !files.length) return;
  if (/^\/exit$/.test(text)) return py.window('close');
  if (/^\/(clear|new)$/.test(text)) { input.value = ''; grow(); return send({ t: 'new' }); }
  const full = [text || 'Look at the attached files.', ...files.map(f => `@"${f}"`)].join(' ');
  add('user', text + (files.length ? `\n📎 ${files.map(f => f.split(/[\\/]/).pop()).join(', ')}` : ''));
  send({ t: 'input', text: full });
  input.value = ''; files = []; drawChips(); slashBox.hidden = true; grow();
  setBusy(true);
}
function run(cmd) { if (!busy) submit(cmd); }
function prefill(t) { input.value = t; input.focus(); grow(); }
function drawSlash() {
  const v = input.value;
  const hits = v.startsWith('/') && !v.includes(' ') ? commands.filter(c => c.startsWith(v) && c !== v) : [];
  slashAt = 0; slashBox.hidden = !hits.length;
  slashBox.replaceChildren(...hits.map((c, i) => { const b = el('button', i ? '' : 'on', c); b.onclick = () => { prefill(c + ' '); slashBox.hidden = true; }; return b; }));
}
async function pickProject() { const d = await py.pickFolder(); if (d) send({ t: 'cwd', path: d }); }

input.addEventListener('input', () => { grow(); drawSlash(); });
input.addEventListener('keydown', e => {
  if (!slashBox.hidden) {
    const items = [...slashBox.children];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[slashAt].classList.remove('on'); slashAt = (slashAt + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; items[slashAt].classList.add('on'); items[slashAt].scrollIntoView({ block: 'nearest' }); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); items[slashAt].click(); return; }
    if (e.key === 'Escape') { e.stopPropagation(); slashBox.hidden = true; return; }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
});
input.addEventListener('paste', async e => {
  if (![...e.clipboardData.items].some(i => i.type.startsWith('image/'))) return;
  e.preventDefault();
  const p = await py.pasteImage(); if (p) { files.push(p); drawChips(); }
});

document.addEventListener('keydown', e => {
  if (menu) {
    const n = menu.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); menu.sel = (menu.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; markMenu(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(menu.sel); }
    else if (e.key === 'Escape') choose(-1);
    else if (/^[1-9]$/.test(e.key) && +e.key <= n) { e.preventDefault(); choose(+e.key - 1); }
    return;
  }
  if (e.key === 'Escape') { $('#drop').hidden = true; if (busy) send({ t: 'stop' }); }
  else if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); const s = $('#mode'); s.selectedIndex = (s.selectedIndex + 1) % 3; send({ t: 'mode', mode: s.value }); }
  else if (e.ctrlKey && e.key === 'n') { e.preventDefault(); actions.new(); }
  else if (e.ctrlKey && e.key === 'b') { e.preventDefault(); actions.sidebar(); }
  else if (e.ctrlKey && e.key === 'k') { e.preventDefault(); actions.search(); }
});

// ── buttons ──
const actions = {
  new: () => { if (!busy) { projectFilter = null; send({ t: 'new' }); input.focus(); } },
  sidebar: () => document.body.classList.toggle('nosidebar'),
  back: () => step(-1),
  fwd: () => step(1),
  search: () => { document.body.classList.remove('nosidebar'); const s = $('#search'); s.hidden = !s.hidden; if (!s.hidden) s.focus(); else { s.value = ''; drawSidebar(); } },
};
let zoom = 1;
const setZoom = z => { zoom = Math.min(1.6, Math.max(0.7, z)); document.body.style.zoom = zoom; };
const MENUS = {
  File: [['New chat', actions.new], ['Open project folder…', pickProject], ['Import from Claude Code', () => send({ t: 'import' })], ['Restart engine', () => { clearChat(); setBusy(false); closePrompt(); py.start(); }], ['Exit', () => py.window('close')]],
  Edit: [['Undo last file change', () => run('/undo')], ['Copy last reply', () => run('/copy')], ['Settings', () => run('/config')]],
  View: [['Toggle sidebar', actions.sidebar], ['Zoom in', () => setZoom(zoom + 0.1)], ['Zoom out', () => setZoom(zoom - 0.1)], ['Reset zoom', () => setZoom(1)]],
  Help: [['All commands', () => run('/help')], ['Check my setup', () => run('/doctor')], ['Show memory', () => run('/memory')], ['Show tools', () => run('/tools')]],
  Brand: [['Choose a model…', () => run('/model')], ['Change AI server…', () => run('/provider')], ['Status', () => run('/status')], ['Update Panda Code', () => run('/update')]],
};
document.addEventListener('click', e => {
  const b = e.target.closest('button'), drop = $('#drop');
  const openMenu = b && b.dataset.menu;
  if (!openMenu) drop.hidden = true;
  if (!b) return;
  if (openMenu) {
    drop.replaceChildren(...MENUS[openMenu].map(([label, fn]) => { const i = el('button', '', label); i.onclick = fn; return i; }));
    const r = b.getBoundingClientRect(); drop.style.left = r.left / zoom + 'px'; drop.style.top = (r.bottom + 4) / zoom + 'px'; drop.hidden = false;
  }
  if (b.dataset.act) actions[b.dataset.act]();
  if (b.dataset.run) run(b.dataset.run);
  if (b.dataset.prefill) prefill(b.dataset.prefill);
  if (b.dataset.win) py.window(b.dataset.win);
  if (b.classList.contains('copy')) { py.copy(b.closest('.code').querySelector('code').textContent); b.textContent = 'Copied'; }
});
$('#titlebar').addEventListener('mousedown', e => { if (e.button === 0 && !e.target.closest('button')) py.window('move'); });
$('#titlebar').addEventListener('dblclick', e => { if (!e.target.closest('button')) py.window('max'); });
$('#edges').addEventListener('mousedown', e => { if (e.target.dataset.e) py.window('size:' + e.target.dataset.e); });
$('#send').onclick = () => (busy && !input.value.trim() && !files.length) ? send({ t: 'stop' }) : submit();
$('#attach').onclick = async () => { files.push(...await py.pickFiles()); drawChips(); input.focus(); };
$('#project').onclick = pickProject;
$('#search').oninput = drawSidebar;
$('#mode').onchange = e => send({ t: 'mode', mode: e.target.value });
$('#model').onchange = e => send({ t: 'model', name: e.target.value });
$('#effort').onchange = e => send({ t: 'effort', effort: e.target.value });
$('#doimport').onclick = () => { send({ t: 'import' }); store.set('importDismissed', '1'); $('#import').hidden = true; };
$('#noimport').onclick = () => { store.set('importDismissed', '1'); $('#import').hidden = true; };
$('#bell').classList.toggle('on', store.get('notify') === '1');
$('#bell').onclick = () => { const on = store.get('notify') !== '1'; store.set('notify', on ? '1' : '0'); $('#bell').classList.toggle('on', on); toast(on ? 'You will be told when Panda finishes.' : 'Notifications off.'); };

let toastTimer;
function toast(text) { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 3500); }

// Speed: counted live from the streamed pieces, then replaced by the server's own figure.
let firstAt = 0, pieces = 0;
const showTps = n => { $('#tps').textContent = n ? `${Math.round(n)} tok/s` : '– tok/s'; };

// ── messages from the engine ──
const on = {
  hello: m => { commands = m.commands; document.title = 'Panda Code ' + m.version; },
  state: m => {
    state = m; setBusy(m.busy);
    $('#mode').value = m.mode; $('#effort').value = m.effort; $('#model').value = m.model;
    $('#project span').textContent = m.cwd || 'Choose project';
    $('#stats').textContent = m.ctx ? `${m.ctx}% context` : '';
    showTps(m.tps);
    drawSidebar();
  },
  models: m => { $('#model').replaceChildren(...m.models.map(n => { const o = el('option', '', n.replace(/:latest$/, '')); o.value = n; return o; })); if (state.model) $('#model').value = state.model; },
  sessions: m => { sessions = m.list; drawSidebar(); },
  history: m => { clearChat(); m.items.forEach(i => add(i.role, i.text)); chat.scrollTop = chat.scrollHeight; },
  log: m => { if (m.text.trim()) add('log', m.text); },
  astart: () => { stream = { el: null, text: '' }; firstAt = 0; pieces = 0; },
  delta: m => {
    if (!stream) return;
    stream.text += m.text;
    if (!firstAt) firstAt = performance.now();
    const secs = (performance.now() - firstAt) / 1000;
    if (++pieces > 5 && secs > 0.3) showTps(pieces / secs);
    const shown = stream.text.replace(/<think>[\s\S]*?(<\/think>|$)|<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
    if (!shown) return;
    stream.el ||= add('assistant', '');
    const stick = atBottom(); stream.el.innerHTML = markdown(shown); if (stick) chat.scrollTop = chat.scrollHeight;
  },
  aend: m => {
    if (stream?.el && m.text !== null) { if (m.text) stream.el.innerHTML = markdown(m.text); else stream.el.remove(); }
    else if (stream && !stream.el && m.text) add('assistant', m.text);
    stream = null;
  },
  status: m => {
    $('#status').hidden = !m.label;
    if (m.label) { $('#status span').textContent = `${m.label}… ${m.secs}s${m.tokens ? ` · ${m.tokens} tokens` : ''} · Esc to stop`; setBusy(true); }
  },
  menu: showMenu,
  ask: showAsk,
  closemenu: closePrompt,
  idle: () => {
    $('#status').hidden = true;
    if (busy && store.get('notify') === '1' && !document.hasFocus()) new Notification('Panda Code', { body: 'Panda is done.' });
    setBusy(false);
  },
  toast: m => toast(m.text),
  exit: () => { setBusy(false); $('#status').hidden = true; add('log', 'The engine stopped. Use File → Restart engine.'); },
};

document.body.classList.add('empty');
offerImport(); updateSend();
new QWebChannel(qt.webChannelTransport, channel => {
  py = channel.objects.py;
  py.msg.connect(line => { let m; try { m = JSON.parse(line); } catch { return; } on[m.t]?.(m); });
  py.start();
  input.focus();
});
