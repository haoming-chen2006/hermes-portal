// Hermes Voice — phone-first talk page. Plain ES module, no build step.
// Pipeline: mic → MediaRecorder (+ level-based end-of-speech) → /transcribe (Hermes STT)
//           → /turn + /runs long-poll (phone-manager agent, streamed) → sentences → /speak (Hermes TTS) → <audio>

const API = '/api/plugins/phone'
const qs = new URLSearchParams(location.search)
const EMBED = qs.get('embed') === '1'
const $ = id => document.getElementById(id)

const els = {
  app: $('app'), feed: $('feed'), thread: $('thread'), today: $('today'), cards: $('cards'),
  status: $('status'), talk: $('talkBtn'), loop: $('loopBtn'), typeBtn: $('typeBtn'),
  typebar: $('typebar'), typeInput: $('typeInput'), player: $('player'), overlay: $('tapOverlay'),
  profileChip: $('profileChip'), profileName: $('profileName'), greeting: $('greeting')
}

const STOP_PHRASES = /^(stop|stop listening|never ?mind|goodbye|good bye|bye|cancel|that'?s all|thanks,? that'?s all|thank you,? that'?s all)$/i
// Ends a conversation wherever it appears in the transcript; any other words in the same utterance are still sent.
const END_PHRASE = /\b(conversation(?:'s)? (?:is )?over|end (?:the |this )?conversation|over and out)\b[.!,]?/i
const SILENCE_END_MS = 850
const NO_SPEECH_MS = 7000
// In conversation mode the mic stays open; the recorder restarts on this cadence so silence never piles up in one clip.
const CONVO_SEGMENT_MS = 15000
const CONVO_IDLE_END_MS = 30 * 60 * 1000
const MAX_UTTERANCE_MS = 45000

const store = {
  get: (k, d) => { try { const v = localStorage.getItem('hermes-voice.' + k); return v === null ? d : JSON.parse(v) } catch { return d } },
  set: (k, v) => { try { localStorage.setItem('hermes-voice.' + k, JSON.stringify(v)) } catch { /* private mode */ } }
}

const S = {
  state: 'idle',
  handsFree: store.get('handsFree', true),
  lastHeardAt: Date.now(),
  endAfterReply: false,
  speakReplies: store.get('speak', true),
  silentCycles: 0,
  ctx: null,
  stream: null,
  rec: null,
  vadTimer: null,
  run: null, // { id, offset, bubble, done }
  speech: null, // { queue: [Promise<url>], playing, closed, gen }
  speechGen: 0,
  wakeLock: null,
  pttTimer: null,
  pttHeld: false
}

if (EMBED) document.documentElement.classList.add('embed'), els.app.classList.add('embed')

// ---------------------------------------------------------------- api

async function api(path, { method = 'GET', body, raw = false, signal } = {}) {
  const res = await fetch(API + path, {
    method,
    signal,
    credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })
  if (res.status === 401) {
    const next = location.pathname + location.search
    const target = '/login?next=' + encodeURIComponent(next)
    if (EMBED) window.top.location.href = '/login'
    else location.href = target
    throw new Error('Signing in…')
  }
  if (!res.ok) {
    let detail = res.statusText
    try { detail = (await res.json()).detail || detail } catch { /* not json */ }
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail))
  }
  return raw ? res : res.json()
}

// ---------------------------------------------------------------- ui state

const STATUS = {
  idle: () => (S.handsFree ? 'Tap to start talking · say “conversation over” to end' : 'Tap to talk · hold for push-to-talk'),
  listening: () => (S.pttHeld ? 'Listening… release to send' : S.handsFree ? 'Listening · say “conversation over” to end' : 'Listening… tap when done'),
  transcribing: () => 'Got it…',
  thinking: () => 'Thinking…',
  speaking: () => 'Speaking · tap to interrupt'
}

function setState(state, message) {
  S.state = state
  els.app.dataset.state = state
  els.status.textContent = message || (STATUS[state] ? STATUS[state]() : '')
  els.talk.setAttribute('aria-label', {
    idle: 'Talk', listening: 'Stop listening and send', transcribing: 'Working', thinking: 'Stop',
    speaking: 'Interrupt and talk', error: 'Talk'
  }[state] || 'Talk')
}

function flash(message) {
  setState('idle', message)
}

function scrollDown() {
  requestAnimationFrame(() => { els.feed.scrollTop = els.feed.scrollHeight })
}

function bubble(role, text, meta) {
  const li = document.createElement('li')
  li.className = 'msg ' + role
  li.textContent = text
  if (meta) {
    const m = document.createElement('span')
    m.className = 'meta'
    m.textContent = meta
    li.appendChild(m)
  }
  els.thread.appendChild(li)
  els.today.classList.add('compact')
  scrollDown()
  return li
}

function setBubbleText(li, text, meta) {
  li.textContent = text
  if (meta) {
    const m = document.createElement('span')
    m.className = 'meta'
    m.textContent = meta
    li.appendChild(m)
  }
}

function addReplay(li, text) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'replay'
  b.textContent = 'Play again'
  b.addEventListener('click', () => { unlockAudio(); stopSpeech(); speakAll(text) })
  li.appendChild(b)
}

