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

// English and Chinese are both recognised whatever the app language is (Whisper may write either script).
const STOP_PHRASES = /^(stop|stop listening|never ?mind|goodbye|good bye|bye|cancel|that'?s all|thanks,? that'?s all|thank you,? that'?s all|停|停止|停下|停一下|别听了|別聽了|不用了|算了|没事了|沒事了|再见|再見|拜拜|取消|(?:(?:好的?|谢谢|謝謝)[，, ]?)?就(?:这|這)(?:样|樣|些)吧?)$/i
// Ends a conversation wherever it appears in the transcript; any other words in the same utterance are still sent.
// Chinese: “结束对话” / “对话结束” (also 聊天, 通话).
const END_PHRASE = /(?:\b(conversation(?:'s)? (?:is )?over|end (?:the |this )?conversation|over and out)\b[.!,]?|(?:(?:结束|結束)(?:这次|這次|本次)?(?:对话|對話|聊天|通话|通話)|(?:对话|對話|聊天|通话|通話)(?:到此)?(?:结束|結束)了?)[。！，.!,]?)/i
const CJK = /[\u3400-\u9fff]/g
// Roughly "words" in an utterance: Latin words, plus two Chinese characters counted as one.
const wordCount = text => text.split(/\s+/).filter(w => /\w/.test(w)).length + Math.floor((text.match(CJK) || []).length / 2)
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

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English. Static text in index.html
// is marked data-i18n (text), data-i18n-html (markup) or data-i18n-attr="title aria-label …" and keyed
// by its own English content.
const ZH = {
  'Hermes Voice': 'Hermes 语音',
  // header + today
  'Open the full Webapp': '打开完整版 Webapp',
  'Who you are talking to': '当前对话的智能体',
  'New conversation': '新对话',
  Menu: '菜单',
  Today: '今日',
  "Show or hide today's summary": '显示或收起今日概览',
  'Brief me': '播报概览',
  'Up late': '夜深了',
  'Good morning': '早上好',
  'Good afternoon': '下午好',
  'Good evening': '晚上好',
  'Up late, {0}': '夜深了，{0}',
  'Morning, {0}': '早上好，{0}',
  'Afternoon, {0}': '下午好，{0}',
  'Evening, {0}': '晚上好，{0}',
  // dock
  'Type to Hermes…': '给 Hermes 发消息…',
  Message: '消息',
  Send: '发送',
  'Type instead': '改用打字',
  Type: '打字',
  Talk: '说话',
  'Stop listening and send': '停止收听并发送',
  Working: '处理中',
  Stop: '停止',
  'Interrupt and talk': '打断并说话',
  'Conversation mode': '连续对话',
  'Conversation mode: the mic stays on and listens after every reply. Say “conversation over” to end.':
    '连续对话：麦克风保持开启，每次回答后继续听。说“结束对话”即可结束。',
  Conversation: '连续对话',
  'Tap anywhere to talk': '点任意位置开始说话',
  'iPhone needs one tap before a page may use the mic and speaker.': 'iPhone 需要先点一下，页面才能使用麦克风和扬声器。',
  // status line
  'Tap to start talking · say “conversation over” to end': '点一下开始说话 · 说“结束对话”即可结束',
  'Tap to talk · hold for push-to-talk': '点一下说话 · 按住可对讲',
  'Listening… release to send': '正在听… 松开发送',
  'Listening · say “conversation over” to end': '正在听 · 说“结束对话”即可结束',
  'Listening… tap when done': '正在听… 说完点一下',
  'Got it…': '收到…',
  'Thinking…': '思考中…',
  'Speaking · tap to interrupt': '正在回答 · 点一下打断',
  'Listening again…': '继续听…',
  'Conversation over · tap to talk again': '对话已结束 · 点一下再聊',
  'Conversation paused after 30 min of quiet · tap to talk': '安静了 30 分钟，对话已暂停 · 点一下说话',
  'Didn’t catch that — tap to try again': '没听清，点一下再试',
  Stopped: '已停止',
  'Signing in…': '正在登录…',
  'This browser has no microphone access here.': '此浏览器在这里无法使用麦克风。',
  'Microphone blocked — allow it in Settings › Safari › Microphone (or the site settings)':
    '麦克风被禁用，请在“设置 › Safari 浏览器 › 麦克风”（或网站设置）中允许',
  'Mic unavailable: {0}': '麦克风不可用：{0}',
  'Recording not supported: {0}': '不支持录音：{0}',
  'Couldn’t transcribe: {0}': '语音识别失败：{0}',
  'Couldn’t reach Hermes': '无法连接 Hermes',
  'using {0}…': '正在使用 {0}…',
  'Working · {0}': '处理中 · {0}',
  '(stopped)': '（已停止）',
  '(no reply)': '（没有回复）',
  'Voice failed: {0}': '语音播放失败：{0}',
  'Play again': '再听一遍',
  'A reply is still coming in…': '回复还在路上…',
  'Summary still loading…': '概览还在加载…',
  // spoken while the agent starts using a tool
  'One sec.': '稍等一下。',
  // menu sheet
  Voice: '语音',
  'Speak replies': '朗读回复',
  'Off = read-only (meetings, class)': '关闭 = 只看文字（开会、上课时）',
  'Talk to': '对话对象',
  'Agent profile that answers': '负责回答的智能体配置',
  'Agent profile': '智能体配置',
  Language: '语言',
  'Screen text, listening and the voice': '界面文字、语音识别和朗读',
  Projects: '项目',
  Email: '邮件',
  Reminders: '提醒',
  'Full Webapp page': '完整版 Webapp 页面',
  'Siri, Action Button & Back Tap': 'Siri、操作按钮与轻点背面',
  'Set up quick launch on iPhone': '在 iPhone 上设置快速启动',
  Done: '完成',
  'Speech-to-text: Hermes {0} · Voice: Hermes {1} · Agent: {2} on {3}': '语音识别：Hermes {0} · 语音合成：Hermes {1} · 智能体：{2}（{3}）',
  // quick-launch sheet (iOS names as a Chinese-language iPhone shows them)
  'Quick launch': '快速启动',
  "Two Shortcuts, both built from iOS's own actions. Full steps are in <code>~/hermes-portal/specs/phone-voice.md</code>.":
    '两个快捷指令，都只用 iOS 自带的操作。完整步骤见 <code>~/hermes-portal/specs/phone-voice.md</code>。',
  '1 · “Hey Siri, Hermes” — opens this page, ready to talk': '1 · “嘿 Siri，Hermes”：打开本页面，直接开始说话',
  'Shortcuts → + → <em>Open URLs</em> → paste the link below → name it <strong>Hermes</strong>. Assign it to the Action Button (Settings → Action Button → Shortcut) or Back Tap (Settings → Accessibility → Touch → Back Tap).':
    '快捷指令 → + → <em>打开 URL</em> → 粘贴下面的链接 → 命名为 <strong>Hermes</strong>。可以把它指定给操作按钮（设置 → 操作按钮 → 快捷指令）或轻点背面（设置 → 辅助功能 → 触控 → 轻点背面）。',
  '2 · “Hey Siri, ask Hermes” — no screen at all': '2 · “嘿 Siri，Ask Hermes”：全程不用看屏幕',
  'Shortcuts → + → <em>Dictate Text</em> → <em>Get Contents of URL</em> (Method POST, Header <code>Authorization</code> = <code>Bearer &lt;token&gt;</code>, Request Body = JSON, key <code>text</code> = Dictated Text) → <em>Speak Text</em> (Contents of URL). Name it <strong>Ask Hermes</strong>.':
    '快捷指令 → + → <em>听写文本</em> → <em>获取 URL 内容</em>（方法 POST，头部 <code>Authorization</code> = <code>Bearer &lt;token&gt;</code>，请求体 = JSON，键 <code>text</code> = 听写的文本）→ <em>朗读文本</em>（URL 的内容）。命名为 <strong>Ask Hermes</strong>。',
  Copy: '复制',
  Copied: '已复制',
  Show: '显示',
  'tap Show': '点“显示”查看',
  'The token only unlocks “ask the phone manager” on this one machine (inside your tailnet).':
    '这个令牌只能用来在这一台机器上“向 phone manager 提问”（且仅限你的 tailnet 内）。',
  'Rotate token': '更换令牌',
  // fixed error sentences from the backend (plugin_api.py), translated where they are shown
  'Say or type something first.': '请先说点什么或输入文字。',
  'The turn took too long and was stopped.': '这一轮耗时太久，已停止。',
  'Invalid audio payload': '音频数据无效',
  'Audio payload is not valid base64': '音频数据不是有效的 base64',
  'Empty recording': '录音是空的',
  'Recording is too long': '录音太长了',
  'Transcription failed': '语音识别失败',
  'Speech synthesis failed': '语音合成失败',
  'Nothing to say': '没有可朗读的内容',
  'Unknown run': '找不到这次对话',
  'No such profile': '没有这个配置',
  'hermes CLI not found': '找不到 hermes 命令行工具',
  // briefing cards
  Open: '打开',
  'Couldn’t load today’s summary: {0}': '无法加载今日概览：{0}',
  '{0} urgent': '{0} 封紧急',
  '{0} need reply': '{0} 封待回复',
  '{0} fyi': '{0} 封知会',
  '{0} low': '{0} 封次要',
  failing: '失败',
  'Nothing scheduled': '没有定时任务',
  Scheduled: '定时',
  'Scheduled · {0} failing': '定时 · {0} 个失败',
  '{0} open': '{0} 个未完成'
}

const normLang = v => {
  const tag = String(v || '').trim().toLowerCase()
  return !tag ? '' : tag.startsWith('zh') ? 'zh' : 'en'
}
// Order: the choice saved in this app › ?lang= (the Webapp frame passes its own locale) › the Hermes
// app language last reported by /status › the device language.
const pickLang = () =>
  normLang(store.get('lang', '')) || normLang(qs.get('lang')) || normLang(store.get('serverLang', '')) || normLang(navigator.language) || 'en'
let LANG = pickLang()
const isZh = () => LANG === 'zh'
const dateLocale = () => (isZh() ? 'zh-CN' : [])
/** Translate an English UI string; `{0}`, `{1}` are filled from args. */
const tr = (s, ...args) => {
  let out = (isZh() && ZH[s]) || s
  args.forEach((a, i) => { out = out.replaceAll(`{${i}}`, String(a)) })
  return out
}

const squash = text => text.replace(/\s+/g, ' ').trim()
const i18nSource = new Map() // element → its English text / markup / attributes, read once from index.html
function translateStatic() {
  for (const el of document.querySelectorAll('[data-i18n], [data-i18n-html], [data-i18n-attr]')) {
    let src = i18nSource.get(el)
    if (!src) {
      src = { attrs: {} }
      if (el.hasAttribute('data-i18n')) src.text = squash(el.textContent)
      if (el.hasAttribute('data-i18n-html')) src.html = squash(el.innerHTML)
      for (const name of (el.getAttribute('data-i18n-attr') || '').split(/\s+/).filter(Boolean)) src.attrs[name] = el.getAttribute(name) || ''
      i18nSource.set(el, src)
    }
    if (src.text !== undefined) el.textContent = tr(src.text)
    if (src.html !== undefined) el.innerHTML = tr(src.html)
    for (const [name, value] of Object.entries(src.attrs)) el.setAttribute(name, tr(value))
  }
  document.documentElement.lang = isZh() ? 'zh-CN' : 'en'
  document.title = tr('Hermes Voice')
}
translateStatic()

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
    throw new Error(tr('Signing in…'))
  }
  if (!res.ok) {
    let detail = res.statusText
    try { detail = (await res.json()).detail || detail } catch { /* not json */ }
    throw new Error(typeof detail === 'string' ? tr(detail) : JSON.stringify(detail))
  }
  return raw ? res : res.json()
}

// ---------------------------------------------------------------- ui state

const STATUS = {
  idle: () => (S.handsFree ? tr('Tap to start talking · say “conversation over” to end') : tr('Tap to talk · hold for push-to-talk')),
  listening: () => (S.pttHeld ? tr('Listening… release to send') : S.handsFree ? tr('Listening · say “conversation over” to end') : tr('Listening… tap when done')),
  transcribing: () => tr('Got it…'),
  thinking: () => tr('Thinking…'),
  speaking: () => tr('Speaking · tap to interrupt')
}
const TALK_LABEL = {
  idle: 'Talk', listening: 'Stop listening and send', transcribing: 'Working', thinking: 'Stop',
  speaking: 'Interrupt and talk', error: 'Talk'
}

function setState(state, message) {
  S.state = state
  els.app.dataset.state = state
  els.status.textContent = message || (STATUS[state] ? STATUS[state]() : '')
  els.talk.setAttribute('aria-label', tr(TALK_LABEL[state] || 'Talk'))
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
  b.textContent = tr('Play again')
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
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(tr('This browser has no microphone access here.'))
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
      ? tr('Microphone blocked — allow it in Settings › Safari › Microphone (or the site settings)')
      : tr('Mic unavailable: {0}', err.message || err)
    setState('error', msg)
    S.handsFree && toggleHandsFree(false)
    return
  }
  const mimeType = pickMime()
  let rec
  try {
    rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
  } catch (err) {
    setState('error', tr('Recording not supported: {0}', err.message))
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
    const out = await api('/transcribe', { method: 'POST', body: { data_url: dataUrl, mime_type: blob.type, lang: LANG } })
    text = (out.text || '').trim()
  } catch (err) {
    setState('error', tr('Couldn’t transcribe: {0}', err.message))
    return
  }
  if (!text) return noSpeech()
  S.silentCycles = 0
  S.lastHeardAt = Date.now()
  const ending = END_PHRASE.test(text)
  if (ending || STOP_PHRASES.test(text.replace(/[.!?,。！？，、\s]+$/g, '').trim())) {
    const rest = ending ? text.replace(END_PHRASE, ' ').replace(/\s+/g, ' ').replace(/^[\s.,!?。！？，、]+|[\s,，、]+$/g, '').trim() : ''
    if (wordCount(rest) >= 3) {
      S.endAfterReply = true
      return send(text, 'voice')
    }
    bubble('me', text)
    toggleHandsFree(false)
    return flash(tr('Conversation over · tap to talk again'))
  }
  send(text, 'voice')
}

function noSpeech() {
  if (S.handsFree) {
    if (Date.now() - S.lastHeardAt > CONVO_IDLE_END_MS) {
      closeMic()
      toggleHandsFree(false)
      return flash(tr('Conversation paused after 30 min of quiet · tap to talk'))
    }
    // Mic stays open: restart only the recorder, so there's no gap and no mic-indicator flicker.
    setState('idle', STATUS.listening())
    setTimeout(() => S.handsFree && S.state === 'idle' && startListening(), 60)
    return
  }
  closeMic()
  flash(tr('Didn’t catch that — tap to try again'))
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
    runId = (await api('/turn', { method: 'POST', body: { text, source, lang: LANG } })).run_id
  } catch (err) {
    ai.remove()
    bubble('err', err.message)
    return setState('error', tr('Couldn’t reach Hermes'))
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
    const meta = !run.text && tools.size ? tr('using {0}…', [...tools].slice(-3).join(', ')) : ''
    setBubbleText(ai, run.text || (meta ? '' : ''), meta)
    if (!run.text && tools.size) els.status.textContent = tr('Working · {0}', [...tools].slice(-1)[0])
    scrollDown()
    if (speech) feedSpeech(speech, run, v.done)
    if (v.done) {
      run.done = true
      ai.classList.remove('pending')
      if (v.error && !run.text) {
        ai.remove()
        bubble('err', tr(v.error))
      } else if (!run.text) {
        setBubbleText(ai, v.stopped ? tr('(stopped)') : tr('(no reply)'))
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
    return setState('idle', tr('Conversation over · tap to talk again'))
  }
  if (S.handsFree) {
    setState('idle', tr('Listening again…'))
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
  // Chinese has no space after 。！？, so those end a sentence on their own (second alternative).
  const re = /[.!?。！？…]+["')\]]*(\s+|$)|[。！？]+[”’」』）]*|\n{1,}/g
  let m
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length
    if (end >= text.length && !final && !/\s$/.test(m[0]) && m[0] !== '\n') break
    const piece = text.slice(start, end).trim()
    // A finished sentence (punctuation then a space) goes to TTS at once, however short ("Hi there.").
    const finished = (/\s$/.test(m[0]) || /[。！？][”’」』）]*$/.test(m[0])) && !/\b(?:Dr|Mr|Mrs|Ms|St|vs|e\.g|i\.e|etc|No)\.\s*$/i.test(piece)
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
    const res = await api('/speak', { method: 'POST', body: { text, lang: LANG }, raw: true })
    const blob = await res.blob()
    return { url: URL.createObjectURL(blob), text, provider: res.headers.get('x-tts-provider') }
  } catch (err) {
    return { error: err.message, text }
  }
}

// Spoken the moment the agent starts using a tool, so a lookup never sounds like dead air. Fetched once
// per language, then reused.
const fillerBlobs = {}
async function fillerSpeech() {
  const lang = LANG
  const text = tr('One sec.')
  if (!fillerBlobs[lang]) {
    const item = await fetchSpeech(text)
    if (item.error) return item
    fillerBlobs[lang] = await (await fetch(item.url)).blob()
    URL.revokeObjectURL(item.url)
  }
  return { url: URL.createObjectURL(fillerBlobs[lang]), text }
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
    els.status.textContent = tr('Voice failed: {0}', item.error)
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
      return setState('idle', tr('Stopped'))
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
  setState('idle', tr('New conversation'))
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
// The token stays hidden behind a hint until Show is tapped; a language switch re-renders the hint only.
let tokenShown = false
function renderToken() {
  const t = $('askToken')
  t.textContent = !tokenShown ? tr('tap Show') : t.dataset.value ? 'Bearer ' + t.dataset.value : '—'
}
renderToken()
$('showToken').addEventListener('click', () => {
  tokenShown = true
  renderToken()
})
$('rotateToken').addEventListener('click', async () => {
  const s = await api('/siri/rotate', { method: 'POST' })
  $('askToken').dataset.value = s.token
  tokenShown = true
  renderToken()
})
siri.addEventListener('click', e => {
  const id = e.target?.dataset?.copy
  if (!id) return
  const node = $(id)
  const text = id === 'askToken' ? 'Bearer ' + (node.dataset.value || '') : node.textContent
  navigator.clipboard?.writeText(text).then(() => { e.target.textContent = tr('Copied') }, () => {})
})
for (const dlg of [menu, siri]) {
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close() })
}

// Language: 中文 / English. Changing it here is remembered on this device and wins over the Hermes
// app language; it also switches the speech-to-text hint and the voice (sent as `lang` on each request).
const langSelect = $('langSelect')
langSelect.value = LANG
let lastStatus = null
function renderEngine() {
  const st = lastStatus
  if (!st) return
  $('engineLine').textContent = tr('Speech-to-text: Hermes {0} · Voice: Hermes {1} · Agent: {2} on {3}', st.stt.provider, st.tts.provider, st.profile, st.host.replace(/\.local$/, ''))
}
function setLang(lang, { save = false } = {}) {
  if (save) store.set('lang', lang)
  if (lang === LANG) return
  LANG = lang
  langSelect.value = lang
  translateStatic()
  renderToken()
  renderEngine()
  greet()
  for (const b of document.querySelectorAll('.replay')) b.textContent = tr('Play again')
  els.talk.setAttribute('aria-label', tr(TALK_LABEL[S.state] || 'Talk'))
  if (STATUS[S.state]) els.status.textContent = STATUS[S.state]()
  loadBriefing()
}
langSelect.addEventListener('change', () => setLang(normLang(langSelect.value) || 'en', { save: true }))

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
  el.innerHTML = `<div class="card-head"><span class="ico" style="background:${bg};color:${fg}">${ICONS[kind]}</span><h2></h2><a target="_top"></a></div>`
  el.querySelector('h2').textContent = title
  el.querySelector('a').textContent = tr('Open')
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
  const time = d.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' })
  return sameDay ? time : d.toLocaleDateString(dateLocale(), { weekday: 'short' }) + ' ' + time
}

let briefingSpeech = ''
async function loadBriefing() {
  const lang = LANG
  let b
  try {
    b = await api('/briefing?lang=' + lang)
  } catch (err) {
    if (lang !== LANG) return
    els.cards.innerHTML = ''
    const p = document.createElement('p')
    p.className = 'fine'
    p.textContent = tr('Couldn’t load today’s summary: {0}', err.message)
    els.cards.appendChild(p)
    return
  }
  if (lang !== LANG) return // the language changed while this was loading; the newer request renders
  briefingSpeech = b.speech || ''
  els.cards.textContent = ''
  if (b.email?.ok) {
    const body = document.createDocumentFragment()
    const counts = document.createElement('div')
    counts.className = 'counts'
    const c = b.email.counts || {}
    for (const [k, label, cls] of [['urgent', '{0} urgent', 'warn'], ['needs_reply', '{0} need reply', 'warn'], ['fyi', '{0} fyi', ''], ['low', '{0} low', '']]) {
      if (c[k] === undefined) continue
      const s = document.createElement('span')
      s.className = 'badge ' + (c[k] ? cls : '')
      s.textContent = tr(label, c[k])
      counts.appendChild(s)
    }
    body.appendChild(counts)
    if (b.email.summary) {
      const p = document.createElement('p')
      p.textContent = b.email.summary
      body.appendChild(p)
    }
    els.cards.appendChild(card('email', tr('Email'), '/#/email', body))
  }
  if (b.schedule?.ok) {
    const ul = document.createElement('ul')
    for (const name of b.schedule.failing || []) ul.appendChild(li(name, '', { text: tr('failing'), cls: 'warn' }))
    for (const j of b.schedule.next || []) ul.appendChild(li(j.name, when(j.next), null))
    if (!ul.children.length) ul.appendChild(li(tr('Nothing scheduled'), ''))
    const title = b.schedule.errors ? tr('Scheduled · {0} failing', b.schedule.errors) : tr('Scheduled')
    els.cards.appendChild(card('schedule', title, '/#/reminders', ul))
  }
  if (b.projects?.ok) {
    const ul = document.createElement('ul')
    for (const p of b.projects.items || []) {
      ul.appendChild(li(p.name, p.last ? when(p.last) : '', p.open ? { text: tr('{0} open', p.open), cls: 'ok' } : null))
    }
    els.cards.appendChild(card('projects', tr('Projects'), '/#/projects', ul))
  }
}

$('todayToggle').addEventListener('click', () => {
  els.today.classList.toggle('compact')
  if (!els.today.classList.contains('compact')) els.feed.scrollTop = 0
})

$('briefBtn').addEventListener('click', () => {
  unlockAudio()
  if (!briefingSpeech) return flash(tr('Summary still loading…'))
  stopSpeech()
  speakAll(briefingSpeech)
})

// ---------------------------------------------------------------- boot

// The owner's name comes with /status (owner_name in ~/.hermes/portal.yaml); the last value is kept on
// this device so the greeting is complete before /status answers.
function greet() {
  const h = new Date().getHours()
  const name = store.get('ownerName', '')
  els.greeting.textContent = name
    ? tr(`${h < 5 ? 'Up late' : h < 12 ? 'Morning' : h < 18 ? 'Afternoon' : 'Evening'}, {0}`, name)
    : tr(h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening')
}

async function restore() {
  try {
    const st = await api('/status')
    els.profileName.textContent = st.profile
    lastStatus = st
    renderEngine()
    if (typeof st.owner_name === 'string' && st.owner_name !== store.get('ownerName', '')) {
      store.set('ownerName', st.owner_name)
      greet()
    }
    // The Hermes app language decides unless this device (or the Webapp frame, via ?lang=) chose one.
    const serverLang = normLang(st.language)
    if (serverLang) {
      store.set('serverLang', serverLang)
      if (!normLang(store.get('lang', '')) && !normLang(qs.get('lang'))) setLang(serverLang)
    }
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
      else if (e.role === 'error') bubble('err', tr(e.text))
    }
    if (h.active) {
      els.status.textContent = tr('A reply is still coming in…')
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
  if (qs.get('talk') === '1') history.replaceState(null, '', location.pathname + [EMBED ? 'embed=1' : '', qs.get('lang') ? 'lang=' + LANG : ''].filter(Boolean).map((kv, i) => (i ? '&' : '?') + kv).join(''))
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.handsFree && !EMBED) setTimeout(autoListen, 300)
})

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// Test hook (Playwright): expose state read-only.
window.__hermesVoice = { get state() { return S.state }, get lang() { return LANG }, get run() { return S.run && { id: S.run.id, text: S.run.text, done: S.run.done } } }
