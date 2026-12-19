# Channels: email-me, call-me, iPhone voice

Lane 4 of spec 001. This pass builds capabilities only. Policy (when Hermes should email,
call, or listen for a wake phrase) comes later.

| Piece | Where | Status |
|---|---|---|
| `email-me` skill | `~/.hermes/skills/email/email-me/` | **Live.** Test email sent and confirmed in the inbox |
| `POST /api/notify/email` | `server/portal/channels.py` (wraps the skill script) | Live (validation tested on the running portal) |
| `call-me` skill | `~/.hermes/skills/productivity/call-me/` | **Dry-run** until Twilio is set up |
| `POST /api/notify/call`, `/twilio/*` | `server/portal/channels.py` | **Dry-run.** Gather loop verified against the real Hermes agent with signed fake Twilio requests |
| iPhone Shortcut | `phone/Hermes Voice.shortcut` (built by `phone/build_shortcut.py`) | Signed. Its HTTP request is verified against the live `/api/voice`. **Not yet run on a phone** |

---

## 1. email-me

The skill sends from your Gmail to your own Gmail. It uses `~/.hermes/google_token.json` and
refreshes it in place when it expires. The recipient comes from the Gmail profile endpoint at
runtime, so the skill can't email anyone else. The script is stdlib-only.

```bash
EMAIL_ME="python3 ~/.hermes/skills/email/email-me/scripts/email_me.py"
$EMAIL_ME -s "Build finished" -b "All green."
$EMAIL_ME -s "Report" --body-file report.md --markdown --attach plot.png
$EMAIL_ME --search 'subject:"[Hermes]" newer_than:1d'     # verify delivery
```

Subjects get a `[Hermes] ` prefix automatically. Portal equivalent:
`POST /api/notify/email {subject, body, html?}`. Set `html` to `true` to render `body` as
markdown, or pass a string to use it as the raw HTML part.

**Nothing for you to do.** If Google ever revokes the token, re-run the google-workspace skill
setup.

---

## 2. call-me (Twilio Programmable Voice)

### How it works

```
Hermes skill / POST /api/notify/call
   └─ Twilio REST: create call  ── one-way:     inline TwiML <Say>message</Say><Hangup/>  (no tunnel needed)
                                └─ interactive: Url = PORTAL_PUBLIC_URL/twilio/voice?mode=interactive&msg=...
Twilio ──POST (X-Twilio-Signature)──> /twilio/voice   → <Gather input="speech"> opening line
        ──POST SpeechResult────────> /twilio/gather  → agent turn (portal.agent.run_turn, new "Phone call" session)
        ──POST (reply not ready)───> /twilio/wait    → long-polls the turn ≤10 s per request; "Still working" filler
                                                       (Twilio gives up on a webhook after 15 s)
        reply → <Gather><Say>reply</Say></Gather>  → loop until "bye" / hang-up / 3 silences
        ──POST─────────────────────> /twilio/status  → per-call state cleaned up
```

- Every `/twilio/*` POST is checked against `X-Twilio-Signature` (HMAC-SHA1 with your auth
  token over `PORTAL_PUBLIC_URL` + the raw path and query). The opening message travels in that
  signed URL, so a forged message fails the check. Placing a call is stateless: a call started by
  the CLI is handled by the running portal.
- When you call the Twilio number yourself, `/twilio/voice` answers "Hermes here" and starts the
  same loop, but only when the caller ID equals `CALL_ME_TO_NUMBER`. Calls from any other number
  are hung up on.
- Replies are converted to speech-friendly text: markdown is stripped, code blocks are left out,
  and anything longer than about 1200 characters is cut short with a note pointing to the Hermes
  session.
- Voice: `<Say voice="Polly.Joanna-Neural">` by default. Set `CALL_ME_TTS=openai` to have each
  line spoken by OpenAI TTS (`gpt-4o-mini-tts`) and played with `<Play>`. That route was tested
  live and returned a valid mp3. The audio is served from `/twilio/audio/<random id>.mp3` and
  kept for 15 minutes.
- Without credentials, or with `CALL_ME_DRY_RUN=1`, nothing is dialled. The response contains
  `dry_run: true`, the `missing` settings, and the exact Twilio request that would have been sent.

```bash
cd ~/hermes-portal/server
uv run python -m portal.channels status                     # what's configured
uv run python -m portal.channels call "Test" --dry-run      # show the request
uv run python -m portal.channels call -i "Hey, it's Hermes"  # interactive (needs portal + tunnel)
uv run python -m pytest tests/test_channels.py -q           # 21 tests
```

