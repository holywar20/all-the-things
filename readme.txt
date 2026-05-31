All The Things — deployment

A simple multi-widget dashboard. Pure static files, no build step.


─── Local Development ──────────────────────────────────────────────────────

A Node API server is being wired in (per
_Claude/plans/dd_per-widget-api-surface.md). Phase 0 + 2.a (scaffolding +
layout endpoint) are complete: the server boots, serves the static
frontend, exposes a working GET/PUT /api/layout, and stubs the per-widget
endpoints with 501 Not Implemented until Phase 1 lands them.

Requires Node 20+. No npm install — zero runtime dependencies.

  node server/index.js

Then open http://localhost:3001/.

Smoke test:

  curl -i http://localhost:3001/                           # 200, index.html
  curl -i http://localhost:3001/api/layout                 # 200, layout JSON (null initially)
  curl -i http://localhost:3001/api/widgets/todo/abc123    # 501 (Phase 1)
  curl -i http://localhost:3001/api/nonsense               # 404

Persist a layout (PUT):

  curl -i -X PUT http://localhost:3001/api/layout \
       -H "Content-Type: application/json" \
       -d '{"current":0,"desktops":[{"name":"home","widgets":[]}],"pinned":[]}'

Then GET /api/layout again — the value persists across restarts (stored in
the config file at ATT_CONFIG_PATH).

Environment:

  PORT              default 3001
  ATT_CONFIG_PATH   default ./server/data/config.json   (created on first write)


─── Files ──────────────────────────────────────────────────────────────────

index.html            — entry point
app.js                — app shell, layout, state, drag-and-drop
widgets/              — one file per widget (todo, calendar, voice,
                        scratchpad, media) plus chrome.js (shared frame),
                        empty.js (picker tile), index.js (registry barrel)
tweaks/               — live tweaks panel (accent, gap, radius, backdrop)
styles/styles.css     — all styles
server/               — Node API server (Phase 0 + 2.a)


─── Deploy ─────────────────────────────────────────────────────────────────

The app is plain HTML + ES modules. It uses Vue 3 loaded from unpkg via an
import map, so you just need to serve the files over HTTP (file:// will
break ES module imports in some browsers).

Any static host works:

  - GitHub Pages          — push to a repo, enable Pages on the branch.
  - Netlify / Vercel      — drag-and-drop the folder, or connect the repo.
  - Cloudflare Pages      — same; point it at the directory.
  - Caddy / nginx / etc.  — serve the directory as-is.
  - Local quick check     — `node server/index.js` (see Local Development),
                            or `python -m http.server 8000` for a no-API
                            preview.


─── Notes ──────────────────────────────────────────────────────────────────

- State persists per-browser in localStorage under the key `att.state.v1`.
  Each user gets their own desktops, widgets, and positions. (This becomes
  server-backed in a later phase — see
  _Claude/plans/cross_auth-and-api-wiring.md.)

- The Vue runtime is loaded from unpkg.com. If you want a fully self-hosted
  build, download `vue.esm-browser.prod.js` and update the importmap in
  index.html. (Planned as part of the hardening phase — see
  _Claude/plans/cross_auth-and-api-wiring.md Phase 4.)

- The calendar widget shows a "connect google" CTA that is currently a stub
  (flips an in-state flag, shows sample events). Real OAuth needs to be
  wired in.

- The voice widget is a text-to-speech reader with a dual-mode shell: a
  file-tree browser when idle, playback controls when reading. It runs on
  mock tree data and a mock TTS service that simulates timed playback —
  real model selection, real document source (likely Google Drive), and
  the read-along surface (sentence highlight + tap-to-reread) are deferred.
  See _Claude/plans/dd_voice-widget-tts.md.

- The media widget accepts any common YouTube URL form (watch?v=, youtu.be,
  /shorts/, /embed/) or a bare 11-character video id.


─── Editing ────────────────────────────────────────────────────────────────

For debugging, swap the importmap in index.html to the dev build of Vue
so you get real error messages:

  "vue": "https://unpkg.com/vue@3.5.13/dist/vue.esm-browser.js"

Switch back to vue.esm-browser.prod.js before deploying.
