# Review findings

Historical review notes and the December 2 client integration audit.

## 1. AiMagic-Flow, commit c6eb4b9 (OTP sign-in, session restore, usage)

Verdict: needs changes.

### Must fix

| Area | Finding | Where |
|---|---|---|
| Bug | Logout can be undone by a refresh already in flight. The refresh finishes after `clearGatewayAuth()`, rewrites tokens, saves the session file and schedules another refresh. Fix: add a session generation counter, drop stale results, and await or cancel `refreshInFlight` in logout. | `main.js` `refreshGatewayAccessToken`, `auth:logout` |
| Bug | Startup can wipe a fresh sign-in. If the restore decision is `login` and OTP verify finishes first, the startup block calls `clearGatewayAuth()` and deletes the new session. Fix: clear only if the tokens are still the ones read at startup. | `main.js` startup block in `whenReady` |
| Config | `DEFAULT_GATEWAY_URL` fallback changed to `https://aimagicbackend.onrender.com`. Confirm this is the intended production host. Free Render tiers cold-start. | `main.js` |

### Should fix

- Renderer can pass `payload.baseUrl` to `auth:request-otp` and `auth:verify-otp`. A compromised renderer could send the OTP to any http(s) host. Use the main-process value only.
- The 401 retry in `getEngineGatewayConfig` only reads `init.headers.Authorization` from a plain object. A `Headers` instance skips the refresh.
- No test covers the refresh, logout and startup races. `auth-messages.js` has no test.

### Consider

- Move session and refresh state out of `main.js` (about 1500 lines) into its own module so the races are testable.
- `formatLoginError` only wraps `friendlyAuthError`. Call it directly.
- `friendlyAuthError` and `formatGatewayError` repeat the offline and 503 checks.
- `nativeTheme.themeSource = 'dark'` on every launch can flash dark for light-theme users.

## 2. AiMagicBackend, AI request path (read-only review)

Path: `routes/gatewayInference.js` -> `gateway/gatewayWiring.js` -> `gateway/executeGatewayRequest.js` -> `gateway/geminiTextAdapter.js` -> `services/gemini.js`.

Facts checked on 2026-12-01:

- `https://aimagicbackend.onrender.com/health` returns 200. `POST /v1/ai/generate` and `/v1/ai/stream` return 401 without a token, so `GATEWAY_HTTP_ENABLED=true` on Render.
- The gateway does not read `GEMINI_KEYS` or the Redis key pool. It reads only envelope-encrypted credentials from the Mongo `credentials` collection. `GEMINI_KEYS` is used once, at boot, and only when zero active platform credentials exist.

### Likely reasons a plain "hi" fails (to confirm with Render logs and env)

| # | Cause | Why it fails |
|---|---|---|
| 1 | Credential scope | A key is usable only if `owner=platform`, `kind=provider_api_key`, `state=active`, not quarantined, and `scope.products` contains the product (`flow`, `web`, ...). If legacy-staged keys are `active` but have no `scope.products`, boot seeding is skipped (it counts them) and the gateway finds no key. Result: 503 "unavailable". |
| 2 | Missing or wrong `CREDENTIAL_KMS_*` env | Decrypt fails, so every attempt ends as an unconfirmed outcome. |
| 3 | Model chain order | Active chain is read from Redis admin config. Default order starts with `gemma-4-31b-it`, `gemma-4-26b-a4b-it`. Gemma models reject system instructions and tools with 400, so each request burns attempts before reaching a Gemini model. Only 5 models are tried. |
| 4 | Unconfirmed outcome is never retried | Any thrown error in dispatch (network error, timeout, empty text, `finishReason` not STOP or MAX_TOKENS, thinking model spending the whole output budget) becomes `UNRESOLVED`. The executor does not retry it, so the user gets a failure for what is really a transient error. |
| 5 | Lease race | `selectGatewayCredentialId` picks a random free key, then the executor acquires that exact key. If another request took it in between, attempt 1 returns `unavailable` (503) instead of picking another key. |
| 6 | Key rotation depth | On 401, 403 or 429 only 3 keys are tried per model, then the chain moves to the next model with a fresh key set. 400, 404 and 5xx rotate models, not keys. With 15 keys and a bad model list, most attempts are wasted. |
| 7 | Exclusive key lease | One key serves one request at a time (lease held for the whole provider call, up to 30 to 120 s). Peak concurrency equals the number of free keys, with no queueing when all are busy. |
| 8 | Per-account quota | `short` allows 4 concurrent and 600 requests per hour. `long` and `stream` allow 2 concurrent. Bursts from one account get `denied`. |

### Open items

- Render env var names and a failing request id are needed to confirm 1, 2 and 3.
- `capabilityPolicy.js` comments still point to `docs/gateway-plan/15-approved-policy-table.md`, which was deleted.

## 3. AiMagic-Flow gateway integration audit, 2026-12-02

Verdict: repaired and re-audited.

### API inventory

| Backend contract | Flow integration | Result |
|---|---|---|
| `POST /auth/login`, `POST /auth/verify` | OTP sign-in | Integrated |
| Installation session, refresh and logout | Secure stored session with rotation and race guards | Integrated |
| `GET /health` | Best-effort cold-start warm-up | Integrated |
| `GET /v1/ai/status` | Account and key-test availability | Integrated |
| `GET /v1/ai/models` | Status check returns policy version and allowed operations | Integrated in this audit |
| `POST /v1/ai/generate` | Solve, ask, cleanup and command | Integrated |
| `POST /v1/ai/stream` | Chat, SSE parsing, cancellation and partial-error preservation | Integrated |
| Live session create, WebSocket protocol and delete | Dictation and voice paths | Integrated |
| `GET /v1/ai/requests/:requestId` | Authenticated request-state client for support and reconciliation | Integrated in this audit |
| Usage summary and events | Account usage page | Integrated |

Legacy admin, key-pool, ticket, queue, referral and web-only APIs are intentionally not desktop user features.
Direct provider access remains disabled in the normal runtime. Test-only transport code and explicit local engine fixtures are preserved.

### Defects repaired

- A successful HTTP response containing only `request_id` and `state` was returned as an empty AI answer. The client now raises typed `REQUEST_PENDING` or `RESULT_NOT_REPLAYABLE` errors with the durable request id and state.
- Capability discovery was absent. Gateway status now verifies both availability and the server policy for the signed-in Flow installation.
- The backend request-status contract had no Flow client. A scoped, authenticated client is now available and validates UUID request ids before network access.

### Verification

The full suite passed 128 tests, including provenance verification against the pinned upstream commits. The renderer and engine builds, isolated Electron sign-in and interrupted-chat workflow, native module load, and Windows installer build passed. See [the audit](docs/CLIENT_AUDIT.md), [issue tracker](docs/BUG_TRACKER.md), [coverage](docs/TEST_COVERAGE.md) and [release assessment](docs/FINAL_REPORT.md).
