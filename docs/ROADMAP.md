# AiMagic Flow roadmap checklist

How to read this: each item says what to do in the app and what the backend must provide.
"Exists" means the backend route is already in `AiMagicBackend/src/routes` (checked 2026-12-04).
"New" means the backend has to build it. Everything else is a suggestion, not a measured need.

Priority: P0 = trust and reliability, P1 = product value, P2 = growth and polish.

## P0 Reliability and trust

- [x] Sign-in races (logout undone by a refresh in flight, startup wiping a fresh sign-in) are fixed: `sessionGuard`, `tokensUnchanged`, tests in `test/session-state.test.js` and `test/startup-auth.test.js`.
  Backend: none.
- [ ] Optional: move session and refresh state out of `main.js` into its own module. The races are already tested, so this is cleanup only.
  Backend: none.
- [ ] Handle slow provider answers. Gemini time varies from about 1.4 s to 15 s, and that is most of the wait the user feels.
  App: keep the 3 s limit on waiting for the gateway's cleaned text, then clean it in the app, and log how often that happens.
  Backend: start a second attempt on another key when the first has sent nothing after a set time (hedging, off by default).
  This needs a decision, because it spends extra quota and the current rule is not to switch model until one fails.
- [ ] Cold start on the free Render tier. Warm the backend while the user speaks, as `flow-dictation` already does.
  Backend: keep one instance always on, or a cheap warm route.
- [ ] Stop the cleanup model call for text the app already knows is clear (`isClearAlready`).
  App: send a flag with the end of the audio. Backend: skip the cleanup call when the flag is set.
- [ ] Offline and failure handling: keep the recording when the connection drops and offer to retry.
  Backend: none.
- [ ] Opt-in crash and error report.
  Backend: Exists, `POST /v1/tickets/direct` can carry it. A lighter diagnostics route would be better (New).
- [ ] Fix the CI flake where `npm test` fails on the Electron install race (`os error 183`).
  Backend: none.
- [ ] Sign the Windows installer so SmartScreen does not warn.
  Backend: none.

## P1 Product value

- [ ] Better accuracy for names and terms: send the user's dictionary to the live session as hints.
  Backend: accept a vocabulary list in the live session request and pass it to the model (New).
- [ ] Measure Hindi and Hinglish quality with a fixed set of recordings, so changes can be compared.
  Backend: none.
- [ ] Sync settings, snippets, dictionary and style across devices (Windows and Android).
  Backend: New, a per-account settings store with a version number to settle conflicts.
- [ ] Insert text sooner: stream the cleaned text and paste when the first full sentence is ready.
  Backend: send `cleaned` in parts over the live session (New).
- [ ] Voice commands and edit mode: more commands, clearer feedback, undo for every command.
  Backend: none.
- [ ] Keep Windows and Android features the same. Today each fix is written twice.
  Backend: none. Best fix is one shared core package for both apps.
- [ ] Usage page for the user: words dictated, time saved, per-app split.
  Backend: Exists, `GET /v1/ai/usage` and `/v1/ai/usage/events`. Add words and audio seconds to the summary if missing.

## P2 Growth and polish

- [ ] Show plan and remaining quota in the app, with an upgrade button.
  Backend: the plan is in the sign-in response today. A remaining-quota field and a payment flow with plan change are New.
- [ ] Referral screen: show the code, the count and gifting.
  Backend: Exists, `GET /referrals/me`, `POST /referrals/gift`, `GET /referrals/list`. The app only sends a code at sign-up today.
- [ ] Show announcements and release notes in the app.
  Backend: Exists, `GET /v1/announcements`. The app does not call it (not found in `main.js`, `preload.js` or `gateway-client.js`).
- [ ] In-app feedback and support with a screenshot.
  Backend: Exists, `POST /v1/tickets` and `POST /v1/tickets/:id/messages`. The app does not call them (same files as above).
- [ ] First-run guide and a short tour of hotkeys.
  Backend: none.
- [ ] Opt-in timing report from the app (time to first text, time to paste), so slow spots show on the admin page.
  Backend: New, a small route plus a chart on the admin page.

## Backend support in one list

| Need | Status |
|---|---|
| Gateway-side cleanup in the live session | Done (1.0.3) |
| Fast path, owner switch, persist worker | Done |
| Skip cleanup when the app says the text is clear | New |
| Vocabulary hints for the live session | New |
| Streamed cleaned text | New |
| Settings and snippet sync per account | New |
| Remaining quota in the usage response | New |
| Payments and plan change | New |
| Client timing report and admin chart | New |
| Hedged second attempt on slow first byte | Decision needed |
| Always-on instance | Hosting change |
| Referrals, announcements, tickets, usage | Exists, app does not use them yet |

## Suggested order

1. Sign-in races: done. The module split is optional.
2. Wire the routes that already exist: announcements, tickets, referrals, usage page. Small work, visible value, no backend change.
3. Vocabulary hints and the clear-text flag. Small backend change, better accuracy and speed.
4. Settings sync, then quota and payments.
