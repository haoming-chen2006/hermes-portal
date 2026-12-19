# Phone + two-way voice for the Hermes Webapp

Built overnight 2026-12-03. Log: `overnight-phone-log.md`.

## What it is

**Hermes Voice** is a phone-first page where you talk to a `phone-manager` agent and it talks back. Hermes serves it from the `phone` plugin, and it works the same in desktop browsers.

- App (installable on the iPhone home screen): `https://macbook-pro-2.tail9e1b2b.ts.net/dashboard-plugins/phone/app/index.html`. The same path on `hermes-cloud` is the always-on copy.
- go-links: `go/voice` opens the Mac copy with `?talk=1`, so it is ready to listen. `go/voice-cloud` opens the server copy.
- In the Webapp: the sidebar row **Voice** (`#/voice`) embeds the page. There is also a **Voice** mic button in the status bar, plus the palette commands "Voice: Talk to Hermes" and "Voice: Open in its own window".
- Siri, with no screen: `POST /api/plugins/phone/ask` takes a bearer token and returns the reply as plain text, for use from a Shortcut.

### The page

- A big round button in the thumb zone. **Tap** to talk; it stops by itself when you stop speaking. **Hold** for push-to-talk. While it is **speaking**, a tap interrupts it and starts listening.
- **Hands-free**: after each spoken reply it listens again. Say "stop" (or "goodbye", "never mind", "that's all") to end. It also ends after 2 silent turns. The screen stays awake while it is on.
- **Type**: a text box for when you can't talk. Replies are still spoken unless you turn off Speak replies.
- **Today** cards, from the `hub` CLI: email digest counts and summary, scheduled jobs (failing ones first), and the latest projects. Each card has **Open** to the full Webapp page. **Brief me** reads a summary aloud straight away (TTS only, no LLM).
- Menu: Speak replies on/off, choose which profile answers (default `phone-manager`), links to Projects, Email and Reminders, and the Siri, Action Button and Back Tap setup with copy buttons.
- Light and dark themes, safe areas, and 390 px width with no horizontal scroll.

## Decisions (and why)

1. **The phone mic prompt and notice came from the wake word.** On every page load the Webapp auto-arms `wake_word` (wiring.tsx → `armWakeWord` → `wake.start {client_capture:true}`), and with `capture: client` it then calls `getUserMedia` without any gesture. On iOS that shows the mic permission prompt and the mic-in-use indicator. The fix was `hermes config set wake_word.enabled false` on both machines (backups are `~/.hermes/config.yaml.bak.phone.*`). The server now answers `wake.start` with `{"started": false, "reason": "disabled"}`. I made no upstream code change. The cost: the Mac browser tab no longer listens for "hey grock" on its own. The Hermes setting is global, not per device, so turning the ear back on in the composer would bring the phone prompt back. Use "Hey Siri" on the Mac instead (below).
2. **The phone manager is a dedicated profile.** `phone-manager` was onboarded through the Projects backend (`onboard_worker`, template-manager) on both machines. Its SOUL says replies are *spoken*: 1–3 sentences, no markdown, check `hub` first, call `hub` directly (skipping tool_search), never send email, and confirm anything destructive. It has full tools, the hub plugin, shared memories and Google. The menu can switch to any other profile, `default` included.
3. **STT and TTS are Hermes' own providers.** TTS is `tools.tts_tool.text_to_speech_tool`, the same call as `/api/audio/speak`, with `tts.provider` = Edge (free). STT is `tools.voice_mode.transcribe_recording`, the same call as `/api/audio/transcribe`, with stt = local whisper. One exception: the phone path tries OpenAI **whisper-1** first, through Hermes' own OpenAI STT backend and the key in `~/.hermes/.env`, with a vocabulary prompt for your course and agent names. It is more accurate than local whisper `base` on phone audio, usually faster (1.2–2.2 s against 2.6–3.3 s), and costs $0.006/min. On any failure it falls back to the configured Hermes provider. To force local-only, set `"stt": "hermes"` in `~/.hermes/plugins/phone/data/state.json`.
   **Do not use `gpt-4o-transcribe` or `gpt-4o-mini-transcribe` for voice commands.** In testing, those models sometimes *answered* the spoken request instead of transcribing it: "Tell me a two-paragraph story about a lighthouse keeper" came back as a story, in 6 of 8 tries. whisper-1 was faithful every time.
