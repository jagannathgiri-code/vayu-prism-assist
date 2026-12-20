// VaYu Prism Assist v1.00
// Copyright (c) 2026 VaYu Trade (www.vayutrade.com)
//
// Offline help desk for the VaYu Prism360 EA. The knowledge base is a
// Markdown file the user loads from their Mac; it never leaves the browser.
// Answers come from on-device Gemma 4 (Google LiteRT-LM, WebGPU) reading only
// the best-matching knowledge base sections. Without WebGPU or a model the
// app works in search-only mode.

import { parseKnowledgeBase, KnowledgeIndex, guessBuild, STOP } from './search.js';

const APP_VERSION = '1.00';
const WASM_DIR = new URL('./vendor/wasm/', location.href).href;

const MODELS = {
  e2b: {
    id: 'e2b', name: 'Gemma 4 E2B', tag: 'Fast', size: '2.3 GB',
    desc: 'Quick answers. Good on the M4 and any Apple-chip Mac.',
    hf: 'hf://litert-community/gemma-4-E2B-it-litert-lm',
    fileHint: /e2b/i,
  },
  e4b: {
    id: 'e4b', name: 'Gemma 4 E4B', tag: 'Accurate', size: '3.3 GB',
    desc: 'Better on tricky, multi-step questions. Best on the M5 Pro.',
    hf: 'hf://litert-community/gemma-4-E4B-it-litert-lm',
    fileHint: /e4b/i,
  },
};

const SYSTEM_PROMPT = `You are VaYu Prism Assist, the help desk for the VaYu Prism360 Expert Advisor (MetaTrader) made by VaYu Trade.

You answer ONLY from the knowledge base extracts given with each question. The extracts are labelled [S1], [S2] and so on.

Rules:
1. Use only facts stated in the extracts. Never add outside knowledge about trading, MetaTrader or other EAs, and never guess a setting, default or behaviour.
2. If the extracts do not answer the question, reply with exactly "Not in the knowledge base." followed by one short line naming the closest extract, if any.
3. Copy input names, button and menu labels, hotkeys, modes and numbers exactly as written (for example InpEExitWakeUp, FLIP ON, MASTER HOLD).
4. Put the extract label after each fact you use, like [S2].
5. On gold, 1 pip = $0.01 and 100 pips = $1.
6. Be concise and precise, as for a professional trader. Use short bullet points for steps or conditions. Mention exceptions the extracts give.`;

// ---------- small helpers ----------
const $ = sel => document.querySelector(sel);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined) n.append(k);
  return n;
};
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtBytes = b => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- storage (IndexedDB for the KB, localStorage for settings) ----------
const DB_NAME = 'vayu-prism-assist';
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kvGet(key) {
  const db = await idb();
  return new Promise((res, rej) => {
    const q = db.transaction('kv').objectStore('kv').get(key);
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
async function kvSet(key, val) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    if (val === undefined) tx.objectStore('kv').delete(key); else tx.objectStore('kv').put(val, key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
const SETTINGS_KEY = 'vpa.settings';
const defaults = { model: 'e2b', autoLoad: true, extracts: 5, maxOut: 650, ctx: 6144, mode: 'ai', sources: {}, history: [] };
let settings = { ...defaults };
try { settings = { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { /* keep defaults */ }
const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ } };

// ---------- state ----------
const state = {
  kb: null,          // {name, text, loadedAt, size, build}
  sections: [],
  index: null,
  sys: { webgpu: false, checked: false },
  lib: null,
  engine: null,
  engineModel: null,
  loading: false,
  loadAbort: null,
  answering: false,
  stopRequested: false,
  lastQuestion: '',
  lastResults: [],
  lastAnswer: '',
};

// ---------- markdown rendering ----------
function inline(s) {
  let t = esc(s);
  t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+)__/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  t = t.replace(/\[S(\d+)\]/g, (_, n) => `<button class="cite" data-s="${n}" title="Show source S${n}">S${n}</button>`);
  return t;
}
function renderMarkdown(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  let list = null; // 'ul' | 'ol'
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      closeList();
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*(```|~~~)/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      closeList();
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push('<table><thead><tr>' + head.map(h => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>' +
        rows.map(r => '<tr>' + r.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      closeList();
      const lv = Math.min(4, m[1].length + 1);
      out.push(`<h${lv}>${inline(m[2])}</h${lv}>`);
    } else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if (/^\s*>\s?/.test(line)) {
      closeList();
      out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`);
    } else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeList();
      out.push('<hr>');
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList();
      const buf = [line];
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^(\s*[-*•]\s|\s*\d+[.)]\s|#{1,6}\s|\s*\||\s*>|\s*```)/.test(lines[i + 1])) buf.push(lines[++i]);
      out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
    }
    i++;
  }
  closeList();
  return out.join('');
}
function highlight(root, terms) {
  const words = [...new Set(terms.filter(t => t.length > 2 && !STOP.has(t.toLowerCase())).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))];
  if (!words.length) return;
  const re = new RegExp(`\\b(${words.join('|')})\\w*`, 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    if (!re.test(n.nodeValue) || n.parentElement.closest('.cite,mark,.notice')) { re.lastIndex = 0; continue; }
    re.lastIndex = 0;
    const span = document.createElement('span');
    span.innerHTML = esc(n.nodeValue).replace(re, '<mark>$&</mark>');
    n.replaceWith(...span.childNodes);
  }
}

