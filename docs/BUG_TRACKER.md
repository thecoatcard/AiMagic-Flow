# Flow issue tracker

All entries below were verified on December 2, 2026.

| ID | Severity | Reproduction and root cause | Fix and verification |
|---|---|---|---|
| FLOW-01 | Medium | A signed-in status check read availability alone. The account's operation policy never reached the IPC caller. | Main-process status now reads `/models` and returns operation inventory and policy version. Electron and Fastify checks passed. |
| FLOW-02 | High | Send a state-only 200 or 202 reply to generate or stream. State was consumed as an empty answer in the client and packaged engine. | Report replay state and request ID, reject missing text, preserve raw transcript fallback. Regression tests cover both implementations. |
| FLOW-03 | High | End SSE after a started/delta frame without completion. Chat treated EOF as a completed answer. An uncertain request with zero tokens could also trigger a second admission via search fallback. | Track terminal frames, preserve partial text and durable ID, use a bounded scoped state lookup, and suppress search retries of ambiguous outcomes. Tested in Electron with exactly one inference POST. |
| FLOW-04 | Medium | Issue a Live ticket then fail to construct the socket, time out, or close the local engine session. The engine left issued sessions until server reclamation. | Issue best-effort authenticated DELETE on close or failed handshake. Rebuilt the shipped engine. Failed socket construction test checks the exact session. |
| FLOW-05 | Low | Run the provenance test after the sibling dictation working copy advances. It compared files against a mutable local checkout. Build markers also varied by invoking directory. | Compare pinned source revisions and set the build working directory. The rebuilt engine, original exported interface and provenance checks pass. |
| FLOW-06 | Critical | The production dependency audit reported eight advisories including a critical transitive tar finding. The old Electron runtime also had high-severity advisories. | Updated Electron, builder, the active-window library and vulnerable transitive dependencies. Both full and production audit now report zero. Verified native loading, desktop sign-in and NSIS packaging. |
