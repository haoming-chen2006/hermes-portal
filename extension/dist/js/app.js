import { Api, ApiError, normalizeBase } from './api.js';
import { renderMarkdown, esc } from './md.js';
import { Recorder } from './recorder.js';
import { icons } from './icons.js';
import { isExtension, page, closeSurface, openMicPermissionPage, registerServiceWorker } from './platform.js';

const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const api = new Api();
const mql = matchMedia('(max-width: 760px)');
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';

const pref = {
  get(k, d = null) { try { return localStorage.getItem(`hermes.${k}`) ?? d; } catch { return d; } },
  set(k, v) { try { v == null ? localStorage.removeItem(`hermes.${k}`) : localStorage.setItem(`hermes.${k}`, v); } catch { /* blocked */ } },
};

const FALLBACK_MODELS = [
  { id: 'claude', label: 'Claude', provider: 'Anthropic', available: true },
  { id: 'openai', label: 'OpenAI', provider: 'OpenAI', available: true },
  { id: 'spark-deepseek', label: 'Spark DeepSeek', provider: 'Spark', available: false },
];

const state = {
  models: FALLBACK_MODELS,
  defaultModel: 'claude',
  model: pref.get('model', 'claude'),
  sessions: [],
  sessionsDone: false,
  sessionsLoading: false,
  current: null,
  messages: [],
  stream: null,
  pageOn: false,
  pageInfo: null,
  voiceSession: pref.get('voiceSession'),
  voiceTurns: [],
  health: null,
};

/* ---------------------------------------------------------------- utilities */

function setIcon(el, name) { if (el) el.innerHTML = icons[name]; }

function toast(text, kind = 'info', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `${kind === 'error' ? icons.alert : ''}<span>${esc(text)}</span>`;
  $('#toasts').append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 250); }, ms);
}

function relTime(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function bucket(iso) {
  const t = Date.parse(iso) || 0;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const day = 86400000;
  if (t >= start.getTime()) return 'Today';
  if (t >= start.getTime() - day) return 'Yesterday';
  if (t >= start.getTime() - 7 * day) return 'Previous 7 days';
  if (t >= start.getTime() - 30 * day) return 'Previous 30 days';
  return 'Older';
}

const SOURCES = {
  discord: ['Discord', 'discord'], web: ['Web', 'web'], portal: ['Web', 'web'], extension: ['Web', 'web'],
  voice: ['Voice', 'voice'], phone: ['Phone', 'voice'], twilio: ['Phone', 'voice'],
  api_server: ['API', 'api'], api: ['API', 'api'], cli: ['CLI', 'cli'], terminal: ['CLI', 'cli'],
  oneshot: ['One-shot', 'api'], tool: ['Tool', 'api'], telegram: ['Telegram', 'telegram'], slack: ['Slack', 'slack'], email: ['Email', 'email'], cron: ['Cron', 'api'],
};
function sourceBadge(src) {
  const key = String(src || 'web').toLowerCase();
  const [label, cls] = SOURCES[key] || [key.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), 'other'];
  return `<span class="badge src-${cls}"><i></i>${esc(label)}</span>`;
}

function modelById(id) { return state.models.find((m) => m.id === id); }

function contentText(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('');
  return String(c.text ?? '');
}

function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}

/* ------------------------------------------------------------------ theming */

function applyTheme(mode = pref.get('theme', 'system')) {
  if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
  else delete document.documentElement.dataset.theme;
}

/* -------------------------------------------------------------------- views */

function setView(view) {
  app.dataset.view = view;
  if (view === 'voice' && location.hash !== '#voice') history.replaceState(null, '', '#voice');
  if (view === 'chat' && location.hash === '#voice') history.replaceState(null, '', location.pathname + location.search);
  if (view === 'voice') enterVoice();
  if (view === 'chat') setTimeout(() => !mql.matches && $('#input').focus(), 0);
}

/* -------------------------------------------------------------------- login */

let healthTimer = 0;
let healthAbort = null;
async function probeHealth(base, dot, note) {
  clearTimeout(healthTimer);
  healthAbort?.abort();
  const b = normalizeBase(base);
  if (!b) { dot.dataset.state = 'idle'; note.innerHTML = '&nbsp;'; return; }
  dot.dataset.state = 'checking';
  note.textContent = 'Checking…';
  healthAbort = new AbortController();
  const timer = setTimeout(() => healthAbort.abort(), 6000);
  try {
    const h = await api.health(b, healthAbort.signal);
    dot.dataset.state = h.hermes ? 'ok' : 'warn';
    note.textContent = h.hermes ? `Reachable · agent online${h.version ? ` · v${h.version}` : ''}` : 'Reachable · agent offline';
  } catch (err) {
    if (err.name === 'AbortError' && !healthAbort.signal.aborted) return;
    dot.dataset.state = 'bad';
    note.textContent = 'Unreachable';
  } finally {
    clearTimeout(timer);
  }
}

function showLogin(message) {
  setView('login');
  const base = $('#login-base');
  const qBase = new URLSearchParams(location.search).get('base');
  base.value = qBase || api.base || '';
  $('#login-error').textContent = message || '';
  if (base.value) probeHealth(base.value, $('#login-health'), $('#login-health-text'));
  setTimeout(() => (base.value ? $('#login-password') : base).focus(), 50);
}

function bindLogin() {
  const base = $('#login-base');
  base.addEventListener('input', () => {
    clearTimeout(healthTimer);
    healthTimer = setTimeout(() => probeHealth(base.value, $('#login-health'), $('#login-health-text')), 450);
  });
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login-submit');
    const err = $('#login-error');
    err.textContent = '';
    btn.disabled = true;
    btn.classList.add('busy');
    try {
      await api.login(base.value, $('#login-password').value);
      $('#login-password').value = '';
      await enterApp();
    } catch (ex) {
      err.textContent = ex.status === 401 ? 'Wrong password.' : ex.status === 429 ? 'Too many attempts. Wait a minute.' : ex.message;
      $('#login-password').select();
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
    }
  });
}