// ---------------------------------------------------------------- audio unlock (iOS needs a gesture)

const SILENT_MP3 = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQxAADB8AhSmxhIIEVCSiJrDCQBTcu3UrAIwUdkRgQbFAZC1CQEwTJ9mjRvBA4UOLD8nKVOWfh+UlK3z/177OXrfOdKl7pyn3Xf//WreyTRUoAWgBgkOAGbZHBgG1OF6zM82DWbZaUmMBptgQhGjsyYqc9ae9XFz280948NMBWInljyzsNRFLPWdnZGWrddDsjK1unuSrVN9jJsK8KuQtQCtMBjCEtImISdNKJOopIpBFpNSMbIHCSRpRR5iakjTiyzLhchUUBwCgyKiweBv/7UsQbg8isVNoMPMjAAAA0gAAABEVFGmgqK////9bP/6XCykxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
let audioUnlocked = false

function unlockAudio() {
  if (!S.ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (Ctx) S.ctx = new Ctx()
  }
  if (S.ctx && S.ctx.state === 'suspended') S.ctx.resume().catch(() => {})
  if (!audioUnlocked) {
    audioUnlocked = true
    const p = els.player
    p.src = SILENT_MP3
    p.play().then(() => p.pause()).catch(() => { audioUnlocked = false })
  }
}

function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type } catch { /* Safari < 17 */ }
}

// ---------------------------------------------------------------- mic + recording

function pickMime() {
  if (!window.MediaRecorder) return ''
  for (const t of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(t)) return t
  }
  return ''
}

async function openMic() {
  if (S.stream && S.stream.getAudioTracks().some(t => t.readyState === 'live')) return S.stream
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no microphone access here.')
  setAudioSession('play-and-record')
  S.stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
  })
  return S.stream
}

function closeMic() {
  if (S.stream) S.stream.getTracks().forEach(t => t.stop())
  S.stream = null
  setAudioSession('playback')
}

