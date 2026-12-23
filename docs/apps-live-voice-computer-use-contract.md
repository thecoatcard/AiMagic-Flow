# Shared contract for the apps, live voice and computer use plan

Source plan: `apps-live-voice-computer-use-plan.md`. This file fixes the interfaces that parallel work builds against. If you must change one, edit this file and say so in your report.

## 1. Gateway structured tool calls (backend, used by phases 2 and 3)

Opt-in per request. Existing `flow_chat` behavior stays unchanged when the new fields are absent.

Request additions (validated in `requestContract.js`, allowed only for operations whose profile lists them):

- `toolProfile`: `"flow_apps"` or `"flow_control"`. Unknown value is rejected. Both fields go inside `input`, next to `text` and `history`. `toolProfile` and `functionDeclarations` must be sent together. Only `flow_chat` accepts them, and not together with `tools` (named provider tools) or `responseFormat`.
- `functionDeclarations`: array of `{ name, description, parameters }`. Max 16. `name` matches `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. `parameters` is a JSON schema object, max 8 KiB each. Descriptions max 1 KiB.
- History turns may carry `toolCalls` (model turn): `[{ id, name, args, thoughtSignature? }]` (max 16 per turn, args max 16 KiB, `text` optional on tool turns), and `toolResults` (user turn): `[{ id, name, result }]`. `result` is a JSON value, max 16 KiB each, treated as untrusted data.

Stream event (SSE), emitted in order with the usual text and usage events:

- `tool_call` with data `{ "id": string, "name": string, "args": object, "thought_signature"?: string }` (plus the usual `event_id` and `request_id`). Send `thought_signature` back as `thoughtSignature` on the matching history `toolCalls` entry. If it is missing the backend uses the provider skip value for the first call of a turn. One event per call. The stream then ends normally. The client runs the tool and starts a new request with the results in history.

Limits: max 6 tool-loop rounds is a client rule. The backend only enforces per-request size caps. Never log args or results.

## 2. Control proposals (backend, used by phase 4)

New operation `flow_control` (non-stream, class `long`, own quota counters). Input: system instruction, text (bounded task and observation), at most one cropped image. Output JSON only:

```json
{ "action": { "kind": "click|type|key|scroll|navigate|fill|wait|done|ask_user",
              "targetRef": "string?", "text": "string?", "keys": "string?", "url": "string?",
              "dx": "number?", "dy": "number?" },
  "risk": "read|write|sensitive",
  "reason": "short string" }
```

The backend validates shape and sizes only. The client validates scope and executes. An off-shape model output returns 502 `INVALID_PROVIDER_RESPONSE`; a valid one returns `{ text }` holding the validated JSON string. Request: `POST /v1/ai/generate`, `operation: "flow_control"`, `input: { text, systemInstruction?, images?: [one image] }`. No history, no files, no tools. JSON mode is forced by the server. Limits: text 48 KiB, system 16 KiB, image 2 MiB, output 1024 tokens. Field limits: `targetRef` 256 B, `text` 8 KiB, `keys` 128 B, `url` 2 KiB, `dx`/`dy` finite and at most 100000, `reason` 1 KiB. Quota counters are shared per account, installation and product, like every other Flow operation.

## 3. Live voice (backend and engine, phase 3)

New operation `flow_voice` in `liveProfiles.js`. Spoken audio out, interruption support. `flow_live` stays untouched for transcription. Voice delegates app work to the same typed tool path as text chat (section 1) through a `flow_chat` tool named `flow_delegate`.

Wire detail: request a Live ticket with `operation: "flow_voice"`, `model: "live_voice"`, `tools: ["flow_delegate"]`. The server sends `{ type: "tool_call", call_id, name: "flow_delegate", args: { request } }`. The client runs the delegation and replies with `{ type: "tool_result", call_id, name: "flow_delegate", response: { ... } }` (response must be a plain object). Without `tools: ["flow_delegate"]` the session runs with no tools declared.

## 4. Approvals (Flow main process, phase 2 owns the module)

File `flow-approvals.js`, factory `createApprovals({ send, now, ttlMs })`.

```
request({ chatId, callId, kind: 'composio'|'control', title, app, account, operation, details, exactArgs, version? })
  -> Promise<{ decision: 'approved'|'declined'|'expired'|'cancelled', id }>
resolveFromUser(id, decision)     // only called from the IPC handler for the main window
cancelAll(reason)                  // sign-out, session end, mode switch, Stop
```

Rules: one pending id resolves once. A second resolve is a no-op. The model can never call `resolveFromUser`. Approval is bound to account, chatId, callId, operation, version and a hash of exactArgs. Changed args create a new request. Expiry default 5 minutes. Other phases receive `requestApproval` by injection and treat anything other than `approved` as no action.

### 4.1 Connected-app auto-approval and live action status

Auto-approval is a separate encrypted local preference, not a persisted feature gate. It defaults off and is enabled only by a main-window setting with native confirmation. Consent is tied to the authenticated stable account ID and gateway, is suspended when Apps is disabled or the user signs out, and persists through restart and reauthentication until manually turned off. Existing cards and previously declined actions do not become automatically approved.

The main process may auto-approve new connected-app actions with a verified tool version and known read/write risk. Unknown, credential-related, destructive, financial, access-changing and other high-impact operations remain reviewed. Browser/desktop controls, target selection, and Guide/Review policies are unchanged. The model cannot enable the mode or resolve an approval.

Approval events distinguish request, resolved, auto-approved, and completed. Approval is not completion; the UI retires an approved card only after the correlated action returns or the independent control step has ended. Activity updates show actual actions and outcomes without displaying hidden model reasoning, raw arguments or sensitive result contents.

## 5. Control task controller and adapters (phase 4, used by 5 and 6)

File `control/task-controller.js`. Adapters live in `control/adapters/`.

```
Adapter {
  kind: 'browser' | 'desktop'
  attach(target)                  -> { targetId, label }
  observe()                       -> { targetId, stateHash, title?, url?, process?, controls: [{ ref, role, name, value?, bounds? }], image?: base64Png }
  execute(action, { expectStateHash }) -> { ok, stateHash, changed, error? }   // refuses if target changed
  detach()
  onLost(cb)                      // target closed, tab changed, helper crashed, elevation
}
Controller {
  start({ mode, target, goal, source: 'text'|'voice', chatId })
  approve(id) | pause() | resume() | takeOver() | stop(reason)
  events 'update': { taskId, state, target, step, action?, message? }
}
```

States: `idle, observing, proposing, awaiting_approval, executing, verifying, paused, needs_user, stopped, done, failed`. Defaults: max 40 steps, 10 minutes, pause after 3 repeated failures. `stop()` is synchronous, drops queued input, and ignores any late model response (check a task generation counter before every execute).

IPC channels use the `control:` prefix. Preload exposes `controlApi` with start, approve, pause, resume, takeOver, stop, onUpdate.

## 6. Feature gates

`flowGates` in `flow-gates.js`: `apps`, `liveVoice`, `browser`, `desktop`. Each defaults to off until its phase passes. Turning one off cancels queued actions, closes helpers and keeps user connections.

## 7. Working rules for every agent

- Match the repo style in `AGENTS.md`. Chat is Hinglish. Every repo file is English. No em-dashes anywhere.
- Prefer new modules. Edit shared files (`main.js`, `preload.js`, `renderer.js`, `index.html`) with small targeted edits only, and re-read the region right before each edit because other agents edit the same files.
- Add tests next to the code. Run the suite you touch. Do not commit. Do not run `git push`.
- Never log message bodies, tokens or action arguments.
- Report: files changed, tests run with result, what is not done, and any contract change.