/* -------------------------------------------------------------------- shell */

async function enterApp() {
  $('#conn-host').textContent = new URL(api.base).host;
  const wantVoice = location.hash === '#voice';
  setView(wantVoice ? 'voice' : 'chat');
  checkHealth();
  await Promise.all([loadModels(), loadSessions(true)]);
  const last = pref.get('session');
  if (!wantVoice && last && !state.current) openSession(last, { quiet: true });
  else if (!state.current) renderThread();
}

async function checkHealth() {
  const dot = $('#conn-dot');
  try {
    const h = await api.health();
    state.health = h;
    dot.dataset.state = h.hermes ? 'ok' : 'warn';
    $('#conn').title = h.hermes ? `Connected${h.version ? ` · v${h.version}` : ''}` : 'Gateway up, agent offline';
  } catch {
    dot.dataset.state = 'bad';
    $('#conn').title = 'Gateway unreachable';
  }
}

async function loadModels() {
  try {
    const data = await api.models();
    if (Array.isArray(data.models) && data.models.length) state.models = data.models;
    state.defaultModel = data.default || 'claude';
  } catch (err) {
    if (err.status !== 401) toast(`Could not load models: ${err.message}`, 'error');
  }
  const cur = modelById(state.model);
  if (!cur || cur.available === false) {
    const def = modelById(state.defaultModel);
    state.model = def && def.available !== false ? def.id : (state.models.find((m) => m.available !== false)?.id || state.defaultModel);
  }
  renderModelButtons();
}

function setModel(id, { announce = true } = {}) {
  const m = modelById(id);
  if (!m || m.available === false) return;
  state.model = id;
  pref.set('model', id);
  renderModelButtons();
  if (announce) toast(`Model: ${m.label}`, 'info', 1400);
}

function renderModelButtons() {
  const m = modelById(state.model) || { label: state.model, id: state.model };
  for (const btn of [$('#model-btn'), $('#voice-model-btn')]) {
    btn.querySelector('.model-label').textContent = m.label;
    btn.dataset.model = m.id;
    setIcon(btn.querySelector('.chev'), 'chevron');
  }
}

/* --------------------------------------------------------------- popovers */

let openPopover = null;

function closePopover() {
  if (!openPopover) return false;
  openPopover.el.hidden = true;
  openPopover.anchor.setAttribute('aria-expanded', 'false');
  openPopover.anchor.focus({ preventScroll: true });
  openPopover = null;
  return true;
}

function showPopover(el, anchor, align = 'end') {
  if (openPopover?.el === el) { closePopover(); return; }
  closePopover();
  el.hidden = false;
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = align === 'end' ? r.right - w : r.left;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  openPopover = { el, anchor };
  const first = el.querySelector('[aria-selected="true"]:not([disabled]), [role="option"]:not([disabled]), [role="menuitem"]');
  first?.focus({ preventScroll: true });
}

function openModelMenu(anchor) {
  const menu = $('#model-menu');
  menu.innerHTML =
    `<div class="pop-title">Model</div>` +
    state.models
      .map((m, i) => {
        const off = m.available === false;
        const sel = m.id === state.model;
        return (
          `<button class="option" role="option" type="button" data-id="${esc(m.id)}" aria-selected="${sel}" ${off ? 'disabled aria-disabled="true"' : ''}>` +
          `<span class="model-dot" data-model="${esc(m.id)}"></span>` +
          `<span class="opt-main"><span class="opt-label">${esc(m.label)}</span><span class="opt-sub">${esc(m.provider || '')}${off ? ' · offline' : ''}</span></span>` +
          `<span class="opt-end">${sel ? icons.check : `<kbd>${isMac ? '⌥' : 'Alt+'}${i + 1}</kbd>`}</span></button>`
        );
      })
      .join('');
  showPopover(menu, anchor);
}

function openSettingsMenu(anchor) {
  const menu = $('#settings-menu');
  const theme = pref.get('theme', 'system');
  const seg = (v, icon, label) =>
    `<button type="button" class="seg-btn" data-theme-set="${v}" aria-pressed="${theme === v}" title="${label}">${icons[icon]}</button>`;
  const host = (() => { try { return new URL(api.base).host; } catch { return ''; } })();
  menu.innerHTML =
    `<div class="menu-head"><div class="menu-host">${esc(host)}</div><div class="menu-sub">${state.health?.version ? `Portal v${esc(state.health.version)}` : 'Hermes gateway'}</div></div>` +
    `<div class="menu-row"><span>Theme</span><div class="seg">${seg('system', 'monitor', 'System')}${seg('light', 'sun', 'Light')}${seg('dark', 'moon', 'Dark')}</div></div>` +
    `<button type="button" role="menuitem" class="menuitem" data-act="voice">${icons.waveform}<span>Voice mode</span></button>` +
    `<button type="button" role="menuitem" class="menuitem" data-act="refresh">${icons.refresh}<span>Refresh history</span></button>` +
    `<div class="menu-keys">` +
    [['New chat', `${MOD}K`], ['History', `${MOD}B`], ['Model', `${MOD}/`], ['Search', '/'], ['Close', 'Esc']]
      .map(([a, k]) => `<div><span>${a}</span><kbd>${k}</kbd></div>`).join('') +
    `</div>` +
    `<button type="button" role="menuitem" class="menuitem danger" data-act="logout">${icons.logout}<span>Sign out</span></button>`;
  showPopover(menu, anchor, 'start');
}