// ---------- knowledge base ----------
async function loadKbFile(file) {
  if (!file) return;
  if (!/\.(md|markdown|txt)$/i.test(file.name)) {
    toast('Please choose the knowledge base .md file');
    return;
  }
  const text = await file.text();
  const kb = { name: file.name, text, size: file.size, loadedAt: Date.now(), build: guessBuild(file.name, text) };
  const sections = parseKnowledgeBase(text);
  if (!sections.length) { toast('That file has no readable sections'); return; }
  await kvSet('kb', kb);
  setKb(kb, sections);
  try { navigator.storage?.persist?.(); } catch { /* optional */ }
  toast(`Loaded ${file.name}: ${sections.length} sections`);
}
function setKb(kb, sections = parseKnowledgeBase(kb.text)) {
  state.kb = kb;
  state.sections = sections;
  state.index = new KnowledgeIndex(sections);
  renderKbStatus();
  renderBrowse();
  $('#welcome').classList.toggle('hidden', true);
}
async function clearKb() {
  await kvSet('kb', undefined);
  state.kb = null; state.sections = []; state.index = null;
  renderKbStatus(); renderBrowse();
  $('#welcome').classList.remove('hidden');
  $('#answer').classList.add('hidden');
  toast('Knowledge base removed from this browser');
}
function renderKbStatus() {
  const pill = $('#kbPill');
  const dot = pill.querySelector('.dot');
  const label = pill.querySelector('.pill-label');
  if (state.kb) {
    dot.className = 'dot ok';
    label.textContent = `KB ${state.kb.build || state.kb.name} · ${state.sections.length} sections`;
    pill.title = `${state.kb.name}\nLoaded ${new Date(state.kb.loadedAt).toLocaleString()}\nClick to replace`;
    $('#kbInfo').innerHTML = `<b>${esc(state.kb.name)}</b><br>${state.sections.length} sections · ${fmtBytes(state.kb.size)} · loaded ${esc(new Date(state.kb.loadedAt).toLocaleString())}`;
  } else {
    dot.className = 'dot warn';
    label.textContent = 'No knowledge base';
    pill.title = 'Load the knowledge base';
    $('#kbInfo').textContent = 'No knowledge base loaded.';
  }
}
function crumb(s) { return s.path.length ? s.path.join(' › ') : ''; }
function renderBrowse() {
  const list = $('#browseList');
  list.innerHTML = '';
  const f = $('#browseFilter').value.trim().toLowerCase();
  if (!state.sections.length) { list.append(el('div', { class: 'empty-side' }, 'Load a knowledge base to browse it.')); return; }
  let shown = 0;
  for (const s of state.sections) {
    if (f && !(s.title + ' ' + crumb(s) + ' ' + s.text).toLowerCase().includes(f)) continue;
    if (++shown > 400) break;
    list.append(el('button', { class: 'b-item', style: `padding-left:${8 + Math.max(0, s.level - 1) * 10}px`, onclick: () => openReader(s) },
      s.title, crumb(s) ? el('small', {}, crumb(s)) : null));
  }
  if (!shown) list.append(el('div', { class: 'empty-side' }, 'No section matches.'));
}
function openReader(s, terms = []) {
  $('#readerCrumbs').textContent = crumb(s);
  $('#readerTitle').textContent = s.title;
  const body = $('#readerBody');
  body.innerHTML = renderMarkdown(s.text);
  if (terms.length) highlight(body, terms);
  $('#reader').showModal();
}

