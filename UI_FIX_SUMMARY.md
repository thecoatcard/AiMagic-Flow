# Desktop UI fix summary

## Audit scope

The review covered 12 navigable main-window pages, 24 UI component families, the floating dictation pill, the answer/reminder card, the passive toast, the hidden audio document and the native tray menu. The main HTML contains 105 static form and button elements, including the internal updates stub. The audit also traced dynamically generated controls and Electron preload contracts.

The register contains 43 findings, including 11 carried forward from the existing workspace. Six were high priority, 31 medium and six low. No critical application-wide failure was identified.

## Changes

- Chat now reports microphone failures separately from streamed responses. Switching conversations clears the composer and invalidates late voice or attachment results. Request ownership prevents a cancelled stream from completing its replacement.
- History deletion and native settings, history and memory stores commit durable changes before reporting success. Failed writes preserve records. Concurrent personalization changes retain independent edits and unsaved drafts.
- The rail now uses aligned 16-pixel search and plus icons. Delete actions use a named trash icon, setup completion uses the existing check SVG, and Settings back links share an arrow. Theme tokens and syntax colors follow the selected color scheme.
- Navigation now includes a chat heading, a working shortcut-section destination and focus recovery after deletion. Dialogs take precedence over global shortcuts. Inactive recorders release keyboard capture.
- Forms indicate unavailable actions, validate blank prices, retain disconnected microphones and report rejected operations. The two opacity sliders now use their visible labels as accessible names.
- Native changes preserve restore bounds, fit small work areas and give each toast one dismissal timer. An explicit tray command opens the current reminder or most recent answer for keyboard interaction. The passive dictation overlay continues to preserve the user's typing focus.
- Shared settings helpers own busy states, confirmation, queued personalization writes and inline SVG presentation. The current component boundaries, icon system and existing runtime dependencies were retained.

## Verification

| Check | Outcome |
|---|---|
| Main window | All 12 pages opened at both 960 × 680 and 720 × 500. All 24 main panes fit horizontally. |
| Visual regression | At 720 logical pixels, the screenshots show the oversized black search glyph replaced by a 16-pixel icon beside its label. The other navigation row and selection indicator align. |
| Desktop interactions | All 18 desktop regression cases passed with zero renderer warnings or errors. Exercised theme switching, maximize/restore, rail collapse, keyboard navigation, confirmation dialogs, storage recovery, settings persistence, backup round trips and tray reminder snoozing. The audit links the per-case outcomes. |
| Renderer and package | The production renderer bundle and Windows x64 NSIS installer built successfully. The audit build used an isolated output directory and the Windows tools from the existing builder archive. |
| Automated regressions | 36 Node tests passed, including the new formatted-link and relative-navigation regression. Changed JavaScript passed syntax checks and Git reported no whitespace errors. |
| Lint and type checking | The repository has no configured lint or type-check command. |
| Backend and OS coverage | Used the real preload, settings and persistence IPC. Picker selection and selected error responses were controlled in a disposable profile. Tests did not require a production API key. |

[Detailed issue register and remaining checks](UI_AUDIT_REPORT.md) · [Before screenshot](.cache/ui-before-settings-720.png) · [After screenshot](.cache/ui-after-settings-720.png) · [Desktop run evidence](.cache/ui-audit-after.json)

## Quality assessment

The live runs establish that the main screens fit at both tested sizes and that the repaired workflows recover from several previously silent failures. They also demonstrate why source inspection alone was insufficient for the sidebar. Additional display topologies, physical microphone changes, screen-reader speech, live provider traffic and install/uninstall behavior still need environment-specific testing.

## Remaining work

Of the 43 registered findings, 41 have scoped verification and two remain in progress.

| Issue | Remaining check | Impact |
|---|---|---|
| UI-002 | Navigate to Settings from the Windows notification area with a screen reader. | The tray provides a keyboard route. The passive pill itself does not take native keyboard focus. |
| UI-043 | Toggle launch at login in a disposable Windows account using the installed app. Compare the tray, Settings and Windows registration. | The development control and synchronization code were checked. Packaged OS registration still needs end-to-end confirmation. |