function bindPopovers() {
  $('#model-btn').addEventListener('click', (e) => openModelMenu(e.currentTarget));
  $('#voice-model-btn').addEventListener('click', (e) => openModelMenu(e.currentTarget));
  $('#settings-btn').addEventListener('click', (e) => openSettingsMenu(e.currentTarget));
  $('#model-menu').addEventListener('click', (e) => {
    const opt = e.target.closest('.option');
    if (!opt || opt.disabled) return;
    setModel(opt.dataset.id, { announce: false });
    closePopover();
  });
  $('#settings-menu').addEventListener('click', (e) => {
    const t = e.target.closest('[data-theme-set]');
    if (t) {
      pref.set('theme', t.dataset.themeSet);
      applyTheme();
      e.currentTarget.querySelectorAll('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b === t)));
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    closePopover();
    if (act === 'logout') signOut();
    if (act === 'voice') setView('voice');
    if (act === 'refresh') loadSessions(true);
  });
  for (const menu of [$('#model-menu'), $('#settings-menu')]) {
    menu.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = [...menu.querySelectorAll('button:not([disabled])')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    });
  }
  document.addEventListener('pointerdown', (e) => {
    if (openPopover && !openPopover.el.contains(e.target) && !openPopover.anchor.contains(e.target)) closePopover();
  });
  addEventListener('resize', () => closePopover());
}

function signOut() {
  state.stream?.abort.abort();
  api.signOut();
  state.current = null;
  state.messages = [];
  state.sessions = [];
  showLogin();
}

/* ----------------------------------------------------------------- sidebar */

function sidebarOpen() {
  return mql.matches ? app.dataset.drawer === 'open' : app.dataset.sidebar !== 'closed';
}

function toggleSidebar(force) {
  const open = force ?? !sidebarOpen();
  if (mql.matches) app.dataset.drawer = open ? 'open' : 'closed';
  else {
    app.dataset.sidebar = open ? 'open' : 'closed';
    pref.set('sidebar', app.dataset.sidebar);
  }
}

async function loadSessions(reset = false) {
  if (state.sessionsLoading) return;
  if (!reset && state.sessionsDone) return;
  state.sessionsLoading = true;
  const limit = 60;
  try {
    const before = reset ? undefined : state.sessions.at(-1)?.updated_at;
    const data = await api.sessions({ limit, before });
    const list = Array.isArray(data.sessions) ? data.sessions : [];
    if (reset) state.sessions = list;
    else {
      const seen = new Set(state.sessions.map((s) => s.id));
      state.sessions.push(...list.filter((s) => !seen.has(s.id)));
    }
    state.sessionsDone = list.length < limit;
  } catch (err) {
    if (err.status !== 401) toast(`Could not load history: ${err.message}`, 'error');
  } finally {
    state.sessionsLoading = false;
    renderSessions();
  }
}

let sessionsRefreshTimer = 0;
function refreshSessionsSoon() {
  clearTimeout(sessionsRefreshTimer);
  sessionsRefreshTimer = setTimeout(() => loadSessions(true), 400);
}

function renderSessions() {
  const nav = $('#sessions');
  const q = $('#session-filter').value.trim().toLowerCase();
  const list = state.sessions.filter((s) => !q || (s.title || '').toLowerCase().includes(q) || (s.source || '').toLowerCase().includes(q));
  if (!list.length) {
    nav.innerHTML = `<div class="sessions-empty">${state.sessionsLoading ? '' : q ? 'No matches' : 'No conversations yet'}</div>`;
    return;
  }
  let html = '';
  let group = '';
  for (const s of list) {
    const g = bucket(s.updated_at);
    if (g !== group) { group = g; html += `<div class="sess-group">${g}</div>`; }
    html +=
      `<div class="sess${s.id === state.current ? ' active' : ''}" data-id="${esc(s.id)}" role="button" tabindex="0" title="${esc(s.title || 'Untitled')}">` +
      `<div class="sess-title">${esc(s.title || 'Untitled')}</div>` +
      `<div class="sess-meta">${sourceBadge(s.source)}<span class="sess-time">${relTime(s.updated_at)}</span>` +
      `${s.message_count ? `<span class="sess-count">${s.message_count}</span>` : ''}</div>` +
      `<button class="sess-del" type="button" aria-label="Delete conversation" title="Delete">${icons.trash}</button></div>`;
  }
  if (!state.sessionsDone) html += `<div class="sess-more">${state.sessionsLoading ? 'Loading…' : ''}</div>`;
  nav.innerHTML = html;
}

function bindSidebar() {
  setIcon($('#new-chat'), 'compose');
  setIcon($('#sidebar-toggle'), 'sidebar');
  setIcon($('#settings-btn'), 'settings');
  setIcon($('.sb-search-icon'), 'search');
  setIcon($('#voice-btn'), 'waveform');
  $('#new-chat').addEventListener('click', () => newChat());
  $('#sidebar-toggle').addEventListener('click', () => toggleSidebar());
  $('#scrim').addEventListener('click', () => toggleSidebar(false));
  $('#session-filter').addEventListener('input', renderSessions);
  $('#session-filter').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); $('#sessions .sess')?.focus(); }
    if (e.key === 'Enter') { const first = $('#sessions .sess'); if (first) openSession(first.dataset.id); }
  });
  const nav = $('#sessions');
  nav.addEventListener('click', async (e) => {
    const item = e.target.closest('.sess');
    if (!item) return;
    const del = e.target.closest('.sess-del');
    if (del) {
      e.stopPropagation();
      if (!del.classList.contains('confirm')) {
        del.classList.add('confirm');
        del.textContent = 'Delete';
        setTimeout(() => { if (del.isConnected) { del.classList.remove('confirm'); del.innerHTML = icons.trash; } }, 3000);
        return;
      }
      await deleteSession(item.dataset.id);
      return;
    }
    openSession(item.dataset.id);
  });
  nav.addEventListener('keydown', (e) => {
    const item = e.target.closest('.sess');
    if (!item) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSession(item.dataset.id); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...nav.querySelectorAll('.sess')];
      items[items.indexOf(item) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && (e.metaKey || e.ctrlKey)) deleteSession(item.dataset.id);
  });
  nav.addEventListener('scroll', () => {
    if (nav.scrollTop + nav.clientHeight > nav.scrollHeight - 120) loadSessions(false);
  });
  mql.addEventListener('change', () => { app.dataset.drawer = 'closed'; });
}