async function startListening() {
  if (S.state === 'listening') return
  stopSpeech()
  let stream
  try {
    stream = await openMic()
  } catch (err) {
    const msg = err && err.name === 'NotAllowedError'
      ? 'Microphone blocked — allow it in Settings › Safari › Microphone (or the site settings)'
      : 'Mic unavailable: ' + (err.message || err)
    setState('error', msg)
    S.handsFree && toggleHandsFree(false)
    return
  }
  const mimeType = pickMime()
  let rec
  try {
    rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
  } catch (err) {
    setState('error', 'Recording not supported: ' + err.message)
    return
  }
  const chunks = []
  const t0 = performance.now()
  const vad = { speech: false, speechMs: 0, lastLoud: 0, floor: 0.004, n: 0, manual: false }
  S.rec = { rec, chunks, vad, t0 }
  rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data) }
  rec.onstop = () => finishUtterance(S.rec === null ? null : S.rec, rec.mimeType || mimeType)
  rec.start(250)
  setState('listening')

  let analyser = null
  let buf = null
  try {
    if (S.ctx && S.ctx.state === 'running') {
      const src = S.ctx.createMediaStreamSource(stream)
      analyser = S.ctx.createAnalyser()
      analyser.fftSize = 1024
      src.connect(analyser)
      buf = new Float32Array(analyser.fftSize)
    }
  } catch { analyser = null }

  clearInterval(S.vadTimer)
  S.vadTimer = setInterval(() => {
    const now = performance.now()
    const age = now - t0
    if (analyser) {
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
      const rms = Math.sqrt(sum / buf.length)
      if (age < 350) { vad.floor = Math.max(vad.floor, rms); vad.n++ }
      const threshold = Math.max(0.012, vad.floor * 2.6)
      const loud = rms > threshold
      els.app.style.setProperty('--level', Math.min(1, rms / 0.12).toFixed(3))
      if (loud) {
        vad.speechMs += 60
        vad.lastLoud = now
        if (vad.speechMs > 180) vad.speech = true
      }
      if (!S.pttHeld) {
        if (vad.speech && now - vad.lastLoud > SILENCE_END_MS) return stopListening('vad')
        if (!vad.speech && age > (S.handsFree ? CONVO_SEGMENT_MS : NO_SPEECH_MS)) return stopListening('nospeech')
      }
    }
    if (age > MAX_UTTERANCE_MS) stopListening('max')
  }, 60)
}

function stopListening(reason = 'manual') {
  clearInterval(S.vadTimer)
  S.vadTimer = null
  els.app.style.setProperty('--level', '0')
  const cur = S.rec
  if (!cur) return
  cur.reason = reason
  if (cur.rec.state !== 'inactive') {
    try { cur.rec.requestData() } catch { /* not recording */ }
    cur.rec.stop()
  }
}

async function finishUtterance(cur, mimeType) {
  S.rec = null
  if (!cur) return closeMic()
  const { chunks, vad, reason } = cur
  const hadAnalyser = vad.n > 0
  if (reason === 'cancel') return closeMic(), setState('idle')
  if (reason === 'nospeech' || (hadAnalyser && !vad.speech && reason !== 'manual' && reason !== 'ptt')) {
    return noSpeech()
  }
  const blob = new Blob(chunks, { type: (mimeType || 'audio/webm').split(';')[0] })
  if (blob.size < 1200) return noSpeech()
  closeMic()
  setState('transcribing')
  let text = ''
  try {
    const dataUrl = await blobToDataUrl(blob)
    const out = await api('/transcribe', { method: 'POST', body: { data_url: dataUrl, mime_type: blob.type } })
    text = (out.text || '').trim()
  } catch (err) {
    setState('error', 'Couldn’t transcribe: ' + err.message)
    return
  }
  if (!text) return noSpeech()
  S.silentCycles = 0
  S.lastHeardAt = Date.now()
  const ending = END_PHRASE.test(text)
  if (ending || STOP_PHRASES.test(text.replace(/[.!?,\s]+$/g, '').trim())) {
    const rest = ending ? text.replace(END_PHRASE, ' ').replace(/\s+/g, ' ').replace(/^[\s.,!?]+|[\s,]+$/g, '').trim() : ''
    if (rest.split(/\s+/).filter(w => /\w/.test(w)).length >= 3) {
      S.endAfterReply = true
      return send(text, 'voice')
    }
    bubble('me', text)
    toggleHandsFree(false)
    return flash('Conversation over · tap to talk again')
  }
  send(text, 'voice')
}

