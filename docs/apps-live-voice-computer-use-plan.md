# AIMagic Flow apps, live voice and computer use

Let AIMagic Flow users ask by text or live voice to work across connected apps, websites and desktop software. Deliver working browser and desktop control alongside Composio and live voice.

## In scope

- **Launch with the full searchable Composio marketplace.** Feature Gmail, Google Calendar, Google Drive, Slack, GitHub and Notion. Users can find and connect other available apps through search, as in CoatCard AI.

- Plan live voice conversations.

- **Live voice can use Composio.** Users must approve each action that changes data before Flow executes it. If approval is declined or missing, make no change.

- **Support both browser modes.** Users can connect a selected tab in their existing browser or launch a dedicated Flow browser with a separate profile. Both support text and live voice.

- **Computer control.** Let Flow operate native desktop applications and carry results between the browser and desktop.

## Proposed first release

### Connected apps

Reuse the signed-in account and backend `/v1/composio/*` routes. Keep the Composio key on the server. Let users find an app, authorize in a browser, see connection status and disconnect. The backend keys sessions by AiMagic user ID and deletes the connected account on disconnect (`AiMagicBackend/src/routes/composio.js`, lines 14 and 132–141). With the same backend and account, disconnecting can affect CoatCard too. Offer “Disable in Flow” locally and warn before account-wide removal. Test both products together using the same account and a second user.

Follow `CoatcardAi/docs/COMPOSIO.md` for approvals. Show the action and arguments on first use. Allow session trust for verified reads only. Always review writes. Test revoked access, rejected actions and account switching.

### Live voice

In `AiMagicBackend/src/gateway/liveProfiles.js`, Flow uses `flow_live` for transcription. Keep dictation separate. Add a conversational profile with spoken replies, interruption, mute and end controls. Release microphone access on exit.

CoatCard delegates app work to chat through `maya_chat`. Give Flow its own equivalent so typed and spoken requests follow the same rules. For “send the summary,” show the recipient and draft. Only announce success after approval and a confirmed send. Check that cancelling or reconnecting never duplicates a send.

## Browser and desktop design