// ---------- system check ----------
async function checkSystem() {
  const sys = { webgpu: false, checked: true };
  const ua = navigator.userAgent;
  sys.browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'Other';
  sys.browserVersion = (ua.match(/(Edg|Chrome|Version|Firefox)\/([\d.]+)/) || [])[2] || '';
  sys.chromium = sys.browser === 'Chrome' || sys.browser === 'Edge';
  sys.isolated = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  try {
    if (navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter) {
        sys.webgpu = true;
        const info = adapter.info || {};
        sys.gpu = [info.vendor, info.architecture, info.description].filter(Boolean).join(' · ') || 'available';
        sys.f16 = adapter.features.has('shader-f16');
        sys.maxBuffer = adapter.limits.maxBufferSize;
      } else sys.gpuNote = 'WebGPU present but no GPU adapter';
    } else sys.gpuNote = 'This browser has no WebGPU';
  } catch (e) { sys.gpuNote = 'WebGPU check failed: ' + e.message; }
  try {
    const est = await navigator.storage.estimate();
    sys.storageUsed = est.usage; sys.storageQuota = est.quota;
    sys.persisted = await navigator.storage.persisted?.();
  } catch { /* optional */ }
  state.sys = sys;
  renderSys();
  renderAiStatus();
  return sys;
}
function renderSys() {
  const s = state.sys;
  const row = (k, v, cls = '') => `<div class="k">${esc(k)}</div><div class="${cls}">${v}</div>`;
  $('#sysInfo').innerHTML =
    row('Browser', esc(`${s.browser || '?'} ${s.browserVersion || ''}`) + (s.browser === 'Safari' ? ' <span class="muted">(Chrome is recommended: it keeps the model on disk instead of in memory)</span>' : '')) +
    row('WebGPU (needed for AI)', s.webgpu ? `Yes: ${esc(s.gpu)}${s.f16 ? ' · f16' : ''}` : esc(s.gpuNote || 'Checking…'), s.webgpu ? 'good' : 'bad') +
    row('Secure page', s.isolated ? 'Yes' : 'No: open the app from its https:// address', s.isolated ? 'good' : 'bad') +
    row('Storage', s.storageQuota ? `${fmtBytes(s.storageUsed || 0)} used of ${fmtBytes(s.storageQuota)} available` : 'unknown') +
    row('Kept safe from clean-up', s.persisted ? 'Yes' : 'Not yet (the browser grants this after the app is used or installed)', s.persisted ? 'good' : 'mid') +
    row('Offline app', 'serviceWorker' in navigator ? (navigator.serviceWorker.controller ? 'Ready' : 'Ready after the next reload') : 'Not supported', navigator.serviceWorker?.controller ? 'good' : 'mid');
}

// ---------- AI engine ----------
async function ensureLib() {
  if (state.lib) return state.lib;
  const lib = await import('./vendor/litert-lm.js');
  await lib.loadLiteRtLm(WASM_DIR);
  state.lib = lib;
  return lib;
}
function getCache(lib) {
  try { return lib.getDefaultModelCache() || lib.createCacheApiModelCache({ persistentStorage: true }); } catch { return undefined; }
}
const keyOf = src => src.cacheKey || src.sha256 || src.url;
async function cachedKeys() {
  try {
    const lib = await ensureLib();
    const cache = getCache(lib);
    const list = (await cache?.list?.()) || [];
    return new Set(list.map(e => e.key));
  } catch { return new Set(); }
}

function setProgress(text, frac) {
  $('#modelProgress').classList.remove('hidden');
  $('#modelProgressText').textContent = text;
  const bar = $('#modelBar').parentElement;
  if (frac === null || frac === undefined) { bar.classList.add('indeterminate'); }
  else { bar.classList.remove('indeterminate'); $('#modelBar').style.width = `${Math.round(frac * 100)}%`; }
}
function hideProgress() { $('#modelProgress').classList.add('hidden'); }

async function closeEngine() {
  if (state.engine) {
    try { await state.engine.close(); } catch { /* ignore */ }
  }
  state.engine = null;
  state.engineModel = null;
}

