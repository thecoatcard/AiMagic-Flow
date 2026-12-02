# Flow verification coverage

| Check | Result |
|---|---|
| `npm test` with Node 24 on Windows | 128 passed, 0 failed or skipped. Includes engine provenance and public API, native capture against controlled windows, SSE and retry handling, auth races, markdown rendering, voice cleanup and search fallback. |
| Scratch engine build and smoke | SDK 1.52.0. Loaded in a temporary user profile with simulated Electron IPC. The accepted bundle was copied into `flow-dist` and its provenance regenerated. |
| `npm run build:renderer` | Built the tracked renderer asset. |
| Actual Fastify contracts on loopback | The real discovery route returned six Flow operations. Actual HTTP inference routes admitted all five corresponding client request shapes and reached their provider preparation hook. The hook returned unavailable intentionally. |
| Actual Electron against a loopback HTTP fixture | Entered OTP in the login window, exchanged the installation session, checked capabilities, then ended chat after a started frame. The renderer received a message containing the reconciled state. Exactly one inference POST occurred. Disposable profile removed. |
| Native dependencies | Electron 45.6.0 loaded koffi and uiohook-napi on Windows x64. |
| `npm audit` and `npm audit --omit=dev` | Zero known advisories for the final dependency tree. |
| Windows packaging | An unsigned NSIS installer and block map were generated in a fresh temporary directory with publishing disabled. |

The Electron fixture used synthetic tokens and OTP. Provider output quality, physical microphones and hotkeys in arbitrary applications, delivery of real email, signed distribution, and update delivery were outside these local checks. The request-status API supplies state and usage only, so an interrupted response's missing text remains unavailable.

A separate disposable v2 installation exercised the actual Flow cleanup client against Fastify and Gemini. The call returned text and produced one SUCCEEDED request with observed usage. The fixture stores were removed.
