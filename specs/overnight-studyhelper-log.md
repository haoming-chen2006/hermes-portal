# Overnight log — StudyHelper agent type (2026-12-03)

Unattended build. Decisions and evidence, newest at the bottom.

## Research → decisions

- **Borrowed, not built**: Hermes already ships `creative/manim-video` (3B1B craft guide) and
  `creative/claude-design` / `p5js` (HTML design). The Webapp plugin SDK already has
  `SandboxedFrame` (opaque-origin iframe, sandbox allowlist) and `Dialog` (Esc/X/focus trap), and the
  gateway hot-mounts a new plugin's `/api/plugins/<id>/` router on first request (no gateway restart
  was needed at all). New code is only the glue: a voice/math kit + render script, a page checker,
  a small artifact store + overlay plugin.
- **Voice-over**: manim-voiceover 0.4 (CE plugin; `with self.voiceover(text) as t:` sizes animations
  to the clip length). TTS = OpenAI `gpt-4o-mini-tts` (voice `marin`, `instructions` for teaching tone)
  through the LiteLLM proxy (new model entries `gpt-4o-mini-tts`, `tts-1`), fallback OpenAI direct,
  then gTTS. Custom `HermesTTSService` because the stock `OpenAIService` defaults to Whisper
  transcription and blocks on an `input()` prompt in non-interactive runs. ~$0.015 / narrated minute.
- **LaTeX**: BasicTeX 2025 is installed but has no `dvisvgm`/`standalone`. Installed `standalone`,
  `preview` & friends in tlmgr *user mode* (TL2025 historic repo; ~/Library/texmf, no sudo).
  `brew install dvisvgm` pulled Homebrew's full TeX Live (4.6 GB) + openjdk etc. — **removed again**
  (uninstalled texlive, dvisvgm and every formula that install added; existing formulae that it
  upgraded — cairo, glib, harfbuzz… — stay upgraded). Copying TL's standalone dvisvgm binary was
  refused by the permission classifier, so: **`Formula()` = matplotlib mathtext → SVG** (no LaTeX
  needed; covers fractions/sums/sub-superscripts/greek; common LaTeX rewritten). If Haoming runs
  `sudo tlmgr --repository https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final install dvisvgm`
  `Formula()` switches to real MathTex automatically.
- **Artifacts UX** (Claude artifacts / Open WebUI / LibreChat pattern): one self-contained HTML file,
  sandboxed iframe, card in chat → click → panel/overlay renders live → X/Esc closes, versions kept.
  Links must be absolute https URLs: the core markdown renderer turns relative `/api/...` hrefs into
  "file preview" cards, so `studio.py` builds links from `webapp.public_url`.
- **Security**: artifact HTML is served with `Content-Security-Policy: sandbox allow-scripts …` so it
  has an opaque origin even when opened in its own tab (cannot use the Webapp session cookie);
  in the overlay it sits in `SandboxedFrame` (no allow-same-origin). Videos play in a native
  `<video>` (same-origin, cookie auth, range requests). Esc inside the iframe is bridged with a
  4-line postMessage script the server appends.

## Built

- Plugin `~/.hermes/plugins/studio` (enabled; UI symlinked at `~/.hermes/desktop-plugins/studio`).
- Skills `~/.hermes/skills/creative/studyhelper-manim-voiceover`, `.../studyhelper-interactive-artifact`.
- Env `~/.hermes/envs/manim` (uv, Python 3.12: manim 0.22.1, manim-voiceover 0.4.0, openai, gtts,
  matplotlib, playwright).
- LiteLLM: `gpt-4o-mini-tts`, `tts-1` (backup `config.yaml.bak.studyhelper-*`); proxy restarted once.
- Profiles `template-studyhelper` (preload type) and `studyhelper-1` via `onboard_worker`;
  `sync_soul.py` run.
- Projects: new **Study** project (folder ~/Documents/StudyHelper, crew studyhelper-1);
  studyhelper-1 appended to the crew of the 5 class projects (workspace records).

## Evidence

- Template scene render: 29.7 s, h264 + aac, OpenAI voice (128 kbps/24 kHz clips).
- **Proof 1 (CLI video)** — `echo "…two's complement…" | hermes -p studyhelper-1 chat --query-file - --format stream-json`
  from ~/Documents/Academics/61c: skill_view → read project brief → wrote scene → `--still` layout
  check + vision look → render → reply with link. 49 s wall time.
  `~/Documents/Academics/61c/studyhelper/two-s-complement-negative-weights-negation-and-range.mp4`:
  h264 1280x720 + aac 48 kHz stereo, 43.67 s, 1.2 MB. Studio id `two-s-complement-negative-weights-negation-and-r-154a64`.
- **Proof 2 (CLI artifact)** — CS 180 convolution playground (box / Gaussian σ / sharpen / Sobel,
  kernel weights, 4-question check), check_page ok (mobile) + screenshot reviewed. 55 s.
  `~/Documents/Academics/cs180/studyhelper/convolution-playground.html`, id `cs-180-2d-convolution-playground-db8178`.
  Found + fixed: check_page's venv re-exec compared interpreter paths (a venv python is a symlink to
  the same framework Python) → now compares `sys.prefix`.
- **Proof 3 (Webapp, Playwright)** — Study project → manager filed card t_a08a0f99 for studyhelper-1
  → 237 s run → handback → manager posted 2 Studio links. Clicked the page link: overlay, no new tab,
  page interactive (select p=19, quiz button), Esc pressed *inside* the iframe closed it. Clicked
  the video link: playing in overlay (t=4.5 s of 47 s, 854x480 — worker delivered a draft-quality
  render; skill now says never link `-ql`), Esc closed. Core session: link rendered by the core
  markdown renderer, overlay opened, X closed. Phone viewport (390x844): full-screen overlay, Esc ok.
  Artifacts page lists the Study .html/.mp4. Screenshots + the Playwright scripts:
  `~/hermes-portal/specs/studyhelper-proof/`.
  Found + fixed: the worker re-published its video 5 times as 5 artifacts while iterating → Studio now
  versions re-publishes of the same file automatically (4 duplicates deleted; the linked one kept).
  check_page screenshots no longer land in class folders.
- **hermes-cloud** — rsynced plugin (no data/) + skills, `plugins enable studio`, profiles via
  `onboard_worker` with Hermes' Python, SOUL section (+ "no Manim here" note), `sync_soul.py`,
  `systemctl --user restart hermes-gateway`. Cloud publish → overlay on hermes-cloud.tail9e1b2b.ts.net
  opened, bit flip inside the page gave −128, Esc closed. Test artifact removed.
- The Mac gateway was restarted twice tonight by someone else (01:28, 01:39); my runs waited it out.
  I never restarted the Mac gateway (hot mount made it unnecessary); LiteLLM restarted once.
- Tokens (LiteLLM `auto`; Hermes cost estimate shows $0 for `auto`): proof 1 ≈ 136k prompt (134k
  cached) / 1.9k out; proof 2 ≈ 319k (290k cached) / 4.6k out; project run worker ≈ 1.94M cached
  + fresh / 11.5k out, manager ≈ 175k cached / 0.8k out. TTS ≈ 4 narrated minutes ≈ $0.06.