function noSpeech() {
  if (S.handsFree) {
    if (Date.now() - S.lastHeardAt > CONVO_IDLE_END_MS) {
      closeMic()
      toggleHandsFree(false)
      return flash('Conversation paused after 30 min of quiet · tap to talk')
    }
    // Mic stays open: restart only the recorder, so there's no gap and no mic-indicator flicker.
    setState('idle', STATUS.listening())
    setTimeout(() => S.handsFree && S.state === 'idle' && startListening(), 60)
    return
  }
  closeMic()
  flash('Didn’t catch that — tap to try again')
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

// ---------------------------------------------------------------- agent turn (streamed)

async function send(text, source) {
  stopSpeech()
  if (S.run && !S.run.done) S.run.abandoned = true
  bubble('me', text)
  const ai = bubble('ai pending', '')
  setState('thinking')
  let runId
  try {
    runId = (await api('/turn', { method: 'POST', body: { text, source } })).run_id
  } catch (err) {
    ai.remove()
    bubble('err', err.message)
    return setState('error', 'Couldn’t reach Hermes')
  }
  const run = { id: runId, offset: 0, text: '', bubble: ai, done: false, abandoned: false, spoken: 0 }
  S.run = run
  const speech = S.speakReplies ? beginSpeech() : null
  const tools = new Set()
  while (!run.done && !run.abandoned) {
    let v
    try {
      v = await api(`/runs/${runId}?offset=${run.offset}&wait=20`)
    } catch (err) {
      await sleep(1200)
      continue
    }
    if (run.abandoned) break
    run.offset = v.offset
    run.text = (v.text || '').replace(/^\s+/, '')
    for (const t of v.tools || []) tools.add(t)
    if (speech && tools.size && !run.text && !run.filler) {
      run.filler = true
      speech.queue.push(fillerSpeech())
      pump(speech)
    }
    const meta = !run.text && tools.size ? 'using ' + [...tools].slice(-3).join(', ') + '…' : ''
    setBubbleText(ai, run.text || (meta ? '' : ''), meta)
    if (!run.text && tools.size) els.status.textContent = 'Working · ' + [...tools].slice(-1)[0]
    scrollDown()
    if (speech) feedSpeech(speech, run, v.done)
    if (v.done) {
      run.done = true
      ai.classList.remove('pending')
      if (v.error && !run.text) {
        ai.remove()
        bubble('err', v.error)
      } else if (!run.text) {
        setBubbleText(ai, v.stopped ? '(stopped)' : '(no reply)')
      } else {
        const secs = v.elapsed_ms ? (v.elapsed_ms / 1000).toFixed(1) + ' s' : ''
        setBubbleText(ai, run.text, [tools.size ? [...tools].join(', ') : '', secs].filter(Boolean).join(' · '))
        addReplay(ai, run.text)
      }
    }
  }
  if (run.abandoned) return
  if (speech) {
    closeSpeech(speech)
  } else {
    afterReply()
  }
}

function afterReply() {
  if (S.endAfterReply) {
    S.endAfterReply = false
    if (S.handsFree) toggleHandsFree(false)
    closeMic()
    return setState('idle', 'Conversation over · tap to talk again')
  }
  if (S.handsFree) {
    setState('idle', 'Listening again…')
    setTimeout(() => S.handsFree && S.state === 'idle' && startListening(), 250)
  } else if (S.state !== 'listening') {
    setState('idle')
  }
}

// ---------------------------------------------------------------- speech queue (sentence streaming)

function splitSentences(text, final) {
  // Returns [completeSentences[], consumedLength]
  const out = []
  let start = 0
  const re = /[.!?。！？…]+["')\]]*(\s+|$)|\n{1,}/g
  let m
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length
    if (end >= text.length && !final && !/\s$/.test(m[0]) && m[0] !== '\n') break
    const piece = text.slice(start, end).trim()
    // A finished sentence (punctuation then a space) goes to TTS at once, however short ("Hi Haoming.").
    const finished = /\s$/.test(m[0]) && !/\b(?:Dr|Mr|Mrs|Ms|St|vs|e\.g|i\.e|etc|No)\.\s*$/i.test(piece)
    if (piece.length >= 2 && (finished || piece.length >= 24 || end - start >= 24 || final || /\n/.test(m[0]))) {
      out.push(piece)
      start = end
    }
  }
  if (final && start < text.length) {
    const tail = text.slice(start).trim()
    if (tail) out.push(tail)
    start = text.length
  }
  return [out, start]
}

function beginSpeech() {
  const sp = { gen: ++S.speechGen, queue: [], closed: false, playing: false, consumed: 0 }
  S.speech = sp
  return sp
}

function feedSpeech(sp, run, final) {
  if (sp.gen !== S.speechGen) return
  const [pieces, consumed] = splitSentences(run.text.slice(sp.consumed), final)
  sp.consumed += consumed
  for (const piece of pieces) sp.queue.push(fetchSpeech(piece))
  pump(sp)
}

function closeSpeech(sp) {
  sp.closed = true
  pump(sp)
}

async function fetchSpeech(text) {
  try {
    const res = await api('/speak', { method: 'POST', body: { text }, raw: true })
    const blob = await res.blob()
    return { url: URL.createObjectURL(blob), text, provider: res.headers.get('x-tts-provider') }
  } catch (err) {
    return { error: err.message, text }
  }
}

// Spoken the moment the agent starts using a tool, so a lookup never sounds like dead air. Fetched once, then reused.
let fillerBlob = null
async function fillerSpeech() {
  if (!fillerBlob) {
    const item = await fetchSpeech('One sec.')
    if (item.error) return item
    fillerBlob = await (await fetch(item.url)).blob()
    URL.revokeObjectURL(item.url)
  }
  return { url: URL.createObjectURL(fillerBlob), text: 'One sec.' }
}

async function pump(sp) {
  if (sp.playing || sp.gen !== S.speechGen) return
  if (!sp.queue.length) {
    if (sp.closed) {
      S.speech = null
      afterReply()
    } else if (S.state === 'speaking') {
      setState('thinking')
    }
    return
  }
  sp.playing = true
  const item = await sp.queue.shift()
  if (sp.gen !== S.speechGen) return
  if (item.error) {
    els.status.textContent = 'Voice failed: ' + item.error
  } else {
    setState('speaking')
    await playUrl(item.url)
    URL.revokeObjectURL(item.url)
  }
  sp.playing = false
  if (sp.gen === S.speechGen) pump(sp)
}

function playUrl(url) {
  return new Promise(resolve => {
    const p = els.player
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      p.onended = p.onerror = p.onpause = null
      resolve()
    }
    p.onended = done
    p.onerror = done
    p.onpause = () => { if (!p.ended && p.currentTime > 0) done() }
    p.src = url
    const go = p.play()
    if (go && go.catch) {
      go.catch(() => {
        // Autoplay refused (no gesture yet): ask for one tap, then continue.
        showTapOverlay(() => { p.play().then(() => {}, done) })
      })
    }
    S.stopPlayback = () => { p.pause(); done() }
  })
}

