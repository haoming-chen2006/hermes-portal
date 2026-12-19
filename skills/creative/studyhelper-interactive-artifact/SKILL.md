---
name: studyhelper-interactive-artifact
description: "Claude-style interactive artifacts: one self-contained HTML page (explainer, simulator, quiz, flashcards, worked-example stepper) published as a Studio link that opens on the spot in the Hermes Webapp chat; Esc closes."
version: 1.0.0
author: hermes-portal
platforms: [macos, linux]
metadata:
  hermes:
    tags: [HTML, Artifact, Interactive, Quiz, Simulation, Education, StudyHelper]
    related_skills: [claude-design, p5js, studyhelper-manim-voiceover]
---

# Interactive artifacts (StudyHelper)

Use when asked for an interactive page, simulator, visualizer, playground, quiz, flashcards,
practice problems, cheat sheet you can click, or "make me an artifact". Like a Claude artifact:
the deliverable is **one self-contained `.html` file**; the owner clicks the link you post and it
renders in an overlay inside the chat (sandboxed iframe), Esc or X to exit, "New tab" to pop out.

## Pipeline

1. **Decide the interaction** that teaches the idea. Good shapes:
   - *Simulator*: sliders/inputs → live picture (canvas/SVG) + numbers (e.g. convolution kernel on an
     image, Diffie–Hellman with small primes, cache hit/miss stepper, vowel formant chart).
   - *Stepper*: Prev/Next through a worked example, each step highlighted.
   - *Quiz / practice*: 5–10 questions, instant feedback with the *why*, score, "try again"
     (new random numbers where possible).
   - *Flashcards*: flip, shuffle, mark known; keyboard (space/arrows).
   Ground every fact in the course material (`_hermes/project-brief.md`, lecture notes) — no
   invented definitions.
2. **Write the file** at `<class folder>/studyhelper/<slug>.html` (from a project folder: cwd
   `./studyhelper/`; otherwise `~/Documents/StudyHelper/`). Start from `templates/starter.html`
   (bit-flipping explorer + quiz: tokens, light/dark, layout, quiz pattern). For high-polish visual
   design, load the bundled `claude-design` skill; for generative/animated canvases, `p5js`.
3. **Check it**: `python3 ~/.hermes/skills/creative/studyhelper-interactive-artifact/scripts/check_page.py <file> [--click "<selector>"] [--mobile]`
   → must print `"ok": true`; then **look at the screenshot** it names. Fix and re-check.
4. **Publish**: `python3 ~/.hermes/plugins/studio/bin/studio.py publish <file> --title "<Title>"`
   Publishing the same file again after a fix adds v2 to the same artifact and link (add
   `--note "what changed"`); `--new` forces a separate artifact.
5. **Reply** with the markdown line it prints, on its own line, plus the saved path:

   `[✦ Open: Diffie–Hellman playground](https://…/api/plugins/studio/a/diffie-hellman-playground-3fa2c1)`
   `Saved: ~/Documents/StudyHelper/diffie-hellman-playground.html`

   As a Kanban worker, put both lines in the handoff summary so the manager relays them verbatim.

## Hard rules (the sandbox enforces them; check_page.py flags them)

- **One file.** Inline CSS and JS. External libraries only from `cdnjs.cloudflare.com`,
  `cdn.jsdelivr.net` or `unpkg.com`, pinned versions (e.g. `https://cdn.jsdelivr.net/npm/chart.js@4.4.1`).
  Images: inline SVG, canvas, or `data:` URIs. No relative paths.
- **No storage, no cookies, no modals**: `localStorage`/`sessionStorage`/`indexedDB` throw in the
  opaque-origin sandbox; `alert/confirm/prompt` are blocked. Keep state in JS variables; show
  messages in the page.
- **No calls to Hermes** (`/api/...`) and no top-level navigation. Public `fetch` APIs with CORS
  work, but prefer computing everything locally so the page works offline.
- Works at 390 px wide (phone) and 1280 px; `<meta name="viewport">`; light and dark
  (`prefers-color-scheme`); keyboard-usable controls; text ≥ 14 px.
- Plain JS is best. For React, use ES modules from esm.sh/jsdelivr with `htm`
  (`import htm from 'https://esm.sh/htm@3'`) — no Babel-in-browser, no build step.
- Math: KaTeX from jsdelivr (`katex@0.16.11` css + js + auto-render) when formulas matter.

## Quality bar

The first screen states what the page is and what to do. One idea per page. Defaults show an
interesting case, not a blank state. Every control changes something visible immediately. Explain
the *why* next to the result (a sentence, not a paragraph). No lorem ipsum, no "AI slop"
gradients — clean surfaces, one accent color, generous spacing.

## Also good to know

- Studio keeps every version; the link always opens the newest (`?v=1` opens an old one).
- `studio.py list` shows recent artifacts and their links; `studio.py link <id>` reprints one.
- Videos go through `studyhelper-manim-voiceover`; you can publish any finished `.mp4` with
  `studio.py publish clip.mp4 --title "…"` too.
