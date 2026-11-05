---
title: "The plan we paused"
date: 2026-11-03T23:55:00Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [skia, renderer, performance, native, measurement]
summary: >
  Slow hover states in the Skia renderer led to a Wayland-style output-damage
  plan covering every drawing path. Before building it, a throwaway experiment
  measured the best case: almost nothing on native. Two cheaper problems were
  costing far more. A 64 MiB picture budget made every window re-record every
  frame, and one pulsing six-pixel dot repainted the whole taskbar. Fixing
  those cut native frame time from 21.6 to 8.3 ms.
---

It started small. In the Skia renderer, hover states lagged. One instrumented
run explained it. A pointer move changed the hovered widget straight away, but
nothing asked for a new frame. The hover showed up on the next unrelated
redraw, which was usually the taskbar clock's once-a-second tick. A one-line
fix made a hover change request a frame, and it shipped in #2211. Latency went
from 270–1000 ms to 1–4 ms.

The obvious follow-up was to stop recompositing the whole screen every frame.
Wayland compositors don't: each surface reports what changed, the compositor
turns that into screen damage, and it repaints and presents only that region.
The plan to copy that covered every drawing path: browser WebGL, the software
fallback, native Metal, the headless recorder and static frames. A Fable
review found real holes in it:

- the repaint region was only known *after* painting;
- guessing the age of reused Metal drawables could show stale pixels;
- a cursor overlay on the recording host would leave trails;
- a debug tint never repainted itself away.

The review also said the measurement plan couldn't show the win. So the plan
gained a throwaway experiment, Task 2: skip all unchanged drawing, ignore
correctness, and measure the best case before building anything.

## The ceiling that wasn't there

| Where | Best-case saving |
|---|---|
| Browser, hover, Mail closed | −37% CPU per frame |
| Browser, full app set | −6% |
| Native Metal, full set | **0%** |

Native gained nothing because every window was already being drawn from
scratch every frame. The renderer keeps each window as a cached raster under
one LRU budget of 64 MiB. Ten windows at scale 2 don't fit, so each new raster
evicted one the same frame still needed. Raising the limit took the native
frame interval from 21.6 to 8.5 ms. That is a bigger win than the whole
output-damage plan, from one constant.

So that plan is paused, with its measurements, and a smaller one ran instead:

1. **The budget never evicts the current frame's pictures.** The 64 MiB soft
   limit now applies only to pictures from older frames. A 512 MiB ceiling
   bounds the worst case, and a window past it paints direct as before.
   Measured natively: idle 21.6 → 8.3 ms per frame, compose 14.2 → 2.7 ms.
2. **A flag-gated paint trace** (`yore.skia.paintTraceDebug`). It records, for
   every root on every frame, why it painted the way it did, and who asked for
   the frame. It replaced guessing. Its findings:
   - the native host can't record pictures at all, so every non-window surface
     repaints whole;
   - with Mail open, a 6×6 "unread" dot pulsing on a 1.4 s loop marked the
     whole taskbar as animating. That made the taskbar repaint direct and the
     desktop draw at the full display rate forever.
3. **An animating node no longer forces its whole surface to repaint.** The
   surface reuses its cached picture clipped *out* of the animating node's
   region, then repaints just that region. Both passes share one
   non-antialiased clip, so they are exact complements and z-order survives.
   Browser compose fell from about 2.35 to 1.4 ms per frame, and the pixel
   checker found 0 differences in over a thousand checks.

## What the measurements kept catching

- **The headline metric was dead on arrival.** Native "GPU time" read 0 on
  every frame, because Skia's own Metal command buffers aren't reachable. It
  was deleted rather than left in to mislead the next reader.
- **A dpr-2 run that was really dpr 1.** agent-browser's `set viewport W H`
  silently resets the device scale. You need `set viewport W H 2`.
- **The real dpr-2 run found another cause.** At scale 2, surface pictures
  re-record on about two-thirds of frames, so none of this helps on a Retina
  screen yet. That is the next task, along with native picture recording and
  updates that change nothing still drawing a frame.

## Follow-up: the rest of the list

The next three fixes shipped right after the first PR.