function stopSpeech() {
  S.speechGen++
  S.speech = null
  if (S.stopPlayback) S.stopPlayback()
  S.stopPlayback = null
}

async function speakAll(text) {
  const sp = beginSpeech()
  feedSpeech(sp, { text }, true)
  closeSpeech(sp)
}

// ---------------------------------------------------------------- controls

function onTalkTap() {
  unlockAudio()
  switch (S.state) {
    case 'listening':
      return stopListening('manual')
    case 'speaking':
      stopSpeech()
      return startListening()
    case 'thinking':
      if (S.run && !S.run.done) {
        api(`/runs/${S.run.id}/stop`, { method: 'POST' }).catch(() => {})
        S.run.abandoned = true
        S.run.bubble.classList.remove('pending')
      }
      stopSpeech()
      if (S.handsFree) toggleHandsFree(false)
      return setState('idle', 'Stopped')
    case 'transcribing':
      return
    default:
      if (S.handsFree) requestWakeLock()
      return startListening()
  }
}

// Tap = toggle; press-and-hold (>350 ms) = push-to-talk, release sends.
els.talk.addEventListener('pointerdown', e => {
  if (e.button !== 0) return
  unlockAudio()
  if (S.state !== 'idle' && S.state !== 'error' && S.state !== 'speaking') return
  clearTimeout(S.pttTimer)
  S.pttTimer = setTimeout(() => {
    S.pttHeld = true
    stopSpeech()
    startListening()
  }, 350)
})
const endPress = () => {
  clearTimeout(S.pttTimer)
  if (S.pttHeld) {
    S.pttHeld = false
    S.suppressClick = true
    setTimeout(() => { S.suppressClick = false }, 400)
    if (S.state === 'listening') stopListening('ptt')
  }
}
els.talk.addEventListener('pointerup', endPress)
els.talk.addEventListener('pointercancel', endPress)
els.talk.addEventListener('pointerleave', endPress)
els.talk.addEventListener('click', () => { if (!S.suppressClick) onTalkTap() })
els.talk.addEventListener('contextmenu', e => e.preventDefault())

