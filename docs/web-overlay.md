# Lane 2: web overlay (web app, PWA, Chrome side panel)

One UI codebase in `web/src/` (vanilla ES modules, no framework, no runtime dependencies) is built
into two outputs:

| Output | What it is | Served from |
|---|---|---|
| `web/dist/` | Static web app + installable PWA (manifest, service worker) | `https://haoming-chen2006.github.io/gateway/` |
| `extension/dist/` | Unpacked Chrome MV3 extension; its side panel is the same `index.html` | Loaded unpacked in Chrome |

The only dependency is the dev-only `@playwright/test@1.62.1` used for e2e tests. The build
(`web/build.mjs`) is about 60 lines of Node stdlib that copies files: no bundler, because ES
modules already run as-is in Chrome, Safari and MV3 extension pages.

## Layout

```
web/
  src/                  shared UI (index.html, app.css, js/*.js, icons/, manifest.webmanifest, sw.js)
  build.mjs             src -> web/dist + extension/dist   (node build.mjs [--watch])
  dev/mock-portal.mjs   the portal API contract with fake streaming, Node stdlib (port 4811)
  dev/serve.mjs         serves web/dist under /gateway/ like Pages does (port 5810)
  dev/dev.mjs           build --watch + serve + mock in one command
  dev/make-icons.mjs    re-renders PNG icons from src/icons/mark.svg
  dev/fixtures/         voice-question.wav (fake mic input), reply.mp3 (mock TTS)
  e2e/                  Playwright specs; screenshots land in e2e/shots/
extension/
  manifest.json, background.js, mic.html, mic.js   (extension-only files; build copies them in)
scripts/deploy-web.sh   build and sync into ~/gateway-site/docs
```

## Develop

```sh
cd ~/hermes-portal/web
npm install                 # once; installs Playwright only
npm run dev
```

Then open http://localhost:5810/gateway/?base=http://127.0.0.1:4811 and use the password `hermes`.
Edits under `web/src/` rebuild automatically; reload the page to see them.

To use the real portal (lane 1) instead, open
http://localhost:5810/gateway/?base=http://127.0.0.1:4810 and sign in with the password in
`~/hermes-portal/.secrets/initial-password.txt`.

`?base=` only pre-fills the Gateway URL field. The URL you sign in with is saved in localStorage
along with the token, and the "Session expired" screen reappears when the token expires or the
server answers 401.

## Test

```sh
cd ~/hermes-portal/web
npm run test:e2e            # 9 tests against the mock (also builds first), about 35 s
npm run test:real           # 1 end-to-end test against the real portal on :4810
```

`test:e2e` covers: login (health probe, wrong password, token stored); model picker (offline
model greyed out, chosen model sent in the chat body, Alt+1..3); streaming (running tool chip,
live caret, markdown with code, table and nested list, Stop, `error` event); history (reload
restores the open chat, a Discord session with its badge and tool chip, two-step delete, ⌘K, ⌘B);
push-to-talk (Chromium's fake mic plays `voice-question.wav`, the multipart upload reaches the mock,
the reply audio is fetched with `?t=`); voice mode (`#voice`, hold Space twice, the second turn reuses
the session); mobile dark (drawer, PWA deep link, service worker registered under `/gateway/`); and
the extension (loads unpacked, panel behaviour and shortcut registered, side-panel page signs in,
"Use this page" sends `page_context` with url/title/selection/text).

`test:real` signs in, lists models and sessions, streams a real Claude reply, reloads history,
sends a real voice clip (Whisper, agent, TTS), then deletes the session it created. It spends a
few cents of API usage.

## Keyboard

| Keys | Action |
|---|---|
| Enter / Shift+Enter | Send / new line |
| ⌘K | New chat |
| ⌘B | Toggle history |
| ⌘/ | Model menu (arrow keys, Enter) |
| Alt+1, Alt+2, Alt+3 | Claude, OpenAI, Spark DeepSeek |
| / | Search history |
| Esc | Close menu or drawer, cancel recording, leave voice mode, close the side panel (extension) |
| Hold the mic button | Push-to-talk; a quick tap starts hands-free recording and a second tap sends |
| Hold Space (voice mode) | Push-to-talk |

## Load the extension in Chrome

1. Build it: `cd ~/hermes-portal/web && node build.mjs`
2. In Chrome, open `chrome://extensions` (type it in the address bar and press Enter).
3. Turn on **Developer mode** with the toggle at the top right.
4. Click **Load unpacked** at the top left, go to `~/hermes-portal/extension/dist`
   (press ⌘⇧G in the file dialog and paste `~/hermes-portal/extension/dist`), and click **Select**.
5. Pin it: click the puzzle-piece icon in the toolbar, then the pin next to **Hermes**.
6. Open the panel by clicking the Hermes toolbar icon, or press **⌘⇧Y**. If that shortcut is
   taken, change it at `chrome://extensions/shortcuts`.
7. In the panel, enter the gateway URL (the tunnel URL, or `http://127.0.0.1:4810` on this Mac)
   and the password.
8. **Use this page**: click the chip under the message box. The first time, Chrome asks to
   "Read and change all your data on all websites". This is an *optional* permission, requested
   only when you click, so that the panel can read the page text. If you decline, only the
   title and URL are sent. The page is attached to the next message only, and the chip turns
   itself off after sending.
9. **Microphone**: Chrome cannot show the microphone prompt inside a side panel. The first time
   you press the mic, a tab opens. Click **Allow microphone**, then **Allow** in Chrome's prompt,
   and close the tab. After that, push-to-talk works in the panel.

After you change the code, run `node build.mjs` and click the reload icon on the Hermes card in
`chrome://extensions`.

## Phone (PWA)

Open `https://haoming-chen2006.github.io/gateway/` in Safari and sign in. Then tap Share, then
**Add to Home Screen**. The home-screen app opens straight into voice mode (`start_url` is
`./#voice`): hold the orb to talk, and the reply is spoken back. The back arrow leads to the full chat.

## Deploy (own Pages repo, like /paper)

The site is unlisted: it has `<meta name="robots" content="noindex,nofollow">` and nothing links
to it from the homepage. The bundle contains no secrets, since the gateway URL and token live
only in each browser's localStorage.

Build and sync the site (this is safe to run; it never touches git):

```sh
~/hermes-portal/scripts/deploy-web.sh          # builds, then syncs web/dist -> ~/gateway-site/docs
```

**One-time setup, for Haoming to run.** These commands create a public GitHub repo, and the
Pages plan does not support private Pages:

```sh
cd ~/gateway-site
git init -b main
git add -A
git commit -m "gateway: initial deploy"
gh repo create haoming-chen2006/gateway --public --source . --push
gh api -X POST repos/haoming-chen2006/gateway/pages -f 'source[branch]=main' -f 'source[path]=/docs'
```

After a minute or two the site is live at https://haoming-chen2006.github.io/gateway/
(check it with `gh api repos/haoming-chen2006/gateway/pages --jq .status`).

Later deploys:

```sh
~/hermes-portal/scripts/deploy-web.sh --push   # build, sync, commit docs/, push
```

For the deployed page to work away from home, the gateway URL you sign in with must be the
portal's public **https** tunnel (see `docs/portal-server.md`). A page served over https can
reach `http://127.0.0.1:4810` only from this Mac.