### What only you can do (Twilio setup, about 15 minutes)

1. **Create an account** at <https://www.twilio.com/try-twilio>. Verify your email and your
   phone number during signup.
2. **Verify your own number as a caller ID.** Trial accounts can only call verified numbers. The
   number you signed up with is usually verified already. Check under Console → Phone Numbers →
   Manage → **Verified Caller IDs**.
3. **Buy a voice-capable number.** Console → Phone Numbers → Manage → **Buy a number**. Tick
   *Voice*, pick a US local number (about $1.15/month, paid from the trial credit).
4. **Copy the Account SID and Auth Token** from the Console home page (Account Info).
5. **Add them to `~/hermes-portal/.env`.** The file is mode 600. Open it in micro
   (`micro ~/hermes-portal/.env`), paste the block below, save with `Ctrl-s`, and quit with
   `Ctrl-q`:
   ```
   TWILIO_ACCOUNT_SID=AC...
   TWILIO_AUTH_TOKEN=...
   TWILIO_FROM_NUMBER=+1...        # the number you bought, E.164
   CALL_ME_TO_NUMBER=+1...         # your cell, E.164
   PORTAL_PUBLIC_URL=https://...   # the portal's public tunnel URL, no trailing slash
   # optional:
   # CALL_ME_TTS=openai            # OpenAI voice instead of Polly
   # CALL_ME_VOICE=Polly.Matthew-Neural
   # CALL_ME_DRY_RUN=1             # force dry-run
   ```
   `PORTAL_PUBLIC_URL` must be exactly the scheme and host Twilio will call. The signature check
   depends on it. A quick tunnel whose hostname changes on every restart will break calls until
   you update this line, so use a stable (named) tunnel.
6. **Restart the portal** so it reads the new env. Use the launchd agent from `docs/` lane 1, or
   whatever `portal serve` you're running.
7. **Optional, to call Hermes yourself:** Console → Phone Numbers → your number → *Voice
   Configuration* → "A call comes in": **Webhook**, `https://<PORTAL_PUBLIC_URL>/twilio/voice`,
   **HTTP POST**. Save.
8. **Test:**
   ```bash
   cd ~/hermes-portal/server
   uv run python -m portal.channels status        # dry_run should now be false
   uv run python -m portal.channels call "This is a test call from Hermes."
   uv run python -m portal.channels call -i "Hi, it's Hermes. Say something, then say bye."
   ```

Trial-account caveats: every call starts with Twilio's "You have a trial account" message, and
you must **press any key** before the TwiML runs. Upgrading the account (adding a card) removes
both the message and the verified-numbers restriction.

---

## 3. iPhone voice path (Vocal Shortcut → Shortcut → `/api/voice`)

iOS won't let third-party apps listen for a custom wake word all the time. iOS 18+
**Vocal Shortcuts** can run a Shortcut from a custom spoken phrase without saying "Hey Siri",
so that's the route used here.

### The shortcut (`phone/Hermes Voice.shortcut`)

It's generated by `phone/build_shortcut.py` and signed with `shortcuts sign --mode anyone`. The
flow:

1. Two Text actions hold the **portal URL** and **token**. iOS asks for both when you import the
   shortcut.
2. A loop runs up to 20 turns:
   - **Record Audio** starts immediately. Tap **Done** when you finish speaking.
   - The recording goes to `POST {URL}/api/voice` as multipart form data: `audio` (m4a),
     `session_id`, and `tts=0`, with `Authorization: Bearer {token}`.
   - The shortcut saves `session_id`, so follow-ups stay in the same Hermes session.
   - **Speak Text** reads `reply` aloud with the on-device voice.
3. To end the conversation, tap **Cancel** on the recording sheet.

Rebuild with `python3 phone/build_shortcut.py`. Add `--speak-with portal` to play the portal's
OpenAI-TTS mp3 (`audio_url`) instead of the on-device voice. That's a nicer voice but adds one
more request per turn.

Verified on the Mac: the plist passes `plutil -lint`, it signs cleanly, the action identifiers
and parameter keys match the Cherri Shortcuts compiler's definitions, and the exact request it
makes was sent to the running portal with a `say`-generated m4a. Turn 1 came back as "7 × 6 is
42." and the follow-up "Now add 8 to that" in the same session came back as "42 + 8 = 50."
**It has not been run on an iPhone yet.** If import or the first run misbehaves, use the manual
build below.