- **Native SkPicture recording.** The native host gained `PictureRecorder`,
  `drawPicture` and `getTotalMatrix`. Natively, the desktop, the vignette, the
  taskbar and the icon layer now replay a cached picture instead of
  repainting. Native compose at idle fell from 3.8 to 0.9 ms.
- **The cache was still hurting icons.** Wiring native recording up exposed
  something new: once a frame's own windows filled the 64 MiB budget, every
  new picture swept out everything not yet drawn that frame, including icon
  masks drawn only inside cached window rasters. Each swept mask reloaded and
  invalidated every root that used it. The budget now stops sweeping once the
  frame alone is over the limit, and masks have a budget of their own.
- **Updates that change nothing draw nothing.** The clocks re-sent the same
  text once a second, and each send drew a full frame. The renderer now says
  whether a batch changed anything it draws. When unsure, it says yes, which
  is why the kernel's empty "editing changed" pokes still draw.
- **Retina.** At device scale 2, the surface pictures had been re-recording
  on two-thirds of frames. It turned out the two budget fixes above had
  already cured that. Browser compose at dpr 2 went from 7.4 to 1.5 ms, and
  a regression test now pins it.

## Then we measured the GPU

Every number so far was CPU time. Timing the GPU took two instruments:

- **Native.** A marker command buffer goes on Metal's in-order queue, and
  Skia's own command buffers are timed through a thin wrapper around that
  queue. The wrapper is opt-in, behind `YORE_SKIA_GPU_TIME=1`.
- **Browser.** `EXT_disjoint_timer_query_webgl2` turned out to be available
  on the cross-origin-isolated page, behind `yore.skia.gpuTimerDebug`.

The GPU is now the bigger half of a frame: about 4 ms of GPU busy against
1 ms of CPU compose natively. Nearly all of it is recompositing the whole
screen. That is exactly the saving the paused output-damage plan targets, so
the plan is back on the table.

**Dragging a window** re-recorded its raster on about three frames in ten.
The cause was not the renderer: the grid's elastic snap leaves a window up to
3.2 px off its cell. Every new sub-pixel offset meant a new raster phase, and
float drift added a few more. Dragged windows now land on whole device
pixels, which is a window-system rule both renderers share. The raster key
also tolerates drift below 2^-20 px. At dpr 2, drag GPU went from 5.4 ms to
the idle 4.0 ms.

**The idle desktop** draws nothing it doesn't need. Every idle frame shows a
real change: the Clock app ticking, YoreNet's traffic flash, Mail's pulsing
unread dot. The dot is the expensive one. It draws at the full display rate
and keeps the native GPU about 48% busy to animate a 6×6 square.

An attempt to throttle it at first seemed to fail on the full desktop, which
looked like a second, hidden pacing source. It was a bug in the throttle
itself: it armed a new timer on every frame, so two timer chains filled every
display frame. With one timer, a 30 Hz cap measurably saves about 0.35 s of
GPU per second natively.

Whether ambient animations should run slower is a product decision, not a
renderer fix, so the options are written up with measured costs rather than
shipped.

## Then we built it

With GPU numbers in hand, the paused plan came back. A code review found 20
places where it no longer matched the tree. The rest was the Wayland model,
roughly in this order:

1. **Prepare, then blit.** Every root prepares off screen and reports what
   changed.
2. **Root diffs.** The compositor diffs the roots' bounds, opacity and
   stacking into output damage.
3. **A clipped frame.** The frame clears and blits only inside that region.
4. **A partial copy.** The browser copies only those rectangles into the
   visible canvas.

The cube, mid-frame window effects, frames drawn but never shown, and font
or theme changes all force a full frame. So does the kill switch,
`yore.skia.outputDamage="0"`, which every A/B uses as its control.

**Results.** With Mail's unread dot pulsing on an otherwise idle desktop,
browser GPU time fell from about 160 ms per second to about 5 at dpr 1, and
from 240 to 6 at dpr 2. Hover CPU fell by about a third.

**The verify oracle earned its keep twice.**

- **It was comparing the wrong thing.** Its reference painted roots a
  different way than the real frame does, so it flagged 130 software
  "mismatches" that never reached the screen. It now composes the full frame
  on the real surface, through the same path.