function toggleHandsFree(on = !S.handsFree) {
  S.handsFree = on
  S.silentCycles = 0
  store.set('handsFree', on)
  els.loop.setAttribute('aria-pressed', String(on))
  if (on) requestWakeLock()
  else releaseWakeLock()
  if (S.state === 'idle' || S.state === 'error') setState('idle')
}
els.loop.addEventListener('click', () => {
  unlockAudio()
  toggleHandsFree()
  if (S.handsFree && (S.state === 'idle' || S.state === 'error')) startListening()
})

els.typeBtn.addEventListener('click', () => {
  const open = els.typebar.hidden
  els.typebar.hidden = !open
  els.typeBtn.setAttribute('aria-pressed', String(open))
  if (open) els.typeInput.focus()
})
els.typebar.addEventListener('submit', e => {
  e.preventDefault()
  unlockAudio()
  const text = els.typeInput.value.trim()
  if (!text) return
  els.typeInput.value = ''
  if (S.state === 'listening') stopListening('cancel')
  send(text, 'typed')
})

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !S.wakeLock) {
      S.wakeLock = await navigator.wakeLock.request('screen')
      S.wakeLock.addEventListener('release', () => { S.wakeLock = null })
    }
  } catch { /* not allowed */ }
}
function releaseWakeLock() {
  try { S.wakeLock && S.wakeLock.release() } catch { /* already gone */ }
  S.wakeLock = null
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (S.state === 'listening') stopListening('cancel')
    closeMic()
  } else if (S.handsFree) {
    requestWakeLock()
  }
})

// ---------------------------------------------------------------- tap overlay (iOS gesture gate)

let overlayThen = null
function showTapOverlay(then) {
  overlayThen = then
  els.overlay.hidden = false
}
$('tapOverlayBtn').addEventListener('click', () => {
  els.overlay.hidden = true
  unlockAudio()
  const fn = overlayThen
  overlayThen = null
  if (fn) fn()
})

// ---------------------------------------------------------------- menu / sheets

const menu = $('menuSheet')
const siri = $('siriSheet')
$('menuBtn').addEventListener('click', () => { loadProfiles(); menu.showModal() })
els.profileChip.addEventListener('click', () => { loadProfiles(); menu.showModal() })
$('newBtn').addEventListener('click', async () => {
  stopSpeech()
  if (S.state === 'listening') stopListening('cancel')
  if (S.run) S.run.abandoned = true
  await api('/reset', { method: 'POST' }).catch(() => {})
  els.thread.textContent = ''
  els.today.classList.remove('compact')
  setState('idle', 'New conversation')
})
const speakToggle = $('speakToggle')
speakToggle.checked = S.speakReplies
speakToggle.addEventListener('change', () => {
  S.speakReplies = speakToggle.checked
  store.set('speak', S.speakReplies)
  if (!S.speakReplies) stopSpeech()
})
const profileSelect = $('profileSelect')
async function loadProfiles() {
  try {
    const p = await api('/profiles')
    profileSelect.textContent = ''
    for (const name of p.profiles) {
      const o = document.createElement('option')
      o.value = o.textContent = name
      if (name === p.current) o.selected = true
      profileSelect.appendChild(o)
    }
  } catch { /* offline */ }
}
profileSelect.addEventListener('change', async () => {
  try {
    await api('/profile', { method: 'PUT', body: { profile: profileSelect.value } })
    els.profileName.textContent = profileSelect.value
    els.thread.textContent = ''
    els.today.classList.remove('compact')
  } catch (err) { flash(err.message) }
})
$('siriBtn').addEventListener('click', async () => {
  menu.close()
  const base = location.origin + location.pathname
  $('openUrl').textContent = base + '?talk=1'
  try {
    const s = await api('/siri')
    $('askUrl').textContent = s.url
    $('askToken').dataset.value = s.token
  } catch { /* offline */ }
  siri.showModal()
})
$('showToken').addEventListener('click', () => {
  const t = $('askToken')
  t.textContent = t.dataset.value ? 'Bearer ' + t.dataset.value : '—'
})
$('rotateToken').addEventListener('click', async () => {
  const s = await api('/siri/rotate', { method: 'POST' })
  $('askToken').dataset.value = s.token
  $('askToken').textContent = 'Bearer ' + s.token
})
siri.addEventListener('click', e => {
  const id = e.target?.dataset?.copy
  if (!id) return
  const node = $(id)
  const text = id === 'askToken' ? 'Bearer ' + (node.dataset.value || '') : node.textContent
  navigator.clipboard?.writeText(text).then(() => { e.target.textContent = 'Copied' }, () => {})
})
for (const dlg of [menu, siri]) {
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close() })
}