async function deleteSession(id) {
  try {
    await api.deleteSession(id);
    state.sessions = state.sessions.filter((s) => s.id !== id);
    if (state.current === id) newChat();
    if (state.voiceSession === id) { state.voiceSession = null; pref.set('voiceSession', null); }
    renderSessions();
    toast('Conversation deleted', 'info', 1600);
  } catch (err) {
    toast(`Delete failed: ${err.message}`, 'error');
  }
}

/* ------------------------------------------------------------------ thread */

function toolArgSummary(args) {
  let v = args;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return v.slice(0, 80); } }
  if (v && typeof v === 'object') v = Object.values(v).find((x) => typeof x === 'string' && x.trim());
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, 80) : '';
}

function historyToMessages(list) {
  const out = [];
  for (const m of list || []) {
    const role = m.role;
    if (role === 'user') {
      out.push({ role: 'user', text: contentText(m.content), created_at: m.created_at });
    } else if (role === 'assistant') {
      let last = out.at(-1);
      if (!last || last.role !== 'assistant') {
        last = { role: 'assistant', parts: [], created_at: m.created_at };
        out.push(last);
      }
      for (const tc of m.tool_calls || []) {
        const name = tc?.function?.name || tc?.name || 'tool';
        last.parts.push({ type: 'tool', name, status: 'end', summary: tc?.summary || toolArgSummary(tc?.function?.arguments ?? tc?.arguments) });
      }
      const text = contentText(m.content);
      if (text.trim()) last.parts.push({ type: 'text', text });
    } else if (role === 'tool') {
      const last = out.at(-1);
      const chip = last?.parts?.find((p) => p.type === 'tool' && !p.summary && !p.filled);
      if (chip) {
        chip.filled = true;
        chip.summary = contentText(m.content).trim().split('\n')[0].slice(0, 80);
      }
    }
  }
  return out;
}

async function openSession(id, { quiet = false } = {}) {
  if (state.stream) state.stream.abort.abort();
  state.current = id;
  pref.set('session', id);
  if (mql.matches) toggleSidebar(false);
  renderSessions();
  renderTitle();
  const inner = $('#thread-inner');
  inner.innerHTML = `<div class="thread-loading"><span></span><span></span><span></span></div>`;
  try {
    const data = await api.messages(id);
    if (state.current !== id) return;
    state.messages = historyToMessages(data.messages);
    const s = state.sessions.find((x) => x.id === id);
    if (s?.model && modelById(s.model)?.available !== false && modelById(s.model)) setModel(s.model, { announce: false });
    renderThread();
    scrollToBottom(true);
  } catch (err) {
    if (state.current !== id) return;
    if (quiet) { newChat(); return; }
    inner.innerHTML = `<div class="thread-error">${icons.alert}<span>${esc(err.message)}</span></div>`;
  }
}

function newChat() {
  if (state.stream) state.stream.abort.abort();
  state.current = null;
  state.messages = [];
  pref.set('session', null);
  renderSessions();
  renderThread();
  if (mql.matches) toggleSidebar(false);
  if (app.dataset.view === 'chat') $('#input').focus();
}

function renderTitle() {
  const s = state.sessions.find((x) => x.id === state.current);
  const el = $('#topbar-title');
  if (!state.current) el.innerHTML = `<span class="t-text">New chat</span>`;
  else el.innerHTML = `<span class="t-text">${esc(s?.title || 'Conversation')}</span>${s && s.source && !/^(web|portal|extension)$/i.test(s.source) ? sourceBadge(s.source) : ''}`;
}

function emptyState() {
  const greet = (() => {
    const h = new Date().getHours();
    return h < 5 ? 'Up late?' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  })();
  return (
    `<div class="empty"><img src="icons/mark.svg" alt="" width="40" height="40">` +
    `<h2>${greet}</h2><p>Ask Hermes anything — it can run tools on your Mac.</p>` +
    `<div class="empty-keys"><span><kbd>${MOD}K</kbd> new chat</span><span><kbd>${MOD}B</kbd> history</span><span><kbd>${MOD}/</kbd> model</span>` +
    `<span>${icons.mic} hold to talk</span></div></div>`
  );
}

function renderThread() {
  renderTitle();
  const inner = $('#thread-inner');
  if (!state.messages.length) { inner.innerHTML = emptyState(); return; }
  inner.innerHTML = '';
  for (const m of state.messages) inner.append(messageEl(m));
}

function messageEl(m) {
  const el = document.createElement('div');
  el.className = `msg ${m.role}`;
  m.el = el;
  if (m.role === 'user') renderUser(m);
  else renderAssistant(m);
  return el;
}

function renderUser(m) {
  const ctx = m.page
    ? `<div class="msg-ctx" title="${esc(m.page.url || '')}">${icons.page}<span>${esc(m.page.title || m.page.url || 'Page')}</span></div>`
    : '';
  const voice = m.voice ? `<span class="msg-voice">${icons.mic}</span>` : '';
  const body = m.pending ? `<span class="pending">${esc(m.pending)}</span>` : esc(m.text).replace(/\n/g, '<br>');
  m.el.innerHTML = `${ctx}<div class="bubble">${voice}${body}</div>`;
}

function toolChip(p) {
  const st = p.status === 'start' ? 'running' : p.status === 'error' ? 'error' : 'done';
  const ic = st === 'running' ? '<span class="spin"></span>' : st === 'error' ? icons.x : icons.check;
  return (
    `<span class="tool ${st}" title="${esc(p.summary || p.name)}">${ic}<span class="tool-name">${esc(p.name)}</span>` +
    `${p.summary ? `<span class="tool-sum">${esc(p.summary)}</span>` : ''}</span>`
  );
}

