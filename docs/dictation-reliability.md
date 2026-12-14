# AiMagic Flow dictation reliability

Windows x64, 12 December 2026. This audit covers the local working copies of AiMagic-Flow and AiMagicBackend. It compares the actual starting files, including existing edits, with the rebuilt engine. No hosted release was changed.

## What to expect

- For spoken edits, keep **Dictation > Controls > Edit selected text with voice** on. It is on by default. The selection check overlaps the 120 ms end-of-recording tail. Turning it off skips that check and types over any selected text. The Ask shortcut still supports selections.
- If a temporary disconnect interrupts a recording, Flow can replay the captured audio once. An unsuccessful transcription can offer **Retry transcription** in Dictation. The app retains a recoverable take in process memory for two minutes. Retry sends it to AiMagic again and offers the result for copying. It cannot execute a spoken command or paste into a later window. Starting a new take, discarding, signing out or exiting clears the saved audio. An already requested retry may still be processing when the retention timer expires.
- If focus changed, the microphone was interrupted or paste dispatch failed, look for **Copy last dictation**. A partial chat transcript is editable and has a review warning. Local clipboard dispatch cannot establish that a particular editor accepted the text. Keep the original target focused.
- For takes of at least 15 seconds, Flow waits longer for trailing transcript words. A completed model reply or cleanup of earlier words does not end transcription; an explicit transcription completion still returns immediately.
- After 290 seconds Flow finishes a recording to stay inside the five-minute live limit. The audio buffer is capped at 9,600,000 bytes. Successful ordinary recordings leave no retry buffer. Optional local text history remains a separate setting. The recorder opens only on explicit user action. Warming the hidden audio page does not open an input stream.

## Integration map

Flow runs Electron 45.6.0. Main owns session state, tray, shortcuts and chat. The main renderer uses preload.js. The hidden audio page, overlay and settings use flow-dist/preload.js. The built engine comes from flow-engine-src/src/flow-entry.ts. The engine's core/gateway.ts handles dictation. The separate gateway-client.js handles sign-in, usage and chat. The older standalone provider scripts do not exercise this integration and are excluded from the installer.

The app default is https://aimagicbackend.onrender.com. AIMAGIC_GATEWAY_URL selects a different base at startup. A saved installation can restore its own base. A local development backend typically uses http://127.0.0.1:3001. The isolated fixtures used random loopback ports, generated sessions, MongoDB 7 and Redis 7. Real user profiles, secrets and environment files stayed untouched.

| Journey | Wire contract | Sources |
| --- | --- | --- |
| Sign-in and session | POST /auth/login and /auth/verify exchange email and OTP. POST /auth/v2/installations/session exchanges the legacy bearer for a Flow installation and tokens. POST /auth/v2/installations/refresh rotates the token pair. POST /auth/v2/installations/logout revokes the installation session. The engine refreshes once on 401 within the same login. | Flow gateway-client.js 992-1220, main.js 240-357 and 1005-1080, startup-auth.js. Backend src/routes/auth.js, src/auth/v2Session.js |
| Speak | POST /v1/ai/live/sessions uses an installation bearer, Idempotency-Key and {operation: flow_live, model: live_stt, tools: []}. HTTP 201 provides session_id, ticket, connect_path and subprotocol. A 200 replay can omit the single-use ticket. Abandoned admissions use DELETE /v1/ai/live/sessions/:sessionId. | Flow core/gateway.ts 444-565. Backend src/routes/gatewayLive.js 93-224, src/gateway/liveProfiles.js 28-47 and 106-111 |
| Audio | WebSocket /v1/ai/live/connect with aimagic-live.v1 and ticket.&lt;value&gt;. Bound hello, ready, 16 kHz mono PCM16, audio_end and optional cleanup.system. Inputs include transcript, turn_complete, cleanup_started, cleaned, auth_expiring and closing. A reauth frame carries a fresh access token. A normal close can receive released. | Flow core/stt.js and core/gateway.ts 565-750. Backend src/gateway/live/liveSession.js, liveFrames.js and geminiLiveUpstream.js |
| Transcribe, edit, Ask | POST /v1/ai/generate uses a bearer and idempotency key with text_fast, operation, input.text, optional systemInstruction, temperature and tools. flow_cleanup and flow_command have 16 KiB text and 8 KiB system limits. flow_ask can use google_search. Read text or handle typed status/code. A missing inline result can fall back to HTTP. | Flow core/pipeline.js, command.ts, ask.ts and prompt.js. Backend src/gateway/capabilityPolicy.js 39-96, 143-148 and 297, src/gateway/live/liveCleanup.js, src/routes/gatewayInference.js |
| Chat voice and read-aloud | Chat recording shares the live transport. Its editable draft goes through POST /v1/ai/stream as flow_chat only when sent. POST /v1/ai/speak uses flow_speak and tts_default with system speech fallback. | Flow renderer.js, main.js 749-925, flow-entry.ts 637-756. Backend src/routes/gatewayInference.js and src/gateway/capabilityPolicy.js |
| Recovery | dictation:status reports the current state and available actions without transcript content. dictation:copy-last, dictation:retry-last and dictation:discard-retry are explicit IPC actions. | Flow flow-entry.ts 290-387, preload.js, flow-dist/preload.js and flow-dist/settings.js 220-307 |

