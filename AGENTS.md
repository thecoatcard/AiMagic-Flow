# AGENTS.md

This file provides guidance to Codex (claude.ai/code) when working with code in this repository.

AiMagic Flow is a Windows-only Electron desktop assistant (dictation, chat, screen capture, reminders). This directory is its own Git project inside a larger workspace. A workspace-level `../AGENTS.md` sets response style (Hinglish chat, English in repo files, no em-dashes) and says: read files first, write a complete solution, test once, no over-engineering.

## Commands

Run from this directory. There is no lint, formatter, or type-check script.

- `npm start` builds the renderer bundle, then launches Electron.
- `npm test` runs `node --test` over `test/`. Run one file with `node --test test/startup-auth.test.js`. Some tests are `.cjs` or `.mjs`.
- `npm run build:renderer` bundles `chat-markdown-renderer.mjs` into `flow-dist/chat-markdown-renderer.js` with esbuild. This output is generated, and it is also tracked in git.
- `npm run build:win` builds the NSIS installer into `dist/`.
- Release: pushing a branch named `release/v<version>` triggers `.github/workflows/release.yml`. The branch name must match `package.json` version exactly. The workflow runs `npm ci`, `npm test`, builds, then publishes a GitHub release with `latest.yml` for `electron-updater`.

## Architecture

**Main process (`main.js`, about 1500 lines)** owns windows, tray, global shortcuts, and all `ipcMain.handle` channels (`auth:*`, `usage:*`, `capture:*`, `shortcuts:*`, `models:*`, `chat:voice-*`, and others). `preload.js` exposes these to `renderer.js` and `index.html` (the main window UI). `toast-preload.js` and `flow-dist/preload.js` do the same for the toast and the overlay windows.

**Two UI worlds:**
- Main window: root `index.html`, `renderer.js`, `styles.css`, `auth-gate.*`.
- Floating dictation pill, answer card and hidden audio doc: inside `flow-dist/` (`overlay.*`, `answer.*`, `audio.*`, `settings.*`, `theme.css`).

**Flow engine (`flow-dist/flow-engine.js`)** is a prebuilt single-file CJS bundle loaded by `main.js` through `startFlowEngine`. It is not hand-written. Its source is `flow-engine-src/` (TypeScript and JS).
- Entry: `src/flow-entry.ts`. The alias `@flow/core` maps to `src/core/index.ts`.
- `src/core/` holds the pipeline logic: cleanup, command, ask, backtrack, memory, style, usage, and the gateway call.
- `src/desktop/` holds Electron-side pieces: hotkey, dictation, inserter, overlay, stores, win-audio.
- Some files originate from the separate `flow-dictation` project. `flow-engine-src/provenance.json` records the sha256 and origin of each file and of the shipped bundle.
- Build: `cd flow-engine-src && npm run build`. It writes only to a scratch path (default `.build/`) and refuses to write into `flow-dist/`. It needs `@google/genai` pinned at exactly 1.52.0, resolved from this directory's `node_modules`.
- After an accepted build, `npm run provenance` (in `flow-engine-src`) refreshes `provenance.json`. Replacing `flow-dist/flow-engine.js` is a manual step.
- Its tests are `flow-engine-src/test/*.test.cjs`. Run them with `node --test flow-engine-src/test/`. They are not covered by the root `npm test`, which only scans `test/`.

**Backend access:** all AI traffic goes through the AiMagic gateway via `gateway-client.js`. It defines the operations (`flow_chat`, `flow_solve`, `flow_ask`, `flow_cleanup`, `flow_command`, `flow_live`, `flow_voice`), `GatewayError`, and the `aimagic-live.v1` websocket subprotocol. There is no direct provider key flow in the app. Auth is OTP login. `startup-auth.js` is pure logic with no Electron or network that decides the first screen (login or app) from the stored session. `auth-messages.js` maps errors to user text. `isAiAllowed` and `sessionPhase` gate AI calls.

**Native helpers:** `typing-hook.cs` and `capture-bridge.cs` are compiled C# helpers (unpacked from asar via `asarUnpack: **/*.cs`). `typing-hook.exe` is git-ignored. `capture-manager.js` talks to the capture bridge. `koffi`, `uiohook-napi` and `active-win` are native modules, and `npmRebuild` is false.

**Chat rendering:** `chat-markdown-renderer.mjs` (marked + katex + highlight.js) is bundled to an IIFE for the browser. `chat-web-search.js` provides web search for chat.

## Gotchas

- Do not hand-edit `flow-dist/flow-engine.js` or `flow-dist/chat-markdown-renderer.js`. Change the source and rebuild. The other files in `flow-dist/` (html, css, plain js) are hand-written source.
- `UI_AUDIT_REPORT.md` and `UI_FIX_SUMMARY.md` record a past UI audit. They are history, not specs.
- Do not commit `.env*`, `*.pfx`, `*.p12`, `.cache/`, or `typing-hook.exe` (already git-ignored).