function patchChildren(container, htmls) {
  const kids = container.children;
  htmls.forEach((html, i) => {
    const cur = kids[i];
    if (cur && cur.__html === html) return;
    const t = document.createElement('template');
    t.innerHTML = html;
    const node = t.content.firstElementChild;
    node.__html = html;
    if (cur) cur.replaceWith(node);
    else container.append(node);
  });
  while (kids.length > htmls.length) kids[kids.length - 1].remove();
}

function renderAssistant(m) {
  const segs = [];
  let tools = [];
  const flushTools = () => {
    if (tools.length) segs.push(`<div class="tools">${tools.join('')}</div>`);
    tools = [];
  };
  for (const p of m.parts) {
    if (p.type === 'tool') tools.push(toolChip(p));
    else { flushTools(); segs.push(`<div class="md">${renderMarkdown(p.text)}</div>`); }
  }
  flushTools();
  const thinking = m.streaming && (!m.parts.length || m.parts.at(-1).type === 'tool');
  if (thinking) segs.push(`<div class="thinking"><span></span><span></span><span></span></div>`);
  if (m.error) {
    segs.push(`<div class="msg-error">${icons.alert}<span>${esc(m.error)}</span>${m.retry ? '<button type="button" class="retry">Retry</button>' : ''}</div>`);
  }
  if (m.stopped) segs.push(`<div class="msg-note">Stopped</div>`);
  if (!m.streaming && m.parts.some((p) => p.type === 'text')) {
    segs.push(`<div class="msg-actions"><button type="button" class="act-copy" title="Copy">${icons.copy}</button></div>`);
  }
  m.el.classList.toggle('streaming', !!m.streaming);
  patchChildren(m.el, segs);
}

let rafPending = new Set();
function scheduleRender(m) {
  if (rafPending.has(m)) return;
  rafPending.add(m);
  requestAnimationFrame(() => {
    rafPending.delete(m);
    const stick = nearBottom();
    renderAssistant(m);
    if (stick) scrollToBottom();
  });
}

function nearBottom() {
  const t = $('#thread');
  return t.scrollHeight - t.scrollTop - t.clientHeight < 120;
}
function scrollToBottom(instant) {
  const t = $('#thread');
  t.scrollTo({ top: t.scrollHeight, behavior: instant ? 'instant' : 'auto' });
}

function appendMessage(m) {
  if (!state.messages.length) $('#thread-inner').innerHTML = '';
  state.messages.push(m);
  $('#thread-inner').append(messageEl(m));
  scrollToBottom();
  return m;
}

/* ------------------------------------------------------------------- send */

async function ensureSession(titleHint) {
  if (state.current) return state.current;
  const s = await api.createSession({ title: titleHint ? titleHint.slice(0, 60) : undefined, model: state.model });
  state.current = s.id;
  pref.set('session', s.id);
  state.sessions = [{ title: titleHint?.slice(0, 60) || 'New chat', source: 'web', updated_at: new Date().toISOString(), message_count: 0, model: state.model, ...s }, ...state.sessions.filter((x) => x.id !== s.id)];
  renderSessions();
  renderTitle();
  return s.id;
}

async function send(text) {
  text = text.trim();
  if (!text || state.stream) return;
  const input = $('#input');
  input.value = '';
  autosize();
  updateSendState();

  let pageCtx = null;
  if (state.pageOn) {
    try { pageCtx = await page.context(); } catch (err) { toast(`Could not read page: ${err.message}`, 'error'); }
    setPageToggle(false);
  }

  const user = appendMessage({ role: 'user', text, page: pageCtx ? { title: pageCtx.title, url: pageCtx.url } : null });
  const bot = appendMessage({ role: 'assistant', parts: [], streaming: true });
  renderAssistant(bot);
  const abort = new AbortController();
  state.stream = { abort, bot };
  updateSendState();

  try {
    const id = await ensureSession(text);
    const body = { message: text, model: state.model };
    if (pageCtx) body.page_context = pageCtx;
    await api.chat(id, body, (evt) => onStreamEvent(bot, evt), abort.signal);
  } catch (err) {
    if (err.name === 'AbortError') bot.stopped = true;
    else {
      bot.error = err instanceof ApiError || err.message ? err.message : 'Something went wrong';
      bot.retry = { text, user };
    }
  } finally {
    bot.streaming = false;
    renderAssistant(bot);
    if (state.stream?.bot === bot) state.stream = null;
    updateSendState();
    refreshSessionsSoon();
  }
}

function onStreamEvent(bot, evt) {
  switch (evt.type) {
    case 'session':
      if (evt.id && evt.id !== state.current) {
        const old = state.current;
        state.current = evt.id;
        pref.set('session', evt.id);
        state.sessions = state.sessions.map((s) => (s.id === old ? { ...s, id: evt.id } : s));
        renderSessions();
      }
      break;
    case 'delta': {
      const last = bot.parts.at(-1);
      if (last?.type === 'text') last.text += evt.text || '';
      else bot.parts.push({ type: 'text', text: evt.text || '' });
      scheduleRender(bot);
      break;
    }
    case 'tool': {
      if (evt.status === 'end') {
        const chip = bot.parts.findLast((p) => p.type === 'tool' && p.status === 'start' && p.name === evt.name);
        if (chip) { chip.status = 'end'; if (evt.summary) chip.summary = evt.summary; }
        else bot.parts.push({ type: 'tool', name: evt.name, status: 'end', summary: evt.summary || '' });
      } else bot.parts.push({ type: 'tool', name: evt.name || 'tool', status: 'start', summary: evt.summary || '' });
      scheduleRender(bot);
      break;
    }
    case 'error':
      bot.error = evt.message || 'The agent reported an error';
      bot.parts.forEach((p) => { if (p.type === 'tool' && p.status === 'start') p.status = 'error'; });
      scheduleRender(bot);
      break;
    case 'done':
      bot.parts.forEach((p) => { if (p.type === 'tool' && p.status === 'start') p.status = 'end'; });
      if (evt.partial && !bot.error && !bot.parts.length) bot.error = 'The stream ended without a reply';
      break;
  }
}

