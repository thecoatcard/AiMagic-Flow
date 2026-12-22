# Chat renderer performance measurement

Synthetic local IPC fixture; this is not a real model/provider or network-latency benchmark.

Run `node scripts/benchmark-chat-stream.cjs` in the desktop checkout. The script uses the actual
index.html, renderer, bundled Markdown parser and preload in a hidden, offscreen Electron
window with a 60 FPS surface, a disposable profile, no live credentials, and all external
network requests blocked. It sends 129 chunks (5,417 characters of mixed paragraphs,
tables and fenced JavaScript) at nominal 10 ms intervals, plus periodic activity events.
It instruments synchronous partial `paintChatMarkdown` work, which includes parser and
DOM updates but excludes deferred browser layout/paint, and repeats the same fixture three times.

| Metric (median of 3) | Base b61fd72 | Optimized renderer | Difference |
|---|---:|---:|---:|
| Streaming paint calls | 119 | 43 | 64% fewer |
| Total synchronous partial paint time | 284.4 ms | 47.7 ms | 83% less |
| First partial paint from synthetic chat submission | 19.0 ms | 4.8 ms | 14.2 ms earlier |
| Paced stream wall time (including delivery intervals) | 2180 ms | 2166 ms | Essentially unchanged |

The first-paint and CPU timings are noisy local synthetic measurements, not latency guarantees.
The workload is deliberately paced, so wall time remains dominated by event delivery.
This fixture feeds individual chunks into the real preload to isolate the renderer change.
Separately, the deterministic IPC batch test sends precisely the same 129 chunks at simulated
10 ms intervals, and verifies that 65 chunk IPC emissions reconstruct the original text
exactly (49.6% fewer than 129 unbatched emissions). No external action, account data or installed
application was used.

Design details:

- First partial paint is scheduled immediately; subsequent paints coalesce by text length
  and the previous synchronous render cost. Final/cancel/error always retire the pending
  partial paint and display the full available final text.
- Streaming code is safely escaped without repeated syntax highlighting. Final code still
  has syntax highlights and exact copy/download bytes. Images get a text placeholder until
  completion, preventing repeated loads of discarded partial DOM; completed diagrams and
  widgets keep their existing deferred hydration and theme handling.
- Activity rendering updates only the previous and current row while working. Finished
  durations remain intact; chat scrolling is scheduled once and avoids pulling the reader
  back to the bottom when reviewing earlier content.
- The full chat-history list is deferred while its page is hidden. Search indexes are built
  lazily against saved message-array identity, with a per-entry cap and weak reference.
- Main batches non-Quick-Ask chunk IPC per request, emits the first chunk immediately,
  flushes prefixes before activity, approval and terminal events, and keeps the existing
  request/session guard at the actual send boundary.