4. **The agent turn uses Hermes' CLI stream.** It runs `hermes -p phone-manager chat --query-file - --format stream-json --resume <session>`, the same mechanism as Projects manager chats. The page long-polls the streamed text, splits it into sentences and speaks each one as it arrives. A conversation is one Hermes session. **+** starts a new one, and so does 3 h of idle time.
5. **The app shell is a static plugin page.** Hermes serves `/dashboard-plugins/<plugin>/…` without auth (by design, so plugin JS and CSS load), so the page shell loads fast and sends you to `/login?next=…` if your session is gone. All data goes through `/api/plugins/phone/*` with the normal session cookie. Because the shell isn't the full Webapp, the phone never boots the desktop UI just to talk.
6. **Siri needs no screen and borrows Hermes' token-auth seam.** The plugin registers a service-credential provider (`phone-siri`) for one exact path, `/api/plugins/phone/ask`, which is what the dashboard-auth "drain" plugin does. The token sits in `~/.hermes/plugins/phone/data/siri_token` (0600, never synced) and appears only inside the signed-in app (menu → Siri… → Show / Copy / Rotate). The token gets 401 on every other route.

## iPhone setup (about 5 minutes, one time)

Tailscale must be connected on the phone. It already is for go/hermes.

### A. Put the app on the home screen
1. In **Safari**, open `http://go/voice` (or the full app URL above). Sign in if asked.
2. Tap **Share** (the square with the up arrow) → **Add to Home Screen** → keep the name **Hermes** → **Add**.
3. Open it from the home screen. It runs full-screen like an app. The first time, allow the microphone.

### B. "Hey Siri, Hermes" (opens the voice page, ready to talk)
1. Open the **Shortcuts** app → **+** (top right).
2. Tap **Add Action**, search **Open URLs**, and add it.
3. Tap **URL** and paste `https://macbook-pro-2.tail9e1b2b.ts.net/dashboard-plugins/phone/app/index.html?talk=1`. The app's Siri sheet has a Copy button for it.
4. Tap the name at the top → **Rename** → `Hermes` → **Done**.
5. Say **"Hey Siri, Hermes"**. The page opens and starts listening. If iOS hasn't let this page use audio yet, a full-screen "Tap anywhere to talk" appears; one tap anywhere starts it.

### C. Action Button (iPhone 15 Pro and later)
Settings → **Action Button** → swipe to **Shortcut** → **Choose a Shortcut** → **Hermes**. Press and hold the Action Button to open the voice page.

### D. Back Tap (any iPhone 8 or later)
Settings → **Accessibility** → **Touch** → **Back Tap** → **Double Tap** → scroll to **Shortcuts** → **Hermes**. Double-tap the back of the phone to open it.

### E. "Hey Siri, ask Hermes" (fully hands-free, no screen)
1. In the voice app: **•••** → **Siri, Action Button & Back Tap** → under item 2 tap **Show**, then **Copy** next to the token. That copies `Bearer …`.
2. In Shortcuts: **+** → add **Dictate Text**. Optionally set Stop Listening to *After Pause*.
3. Add **Get Contents of URL**, set the URL to `https://macbook-pro-2.tail9e1b2b.ts.net/api/plugins/phone/ask`, then tap **Show More**:
   - Method: **POST**
   - Headers → **Add new header**: key `Authorization`, value: paste (`Bearer …`)
   - Request Body: **JSON** → **Add new field** → **Text**: key `text`, value: the **Dictated Text** variable
4. Add **Speak Text**. Its input should be **Contents of URL**.
5. Rename it **Ask Hermes**.
6. Say **"Hey Siri, Ask Hermes"** → speak your request → Siri reads the answer aloud. Siri waits up to 45 s. A longer job answers "still working…" and the full reply appears on the Voice page, which shows Siri turns too.

For the always-on server instead of the Mac, put `hermes-cloud.tail9e1b2b.ts.net` in place of `macbook-pro-2.tail9e1b2b.ts.net` in B and E. The server has its own token, under the same menu in the cloud copy of the app. The trade-off: the Mac sleeps when the lid is closed, but only the Mac has your class folders, the paper notebook and local computer control. The cloud copy is always up.

## Mac

- **In the Webapp**: click **Voice** in the sidebar, or the 🎙 **Voice** item in the status bar, or ⌘K → "Voice: Talk to Hermes". Allow the mic once.
- **As its own app**: open `go/voice` in Safari → **File → Add to Dock**. In Chrome: ⋮ → Cast, save and share → **Install page as app**.
- **"Hey Siri, Hermes" on the Mac**: Shortcuts on macOS → **+** → **Open URLs** with the `?talk=1` URL → name it `Hermes`. Siri on the Mac runs it. To give it a keyboard shortcut: open the shortcut → ⓘ → **Add Keyboard Shortcut** (for example ⌃⌥Space).

## Voice architecture