function updateSendState() {
  const btn = $('#send');
  const streaming = !!state.stream;
  btn.classList.toggle('stop', streaming);
  btn.innerHTML = streaming ? icons.stop : icons.arrowUp;
  btn.title = streaming ? 'Stop' : 'Send';
  btn.setAttribute('aria-label', btn.title);
  btn.disabled = !streaming && !$('#input').value.trim();
}

function autosize() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, Math.round(innerHeight * 0.4))}px`;
}

function bindComposer() {
  const input = $('#input');
  input.addEventListener('input', () => { autosize(); updateSendState(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      send(input.value);
    }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.stream) state.stream.abort.abort();
    else send(input.value);
  });
  $('#thread').addEventListener('click', async (e) => {
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const code = copy.closest('.code').querySelector('code').textContent;
      await copyText(code);
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = 'Copy'), 1200);
      return;
    }
    const act = e.target.closest('.act-copy');
    if (act) {
      const msg = state.messages.find((m) => m.el === act.closest('.msg'));
      await copyText(msg.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n'));
      act.innerHTML = icons.check;
      setTimeout(() => (act.innerHTML = icons.copy), 1200);
      return;
    }
    const retry = e.target.closest('.retry');
    if (retry) {
      const msg = state.messages.find((m) => m.el === retry.closest('.msg'));
      if (!msg?.retry) return;
      for (const m of [msg, msg.retry.user]) {
        m.el.remove();
        state.messages.splice(state.messages.indexOf(m), 1);
      }
      send(msg.retry.text);
    }
  });
  updateSendState();
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
}

/* -------------------------------------------------------------- page ctx */

function setPageToggle(on) {
  state.pageOn = on;
  const btn = $('#page-toggle');
  btn.setAttribute('aria-pressed', String(on));
  renderPageChip();
}

async function renderPageChip() {
  const chip = $('#page-ctx');
  if (!state.pageOn) { chip.hidden = true; return; }
  const info = (await page.info().catch(() => null)) || {};
  state.pageInfo = info;
  let host = '';
  try { host = new URL(info.url).host; } catch { /* restricted page */ }
  const fav = info.favIconUrl && /^https?:|^data:/.test(info.favIconUrl) ? `<img src="${esc(info.favIconUrl)}" alt="" width="14" height="14">` : icons.globe;
  chip.hidden = false;
  chip.innerHTML =
    `<span class="pc-fav">${fav}</span><span class="pc-title">${esc(info.title || 'Current page')}</span>` +
    `${host ? `<span class="pc-host">${esc(host)}</span>` : ''}<button type="button" class="pc-x" aria-label="Don't send this page">${icons.x}</button>`;
}

function bindPageToggle() {
  if (!isExtension) return;
  const btn = $('#page-toggle');
  btn.hidden = false;
  btn.innerHTML = `${icons.page}<span>Use this page</span>`;
  btn.addEventListener('click', async () => {
    if (state.pageOn) { setPageToggle(false); return; }
    const granted = await page.ensureAccess();
    if (!granted) toast('No site access granted: only the title and URL will be sent.', 'info', 3600);
    setPageToggle(true);
    $('#input').focus();
  });
  $('#page-ctx').addEventListener('click', (e) => { if (e.target.closest('.pc-x')) setPageToggle(false); });
  page.onChange(() => state.pageOn && renderPageChip());
}

/* ----------------------------------------------------------- voice (shared) */

const recorder = new Recorder();
const player = new Audio();
player.preload = 'auto';
let audioUnlocked = false;
function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  player.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  player.play().then(() => player.pause()).catch(() => {});
}

function playReply(url, onEnd) {
  if (!url) { onEnd?.(); return; }
  player.onended = player.onerror = () => { player.onended = player.onerror = null; onEnd?.(); };
  player.src = api.audioUrl(url);
  player.play().catch(() => { onEnd?.(); toast('Tap to allow audio playback', 'info'); });
}

async function startRecording() {
  unlockAudio();
  player.pause();
  try {
    await recorder.start();
    return true;
  } catch (err) {
    recorder.cancel();
    if (isExtension && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
      toast('Allow the microphone in the tab that just opened, then try again.', 'info', 5000);
      openMicPermissionPage();
    } else toast(err.name === 'NotAllowedError' ? 'Microphone access was denied.' : err.message || 'Microphone unavailable', 'error');
    return false;
  }
}

/* -------------------------------------------------------- voice in chat */

const mic = { state: 'idle', pressAt: 0, raf: 0, levels: [] };

function setMicUI(on, latched = false) {
  $('#rec-bar').hidden = !on;
  $('#composer').classList.toggle('recording', on);
  $('#mic').classList.toggle('on', on);
  $('#rec-hint').textContent = latched ? 'Tap the mic to send · Esc to cancel' : 'Release to send · Esc to cancel';
  cancelAnimationFrame(mic.raf);
  if (!on) return;
  mic.levels = [];
  const cv = $('#rec-wave');
  const ctx = cv.getContext('2d');
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth || 240;
  const h = cv.clientHeight || 28;
  cv.width = w * dpr; cv.height = h * dpr;
  const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5b6cff';
  const tick = () => {
    const t = recorder.elapsed();
    $('#rec-time').textContent = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    mic.levels.push(recorder.level());
    const bars = Math.floor(w / 4);
    if (mic.levels.length > bars) mic.levels.shift();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;
    mic.levels.forEach((lv, i) => {
      const bh = Math.max(2, lv * h);
      const x = w - (mic.levels.length - i) * 4;
      ctx.globalAlpha = 0.35 + 0.65 * (i / mic.levels.length);
      ctx.beginPath();
      ctx.roundRect(x, (h - bh) / 2, 2, bh, 1);
      ctx.fill();
    });
    mic.raf = requestAnimationFrame(tick);
  };
  tick();
}

async function micDown(e) {
  if (e.button > 0) return;
  e.preventDefault();
  if (mic.state === 'latched') { await micFinish(); return; }
  if (mic.state !== 'idle' || state.stream) return;
  mic.state = 'starting';
  mic.pressAt = performance.now();
  if (!(await startRecording())) { mic.state = 'idle'; return; }
  if (mic.state !== 'starting' && mic.state !== 'released') { recorder.cancel(); return; }
  const released = mic.state === 'released';
  mic.state = 'recording';
  setMicUI(true);
  if (released) { mic.state = 'latched'; setMicUI(true, true); }
}

async function micUp() {
  if (mic.state === 'starting') { mic.state = 'released'; return; }
  if (mic.state !== 'recording') return;
  if (performance.now() - mic.pressAt < 350) { mic.state = 'latched'; setMicUI(true, true); return; }
  await micFinish();
}

function micCancel() {
  if (mic.state === 'idle') return false;
  recorder.cancel();
  mic.state = 'idle';
  setMicUI(false);
  return true;
}

async function micFinish() {
  mic.state = 'sending';
  const clip = await recorder.stop();
  setMicUI(false);
  mic.state = 'idle';
  if (!clip || clip.duration < 0.4 || clip.blob.size < 400) { toast('Too short — hold the mic while you speak.', 'info', 2000); return; }
  await sendVoice(clip);
}

async function sendVoice(clip) {
  const user = appendMessage({ role: 'user', text: '', pending: 'Transcribing…', voice: true });
  const bot = appendMessage({ role: 'assistant', parts: [], streaming: true });
  renderAssistant(bot);
  const abort = new AbortController();
  state.stream = { abort, bot };
  updateSendState();
  try {
    const r = await api.voice({ ...clip, sessionId: state.current, model: state.model }, abort.signal);
    if (r.session_id && r.session_id !== state.current) {
      state.current = r.session_id;
      pref.set('session', r.session_id);
    }
    user.pending = null;
    user.text = r.transcript || '(no speech detected)';
    renderUser(user);
    bot.parts = [{ type: 'text', text: r.reply || '' }];
    bot.streaming = false;
    renderAssistant(bot);
    scrollToBottom();
    playReply(r.audio_url);
  } catch (err) {
    user.pending = null;
    user.text = '(voice message)';
    renderUser(user);
    if (err.name === 'AbortError') bot.stopped = true;
    else bot.error = err.message;
  } finally {
    bot.streaming = false;
    renderAssistant(bot);
    if (state.stream?.bot === bot) state.stream = null;
    updateSendState();
    refreshSessionsSoon();
  }
}

function bindMic() {
  const btn = $('#mic');
  btn.innerHTML = icons.mic;
  btn.addEventListener('pointerdown', micDown);
  btn.addEventListener('pointerup', micUp);
  btn.addEventListener('pointerleave', () => mic.state === 'recording' && micUp());
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  btn.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); micDown({ button: 0, preventDefault() {} }); }
  });
  btn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') micUp(); });
}

/* ------------------------------------------------------------ voice mode */

const vm = { state: 'idle', raf: 0, pressing: false, abort: null };

function setOrb(s, status, sub) {
  vm.state = s;
  $('#orb').dataset.state = s;
  $('#voice-status').textContent = status;
  if (sub !== undefined) $('#voice-sub').innerHTML = sub;
}

const IDLE_SUB = `<span class="desktop-only">or hold <kbd>Space</kbd></span>`;

async function enterVoice() {
  renderModelButtons();
  setOrb('idle', 'Hold to talk', IDLE_SUB);
  if (state.voiceSession && !state.voiceTurns.length) {
    try {
      const data = await api.messages(state.voiceSession);
      const msgs = historyToMessages(data.messages);
      state.voiceTurns = msgs.slice(-6).map((m) => ({ role: m.role, text: m.role === 'user' ? m.text : m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n') }));
    } catch { state.voiceSession = null; pref.set('voiceSession', null); }
  }
  renderVoiceLog();
}

function renderVoiceLog() {
  const log = $('#voice-log');
  if (!state.voiceTurns.length) {
    log.innerHTML = `<div class="voice-empty">Talk to Hermes hands-free.<br>Replies are spoken back.</div>`;
    return;
  }
  log.innerHTML = state.voiceTurns
    .map((t) => `<div class="vturn ${t.role}"><div class="vwho">${t.role === 'user' ? 'You' : 'Hermes'}</div><div class="vtext">${t.role === 'user' ? esc(t.text) : renderMarkdown(t.text)}</div></div>`)
    .join('');
  log.scrollTop = log.scrollHeight;
}

function orbLoop() {
  cancelAnimationFrame(vm.raf);
  const orb = $('#orb');
  let smooth = 0;
  const tick = () => {
    const lv = vm.state === 'listening' ? recorder.level() : 0;
    smooth += (lv - smooth) * 0.35;
    orb.style.setProperty('--level', smooth.toFixed(3));
    if (vm.state === 'listening') vm.raf = requestAnimationFrame(tick);
    else orb.style.setProperty('--level', '0');
  };
  tick();
}

async function voiceDown() {
  if (vm.pressing) return;
  if (vm.state === 'speaking') { player.pause(); player.onended?.(); }
  if (vm.state === 'thinking') return;
  vm.pressing = true;
  setOrb('listening', 'Listening…', 'Release to send');
  if (!(await startRecording())) { vm.pressing = false; setOrb('idle', 'Hold to talk', IDLE_SUB); return; }
  if (!vm.pressing) { recorder.cancel(); setOrb('idle', 'Hold to talk', IDLE_SUB); return; }
  orbLoop();
}

async function voiceUp() {
  if (!vm.pressing) return;
  vm.pressing = false;
  if (!recorder.active) return;
  const clip = await recorder.stop();
  if (!clip || clip.duration < 0.4 || clip.blob.size < 400) { setOrb('idle', 'Too short', 'Hold while you speak'); return; }
  setOrb('thinking', 'Thinking…', '');
  vm.abort = new AbortController();
  try {
    const r = await api.voice({ ...clip, sessionId: state.voiceSession, model: state.model }, vm.abort.signal);
    state.voiceSession = r.session_id || state.voiceSession;
    pref.set('voiceSession', state.voiceSession);
    state.voiceTurns.push({ role: 'user', text: r.transcript || '(no speech detected)' }, { role: 'assistant', text: r.reply || '' });
    state.voiceTurns = state.voiceTurns.slice(-8);
    renderVoiceLog();
    refreshSessionsSoon();
    if (r.audio_url) {
      setOrb('speaking', 'Speaking…', 'Hold to interrupt');
      playReply(r.audio_url, () => vm.state === 'speaking' && setOrb('idle', 'Hold to talk', IDLE_SUB));
    } else setOrb('idle', 'Hold to talk', IDLE_SUB);
  } catch (err) {
    setOrb('idle', err.name === 'AbortError' ? 'Cancelled' : 'Something went wrong', esc(err.message || ''));
  }
}

function voiceCancel() {
  if (vm.pressing || recorder.active) {
    vm.pressing = false;
    recorder.cancel();
    setOrb('idle', 'Cancelled', IDLE_SUB);
    return true;
  }
  if (vm.state === 'speaking') { player.pause(); setOrb('idle', 'Hold to talk', IDLE_SUB); return true; }
  return false;
}

function bindVoice() {
  setIcon($('#voice-back'), 'back');
  setIcon($('#voice-new'), 'compose');
  const orb = $('#orb');
  orb.addEventListener('pointerdown', (e) => { e.preventDefault(); orb.setPointerCapture?.(e.pointerId); voiceDown(); });
  orb.addEventListener('pointerup', voiceUp);
  orb.addEventListener('pointercancel', voiceUp);
  orb.addEventListener('contextmenu', (e) => e.preventDefault());
  $('#voice-back').addEventListener('click', () => { voiceCancel(); setView('chat'); });
  $('#voice-btn').addEventListener('click', () => setView('voice'));
  $('#voice-new').addEventListener('click', () => {
    voiceCancel();
    state.voiceSession = null;
    state.voiceTurns = [];
    pref.set('voiceSession', null);
    renderVoiceLog();
    setOrb('idle', 'New conversation', IDLE_SUB);
  });
  addEventListener('keydown', (e) => {
    if (app.dataset.view !== 'voice' || e.code !== 'Space' || e.repeat || isTyping(e) || openPopover) return;
    e.preventDefault();
    voiceDown();
  });
  addEventListener('keyup', (e) => {
    if (app.dataset.view === 'voice' && e.code === 'Space') { e.preventDefault(); voiceUp(); }
  });
}

/* ---------------------------------------------------------------- keyboard */

function bindKeys() {
  addEventListener('keydown', (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const view = app.dataset.view;
    if (view === 'login' || view === 'boot') return;

    if (e.key === 'Escape') {
      if (closePopover()) { e.preventDefault(); return; }
      if (view === 'voice') { e.preventDefault(); if (!voiceCancel()) setView('chat'); return; }
      if (micCancel()) { e.preventDefault(); return; }
      if (mql.matches && sidebarOpen()) { e.preventDefault(); toggleSidebar(false); return; }
      if (document.activeElement === $('#session-filter') && $('#session-filter').value) {
        $('#session-filter').value = ''; renderSessions(); return;
      }
      if (isExtension) { closeSurface(); return; }
      if (isTyping(e)) document.activeElement.blur();
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (view !== 'chat') setView('chat'); newChat(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleSidebar(); return; }
    if (mod && e.key === '/') { e.preventDefault(); openModelMenu(view === 'voice' ? $('#voice-model-btn') : $('#model-btn')); return; }
    if (e.altKey && !mod && /^Digit[1-9]$/.test(e.code)) {
      const m = state.models[+e.code.slice(5) - 1];
      if (m) { e.preventDefault(); if (m.available === false) toast(`${m.label} is offline`, 'info', 1600); else setModel(m.id); }
      return;
    }
    if (e.key === '/' && !mod && !isTyping(e) && view === 'chat') {
      e.preventDefault();
      if (!sidebarOpen()) toggleSidebar(true);
      $('#session-filter').focus();
      return;
    }
    if (view === 'chat' && !isTyping(e) && !mod && !e.altKey && e.key.length === 1 && !openPopover && document.activeElement?.tagName !== 'BUTTON' && !document.activeElement?.closest?.('.sess')) {
      $('#input').focus();
    }
  });
}

/* -------------------------------------------------------------------- boot */

function boot() {
  applyTheme();
  if (isExtension) app.classList.add('ext');
  app.dataset.sidebar = pref.get('sidebar', 'open');
  app.dataset.drawer = 'closed';
  api.onUnauthorized = () => {
    if (app.dataset.view !== 'login') { api.signOut(); showLogin('Session expired. Sign in again.'); }
  };
  bindLogin();
  bindSidebar();
  bindPopovers();
  bindComposer();
  bindPageToggle();
  bindMic();
  bindVoice();
  bindKeys();
  renderModelButtons();
  addEventListener('hashchange', () => {
    if (!api.signedIn) return;
    if (location.hash === '#voice' && app.dataset.view !== 'voice') setView('voice');
    else if (location.hash !== '#voice' && app.dataset.view === 'voice') setView('chat');
  });
  setInterval(() => api.signedIn && app.dataset.view !== 'login' && checkHealth(), 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && api.signedIn && app.dataset.view === 'chat' && !state.stream) refreshSessionsSoon();
  });
  if (api.signedIn) enterApp();
  else showLogin();
  registerServiceWorker();
}

boot();
