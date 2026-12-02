# AiMagic Flow integration audit

Reviewed December 2, 2026. The Windows renderer uses preload IPC. The main process owns installation tokens, account settings and chat. The bundled engine owns dictation, voice, cleanup, ask and commands. HTTP inference sends a stable idempotency key for retries. Live audio uses a single-use ticket in the WebSocket subprotocol.

| User flow | Contracts and ownership | Evidence |
|---|---|---|
| Sign-in, restore and logout | OTP login and verify, v2 installation session, refresh and logout in `gateway-client.js`, `startup-auth.js`, `main.js`, `auth-gate.js` | Electron sign-in and installation exchange, unit tests for stale refreshes and revocation |
| Availability and policy | Health warm-up and authenticated status/models in `gateway-client.js` and main-process status IPC | Real Fastify routes report Flow's six allowed operations |
| Chat and search | `flow_chat` SSE and request-status reads through `gateway-client.js`, `main.js`, `chat-web-search.js` | Truncated stream, cancellation, completed frame and search-fallback tests |
| Screenshot and solve | WinForms capture bridge, image validation and normalization, `flow_solve` from both quick actions | Native capture/recovery, dimensions and gateway input tests |
| Dictation, ask and commands | Engine IPC and `src/core/gateway.ts` send `flow_cleanup`, `flow_ask`, `flow_command` | Operation names, search tool, malformed response and raw transcript fallback |
| Voice and Live | Live session creation, hello/ready, binary audio, transcript, finalization and authenticated deletion | Loopback WebSocket and failed-connect cleanup |
| Account usage | `GET /v1/ai/usage` and `/v1/ai/usage/events` | Client tests for headers, pagination limits, usage counters and expired access |
| Local desktop features | Renderer markdown, voice worklet, clipboard insertion, settings, shortcuts, overlays, native capture and packaging | Unit, engine parity and native capture suites, plus installer build |

The route comparison used backend capability policy, gateway inference serialization, request-status storage and Live profiles. Entitlement and request ownership remain server-side. Administrative actions, embedding, web file storage and other products' operation IDs are outside the Flow installation policy.

The second pass traced the built engine and the search fallback independently of the root HTTP client. It exposed additional missing Live cleanup and replay handling in the shipped path. [Issue tracker](BUG_TRACKER.md)