// ---------------------------------------------------------------- briefing cards

const ICONS = {
  email: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg>',
  schedule: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  projects: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="7" height="16" rx="2"/><rect x="13.5" y="4" width="7" height="10" rx="2"/></svg>'
}
const TINTS = {
  email: ['rgba(31,95,255,.12)', '#1f5fff'],
  schedule: ['rgba(245,158,11,.16)', '#d97706'],
  projects: ['rgba(18,165,148,.16)', '#12a594']
}

function card(kind, title, href, body) {
  const el = document.createElement('article')
  el.className = 'card'
  const [bg, fg] = TINTS[kind]
  el.innerHTML = `<div class="card-head"><span class="ico" style="background:${bg};color:${fg}">${ICONS[kind]}</span><h2></h2><a target="_top">Open</a></div>`
  el.querySelector('h2').textContent = title
  el.querySelector('a').href = href
  el.appendChild(body)
  return el
}

function li(text, meta, badge) {
  const item = document.createElement('li')
  const t = document.createElement('span')
  t.className = 't'
  t.textContent = text
  item.appendChild(t)
  if (badge) {
    const b = document.createElement('span')
    b.className = 'badge ' + (badge.cls || '')
    b.textContent = badge.text
    item.appendChild(b)
  }
  if (meta) {
    const m = document.createElement('span')
    m.className = 'm'
    m.textContent = meta
    item.appendChild(m)
  }
  return item
}

function when(next) {
  if (!next) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(next)
  if (!m) return next
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return sameDay ? time : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time
}

let briefingSpeech = ''
async function loadBriefing() {
  let b
  try {
    b = await api('/briefing')
  } catch (err) {
    els.cards.innerHTML = ''
    const p = document.createElement('p')
    p.className = 'fine'
    p.textContent = 'Couldn’t load today’s summary: ' + err.message
    els.cards.appendChild(p)
    return
  }
  briefingSpeech = b.speech || ''
  els.cards.textContent = ''
  if (b.email?.ok) {
    const body = document.createDocumentFragment()
    const counts = document.createElement('div')
    counts.className = 'counts'
    const c = b.email.counts || {}
    for (const [k, label, cls] of [['urgent', 'urgent', 'warn'], ['needs_reply', 'need reply', 'warn'], ['fyi', 'fyi', ''], ['low', 'low', '']]) {
      if (c[k] === undefined) continue
      const s = document.createElement('span')
      s.className = 'badge ' + (c[k] ? cls : '')
      s.textContent = `${c[k]} ${label}`
      counts.appendChild(s)
    }
    body.appendChild(counts)
    if (b.email.summary) {
      const p = document.createElement('p')
      p.textContent = b.email.summary
      body.appendChild(p)
    }
    els.cards.appendChild(card('email', 'Email', '/#/email', body))
  }
  if (b.schedule?.ok) {
    const ul = document.createElement('ul')
    for (const name of b.schedule.failing || []) ul.appendChild(li(name, '', { text: 'failing', cls: 'warn' }))
    for (const j of b.schedule.next || []) ul.appendChild(li(j.name, when(j.next), null))
    if (!ul.children.length) ul.appendChild(li('Nothing scheduled', ''))
    const title = b.schedule.errors ? `Scheduled · ${b.schedule.errors} failing` : 'Scheduled'
    els.cards.appendChild(card('schedule', title, '/#/reminders', ul))
  }
  if (b.projects?.ok) {
    const ul = document.createElement('ul')
    for (const p of b.projects.items || []) {
      ul.appendChild(li(p.name, p.last ? when(p.last) : '', p.open ? { text: `${p.open} open`, cls: 'ok' } : null))
    }
    els.cards.appendChild(card('projects', 'Projects', '/#/projects', ul))
  }
}