## Findings and implementation

Flow engine paths below are relative to flow-engine-src/src. Backend paths are relative to AiMagicBackend/src.

| Priority | Evidence and cause | Change |
| --- | --- | --- |
| High | core/stt.js 116-319. The first partial could be inserted after a disconnect. Reconnects lost audio and stale socket callbacks could finish the next attempt. | Retain bounded PCM, fence old sockets, allow one full replay, retain a partial for explicit copying on failure. Honor permanent denials. Bound an outstanding connection to four more seconds after release. |
| High | core/stt.js 201-253 and core/gateway.ts 514-564. An 80-packet queue exceeded the relay's 50-frame limit. | Send binary directly. Coalesce into at most 32,000-byte messages and pace at 192,000 bytes and 40 audio frames per client window. Normal 40 ms frames run at 25/s. Keep the server limits unchanged. |
| High | Backend gateway/live/liveSession.js 107-267, liveDurability.js 220-227. Closing could cut off already queued finals and the fallback competed for the live credential. | Drain queued writes with deadlines, shut down upstream concurrently and acknowledge confirmed persistence and lease release. Wait up to 200 ms for release when necessary before the next admission or fallback. Microphone acquisition can proceed during that wait. |
| High | Backend routes/gatewayLive.js 55-222, gateway/live/liveRelay.js 58-105, geminiLiveUpstream.js 145-195. Client disconnects, stuck setup or missing callbacks left work running. | Reclaim abandoned admissions, fence expired tickets, bound setup and writes, report provider errors and close relays during server shutdown. |
| High | Backend gateway/live/liveSession.js 428-487 and liveCleanup.js 27-51. Early finals incurred a fixed wait. Inline work could ignore HTTP policy, cancellation or a corrected transcript. | Start cleanup on reliable end evidence. Keep the quiet fallback otherwise. Validate capability, bytes, quota and cancellation. Flow checks source and instruction, waits for late words after invalidation and avoids duplicating a slow identical ordinary cleanup. |
| High | desktop/capture.js 20-160, flow-dist/audio.js 22-96 and 161-172, audio-worklet.js. Start, stop, device loss and tail flush could overlap or fail silently. | Serialize ownership, verify the audio sender, wait for flush or report loss, overlap worklet loading with device setup, and request 640 samples per packet. |
| High | desktop/dictation.js 166-490, inserter.js 97-256 and win-foreground.ts 5-29. Focus or selection could change before paste or a spoken action. Clipboard restore could overwrite a newer copy. | Check focus at release and before dispatch. Revalidate the selection, serialize clipboard operations and invalidate stale snapshots with the Windows clipboard sequence. Recover without auto-pasting on uncertainty. |
| High | main.js 240-357, 808-820 and 1005-1080, startup-auth.js, renderer.js 399-410, flow-entry.ts 760-779. Refresh, old voice drafts and late callbacks could cross a login boundary. | Stop capture and chat at sign-out, bind requests to the login, reject stale callbacks, reset the active draft, screenshot and conversation. Previously saved device history remains unchanged. |
| Medium | core/{pipeline.js,command.ts,prompt.js,ask.ts,cleanup.ts}. Optional personalization, selections and parallel segments exceeded short-operation budgets. Nested retries magnified failures. | Count complete UTF-8 entries, refuse oversized edits locally, limit segment work to two at a time, avoid repeat quota calls, label raw fallback and retain short words when cleanup returns empty. |
| Medium | desktop/hotkey.js 56-101, overlay-window.ts, flow-entry.ts 561-641, index.html 290-419, flow-dist/settings.js, settings.css and overlay.js. Shortcut tests could trigger recordings. Copilot instructions, status visibility, hidden buttons and mic countdown disagreed with the engine. | Track shortcut ownership and tap-only mode, isolate key tests, tie mic checks to actual input, place recovery near the controls, and keep late overlay events from hiding a newer recording. |
| Medium | renderer.js 381-478 and 1172-1332. Leaving a voice draft could keep recording. Hidden Account pages fetched data twice. | Stop on navigation, guard against stale draft results and request usage only on the active page. Synthetic authenticated startup dropped from two hidden usage requests to zero. First Account visit now totals two requests instead of four. |

## Measurements

