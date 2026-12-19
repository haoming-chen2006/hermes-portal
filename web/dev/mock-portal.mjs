#!/usr/bin/env node
// Mock of the Hermes portal API (specs/001-portal/SPEC.md) for UI development and e2e tests.
// Node 22 stdlib only. Usage: node dev/mock-portal.mjs [--port 4811]
// Env: MOCK_PASSWORD (default "hermes"), MOCK_SPARK=1 (mark spark-deepseek available),
//      MOCK_SPEED (ms per streamed chunk, default 18).
// Test hooks (no auth): GET /__mock/last-chat, POST /__mock/reset.
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const argPort = process.argv.indexOf('--port');
const PORT = Number(argPort > 0 ? process.argv[argPort + 1] : process.env.PORT || 4811);
const PASSWORD = process.env.MOCK_PASSWORD || 'hermes';
const SPEED = Number(process.env.MOCK_SPEED ?? 18);
const REPLY_MP3 = readFileSync(join(HERE, 'fixtures', 'reply.mp3'));

const MODELS = () => [
  { id: 'claude', label: 'Claude', provider: 'Anthropic · Opus', available: true },
  { id: 'openai', label: 'OpenAI', provider: 'OpenAI · GPT-5.5', available: true },
  { id: 'spark-deepseek', label: 'Spark DeepSeek', provider: 'Spark GB10 · local', available: process.env.MOCK_SPARK === '1' },
];

let tokens, sessions, logins, lastChat, voiceClips;

function ago(mins) { return new Date(Date.now() - mins * 60000).toISOString(); }

function seed() {
  tokens = new Map();
  logins = new Map();
  lastChat = null;
  voiceClips = new Map();
  sessions = new Map();
  const add = (title, source, mins, model, messages) => {
    const id = `sess_${randomBytes(5).toString('hex')}`;
    sessions.set(id, { id, title, source, updated_at: ago(mins), model, messages: messages.map((m, i) => ({ created_at: ago(mins + messages.length - i), ...m })) });
  };
  add('Rebalance the Spark Ollama models', 'discord', 14, 'claude', [
    { role: 'user', content: 'can you check what models are loaded on the spark right now' },
    { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'terminal', arguments: '{"cmd":"ssh spark ollama ps"}' } }] },
    { role: 'tool', name: 'terminal', content: 'NAME            SIZE    PROCESSOR\nqwen3:32b       21 GB   100% GPU' },
    { role: 'assistant', content: 'Only **qwen3:32b** is loaded right now (21 GB, fully on GPU). Nothing else is resident, so there is plenty of headroom for a DeepSeek model next to it.' },
  ]);
  add('Summarize CS 288 lecture notes', 'web', 95, 'claude', [
    { role: 'user', content: 'Summarize the key points from this week\'s CS 288 lecture on decoding.' },
    { role: 'assistant', content: '## Decoding, in short\n\n1. **Greedy** picks the argmax token each step: fast, but repetitive.\n2. **Beam search** keeps `k` hypotheses; good for MT, bland for open-ended text.\n3. **Sampling** with temperature, top-k and nucleus (top-p) trades quality for diversity.\n\n> The lecture\'s punchline: the best decoder depends on whether the task has one right answer.' },
  ]);
  add('Morning brief', 'cron', 60 * 7, 'claude', [
    { role: 'user', content: 'Morning brief please' },
    { role: 'assistant', content: 'Good morning. Three meetings today, no deadlines, 12 unread emails (2 flagged).' },
  ]);
  add('What is on my calendar', 'voice', 60 * 26, 'openai', [
    { role: 'user', content: 'What is on my calendar tomorrow?' },
    { role: 'assistant', content: 'Tomorrow you have the lab meeting at 11 and office hours at 4.' },
  ]);
  add('Fix FreeKill room settings bug', 'discord', 60 * 30, 'claude', [
    { role: 'user', content: 'room settings dont persist after reconnect, look into it' },
    { role: 'assistant', content: 'Found it: the settings object is rebuilt from defaults in `onReconnect`. I patched it to merge the saved snapshot first.\n\n```ts\nroom.settings = { ...defaults, ...snapshot.settings };\n```' },
  ]);
  add('Draft email to Prof. Klein', 'web', 60 * 24 * 3, 'claude', [
    { role: 'user', content: 'Draft a short email asking to move our meeting to Friday.' },
    { role: 'assistant', content: 'Subject: Moving our meeting to Friday?\n\nHi Professor Klein,\n\nWould it be possible to move our Thursday meeting to Friday at the same time? Happy to adjust if that does not work.\n\nThanks,\nHaoming' },
  ]);
  add('Kingsroad netcode desync', 'cli', 60 * 24 * 5, 'claude', [
    { role: 'user', content: 'why does the sim desync after 4 minutes' },
    { role: 'assistant', content: 'Float accumulation in the jungle camp respawn timer. Switched it to integer ticks.' },
  ]);
  add('Compare GB10 vs M3 Max for inference', 'telegram', 60 * 24 * 12, 'openai', [
    { role: 'user', content: 'compare gb10 vs m3 max for local inference' },
    { role: 'assistant', content: '| | GB10 | M3 Max |\n|---|---|---|\n| Memory | 128 GB unified | up to 128 GB |\n| Bandwidth | ~273 GB/s | ~400 GB/s |\n| CUDA | yes | no |' },
  ]);
  add('Paper notes: neurons and probes', 'api_server', 60 * 24 * 40, 'claude', [
    { role: 'user', content: 'process my raw notes on neurons and probes' },
    { role: 'assistant', content: 'Done. Published the note with 3 figures and 6 references.' },
  ]);
}
seed();

