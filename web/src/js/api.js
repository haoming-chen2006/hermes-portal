// Client for the portal API contract in specs/001-portal/SPEC.md.

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const KEY = { base: 'hermes.base', token: 'hermes.token', expires: 'hermes.expires' };

function read(k) {
  try { return localStorage.getItem(k); } catch { return null; }
}
function write(k, v) {
  try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage blocked */ }
}

export function normalizeBase(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = (/^(localhost|127\.|\[::1\])/.test(s) ? 'http://' : 'https://') + s;
  return s.replace(/\/+$/, '');
}

export class Api {
  constructor() {
    this.base = read(KEY.base) || '';
    this.token = read(KEY.token) || '';
    this.expires = read(KEY.expires) || '';
    this.onUnauthorized = () => {};
  }

  get signedIn() {
    if (!this.base || !this.token) return false;
    if (this.expires && Date.parse(this.expires) <= Date.now()) return false;
    return true;
  }

  setBase(base) {
    this.base = normalizeBase(base);
    write(KEY.base, this.base);
  }

  setToken(token, expires) {
    this.token = token || '';
    this.expires = expires || '';
    write(KEY.token, token || null);
    write(KEY.expires, expires || null);
  }

  signOut() { this.setToken('', ''); }

  url(path) { return this.base + path; }

  async request(method, path, { body, form, signal, auth = true, base } = {}) {
    const headers = {};
    if (auth) headers.Authorization = `Bearer ${this.token}`;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch((base ?? this.base) + path, { method, headers, body: payload, signal });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new ApiError('Cannot reach the gateway', 0);
    }
    return this.#check(res, auth);
  }

  async #check(res, auth) {
    if (res.ok) return res;
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    const msg = data?.error || data?.message || data?.detail || `${res.status} ${res.statusText}`.trim();
    if (res.status === 401 && auth) this.onUnauthorized();
    throw new ApiError(typeof msg === 'string' ? msg : JSON.stringify(msg), res.status, data);
  }

  async json(method, path, opts) {
    const res = await this.request(method, path, opts);
    return res.status === 204 ? {} : res.json();
  }

  health(base = this.base, signal) {
    return this.json('GET', '/health', { auth: false, base, signal });
  }

  async login(base, password) {
    const data = await this.json('POST', '/auth/login', { auth: false, base: normalizeBase(base), body: { password } });
    this.setBase(base);
    this.setToken(data.token, data.expires_at);
    return data;
  }

  models() { return this.json('GET', '/api/models'); }

  sessions({ limit = 60, before } = {}) {
    const q = new URLSearchParams({ limit: String(limit) });
    if (before) q.set('before', before);
    return this.json('GET', `/api/sessions?${q}`);
  }

  createSession(body) { return this.json('POST', '/api/sessions', { body }); }
  messages(id) { return this.json('GET', `/api/sessions/${encodeURIComponent(id)}/messages`); }
  deleteSession(id) { return this.json('DELETE', `/api/sessions/${encodeURIComponent(id)}`); }

  // Streams SSE events from POST /api/sessions/{id}/chat, calling onEvent(obj) per event.
  async chat(id, body, onEvent, signal) {
    const res = await this.request('POST', `/api/sessions/${encodeURIComponent(id)}/chat`, { body, signal });
    if (!res.body) throw new ApiError('Streaming not supported by this browser', 0);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    let sawTerminal = false;
    const flush = (chunk) => {
      const data = chunk
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) return;
      let evt;
      try { evt = JSON.parse(data); } catch { return; }
      if (evt.type === 'done' || evt.type === 'error') sawTerminal = true;
      onEvent(evt);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value.replace(/\r\n?/g, '\n');
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        flush(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
      }
    }
    if (buf.trim()) flush(buf);
    if (!sawTerminal) onEvent({ type: 'done', partial: true });
  }

  voice({ blob, filename, sessionId, model, tts = true }, signal) {
    const form = new FormData();
    form.append('audio', blob, filename);
    if (sessionId) form.append('session_id', sessionId);
    if (model) form.append('model', model);
    form.append('tts', tts ? '1' : '0');
    return this.json('POST', '/api/voice', { form, signal }).then((r) => r);
  }

  audioUrl(u) {
    if (!u) return '';
    const abs = new URL(u, this.base + '/').toString();
    const url = new URL(abs);
    if (!url.searchParams.has('t')) url.searchParams.set('t', this.token);
    return url.toString();
  }
}
