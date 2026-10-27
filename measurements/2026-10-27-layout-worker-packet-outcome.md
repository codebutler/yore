# Layout-worker result transport: experiment outcome

**Correction (revision check):** The +46.71 / +122.85 ms “object” click→present baseline below was a cold-run transient, not a current-main regression. A warmed rerun on the same experiment branch measured +1.11 / +9.23 ms, and a matched 100-pair old/current-main check found no regression. See `2026-10-27-layout-worker-revision-check.md`. The decision to leave packing unmerged stands: it did not produce a repeatable p95 win.

Branch: `experiment/layout-worker-packed-results-20261027`, based on `origin/main` at `3f715022f`. This is an experiment, not a proposed production change. The code packs large layout results into transferred `Int32Array` node IDs and viewport IDs, `Float64Array` rects/transforms, and a UTF-8 plain-state sidecar. Main stores packet references and decodes a node when first read. Results below 64 changed nodes remain on the existing object protocol. The page-global `__layoutPackedResults` switch allowed per-click interleaving; it is experiment-only.

## What the worker already sends

The current worker already diffs its last answer and sends only changed nodes when main holds that generation. A 100-click diagnostic on a 5,493-node Glyphs scene yielded 302 layout result messages: one 10-node initial answer, one 5,493-node full startup answer, one additional 5,493-node full answer after the diagnostic's exact `measureLayout()` read forced a 138 ms main-thread fallback, one 228-node delta, and small deltas thereafter (typically 0–7 nodes, 0.2–5.5 KB). Thus the 25.77 ms deserialize in the prior click trace was a full recovery answer, not the normal per-click message. The diagnostic averaged 3.02 layout answers per click; this count includes layout work induced by its own measurement reads. It did not record an exact frame denominator.

Tips was the ordinary-app control under `yore.skia.layoutThread=always`. Its first full result carried 19 nodes, approximately 15.8 KB and 240 nested objects, and deserialized in 0.205 ms in the Chrome trace. Pressing `n` for Next Tip produced one 1-node, 921-byte result (13 nested objects, 0.033 ms deserialize). No full-tree result followed that click.

The byte counts for object messages are UTF-8 JSON estimates from flag-gated `yore.skia.layoutThreadDebug`, not structured-clone byte counts. Object counts traverse the result graph once; the packed envelope has one object, eight typed-array views and eight transferred buffers.

## Full Glyphs result, Chrome 156 / ANGLE Metal

| Result transport | Changed / total nodes | Bytes | Main deserialize | Main message task | Other cost |
| --- | ---: | ---: | ---: | ---: | --- |
| Object graph | 5,493 / 5,493 | ~4.29 MB, 73,832 objects | 26.98 ms | 68.60 ms | none added |
| Packed buffers | 5,493 / 5,493 | 4.80 MB, 17 envelope objects | 0.017 ms | 17.85 ms | 17.2 ms worker encode; 20.9 ms total lazy decode of 5,721 node reads during later paint/layout |

These two full replies were profiled in the same browser session, after a first open and a kill/reopen. Both used the same Glyphs scene size. The packed result's worker encoding and later main decode mean the structured-clone improvement is chiefly a shift of work out of the message task. The task duration is not the total end-to-end layout cost. The Chromium task excerpts are in `2026-10-27-layout-packet-trace-excerpts.json`.

## Interleaved click → first completed Skia frame

Two 640×540 Glyphs windows shared one 1280×577 Skia desktop: worker Glyphs and a temporary main-thread control. Each pair clicked one window and then the other, with worker-first/main-first exactly balanced. Object and packed arms alternated in a four-pair pattern. The final run had 100 pairs per arm, no missing updates, ANGLE Metal on an Apple M1 Pro, device scale 1, and one-minute load **6.37–8.66** throughout the clicks (sampled once per second). Nearest-rank percentiles follow; “added” subtracts each adjacent main-control click.

| Metric | Object | Packed |
| --- | ---: | ---: |
| Added click → presented frame p50 | +46.71 ms | +45.47 ms |
| Added click → presented frame p95 | **+122.85 ms** | **+127.41 ms** |
| Added semantic-update latency p50 / p95 | +54.36 / +109.49 ms | +53.72 / +130.87 ms |
| Worker patch flush → main receipt p50 / p95 | 55.53 / 112.76 ms | 53.83 / 127.26 ms |
| Main-control window frame p50 / p95 | 20.24 / 24.42 ms | 20.10 / 101.23 ms |
| Worker window frame p50 / p95 | 27.61 / 38.10 ms | 29.02 / 41.68 ms |

The last-frame budget values are sampled for the frame that presented each click. They show no consistent frame-time benefit; the main-control p95 in the packed arm is an observed outlier, not by itself proof that packing caused it. A prior 100-pair-per-arm run at rising host load (above 10) favored packed at p95 (+85.20 vs +131.12 ms), the opposite of the quiet final run. The two runs do **not** support a repeatable p95 win. Raw final click samples and one-second host load are in the adjacent JSON and JSONL files.

## Decision

Do not merge this prototype for #2046. It removes a large occasional structured-clone pause, but Glyphs' ordinary click deltas are already small; worker-side encoding and later main decode absorb much of the saved time, and the quiet paired click run missed the p95 budget and did not improve it. The result should inform #1974's full-layout recovery work separately. The steady click tail remains in main-thread task contention and rendering, not routine layout-result deserialization.

Verification: `bun run lint`, `bun run format:check`, `bun run typecheck`, and `bun test sdk/platform/renderer/layout-result-packet.test.ts sdk/platform/renderer/threaded-scene-layout.test.ts` passed. No full local suite was run.
The before/after screenshots use the same 640×540 Glyphs window geometry and show the same controls, sidebar, tile grid and icon imagery; the selected tile differs because the after image followed the click probe. The browser layout verifier reported zero node mismatches after a packed result and resize.