Time in milliseconds, p50 / p95 by nearest rank, 10 measured samples per normal case after a warm-up. The p95 is the largest of ten, so it is sensitive to a single delay. Release means the key-up handler started. Insertion is measured at the end of the simulated operation. Ready is time from key down to gateway ready, usually overlapping capture. The normal mode models an empty editor with a 200 ms selection deadline. Direct typing turns voice editing off.

| Provider credentials | Scenario | Release before | Release after | Release after, direct | Ready before | Ready after |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| One | Final at audio end, light cleanup | 804.7 / 815.4 | 304.8 / 455.9 | Unmeasured | 34.4 / 461.6 | 32.7 / 47 |
| One | Final before release, light cleanup | 1359.8 / 1373 | 280.5 / 373.7 | Unmeasured | 28.8 / 32.5 | 28 / 43.5 |
| One | Raw transcript | 330.5 / 334.7 | 205 / 217.5 | Unmeasured | 458.1 / 463.2 | 55.6 / 129.2 |
| Two | Final at audio end, light cleanup | 382.6 / 401.8 | 256.2 / 280 | 184.3 / 210.6 | 32.7 / 53.6 | 69.8 / 80.5 |
| Two | Final before release, light cleanup | 889.2 / 895.2 | 250.4 / 480.5 | 180.4 / 190.6 | 30.2 / 140.9 | 65 / 87.9 |
| Two | Raw transcript | 329.1 / 333.7 | 205.6 / 207.1 | 127.4 / 130.9 | 33.5 / 43 | 62.6 / 77.2 |

These numbers come from the actual Flow engine, Fastify, MongoDB, Redis, HTTP and WebSocket paths. Provider output, audio input, foreground selection and paste are simulated. They exclude physical mic startup, WAN round trips, actual model inference, native clipboard dispatch and editor rendering. This is a software-overhead comparison. It cannot establish perceived latency in a hosted deployment.

- The final fixture requires an observable cleanup change from “the quick brown fox” to “The quick brown fox.” A preliminary fixture allowed identical raw and cleaned text and a shared test identity hit the text quota. Those timings were discarded. The table uses the same stricter harness on the starting snapshots and final code with separate synthetic accounts per scenario. Live and text reservations share a quota window.
- Both configurations passed 30/30 ordinary takes. With one credential, HTTP fallback calls dropped from 20 to 10 per ten cleaned takes. The prior live session had raced the first attempt, producing 503. With two credentials both cleaned cases ran inline without extra HTTP. The new release wait increased median ready time for consecutive two-credential takes by roughly 29 to 37 ms. It overlaps capture and prevents a race against a still-leased credential. Release-to-insert improved in every normal scenario. The worst measured default p95 was 481 ms.
- A forced socket loss and an 80-packet startup queue each failed on the starting client in both configurations. Both passed on the final client. In a separate two-credential stress run, all 10 dropped sessions produced exactly one complete result per take with 20 admissions, release p50/p95 255.0 / 327.5. All 10 buffered takes passed with 10 admissions, 203.3 / 208.1. A queued 290-second recording delivered 9,280,000 bytes in one admission and took 48.57 s after release. It tested the cap and replay transport, not continuous microphone accuracy.
- In an isolated relay test, 30 simultaneous scripted sessions sent two final chunks and a turn followed by provider close. Complete delivery rose from 0/30 to 30/30. With the final already present, cleanup started in 2.52 / 2.68 ms versus 403.84 / 403.89. A stuck write stopped in 76.77 / 76.92 ms versus 465.31 / 465.36 using shortened 75 ms write and 450 ms idle deadlines. Production limits are longer.
- In 24 simulated microphone trials per build, 30 ms device opening and 12 ms worklet setup yielded 59.9 / 61.3 ms before and 31.4 / 46.3 ms after parallelization. The first PCM emission moved from 104 to 40 ms on a simulated audio clock. With a selected string available after a 4 ms timer, copy detection improved from 46.6 / 48.1 to 15.5 / 16.4 ms.
- Separate Windows Electron trials showed cold Chromium synthetic input varied from 177 to 651 ms across launches. In a run measured inside getUserMedia, 404 of 522 ms was spent opening the synthetic device. In the final five-capture run, taken while the unit suite ran, holds produced the first PCM at 422, 165 and 152 ms and dispatched the mock paste 282, 258 and 261 ms after release. No always-on microphone was introduced.

## Verification and reproduction