$('todayToggle').addEventListener('click', () => {
  els.today.classList.toggle('compact')
  if (!els.today.classList.contains('compact')) els.feed.scrollTop = 0
})

$('briefBtn').addEventListener('click', () => {
  unlockAudio()
  if (!briefingSpeech) return flash('Summary still loading…')
  stopSpeech()
  speakAll(briefingSpeech)
})

// ---------------------------------------------------------------- boot

function greet() {
  const h = new Date().getHours()
  els.greeting.textContent = h < 5 ? 'Up late, Haoming' : h < 12 ? 'Morning, Haoming' : h < 18 ? 'Afternoon, Haoming' : 'Evening, Haoming'
}

async function restore() {
  try {
    const st = await api('/status')
    els.profileName.textContent = st.profile
    $('engineLine').textContent = `Speech-to-text: Hermes ${st.stt.provider} · Voice: Hermes ${st.tts.provider} · Agent: ${st.profile} on ${st.host.replace(/\.local$/, '')}`
    els.profileChip.classList.remove('offline')
  } catch (err) {
    els.profileChip.classList.add('offline')
    els.status.textContent = err.message
    return false
  }
  try {
    const h = await api('/history')
    for (const e of h.items) {
      if (e.role === 'user') bubble('me', e.text)
      else if (e.role === 'assistant') { const b = bubble('ai', e.text); addReplay(b, e.text) }
      else if (e.role === 'error') bubble('err', e.text)
    }
    if (h.active) {
      els.status.textContent = 'A reply is still coming in…'
    }
  } catch { /* fine */ }
  return true
}

greet()
els.loop.setAttribute('aria-pressed', String(S.handsFree))
setState('idle')
const ready = restore()
loadBriefing()

// Opened from the Siri / Action Button shortcut, or as the phone app with conversation mode on: get straight
// to listening. iOS only allows the mic + speaker after one tap on the page, so fall back to a full-screen
// "tap anywhere" target. Inside the desktop Webapp (embed) only an explicit ?talk=1 starts the mic.
function autoListen() {
  if (S.state !== 'idle' && S.state !== 'error') return
  const activated = navigator.userActivation ? navigator.userActivation.hasBeenActive : false
  unlockAudio()
  const ctxRunning = S.ctx && S.ctx.state === 'running'
  S.lastHeardAt = Date.now()
  if (S.handsFree) requestWakeLock()
  if (activated || ctxRunning) startListening()
  else showTapOverlay(() => startListening())
}
if (qs.get('talk') === '1' || (S.handsFree && !EMBED)) {
  ready.then(ok => ok && autoListen())
  if (qs.get('talk') === '1') history.replaceState(null, '', location.pathname + (EMBED ? '?embed=1' : ''))
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.handsFree && !EMBED) setTimeout(autoListen, 300)
})

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// Test hook (Playwright): expose state read-only.
window.__hermesVoice = { get state() { return S.state }, get run() { return S.run && { id: S.run.id, text: S.run.text, done: S.run.done } } }