[Playwright](https://playwright.dev/docs/api/class-browsertype) supports a dedicated browser profile that keeps automation separate from personal browsing. An [extension](https://developer.chrome.com/docs/extensions/reference/api/debugger) can instead attach to a selected existing tab with permission. A dedicated profile needs separate sign-in. Existing tabs require extension installation and careful access controls.

[Windows UI Automation](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-overview) exposes controls and their supported actions. Use it first for native apps, then use cropped screenshots and validated mouse or keyboard input for controls without accessible labels. [Computer use models](https://developers.openai.com/api/docs/guides/tools-computer-use) can propose visual actions. Flow must still execute and verify each step locally.

### Proposed task routing

Use Composio first when a connected app supports the request. For a missing action, offer an isolated browser for websites or a selected application for desktop tasks. Ask before switching to screen control. Flow’s `capture-manager.js` captures the display near the cursor, which may include unrelated windows. Evaluate capture limited to the selected app and stop if the target changes.

## Technical implementation plan

Phases 1–2 establish connected apps and approvals. Phase 3 and phase 4 can proceed in parallel after the action contract is defined. Both control modes must work through text and live voice before release.

### 1. Connect apps in Settings

Adapt `CoatcardAi/apps/desktop/sidecar/composio.ts` and its tests to Flow’s Electron main process. Use the signed-in session in `main.js`. Expose narrow connection methods in `preload.js`. Keep credentials and execution outside the renderer.

Add Settings → Apps in `index.html` and `renderer.js`. Show Connected, Featured and All apps. Resolve the six featured entries against provider identifiers. Search the entire catalog via `/v1/composio/toolkits` with search and cursor parameters, including apps beyond the first 50.

Open the approved connection URL from `/connect` in the system browser. Refresh status on return, with a timeout and manual refresh. Clear cached connections and trusted actions on sign-out. Block disabled apps in the action handler as well as hiding them from discovery.

**Pass when** a user can connect a featured app and a later catalog result, cancel authorization, recover from expiry and switch accounts without seeing previous data. Verify local disable leaves CoatCard connected.

### 2. Run approved actions in text chat

`AiMagicBackend/src/gateway/capabilityPolicy.js` currently limits `flow_chat` to Google Search. Add an opt-in Flow tool profile for app discovery and proposed actions. Extend the provider adapter and `gateway-client.js` to carry structured calls and results. Update the Google Search filter in `main.js` while preserving existing search.

Use `CoatcardAi/packages/tools-agent/src/composio.ts` as the reference. Flow’s main process handles `/search`, checks `/tool-meta`, validates arguments and creates a pending request tied to the account, conversation, call ID, action, version and exact arguments. The model cannot approve requests.

Show an inline review card with the app, account, operation and affected data. Approve or Cancel resolves the pending request once. Invalidate approval on edits, account changes or expiry. Treat unknown actions as requiring approval. Only pass `trustedVersion` for verified session-trusted reads. A 409 triggers fresh review.

Send approved arguments to `/execute` once. Feed a bounded result back to chat as untrusted data. On an uncertain write outcome, show “Status unknown” and offer to check the destination before retrying. Limit tool loops and record timing and outcome without message bodies or tokens.

**Pass when** a Gmail search can produce a reply preview. Cancel sends nothing. Double approval sends once. Changed recipients force a new review. Test stale metadata, quota errors, revoked access, forged approvals and ordinary Google Search.

### 3. Add two-way live voice

Add a separate `flow_voice` operation in `AiMagicBackend/src/gateway/liveProfiles.js`. Adapt CoatCard’s `sidecar/liveGateway.ts` delegation pattern. Register the new operation for session validation, audio output, usage and cleanup. Keep `flow_live` unchanged for transcription.

Parameterize session creation in `gateway-client.js`. In `flow-engine-src/src/flow-entry.ts`, coordinate exclusive microphone ownership with dictation. Rebuild the engine from source and verify the packaged `flow-dist` output. The root renderer build alone does not rebuild the engine.

Place Live Voice beside the existing chat microphone. Show Connecting, Listening, Speaking, Waiting for approval and Reconnecting states. Provide Mute and End. Stop playback on interruption. Release audio resources on stop, sign-out, window close or failure.

Route spoken app requests through phase 2 using the active chat ID. Show the same review card and wait for an explicit click before a write. On session end cancel unapproved requests. Reconcile submitted calls by ID without replay. Speak only confirmed outcomes.

**Pass when** users can interrupt speech, mute, resume, ask about calendar events and approve or reject a follow-up email. Test denied mic access, dropped connections during review and after submission, and dictation immediately after ending a call.

### 4. Build shared control for text and voice

Add a task controller in Electron main with typed browser and desktop adapters. Expose start, approve, pause, resume, take over and stop through preload. Show the target, current action and visible Stop control in chat. A global stop shortcut must work while another app has focus.

Add a gateway operation for structured action proposals. Test the configured model against both page and desktop observations before selecting a visual model. Send only necessary control labels or a cropped, redacted image. Treat observed content as untrusted. Keep credentials, cookies and raw input execution local.

Run one step at a time. Observe the selected target, propose an action, validate scope, request approval as needed, execute and check the resulting state. Bind approval to the exact target and effect. Recheck after focus or page changes. Pause for sign-in and sensitive fields. Never route around a rejected action through another tool.

Cancel queued input on Stop, loss of access or session end. Cap time and step count. Pause on repeated failures or uncertain outcomes. Verify Stop prevents any subsequent action, including after a late model response.

### 5. Ship browser control

Show “Use current tab” and “Open Flow browser” when browser access is needed. Keep the selected mode and target visible. Require explicit selection before switching modes. Never silently transfer cookies, sign-ins or pending approvals.

**Existing browser.** Start with Chrome. Package an extension and register a [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) restricted to the extension ID. Let users attach the chosen tab from the extension. Scope commands to the authorized tab and origin. Pause on tab changes or lost connection. Detach on Stop.

**Dedicated browser.** Ship a compatible Playwright Chromium runtime and launch a visible context with a separate profile per Flow account. Let the user take over for login. Resume only after rechecking the page. Provide a clear profile reset and close the context on sign-out.

**Shared actions.** Implement inspection, navigation, search, scroll, click, form fill and approved submission through one browser interface. Prefer accessible locators. Reacquire elements after navigation and pause before changing authorized sites or tabs.

**Pass when** the same test passes in each mode by voice and text. Find a record, fill a form and submit once after confirmation. Verify the existing tab retains its login and the Flow profile cannot read that session. Test redirects, dynamic pages, takeover, rejected submission, malicious instructions, tab closure, extension disconnect and missing runtime. Verify a mode switch cancels pending approval.

### 6. Ship desktop control

Start with the Windows build. Use `flow-engine-src/src/desktop/win-foreground.ts` for foreground checks. Add a packaged Windows helper for UI Automation and restricted input. Use window capture instead of the display-wide path in `capture-manager.js`. Verify window, process, bounds, scaling and foreground before each input. Pause on unexpected dialogs or elevation.

Support selecting an app, reading controls, clicking, scrolling, typing and saving an approved edit. Verify the resulting document or UI state. Test focus theft, mixed DPI, multiple monitors, blocked capture, missing accessibility controls and helper crashes.

**End-to-end release test** Ask by voice to find a reference number on a website and save it in a local document. Confirm the destination and proposed edit. Verify the saved value, repeat by text, then cancel mid-task and verify no further input. Repeat with a denied Composio action to verify Flow cannot bypass rejection.

### Release checks

Deploy backend support first. Gate Apps, Live Voice, Browser and Desktop independently. Test each on a clean packaged installation. Disabling control must cancel queued actions and close helpers while retaining existing user connections. Older clients must retain search and dictation.

Run Flow’s `npm test`, engine tests and backend gateway and Composio tests. Extend `gateway-client.test.js`, `gateway-resilience.test.js`, `flow-audio-lifecycle.test.cjs` and `dictation-mic-state.test.js`. Smoke-test the packaged Windows app with two accounts. Track connection failures, time to first spoken reply, cancelled calls and duplicate writes. Block release on any unauthorized or duplicate write.