```
mic ─MediaRecorder (+ level-based end-of-speech, 1.1 s)─▶ POST /api/plugins/phone/transcribe
      └ OpenAI whisper-1 via Hermes (fallback: Hermes stt.* = local whisper)
text ─▶ POST /turn ─▶ hermes -p phone-manager chat --format stream-json --resume <sid>
         GET /runs/{id}?offset=n   (long-poll, streamed text, done at the stream's result event)
sentence ─▶ POST /speak ─▶ Hermes text_to_speech_tool (tts.provider = Edge) ─▶ audio/mpeg ─▶ <audio>
```

Measured on the live Mac board (Playwright + fake mic):

| Step | Time |
|---|---|
| End of speech detected | 1.1 s after you stop |
| STT (OpenAI whisper-1, via Hermes) | 1.2–2.2 s typical, 4.7 s worst seen (local whisper fallback 2.6–3.3 s) |
| Agent, simple question | first text 2–4 s (resumed session faster) |
| Agent, needs `hub` | 4–7 s |
| TTS first sentence (Edge) | 0.8–2.3 s |
| **Stop talking → hear the answer** | **~5–6 s** typical with a hub lookup; ~4 s simple |

Cost per voice turn: STT ≈ $0.0005–0.001, TTS $0 (Edge), and the agent turn is the main cost at about 45k input tokens. That is mostly the cached system prompt and tools (≈70% cache hits), on whatever the profile's route is (Projects → Workers; OpenAI-first auto by default). Edge TTS sends the reply text to Microsoft's speech service. Local whisper is the private option.

## What iOS can't do (honest list)

- **No always-listening custom wake word.** Safari and home-screen web apps cannot keep the mic open in the background or with the screen locked. Third-party apps can't either, except through Siri. "Hey Siri, Hermes" or "Hey Siri, Ask Hermes" is the real wake word.
- **One tap before audio.** iOS lets a page use the mic and speaker only after a tap on that page. When Siri or the Action Button opens the page, it may show "Tap anywhere to talk" and need that one tap. Shortcut E avoids it completely, because Siri itself listens and speaks.
- **The mic indicator appears while it listens.** That is iOS showing the truth. The page releases the mic as soon as you stop talking, and while it speaks, so the indicator doesn't stay on. Releasing the mic also keeps replies on the loud speaker instead of the earpiece.
- **Locking the phone stops a conversation.** Hands-free keeps the screen awake while it is on.
- **Home-screen apps have their own cookies.** You sign in once inside the installed app (30-day session), separately from Safari.
- I could only verify in Chromium and Playwright WebKit with iPhone emulation, not on a physical iPhone. Real iOS audio routing and permission prompts are untested.

## Files

- `~/.hermes/plugins/phone/`: `dashboard/plugin_api.py` (backend), `dashboard/app/` (index.html, app.js, app.css, manifest.json, icons), `webapp/plugin.js` (route, nav, status bar, palette), `data/` (state, history, siri_token; not synced).
- `~/.hermes/desktop-plugins/phone` → `~/.hermes/plugins/phone/webapp` (symlink), `hermes plugins enable phone`.
- Profile `~/.hermes/profiles/phone-manager` (SOUL backups `SOUL.md.bak.*`).
- The same layout on hermes-cloud under `/home/hermes/.hermes/`.
- Tests: scratchpad `webapp-e2e/phone/` (`voice-e2e.mjs`, `suite.mjs`, `talk.mjs`, `pages.mjs`).

## Update 2026-12-03 afternoon: conversation mode
- **Conversation mode is on by default** (the button is now named "Conversation"). Opening the standalone app (not the desktop embed) starts listening right away. On iOS that may take one tap on the "Tap anywhere" overlay. It also re-arms when the app comes back to the foreground.
- The mic **stays open between utterances**: during silence only the MediaRecorder restarts, every 15 s. The mic still closes while it transcribes, thinks and speaks, so audio keeps playing through the loudspeaker. There is no "2 silent turns" end any more. It pauses only after 30 min with no speech.
- **"conversation over"**, "end the conversation" or "over and out" ends the conversation wherever the phrase appears in the transcript. With 3 or more other words in the same utterance, it sends those words, speaks the reply, then ends. The old whole-utterance stop words still work.
- **Latency**: end of speech is now detected after 0.85 s (was 1.1 s). A finished short sentence goes to TTS straight away. "One sec." plays when a tool starts before any text arrives. Measured warm (Chromium, fake mic): end of speech → first audio ≈ 4 s (STT 1–1.7 s, agent 2–2.5 s, TTS 0.4 s). OpenAI TTS was slower than Edge (1.9–3 s against about 1 s TTFB), so Edge stays.
- Tests: scratchpad `webapp-e2e/phone/conv.mjs <wav>`, `filler.mjs`. Backups: `app.js.bak.1796343781` and `index.html.bak.1796343781` on both machines.