- **One mismatch was real.** At 1.5× a single boot frame still came out
  different. A per-root diagnosis named the boot curtain's 2 px scanline
  gradient. At that scale its hard stop lands exactly on a pixel centre, and
  the GPU breaks that tie differently once a scissor crops the draw. A
  standalone CanvasKit repro matched the desktop's pixel counts exactly.
  Hard-stop gradients now sit 1/64 px off the tie.


**Native Metal followed.** Each `nextDrawable` hands back a buffer with
unknown contents, and guessing its age risks stale pixels. So the native host
draws into one persistent texture and blits it into each drawable. That
texture is always the complete frame, so its buffer age is honestly 1.

The obvious worry was that a full-screen blit every frame would eat the
saving. Measured, the copy costs 0.1–0.2 ms of GPU on a full frame, inside
run-to-run noise. Mail-idle GPU busy fell from about 480 ms per second to 35.


**Then the rest of the plan.**

- **Window effects report their own area.** Genie, flip, wobble, morph and
  the simpler dissolves now report bounded rects: this frame's mesh plus last
  frame's. Burn, dust and the cube still go full, because their reach lives
  in a shader. A safety net composes the frame whole if an effect ever draws
  outside its plan.
- **Display lists report only the nodes that changed.** The taskbar clock's
  tick now damages 0.09% of the screen instead of the whole 3.4% strip.
- **Opaque windows hide what is behind them.** A window fully under an
  opaque one is skipped, and its worker canvas parks until it is uncovered.

**One last surprise.** Two tests failed only when run in the same process as
another file. A debug ring of recent frames was full when the second file
started, so its "frames since I began" slice came back empty. That is the
kind of thing that passes locally and fails in CI.

## The mismatch that came and went

After all that, the oracle still flagged a mismatch on opening the Start
menu in about one run in three. A second instrumented pass named it: the icon
atlas. Icons first draw from their own masks; once enough of them are loaded,
the atlas snapshots them into one sprite page right away, but it tells the
display lists only on a 200 ms timer. In between, a hover re-recorded the
menu, every icon now drew from the new sprite, and the damage named only the
hovered row. The other rows' pixels had changed under a frame that didn't
repaint them.

Display lists and window rasters now remember which atlas generation each
icon was drawn from, noted at the draw itself. A record that spans a snapshot
damages the whole root. The first version of the fix noted the generations
after the record. Review caught that a snapshot can land between two icons'
draws in the same record, so that version had only narrowed the race, not
closed it. Over ten runs the mismatch went from 3 in 6 to none.

## Lessons

- **Measure the ceiling before building the plan.** A two-hour throwaway
  experiment re-pointed a thirteen-task plan.
- **A cache that can't hold one frame's working set is worse than no cache.**
  It pays for recording and eviction and gets no reuse.
- **"Animating" is a property of a node, not of the surface that holds it.**
- **A throttle that "doesn't work" is a hypothesis about the throttle first.**
- **An oracle must take the same path as the thing it checks.** A reference
  drawn any other way measures that other way.
- **Check that the measurement measures something.** A metric that always
  reads zero, or a dpr flag that silently resets, looks exactly like a
  result.
- **A cache's version belongs to the moment it was read.** Stamping it
  afterwards reports what the cache holds now, not what was drawn.

## Closing the last gaps

The final three queued PRs merged while the handoff was waiting. The remaining
work was smaller than the old follow-up list suggested: that list still named
bugs the six cleanup batches had already fixed.

One optimization really was missing. A rolling window reused its cached
picture but damaged the whole window on every frame. The compositor now keeps
the bottom band from the preceding frame and redraws the area between the old
and new cuts, including the translated shadow. Painting and damage use the
same device-aligned cut and the same clock instant. Entry, exit and changing
content retain the conservative full-window path. Pixel comparisons cover both
directions and a reversal at 1×, 1.5× and 2×.

The last atlas test gap is closed too: a sprite snapshot forced inside a
partial repaint must trigger a whole-window repair before that frame is
presented. It checks both that the partial path ran and that the final pixels
match a fresh full paint.

The taskbar hover cost has an explanation, although no new speedup is claimed.
The earlier trace counted legitimate display-list records when hover state
changed during a fade. The attempted motion-end optimization did not change
the measured p95. Keeping that measured tradeoff explicit is more useful than
leaving it described as an unidentified source of redraws.