| Check | Result |
| --- | --- |
| Flow root npm test on Node 24.21.0 | Starting tree 164/164. Final tree 203/203. Zero failures and skips. Includes tests of both engine sources and the shipped bundle. |
| Backend Vitest with disposable MongoDB, primary Redis, failover Redis and SDK fixtures | 156/156 test files passed. 1,473 tests passed, 2 skipped. The initial run used incorrect Redis fixture configuration. A separate gateway test URL on DB 9 and a normal Redis URL on DB 0 resolved the setup failures. |
| Login and live contracts | Synthetic OTP delivery, installation creation, forced 401 and a single refresh, token rotation, PCM, concurrent admission 429 without retry, logout and post-logout refusal passed. A third synthetic credential was necessary to reach the quota check. Exhausting the credential pool earlier gave 503. Mid-stream reauth is covered separately with a simulated socket. |
| Electron integration | Real audio page, preload, worklet, IPC and rebuilt engine against the local gateway. All 67 PCM chunks across five captures matched outgoing bytes, including tails. Every capture sent one end. Three duplicate-edge holds pasted once each. Concurrent chat stops shared a result. Focus change prevented paste and retained text. Shortcut testing started no request or capture. A separate hidden main-window run using the shipped engine passed streamed chat, usage and account checks with native shortcuts and tray isolated. |
| UI | Hidden Windows Electron regression with the real preload and mock IPC passed, including recovery, copy, discard, chat draft, sign-out, shortcut testing and rendered control visibility. A separate 43-check synthetic UI run exercised two window sizes, mic feedback, navigation, overlay and hidden usage requests. |
| Build | Engine rebuilt with the pinned SDK 1.52.0. The 1,167,508-byte shipped bundle matched scratch and provenance. The unsigned Windows x64 NSIS installer is 119,920,599 bytes. Twelve packaged application files matched their tested source bytes. Tests, scripts and engine sources were excluded. Both repositories passed git diff --check. |

The local verification installer is under dist/verification in the Flow checkout. Its SHA-256 is `F721C203A35FFF73DA7A762C841E064D61BD94FE495956C353D529AA80831BFE`. It is an unsigned test artifact with the existing 1.0.14 version. No installation, publication, version bump or deployment was performed.

For a fresh check, use dedicated loopback MongoDB and Redis instances. The benchmark writes ephemeral data to Redis DB 2. From AiMagicBackend run `node scripts/benchmark-integrations.mjs <mongo-port> <redis-port> --flow-live`. Add `--two-credentials` for the parallel cleanup run or `--quota-check` for the authentication test. The process prints a temporary clients.json path containing synthetic tokens. Keep it local. Stop the fixture after each independent run and use a fresh fixture for repeat measurements.

From AiMagic-Flow, use the path printed by the corresponding server.

```text
npm test
node scripts/benchmark-dictation.cjs <clients.json> 10
node scripts/benchmark-dictation.cjs <clients.json> 10 --direct
node scripts/benchmark-dictation.cjs <clients.json> --stress
node scripts/benchmark-dictation.cjs <clients.json> --long
node scripts/dictation-auth-smoke.cjs <clients.json>
node scripts/electron-dictation-smoke.cjs <clients.json>
```

New coverage is in flow-engine-src/test/dictation-recovery.test.cjs, input-guards.test.cjs, test/flow-audio-lifecycle.test.cjs, test/dictation-ui.test.cjs and test/session-state.test.js. The insertion prefetch test treats koffi as a native external to match the engine build. Backend coverage is in tests/gateway/live/{liveSession,liveCleanup,geminiLiveUpstream}.test.js and tests/integration/gateway-live.integration.test.js.

## What still needs real-world evidence

Run `node scripts/dictation-stats.cjs "<Electron userData>/flow-debug.log"` on a machine using this build. It reads the local voice-turn events and prints aggregate counts and nearest-rank timings. The new events contain timings, outcome and recovery flags. They omit transcript, audio, window title and account identity. Errors include safety stops such as a changed window or a silent take. Paste timings measure dispatch, which can succeed even when an application rejects input.

For a hosted acceptance run, compare like-for-like microphone, language, editor and network groups. Include cold starts after idle, Bluetooth reconnection, soft speech, corrections, code switching, a quiet room, dropped connectivity and a long take. Record release p50/p95, first PCM, first ready, retries, raw fallbacks, unexpected duplicates, clipped words and whether the target actually inserted the text. Check transcription quality against a known spoken script. Keep retries and failures in the denominator.

No real provider keys, personal recordings, native global shortcut injection, physical devices or external editors were used. Hosted provider timing, word accuracy, permission prompts, noisy rooms, sleep/resume, multi-instance gateway routing and production traffic remain unverified. The hidden app smoke also emitted an Electron safeStorage deprecation warning and GPU shutdown diagnostics while exiting successfully. Existing device history, notes and personalization are still stored per local profile. They have not been migrated to per-account storage. A process crash, sustained outage, rejected quota, expired recording or unavailable microphone can still prevent recovery. Automatic replay and explicit retry can consume another live admission. No universal zero-failure or latency guarantee follows from these tests.