### What only you can do

1. **Get a token.** Run this on the Mac (it prompts for your portal password and prints the
   token):
   ```bash
   read -s "PW?Portal password: "; echo
   curl -s -X POST https://<PORTAL_PUBLIC_URL>/auth/login -H 'Content-Type: application/json' \
     -d "{\"password\":\"$PW\"}" | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])'
   unset PW
   ```
   Tokens expire after 30 days, the portal default. When it expires, paste a new one into the
   shortcut's second Text action.
2. **Copy the shortcut to the phone.** AirDrop `~/hermes-portal/phone/Hermes Voice.shortcut`
   (`open ~/hermes-portal/phone` → right-click → Share → AirDrop), or save it to iCloud Drive and
   tap it in Files. Tap **Add Shortcut**, then answer the two questions: the portal URL and the
   token.
3. **First run by hand.** Open Shortcuts and tap **Hermes Voice**. Allow microphone access, and
   choose **Always Allow** when it asks to connect to your portal host. Ask something to confirm
   you get a spoken reply.
4. **Set the phrase.** Settings → Accessibility → **Vocal Shortcuts** → *Set Up Vocal Shortcuts*
   (or **+ Add Action**) → **Shortcut** → *Hermes Voice* → type the phrase **"Hey Hermes"** →
   say it three times when prompted.
5. Try it: say "Hey Hermes", wait for the recording sheet, speak, tap **Done**, and listen.

Notes: iOS may ask you to unlock the phone before the shortcut can run from the lock screen.
Vocal Shortcuts listen on-device and work best in a quiet room. You can pick any phrase; "Hey
Hermes" is just a placeholder.

### Manual build (if the generated file doesn't import)

In the Shortcuts app, tap **+** and add these actions in order. Use the search bar at the bottom
to find each one.

1. **Text** → type your portal URL, e.g. `https://hermes.example.com` (no trailing slash).
2. **Set Variable** → name it `PortalURL` (input: *Text*).
3. **Text** → paste the token.
4. **Set Variable** → name it `Token` (input: the second *Text*).
5. **Repeat** → set it to *20 times*. Put steps 6–11 inside the loop.
6. **Record Audio** → tap the arrow to expand it and set *Start Recording* to **Immediately**.
7. **Get Contents of URL** → URL: tap and insert the `PortalURL` variable, then type `/api/voice`.
   Expand *Show More*:
   - Method **POST**
   - Headers: **Add new header**, key `Authorization`, value `Bearer ` followed by the `Token`
     variable
   - Request Body **Form**, with three fields:
     - **File** `audio` = *Recorded Audio*
     - **Text** `session_id` = the `SessionID` variable. It doesn't exist yet, so first add a
       *Set Variable* `SessionID` after step 8, then come back and insert it here.
     - **Text** `tts` = `0`
8. **Get Dictionary Value** → *Value* for key `session_id` in *Contents of URL*.
9. **Set Variable** → `SessionID` = *Dictionary Value*.
10. **Get Dictionary Value** → *Value* for key `reply` in *Contents of URL*.
11. **Speak Text** → *Dictionary Value*.
12. Rename the shortcut to **Hermes Voice** (tap its name at the top). Then do step 4 of the
    previous list.

### Android alternative (not built)

Android allows a real always-on custom wake word. The usual way is Picovoice **Porcupine**:

1. Train a custom keyword such as "Hey Hermes" in Picovoice Console. The free tier covers
   personal use and gives you an AccessKey.
2. Run it inside a small app as a foreground service using the Porcupine Android SDK.
3. When the keyword fires, record until silence and POST to `/api/voice` the same way the
   Shortcut does. Then play `audio_url`, appending `?t=` (the URL already includes it).

A no-code option is Tasker + AutoVoice, which uses less reliable Google-assistant-based
triggers.

---

## Notes for the portal lane

- `channels.setup(app)` registers the routes. Settings are read from `os.environ`, then
  `~/hermes-portal/.env`, then `~/.hermes/.env`, the same precedence as `load_settings`.
- Agent turns go through `portal.agent.run_turn`. Tests override this with `app[AGENT_KEY]`.
- `auth_middleware` already leaves `/twilio/*` alone. Keep it that way: those requests are
  authenticated by the Twilio signature, not by a bearer token.