// Loads a model into the engine: from the browser's model storage when it
// was saved before, otherwise downloads it once (Chrome keeps it on disk).
async function loadModel(id, { allowDownload = true } = {}) {
  if (state.loading) return;
  if (!state.sys.webgpu) { toast('This browser has no WebGPU, so the AI cannot run here. Search still works.', 4200); return; }
  const m = MODELS[id];
  state.loading = true;
  state.loadAbort = new AbortController();
  renderAiStatus();
  renderModelCards();
  try {
    setProgress('Starting the AI runtime…', null);
    const lib = await ensureLib();
    const cache = getCache(lib);
    let src = settings.sources[id];
    if (src) {
      const keys = await cachedKeys();
      if (!keys.has(keyOf(src))) {
        if (src.origin === 'file') throw new Error('The model file is no longer in browser storage. Load the model file again.');
        if (!navigator.onLine) throw new Error('The model is not saved in this browser yet, and you are offline. Connect once to download it.');
        if (!allowDownload) throw new Error('Model not downloaded yet.');
      }
    } else {
      if (!allowDownload) throw new Error('Model not downloaded yet.');
      if (!navigator.onLine) throw new Error('You are offline. Connect once to download the model, or load the model file.');
      setProgress('Finding the model file…', null);
      const r = await lib.resolveModel(m.hf, { signal: state.loadAbort.signal });
      const mod = r.model;
      src = typeof mod === 'string' ? { url: mod } : { url: mod.url, sha256: mod.sha256, size: mod.size };
      src.origin = 'download';
      settings.sources[id] = src;
      saveSettings();
    }
    await closeEngine();
    const t0 = performance.now();
    const engineSrc = { url: src.url };
    if (src.sha256) engineSrc.sha256 = src.sha256;
    if (src.size) engineSrc.size = src.size;
    if (src.cacheKey) engineSrc.cacheKey = src.cacheKey;
    state.engine = await lib.Engine.create({
      model: engineSrc,
      modelCache: cache,
      persistentStorage: true,
      maxNumTokens: Number(settings.ctx),
      signal: state.loadAbort.signal,
      onModelLoadProgress: ({ source, loadedBytes, totalBytes }) => {
        const total = totalBytes || src.size;
        const verb = source === 'network' ? 'Downloading' : 'Loading from browser storage';
        setProgress(`${verb} ${m.name}: ${fmtBytes(loadedBytes)}${total ? ' of ' + fmtBytes(total) : ''}`, total ? loadedBytes / total : null);
      },
    });
    state.engineModel = id;
    settings.model = id;
    saveSettings();
    hideProgress();
    toast(`${m.name} ready (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
    if (settings.mode !== 'search') setMode('ai');
  } catch (e) {
    hideProgress();
    await closeEngine();
    const aborted = e?.name === 'AbortError' || /abort/i.test(e?.message || '');
    if (!aborted) {
      console.error(e);
      showAiError(e);
    } else toast('Model loading cancelled');
  } finally {
    state.loading = false;
    state.loadAbort = null;
    renderAiStatus();
    renderModelCards();
    checkSystem();
  }
}
function showAiError(e) {
  const msg = e?.message || String(e);
  let hint = '';
  if (/quota|space|storage/i.test(msg)) hint = ' Free some disk space, or use the smaller E2B model.';
  else if (/memory|OOM|allocation|4GB/i.test(msg)) hint = ' Try the E2B model, or set AI memory to 4K in Settings.';
  else if (/device.*lost|GPUDevice/i.test(msg)) hint = ' The graphics chip reset. Reload the page and try again.';
  else if (/fetch|network|Failed to/i.test(msg)) hint = ' Check the internet connection for this one-time download.';
  toast('AI could not start: ' + msg + hint, 7000);
}
async function pickModelFile(file) {
  if (!file) return;
  if (!/\.litertlm$/i.test(file.name)) { toast('Choose a .litertlm model file'); return; }
  if (!state.sys.webgpu) { toast('This browser has no WebGPU, so the AI cannot run here.'); return; }
  const id = MODELS.e4b.fileHint.test(file.name) ? 'e4b' : 'e2b';
  try {
    setProgress(`Saving ${file.name} (${fmtBytes(file.size)}) into browser storage…`, null);
    const lib = await ensureLib();
    const cache = getCache(lib);
    const src = { url: `https://models.vayutrade.local/${encodeURIComponent(file.name)}`, cacheKey: `vayu-local:${file.name}:${file.size}`, size: file.size, origin: 'file', fileName: file.name };
    if (!cache) throw new Error('Browser model storage is not available');
    await lib.importModel({ url: src.url, cacheKey: src.cacheKey, size: src.size }, file, { cache, persistentStorage: true });
    settings.sources[id] = src;
    saveSettings();
    hideProgress();
    await loadModel(id);
  } catch (e) {
    hideProgress();
    console.error(e);
    if (/magic|header|LITERTLM/i.test(e?.message || '')) { showAiError(new Error('That file is not a valid .litertlm model file.')); return; }
    // Fall back: run straight from the file for this session only.
    toast('Could not save the model in browser storage (' + (e.message || e) + '). Running it from the file for this session.', 6000);
    try {
      state.loading = true; renderAiStatus();
      setProgress(`Loading ${file.name}…`, null);
      const lib = await ensureLib();
      await closeEngine();
      state.engine = await lib.Engine.create({ model: file, maxNumTokens: Number(settings.ctx) });
      state.engineModel = id;
      hideProgress();
      toast(`${MODELS[id].name} ready (this session only)`);
    } catch (e2) { hideProgress(); showAiError(e2); }
    finally { state.loading = false; renderAiStatus(); renderModelCards(); }
  }
}
async function removeModel(id) {
  const src = settings.sources[id];
  if (!src) return;
  if (!confirm(`Remove ${MODELS[id].name} (${MODELS[id].size}) from this browser? You would need to download it or load the file again.`)) return;
  try {
    if (state.engineModel === id) await closeEngine();
    const lib = await ensureLib();
    await getCache(lib)?.delete?.(keyOf(src));
  } catch (e) { console.warn(e); }
  delete settings.sources[id];
  saveSettings();
  renderModelCards(); renderAiStatus(); checkSystem();
  toast(`${MODELS[id].name} removed`);
}

function renderAiStatus() {
  const pill = $('#aiPill');
  const dot = pill.querySelector('.dot');
  const label = pill.querySelector('.pill-label');
  const aiBtn = $('#modeAi');
  if (!state.sys.checked) { dot.className = 'dot busy'; label.textContent = 'Checking…'; return; }
  if (!state.sys.webgpu) {
    dot.className = 'dot err'; label.textContent = 'Search only (no WebGPU)';
    pill.title = state.sys.gpuNote || 'No WebGPU';
    aiBtn.disabled = true; setMode('search', false);
    return;
  }
  aiBtn.disabled = false;
  if (state.loading) { dot.className = 'dot busy'; label.textContent = 'AI loading…'; pill.title = 'Open Settings to see progress'; }
  else if (state.engine) { dot.className = 'dot ok'; label.textContent = `AI ready · ${MODELS[state.engineModel].name}`; pill.title = 'On-device AI is ready'; }
  else { dot.className = 'dot warn'; label.textContent = 'AI off: set up'; pill.title = 'Open Settings to download or load the AI model'; }
}
async function renderModelCards() {
  const wrap = $('#modelCards');
  const keys = await cachedKeys();
  wrap.innerHTML = '';
  for (const m of Object.values(MODELS)) {
    const src = settings.sources[m.id];
    const saved = src && keys.has(keyOf(src));
    const active = state.engineModel === m.id;
    const stateText = active ? '<span style="color:var(--green)">● Running now</span>'
      : saved ? '<span style="color:var(--gold-2)">● Saved in this browser (works offline)</span>'
      : '<span class="muted">○ Not downloaded</span>';
    const card = el('div', { class: 'model-card' + (settings.model === m.id ? ' selected' : '') });
    card.innerHTML = `<div class="m-top"><span class="m-name">${m.name}</span><span class="m-tag">${m.tag} · ${m.size}</span></div>
      <div class="m-desc">${esc(m.desc)}</div><div class="m-state">${stateText}</div>`;
    const btns = el('div', { class: 'btns' });
    const busy = state.loading;
    if (!active) btns.append(el('button', { class: 'primary small', onclick: e => { e.stopPropagation(); loadModel(m.id); }, ...(busy ? { disabled: '' } : {}) }, saved ? 'Load' : `Download ${m.size}`));
    if (active) btns.append(el('button', { class: 'ghost small', onclick: async e => { e.stopPropagation(); await closeEngine(); renderAiStatus(); renderModelCards(); toast('AI unloaded (frees memory)'); } }, 'Unload'));
    btns.append(el('button', { class: 'ghost small', onclick: e => { e.stopPropagation(); $('#modelFile').click(); }, ...(busy ? { disabled: '' } : {}) }, 'Load file…'));
    if (src) btns.append(el('button', { class: 'ghost small danger', onclick: e => { e.stopPropagation(); removeModel(m.id); } }, 'Remove'));
    card.append(btns);
    card.addEventListener('click', () => { settings.model = m.id; saveSettings(); renderModelCards(); });
    wrap.append(card);
  }
}

// ---------- asking ----------
function setMode(mode, persist = true) {
  if (mode === 'ai' && !state.sys.webgpu && state.sys.checked) mode = 'search';
  document.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  if (persist) { settings.mode = mode; saveSettings(); }
}
const currentMode = () => document.querySelector('.seg-btn.active')?.dataset.mode || 'ai';

function addHistory(q) {
  settings.history = [q, ...settings.history.filter(h => h !== q)].slice(0, 12);
  saveSettings();
  renderHistory();
}
function renderHistory() {
  const r = $('#recent');
  r.innerHTML = '';
  for (const h of settings.history.slice(0, 8)) {
    r.append(el('button', { class: 'chip', title: h, onclick: () => { $('#question').value = h; ask(); } }, h));
  }
}

function renderSources(results, terms) {
  const list = $('#sourcesList');
  list.innerHTML = '';
  $('#sourcesEmpty').classList.toggle('hidden', results.length > 0);
  if (!results.length) $('#sourcesEmpty').textContent = 'No knowledge base section matched this question.';
  results.forEach((s, i) => {
    const body = el('div', { class: 'src-body md' });
    body.innerHTML = renderMarkdown(s.text);
    highlight(body, terms);
    const more = el('button', { class: 'src-more', onclick: () => { const open = body.classList.toggle('open'); more.textContent = open ? 'Show less' : 'Show all'; } }, 'Show all');
    const head = el('div', { class: 'src-head', title: 'Open this section', onclick: () => openReader(s, terms) },
      el('span', { class: 'src-tag' }, `S${i + 1}`),
      el('div', {}, el('div', { class: 'src-title' }, s.title), crumb(s) ? el('div', { class: 'src-crumb' }, crumb(s)) : null),
      el('div', { class: 'src-score', title: `Match ${Math.round(s.relative * 100)}%` }, el('span', { style: `width:${Math.max(8, Math.round(s.relative * 100))}%` })));
    const card = el('div', { class: 'src', id: `src-${i + 1}` }, head, body);
    list.append(card);
    requestAnimationFrame(() => { if (body.scrollHeight > 230) card.append(more); else body.classList.add('open'); });
  });
  switchTab('sources');
}
function flashSource(n) {
  switchTab('sources');
  const c = document.getElementById(`src-${n}`);
  if (!c) return;
  c.scrollIntoView({ behavior: 'smooth', block: 'center' });
  c.classList.add('flash');
  setTimeout(() => c.classList.remove('flash'), 1400);
}

function buildPrompt(question, results) {
  // Keep the extracts within the AI's memory: about 3.3 characters per token.
  const budgetTokens = Number(settings.ctx) - Number(settings.maxOut) - 700;
  let budget = Math.max(2500, Math.floor(budgetTokens * 3.3));
  const parts = [];
  results.forEach((s, i) => {
    if (budget <= 200) return;
    const head = `[S${i + 1}] ${[...s.path, s.title].join(' > ')}`;
    let text = s.text;
    if (text.length > budget) text = text.slice(0, budget) + ' …';
    budget -= text.length + head.length;
    parts.push(`${head}\n${text}`);
  });
  return `Knowledge base extracts:\n\n${parts.join('\n\n---\n\n')}\n\n---\n\nQuestion: ${question}\n\nAnswer from the extracts only, with [S#] labels.`;
}

async function ask() {
  const q = $('#question').value.trim();
  if (!q || state.answering) return;
  if (!state.index) { toast('Load the knowledge base first'); $('#kbFile').click(); return; }
  state.lastQuestion = q;
  addHistory(q);
  const results = state.index.search(q, { limit: Number(settings.extracts) });
  state.lastResults = results;
  const terms = q.match(/[A-Za-z0-9][A-Za-z0-9_\-]*/g) || [];
  renderSources(results, terms);

  $('#welcome').classList.add('hidden');
  $('#answer').classList.remove('hidden');
  $('#answerQ').textContent = q;
  const body = $('#answerBody');
  const meta = $('#answerMeta');
  meta.textContent = '';
  state.lastAnswer = '';

  const mode = currentMode();
  if (!results.length) {
    body.innerHTML = `<div class="notice"><b>Not in the knowledge base.</b> No section matched. Try other words (an input name, button label or mode), or ask in a Claude chat for a code check.</div>`;
    state.lastAnswer = 'Not in the knowledge base.';
    return;
  }
  if (mode === 'search' || !state.engine) {
    const why = mode === 'search' ? '' : state.loading ? 'The AI is still loading, so here are the best matching sections.' : state.sys.webgpu ? 'The AI is off (Settings → On-device AI model), so here are the best matching sections.' : 'This browser cannot run the AI, so here are the best matching sections.';
    body.innerHTML = (why ? `<div class="notice warn">${esc(why)}</div>` : '') +
      results.slice(0, 3).map((s, i) => `<h3><button class="cite" data-s="${i + 1}">S${i + 1}</button> ${esc(s.title)}</h3>${renderMarkdown(s.text)}`).join('<hr>');
    highlight(body, terms);
    meta.textContent = `${results.length} section${results.length === 1 ? '' : 's'} found`;
    state.lastAnswer = results.slice(0, 3).map(s => `${s.title}\n${s.text}`).join('\n\n');
    return;
  }

  // AI answer
  state.answering = true;
  state.stopRequested = false;
  $('#askBtn').classList.add('hidden');
  $('#stopBtn').classList.remove('hidden');
  body.innerHTML = '<div class="notice">Reading the knowledge base sections…</div>';
  body.classList.add('streaming');
  const lib = state.lib;
  const t0 = performance.now();
  let first = 0;
  let text = '';
  let conv;
  let pending = false;
  const paint = () => {
    pending = false;
    body.innerHTML = renderMarkdown(text);
  };
  try {
    conv = await state.engine.createConversation({
      systemMessage: SYSTEM_PROMPT,
      sessionConfig: { maxOutputTokens: Number(settings.maxOut) },
      samplerConfig: { type: lib.SamplerType.TOP_P, temperature: 0.2, p: 0.9, k: 40 },
      thinkingConfig: { enableThinking: false },
    });
    const reader = conv.sendMessageStream(buildPrompt(q, results)).getReader();
    while (true) {
      if (state.stopRequested) { try { await reader.cancel(); } catch { /* stopped */ } break; }
      const { value: chunk, done } = await reader.read();
      if (done) break;
      const content = chunk?.content;
      if (typeof content === 'string') text += content;
      else for (const item of content ?? []) if (item.type === 'text') text += item.text;
      if (!first && text) first = performance.now();
      if (!pending) { pending = true; requestAnimationFrame(paint); }
    }
    paint();
    const secs = (performance.now() - t0) / 1000;
    meta.textContent = `${state.stopRequested ? 'Stopped · ' : ''}${MODELS[state.engineModel].name} · ${secs.toFixed(1)} s` + (first ? ` · first words ${((first - t0) / 1000).toFixed(1)} s` : '');
    if (!text.trim()) body.innerHTML = '<div class="notice warn">The AI returned no text. Try again, or switch to Search only.</div>';
    state.lastAnswer = text;
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="notice warn"><b>The AI hit an error:</b> ${esc(e.message || e)}<br>The matching sections are in the Sources panel.</div>`;
    if (e?.name === 'WebGpuDeviceLostError' || /device.*lost/i.test(e?.message || '')) { await closeEngine(); renderAiStatus(); }
  } finally {
    body.classList.remove('streaming');
    try { await conv?.close(); } catch { /* ignore */ }
    state.answering = false;
    $('#askBtn').classList.remove('hidden');
    $('#stopBtn').classList.add('hidden');
  }
}

function copyText(t, msg) {
  navigator.clipboard.writeText(t).then(() => toast(msg), () => toast('Copy failed'));
}

// ---------- tabs, dialogs, events ----------
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  $('#panelSources').classList.toggle('hidden', name !== 'sources');
  $('#panelBrowse').classList.toggle('hidden', name !== 'browse');
}
function openSettings() {
  $('#autoLoad').checked = !!settings.autoLoad;
  $('#optExtracts').value = String(settings.extracts);
  $('#optMaxOut').value = String(settings.maxOut);
  $('#optCtx').value = String(settings.ctx);
  renderModelCards();
  renderSys();
  $('#settings').showModal();
}

function wire() {
  $('#appVersion').textContent = APP_VERSION;
  $('#appVersion2').textContent = APP_VERSION;
  $('#kbPill').addEventListener('click', () => (state.kb ? openSettings() : $('#kbFile').click()));
  $('#aiPill').addEventListener('click', openSettings);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#loadKbBtn').addEventListener('click', () => $('#kbFile').click());
  $('#loadKbBtn2').addEventListener('click', () => $('#kbFile').click());
  $('#clearKbBtn').addEventListener('click', () => { if (state.kb && confirm('Remove the knowledge base from this browser?')) clearKb(); });
  $('#kbFile').addEventListener('change', e => { loadKbFile(e.target.files[0]); e.target.value = ''; });
  $('#modelFile').addEventListener('change', e => { pickModelFile(e.target.files[0]); e.target.value = ''; });
  $('#cancelLoadBtn').addEventListener('click', () => state.loadAbort?.abort());
  $('#askBtn').addEventListener('click', ask);
  $('#stopBtn').addEventListener('click', () => { state.stopRequested = true; });
  $('#question').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
  });
  document.querySelectorAll('.seg-btn').forEach(b => b.addEventListener('click', () => { if (!b.disabled) setMode(b.dataset.mode); }));
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  $('#browseFilter').addEventListener('input', renderBrowse);
  document.querySelectorAll('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
  $('#autoLoad').addEventListener('change', e => { settings.autoLoad = e.target.checked; saveSettings(); });
  $('#optExtracts').addEventListener('change', e => { settings.extracts = Number(e.target.value); saveSettings(); });
  $('#optMaxOut').addEventListener('change', e => { settings.maxOut = Number(e.target.value); saveSettings(); });
  $('#optCtx').addEventListener('change', e => { settings.ctx = Number(e.target.value); saveSettings(); toast('Takes effect the next time the AI loads'); });
  $('#copyAnswerBtn').addEventListener('click', () => copyText(`Q: ${state.lastQuestion}\n\n${state.lastAnswer}`, 'Answer copied'));
  $('#copyClaudeBtn').addEventListener('click', () => {
    const ex = state.lastResults.map((s, i) => `[S${i + 1}] ${[...s.path, s.title].join(' > ')}\n${s.text}`).join('\n\n');
    copyText(`Prism360 question (please check it against the EA code): ${state.lastQuestion}\n\nKnowledge base (${state.kb?.name || ''}) extracts:\n\n${ex}`, 'Copied. Paste it into a Claude chat.');
  });
  document.addEventListener('click', e => {
    const c = e.target.closest('.cite');
    if (c) { e.preventDefault(); flashSource(c.dataset.s); }
  });
  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (e.key === '/' && !typing) { e.preventDefault(); $('#question').focus(); }
    if (e.key === ',' && !typing && (e.metaKey || !e.ctrlKey)) { if (!document.querySelector('dialog[open]')) { e.preventDefault(); openSettings(); } }
    if (e.key === 'Escape' && state.answering) state.stopRequested = true;
  });
  // Drag and drop the knowledge base anywhere.
  const dz = $('#dropZone');
  ['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); if (t === 'drop' || e.target === document.documentElement) dz.classList.remove('over'); }));
  window.addEventListener('drop', e => {
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (/\.litertlm$/i.test(f.name)) pickModelFile(f); else loadKbFile(f);
  });
  const net = () => {
    const p = $('#netPill');
    p.querySelector('.dot').className = 'dot ' + (navigator.onLine ? 'ok' : 'warn');
    p.querySelector('.pill-label').textContent = navigator.onLine ? 'Online' : 'Offline';
  };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  net();
}

async function init() {
  window.__vpa = { state, settings }; // for troubleshooting in the browser console
  wire();
  setMode(settings.mode, false);
  renderHistory();
  renderKbStatus();
  renderAiStatus();
  try {
    const kb = await kvGet('kb');
    if (kb?.text) setKb(kb);
  } catch (e) { console.warn('Could not read the saved knowledge base', e); }
  renderBrowse();
  await checkSystem();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(e => console.warn('Offline support unavailable', e));
  }
  // Load the AI in the background if it was saved before.
  const src = settings.sources[settings.model];
  if (settings.autoLoad && state.sys.webgpu && src) {
    const keys = await cachedKeys();
    if (keys.has(keyOf(src))) loadModel(settings.model, { allowDownload: false });
  }
  $('#question').focus();
}
init();
