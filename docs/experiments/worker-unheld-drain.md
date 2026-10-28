# #2046: mailbox drain after a worker presentation hold expires

## Finding

On shipped main `2cf466b80`, `ShadowTree` starts a 12 ms presentation hold
for a worker-owned press. The worker posts a patch to the port, encodes its
mailbox copy, then publishes the completed input round after `root.flush()`.
The renderer reads the mailbox at frame start and near frame end, but both
calls go through `drainHeldWindowPatch()`. That function returns before
calling the drain owner when `windowPresentationHeld()` is false.

In the prior exact-main three-window trace, slow clicks flushed a patch about
6 ms after release, the hold expired around 16 ms, and the next draw started
around 17–18 ms. The guard skipped the mailbox read. The draw painted old
content and ended before the port message task; the following frame painted
the selection. The frame-start path has no shared-frame budget check. The
frame-end path does have a budget check, but it was never reached for the
expired hold. The mailbox was negotiated for both Glyphs worker aliases;
the experiment below consumed 98–100 in-order bundles per 100 candidate
clicks without extending the hold. This rules out a generally absent or
unpublished mailbox as the cause of the skipped second draw.

The prototype changes the generic drain policy, with an experiment-only
`globalThis.__unheldPatchDrain` switch selected before each interleaved
candidate click. It permits a frame-capable worker window to read an in-order
completed patch after the hold expires. `drainFramePatch()` reports a consumed
bundle even when `workerPatchPresented()` cannot release an expired hold, so
the frame-end path can repaint the changed region. No app name is consulted
in shared code. The control uses shipped behavior; main runs ordinary Glyphs.
This is a prototype, not a proposed production diff.

## What main did during the port wait

A separate 30-triplet CDP task trace was captured after warmup. Two control
clicks with 14.80 and 16.02 ms worker flush→main receipt gaps had **10.63
and 11.56 ms with no main-thread `RunTask` overlap**. Their occupied time
was a 2.82/3.04 ms rAF draw and 0.6–1.2 ms of layout-worker message tasks;
there was no ≥50 ms long task. The app-worker port message was handled after
the draw and those short tasks. The trace therefore does not support main CPU
saturation as the cause of this particular ~15 ms delay. Chrome's task
dispatch is deferred across mostly idle time here; the trace does not assign
the browser's scheduling reason. The full CDP event stream and a 30-triplet
sample vector are in `data/worker-unheld-drain/cdp-task-trace.json.gz`.

## Interleaved result

Chrome 156, Skia/ANGLE Metal on Apple M1 Pro, ten cores, DPR 1, 1920×700.
Each batch had 50 warmup and 100 measured trusted-CDP triplets in six
balanced orders. The release timestamp starts the click clock. Passive
selection setters observe the first 12 tiles, so the actual selected tile
is recorded even when window clamping moves the visual target one tile from
the requested index. A target paint after the semantic update establishes
the first eligible frame. The fixture raises the intended Glyphs window
before each click. At ten windows, seven ordinary 280×320 windows remain
visible below the click row; their actual frames are checked to reject
overlap. The driver rejects any missing semantic update or presented frame.
All four batches began and ended with one-minute load below 10, checked
every ten triplets with a 12 abort threshold; no measured main long tasks.

Times are milliseconds. `Control` uses the shipped held-only drain;
`candidate` allows the in-order unheld drain. Other-window p95 is the frame
charge to windows other than the clicked target.

| Windows / load start→end | Control p95 | Candidate p95 | Main p95 | Candidate added median | First eligible candidate | Candidate mailbox wins | Other-window p95 control/candidate/main |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 / 7.15→7.08 | 22.23 | 22.84 | 21.40 | +0.42 | 100/100 | 98 | 5.15/5.13/3.48 |
| 3 repeat / 7.63→7.12 | 10.16 | 21.92 | 8.99 | +1.28 | 100/100 | 99 | 5.03/4.91/3.44 |
| 10 / 7.09→6.21 | 23.74 | 22.74 | 22.01 | +1.19 | 100/100 | 100 | 7.08/6.66/4.91 |
| 10 repeat / 5.17→4.93 | 38.66 | 23.39 | 20.94 | +1.36 | 100/100 | 98 | 6.99/6.95/4.86 |

The unheld read removes a third-draw outlier when the control misses the
mailbox, notably in the second ten-window batch. It does not yield a
repeatable click→present win at three windows. Its absolute p95 exceeds
the same-run main control in all four batches, and its ten-window
other-window p95 also exceeds main. The revised acceptance criterion fails,
so neither a production PR nor worker-by-default Glyphs is justified.
The next candidate must reduce the remaining frame-start apply/present cost
or move patch application before the draw without raising other-window work.

The trace and accepted batches are compressed under
`data/worker-unheld-drain/`. Earlier failed harness runs are excluded:
full-height background windows were clamped across the click row, and a
single assumed tile-index stamp missed selections in the clamped main
window. The final fixture checks both conditions. The CDP task trace is
diagnostic only: tracing changes task timing and its 30 triplets are not
part of the acceptance table.