function publicSession(s) {
  return { id: s.id, title: s.title, source: s.source, updated_at: s.updated_at, message_count: s.messages.length, model: s.model };
}

function cors(req, res) {
  const origin = req.headers.origin || '';
  const ok =
    origin === 'https://haoming-chen2006.github.io' ||
    origin.startsWith('chrome-extension://') ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (ok) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 25 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
}

function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = Buffer.from(`--${m[1] || m[2]}`);
  const parts = {};
  let pos = buf.indexOf(boundary);
  while (pos >= 0) {
    const start = pos + boundary.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const headEnd = buf.indexOf('\r\n\r\n', start);
    if (headEnd < 0) break;
    const head = buf.slice(start + 2, headEnd).toString('utf8');
    const next = buf.indexOf(boundary, headEnd);
    const data = buf.slice(headEnd + 4, next - 2);
    const name = /name="([^"]+)"/.exec(head)?.[1];
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
    if (name) parts[name] = filename !== undefined ? { filename, type, data } : data.toString('utf8');
    pos = next;
  }
  return parts;
}

function authed(req, url) {
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('t');
  const exp = tok && tokens.get(tok);
  return !!exp && exp > Date.now();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function replyFor(message, model, page) {
  const label = MODELS().find((m) => m.id === model)?.label || model;
  if (/\bmarkdown\b|\bdemo\b/i.test(message)) {
    return (
      `Here's a quick tour of what I can render, answered by **${label}**.\n\n` +
      `### A list\n\n- Inline \`code\`, **bold**, *italic* and [links](https://example.com)\n- Nested items\n  - like this one\n\n` +
      '### A code block\n\n```python\nfrom pathlib import Path\n\nfor p in sorted(Path("~/hermes-portal").expanduser().iterdir()):\n    print(p.name)\n```\n\n' +
      '| Model | Where | Status |\n|---|---|---|\n| Claude | Anthropic | online |\n| DeepSeek | Spark | warming up |\n\n> Anything else you want me to try?'
    );
  }
  const ctx = page ? `I read **${page.title || page.url}**${page.selection ? ` (you highlighted "${page.selection.slice(0, 60)}")` : ''}. ` : '';
  return (
    `${ctx}You said: "${message.slice(0, 120)}". This is the mock portal answering as **${label}**.\n\n` +
    `I checked the workspace first:\n\n\`\`\`bash\n$ ls ~/hermes-portal\ndocs  extension  server  specs  web\n\`\`\`\n\nEverything looks in place. Want me to keep going?`
  );
}

async function handleChat(req, res, id) {
  const s = sessions.get(id);
  if (!s) return send(res, 404, { error: 'session not found' });
  const body = await readJson(req);
  const message = String(body.message || '');
  if (!message.trim()) return send(res, 400, { error: 'message required' });
  lastChat = { session_id: id, ...body };
  const model = body.model || s.model || 'claude';
  if (model === 'spark-deepseek' && process.env.MOCK_SPARK !== '1') return send(res, 409, { error: 'spark-deepseek is offline' });
  s.model = model;
  s.messages.push({ role: 'user', content: message, created_at: new Date().toISOString() });
  s.updated_at = new Date().toISOString();

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  let closed = false;
  res.on('close', () => { closed = true; });
  const emit = (obj) => !closed && res.write(`data: ${JSON.stringify(obj)}\n\n`);

  emit({ type: 'session', id });
  res.write(': keepalive\n\n');
  await sleep(SPEED * 8);
  if (/\bfail\b|\berror please\b/i.test(message)) {
    emit({ type: 'tool', name: 'terminal', status: 'start', summary: 'make deploy' });
    await sleep(SPEED * 10);
    emit({ type: 'error', message: 'Agent run failed: provider returned 529 (overloaded)' });
    return res.end();
  }
  const tools = [];
  if (!/\bno tools\b/i.test(message)) {
    emit({ type: 'tool', name: 'terminal', status: 'start', summary: 'ls ~/hermes-portal' });
    await sleep(SPEED * 25);
    emit({ type: 'tool', name: 'terminal', status: 'end', summary: '5 entries' });
    tools.push({ id: 't', type: 'function', function: { name: 'terminal', arguments: '{}' } });
    if (body.page_context) {
      emit({ type: 'tool', name: 'read_page', status: 'start', summary: body.page_context.url });
      await sleep(SPEED * 15);
      emit({ type: 'tool', name: 'read_page', status: 'end', summary: `${(body.page_context.text || '').length} chars` });
    }
  }
  const text = replyFor(message, model, body.page_context);
  const chunks = text.match(/\S+\s*|\s+/g) || [];
  for (let i = 0; i < chunks.length && !closed; i += 2) {
    emit({ type: 'delta', text: chunks.slice(i, i + 2).join('') });
    await sleep(SPEED);
  }
  if (closed) {
    s.messages.push({ role: 'assistant', content: '(interrupted)', created_at: new Date().toISOString() });
    return;
  }
  const mid = `msg_${randomBytes(4).toString('hex')}`;
  s.messages.push({ role: 'assistant', content: text, tool_calls: tools.length ? tools : undefined, created_at: new Date().toISOString() });
  emit({ type: 'done', message_id: mid });
  res.end();
}

async function handleVoice(req, res) {
  const buf = await readBody(req);
  const parts = parseMultipart(buf, req.headers['content-type']);
  const audio = parts?.audio;
  if (!audio || typeof audio === 'string' || !audio.data.length) return send(res, 400, { error: 'audio file required' });
  let s = parts.session_id && sessions.get(parts.session_id);
  if (!s) {
    const id = `sess_${randomBytes(5).toString('hex')}`;
    s = { id, title: 'Voice conversation', source: 'voice', updated_at: '', model: parts.model || 'claude', messages: [] };
    sessions.set(id, s);
  }
  await sleep(SPEED * 20);
  const transcript = 'What is on my calendar today?';
  const reply = 'You have two things today: **lab meeting at 11** and a call with the TA team at 3.';
  const now = new Date().toISOString();
  s.messages.push({ role: 'user', content: transcript, created_at: now }, { role: 'assistant', content: reply, created_at: now });
  s.updated_at = now;
  const clip = randomUUID();
  voiceClips.set(clip, { bytes: audio.data.length, filename: audio.filename, type: audio.type });
  lastChat = { voice: { bytes: audio.data.length, filename: audio.filename, type: audio.type, session_id: parts.session_id || null, model: parts.model, tts: parts.tts } };
  send(res, 200, { session_id: s.id, transcript, reply, audio_url: parts.tts === '0' ? undefined : `/api/voice/audio/${clip}` });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    if (p === '/health' && req.method === 'GET') return send(res, 200, { ok: true, hermes: true, version: 'mock-0.1' });
    if (p === '/__mock/last-chat') return send(res, 200, lastChat || {});
    if (p === '/__mock/reset' && req.method === 'POST') { seed(); return send(res, 200, { ok: true }); }

    if (p === '/auth/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress;
      const recent = (logins.get(ip) || []).filter((t) => t > Date.now() - 60000);
      if (recent.length >= 5) return send(res, 429, { error: 'too many attempts' });
      const { password } = await readJson(req);
      if (password !== PASSWORD) {
        recent.push(Date.now());
        logins.set(ip, recent);
        return send(res, 401, { error: 'invalid password' });
      }
      const token = randomBytes(24).toString('base64url');
      const exp = Date.now() + 12 * 3600 * 1000;
      tokens.set(token, exp);
      return send(res, 200, { token, expires_at: new Date(exp).toISOString() });
    }

    if (!authed(req, url)) return send(res, 401, { error: 'unauthorized' });

    if (p === '/api/models' && req.method === 'GET') return send(res, 200, { default: 'claude', models: MODELS() });

    if (p === '/api/sessions' && req.method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200);
      const before = url.searchParams.get('before');
      const list = [...sessions.values()]
        .filter((s) => s.messages.length || s.source === 'web')
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .filter((s) => !before || s.updated_at < before)
        .slice(0, limit)
        .map(publicSession);
      return send(res, 200, { sessions: list });
    }
    if (p === '/api/sessions' && req.method === 'POST') {
      const body = await readJson(req);
      const id = `sess_${randomBytes(5).toString('hex')}`;
      const s = { id, title: body.title || 'New chat', source: 'web', updated_at: new Date().toISOString(), model: body.model || 'claude', messages: [] };
      sessions.set(id, s);
      return send(res, 200, publicSession(s));
    }
    let m = p.match(/^\/api\/sessions\/([^/]+)(\/messages|\/chat)?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const s = sessions.get(id);
      if (m[2] === '/messages' && req.method === 'GET') {
        if (!s) return send(res, 404, { error: 'session not found' });
        return send(res, 200, { messages: s.messages.map(({ role, content, created_at, tool_calls, name }) => ({ role, content, created_at, ...(tool_calls ? { tool_calls } : {}), ...(name ? { name } : {}) })) });
      }
      if (m[2] === '/chat' && req.method === 'POST') return handleChat(req, res, id);
      if (!m[2] && req.method === 'DELETE') {
        if (!s) return send(res, 404, { error: 'session not found' });
        sessions.delete(id);
        return send(res, 200, { ok: true });
      }
    }
    if (p === '/api/voice' && req.method === 'POST') return handleVoice(req, res);
    if ((m = p.match(/^\/api\/voice\/audio\/([\w-]+)$/)) && req.method === 'GET') {
      if (!voiceClips.has(m[1])) return send(res, 404, { error: 'no such clip' });
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': REPLY_MP3.length, 'Accept-Ranges': 'none' });
      return res.end(REPLY_MP3);
    }
    if (p === '/api/notify/email' && req.method === 'POST') return send(res, 200, { ok: true, message_id: `mock-${randomBytes(4).toString('hex')}` });
    if (p === '/api/notify/call' && req.method === 'POST') return send(res, 200, { ok: true, call_sid: `CA${randomBytes(16).toString('hex')}` });
    return send(res, 404, { error: 'not found' });
  } catch (err) {
    if (!res.headersSent) send(res, err.status || 500, { error: err.message });
    else res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock portal on http://127.0.0.1:${PORT}  (password: ${PASSWORD})`);
});
