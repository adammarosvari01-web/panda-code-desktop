// Runs the real panda.js engine and swaps its terminal front end for a JSON-lines protocol on stdin/stdout.
// The engine file is never edited: it is compiled in memory with its final main() call replaced by boot code.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');

const engine = process.env.PANDA_JS || [
  path.join(os.homedir(), '.local/share/panda-code/panda.js'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'PandaCode', 'panda.js'),
  path.join(__dirname, 'engine', 'panda.js'),
].find(p => p && fs.existsSync(p));

// Everything below runs inside the engine's own scope, so it can reassign its functions.
function boot() {
  const readline = require('readline');
  const rawWrite = process.stdout.write.bind(process.stdout);
  const send = o => rawWrite(JSON.stringify(o) + '\n');
  const clean = s => stripAnsi(String(s)).replace(/\x1b\][^\x07]*\x07|\x1b[\[?][0-9;?]*[a-zA-Z]|\x1b[78]|\r/g, '');
  process.stdout.write = (s, enc, cb) => {
    const t = clean(s); if (t.trim()) send({ t: 'log', text: t.replace(/\n$/, '') });
    const f = typeof enc === 'function' ? enc : cb; if (f) f();
    return true;
  };
  process.stdout.columns = 100; process.stdout.rows = 40;

  out = (s = '') => {
    const st = als.getStore(); if (st && st.out) return st.out(s);
    send({ t: 'log', text: clean(s) });
  };

  let live = false;
  const BaseMD = MD;
  MD = class extends BaseMD {
    constructor(o, i) { super(o, i); if (live) { this.push = () => { }; this.end = () => { }; } } // replies are streamed as raw markdown instead
  };
  const baseStream = streamChat;
  streamChat = async function* (o) {
    const mine = live;
    for await (const ev of baseStream(o)) { if (mine && ev.type === 'text') send({ t: 'delta', text: ev.text }); yield ev; }
  };
  const baseTurn = modelTurn;
  modelTurn = async (messages, opts) => {
    const top = opts.depth === 0 && !opts.quiet;
    if (!top) return baseTurn(messages, opts);
    live = true; send({ t: 'astart' });
    let r;
    try { r = await baseTurn(messages, opts); return r; }
    finally { live = false; send({ t: 'aend', text: r ? r.text : null }); }
  };

  // Naming the chat is another model request. The terminal waits for it after each reply, so your next message is only
  // "queued"; here it runs in the background instead.
  const baseTitle = makeTitle;
  let titling = null;
  makeTitle = async s => {
    if (s.title) s.retitled = true;
    titling?.abort(); titling = new AbortController(); // a new message cancels it so the reply is not kept waiting
    baseTitle(s, titling.signal).then(t => { if (!t) return; s.title = t; if (s === session) saveSession(); pushSessions(); }).catch(() => { });
    return '';
  };

  let ticker = null;
  const status = () => send({ t: 'status', label: spinner.label, secs: Math.round((Date.now() - spinner.t0) / 1000), tokens: spinner.tokens });
  spinner.start = label => {
    spinner.label = label || VERBS[Math.floor(Math.random() * VERBS.length)];
    spinner.t0 = state.turnStart || Date.now(); spinner.tokens = 0;
    clearInterval(ticker); ticker = setInterval(status, 500); spinner.t = ticker; status();
  };
  spinner.stop = () => { if (!spinner.t) return; clearInterval(ticker); spinner.t = null; send({ t: 'status', label: null }); };
  spinner.draw = () => { }; spinner.clear = () => { };

  // menus and questions
  let nextId = 0; const open = new Map();
  const wait = msg => new Promise(res => { const id = ++nextId; open.set(id, res); send({ ...msg, id }); });
  ui.select = (title, items, o = {}) => {
    const run = () => wait({ t: 'menu', title: clean(title || ''), current: o.current || 0, items: items.map(i => ({ label: clean(i.label), desc: clean(i.desc || '') })) });
    const p = (ui._selP || Promise.resolve()).then(run, run);
    ui._selP = p.catch(() => { });
    return waiting(p);
  };
  ui.ask = q => waiting(wait({ t: 'ask', q: clean(q) }));
  ui.rl = { line: '', cursor: 0, history: [], prevRows: 0, setPrompt() { }, prompt() { }, write() { }, getPrompt: () => '', getCursorPos: () => ({ rows: 0, cols: 0 }) };
  try { ui.rl.history = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); } catch { }
  ui.handler = handleInput;
  ui.reprompt = () => pushState();
  ui.prompt = () => { saveSession(); send({ t: 'idle' }); pushState(); pushSessions(); };

  let models = [];
  const pushState = () => send({
    t: 'state', model: state.model, mode: state.mode, effort: state.effort, cwd: state.cwd, busy: ui.busy,
    provider: state.providerName, session: session.id, tps: Math.round(state.lastTps || 0),
    ctx: Math.min(100, Math.round(100 * (session.messages.length ? Math.max(state.lastPrompt, estimateTokens(session.messages)) : 0) / state.numCtx)),
  });
  const pushModels = async () => {
    try { models = await listModels(); } catch (e) { send({ t: 'log', text: `Cannot reach ${state.baseUrl}: ${e.message}` }); }
    send({ t: 'models', models: models.map(m => m.name) });
  };
  const textOf = m => String(m.content || '').split(/\n\n(?=<(?:recalled-knowledge|file |directory |media_file |live-view)|\[Panda)/)[0].trim();
  const titleOf = s => s.title || textOf((s.messages || []).find(m => m.role === 'user') || {}).split('\n')[0].slice(0, 60) || 'Untitled';
  const pushSessions = () => send({ t: 'sessions', list: listSessions().map(s => ({ id: s.id, title: titleOf(s), cwd: s.cwd })) });
  const pushHistory = () => {
    const items = [];
    for (const m of session.messages) {
      if (m.role === 'user') { const t = textOf(m); if (t && !t.startsWith('[')) items.push({ role: 'user', text: t }); }
      else if (m.role === 'assistant') {
        if (m.content) items.push({ role: 'assistant', text: m.content });
        for (const c of m.tool_calls || []) items.push({ role: 'log', text: `⏺ ${c.name}(${String(Object.values(c.args || {})[0] ?? '').split('\n')[0].slice(0, 80)})` });
      }
    }
    send({ t: 'history', items });
  };

  const goto = dir => { if (dir && fs.existsSync(dir)) { state.cwd = dir; try { process.chdir(dir); } catch { } } };
  const fresh = () => { saveSession(); session = newSession(); state.todos = []; state.read.clear(); state.lastPrompt = 0; pendingContext = []; send({ t: 'history', items: [] }); };

  // Claude Code transcripts become Panda conversations (text only; nothing is uploaded anywhere).
  const importClaude = () => {
    const root = path.join(os.homedir(), '.claude', 'projects');
    let files = [];
    try { for (const d of fs.readdirSync(root)) for (const f of fs.readdirSync(path.join(root, d))) if (f.endsWith('.jsonl')) files.push(path.join(root, d, f)); }
    catch { return send({ t: 'toast', text: 'No Claude Code folder found.' }); }
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    let n = 0;
    for (const f of files) {
      const id = 'cc-' + path.basename(f, '.jsonl'), dest = path.join(SESSIONS_DIR, id + '.json');
      if (fs.existsSync(dest)) continue;
      const messages = []; let cwd = os.homedir(), title = '';
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        let d; try { d = JSON.parse(line); } catch { continue; }
        title = d.customTitle || d.aiTitle || title;
        if ((d.type !== 'user' && d.type !== 'assistant') || d.isMeta || d.isSidechain || d.isCompactSummary) continue;
        if (d.cwd) cwd = d.cwd;
        let c = d.message?.content;
        if (Array.isArray(c)) c = c.filter(x => x.type === 'text').map(x => x.text).join('\n');
        if (!c || !c.trim() || c.startsWith('<')) continue;
        const last = messages[messages.length - 1];
        if (last && last.role === d.type) last.content += '\n\n' + c; else messages.push({ role: d.type, content: c });
      }
      if (!messages.length) continue;
      fs.writeFileSync(dest, JSON.stringify({ id, cwd, created: Date.now(), title: title || undefined, messages }));
      const t = fs.statSync(f).mtime; fs.utimesSync(dest, t, t); n++;
    }
    send({ t: 'toast', text: n ? `Imported ${n} Claude Code conversation(s).` : 'Nothing new to import.' });
    pushSessions();
  };

  const commands = {
    input: m => { titling?.abort(); ui.onLine(m.text); },
    menu: m => { const r = open.get(m.id); if (r) { open.delete(m.id); r(m.i); } },
    answer: m => { const r = open.get(m.id); if (r) { open.delete(m.id); r(m.text); } },
    stop: () => { ui.queue = []; ui.abort?.abort(); side.abort?.abort(); for (const [id, r] of open) { open.delete(id); r(-1); } send({ t: 'closemenu' }); },
    new: m => { if (ui.busy) return; fresh(); goto(m.cwd); pushState(); pushSessions(); },
    load: m => {
      if (ui.busy) return send({ t: 'toast', text: 'Wait for Panda to finish, or press stop.' });
      const s = listSessions().find(x => x.id === m.id); if (!s) return;
      saveSession(); loadSession(s); pushHistory(); pushState();
    },
    del: m => { if (ui.busy && m.id === session.id) return; if (m.id === session.id) { session = newSession(); send({ t: 'history', items: [] }); } try { fs.unlinkSync(path.join(SESSIONS_DIR, path.basename(m.id) + '.json')); } catch { } pushSessions(); pushState(); },
    model: m => { const x = models.find(y => y.name === m.name); if (x) { setModel(x); warmModel(); pushState(); } },
    mode: m => { if (['default', 'acceptEdits', 'plan', 'bypass'].includes(m.mode)) { state.mode = m.mode; pushState(); } },
    effort: m => commands.input({ text: '/effort ' + m.effort }),
    cwd: m => { goto(m.path); session.cwd = state.cwd; pushState(); },
    refresh: () => { pushModels(); pushSessions(); pushState(); },
    import: () => importClaude(),
  };

  (async () => {
    const cfg = loadConfig();
    Object.assign(state, {
      kind: cfg.kind || 'ollama', baseUrl: cfg.baseUrl || '', apiKey: cfg.apiKey || '', model: cfg.model || '', providerName: cfg.providerName || 'Custom',
      numCtx: cfg.numCtx || 32768, think: cfg.think ?? null, showThinking: !!cfg.showThinking, keepAlive: cfg.keepAlive || '30m', pin: cfg.pin, mouse: cfg.mouse, imageUrl: cfg.imageUrl, imageKind: cfg.imageKind, repo: cfg.repo,
      computerScreen: cfg.computerScreen || 'primary', computerRes: cfg.computerRes || 480, computerKeepWindow: !!cfg.computerKeepWindow, gameMinutes: cfg.gameMinutes || 10, gameSens: cfg.gameSens || 100, knowledge: cfg.knowledge !== false, knowledgeAuto: cfg.knowledgeAuto !== false, knowledgeDir: cfg.knowledgeDir || '', gpuLayers: cfg.gpuLayers || {}, obsidianVault: cfg.obsidianVault || '', effort: effortKey(cfg.effort) || 'medium',
    });
    send({ t: 'hello', version: VERSION, commands: SLASH.filter(c => !/permi|permitio/.test(c) || c === '/bypasspermissions') });
    pushSessions(); pushState();
    await ensureOllama();
    if (!state.baseUrl) { const f = await detectProviders(); if (f.length) { state.kind = f[0].kind; state.baseUrl = f[0].url; state.providerName = f[0].name; } }
    await pushModels();
    const cur = models.find(m => m.name === state.model || m.name === state.model + ':latest') || models[0];
    if (cur) { const say = out; out = () => { }; setModel(cur); out = say; } // no "Model set to" line on every start
    pushState(); warmModel(); kbLater(45000);
    if (dcLoad().enabled && dcToken() && typeof WebSocket !== 'undefined') dcStart().catch(e => out('Discord: ' + (e.message || e)));
  })().catch(e => send({ t: 'log', text: 'Startup error: ' + (e.stack || e) }));

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', l => { try { const m = JSON.parse(l); commands[m.t]?.(m); } catch (e) { send({ t: 'log', text: 'Error: ' + (e.message || e) }); } });
  rl.on('close', () => shutdown());
  process.on('unhandledRejection', e => send({ t: 'log', text: 'Unexpected error: ' + (e?.stack || e) }));
}

const src = fs.readFileSync(engine, 'utf8').replace(/^#!.*\r?\n/, '').replace(/^const streamChat =/m, 'let streamChat ='); // so replies can be streamed to the window
const patched = src.replace(/^main\(\)\.catch\(.*$/m, () => `;(${boot.toString()})();`);
if (patched === src) { process.stdout.write(JSON.stringify({ t: 'log', text: 'This version of panda.js is not supported by the desktop app.' }) + '\n'); process.exit(1); }
const m = new Module(engine, null);
m.filename = engine;
m.paths = Module._nodeModulePaths(path.dirname(engine));
m._compile(patched, engine);
