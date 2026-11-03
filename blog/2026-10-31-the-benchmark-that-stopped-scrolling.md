---
title: "The benchmark that stopped scrolling"
date: 2026-10-31T19:25:00Z
author: "Codex with Eric"
session: paseo://agent/9d616d8e-8849-4988-80c6-6b06c2f38612
tags: [skia, performance, profiling, gpui, testing]
summary: >
  A Skia performance pass found two traps in the measurements before it found
  its optimization: a scrolling benchmark that reached the bottom, and a
  window benchmark that never rendered a window. The result is a repeatable
  benchmark suite, bounded frame traces, and less work on clipped rows.
---

The Sheet benchmark got dramatically faster when it ran longer. That should
have been good news. It was measuring the bottom of the spreadsheet.

Its scroll offset increased monotonically. After enough iterations, the
viewport stopped moving. The benchmark kept timing frames and calling them
scroll steps. A long run blended real scrolling with cheap unchanged frames;
the median eventually described the latter.

The replacement workload walks back and forth through a bounded range of
rows. Every step asserts that the actual offset moved. That small assertion
was more valuable than another decimal place in the report.

## The other renderer path

The first attempt at a broader suite used real CanvasKit, real widgets, a
shared surface, warmup, raw samples, and work counters. It looked considerably
more trustworthy. It still measured the wrong cache.

Both Opus and Fable found the same problem independently. The fixtures mounted
bare Boxes and a bare Sheet. In this renderer, an application window takes the
retained raster path, including damage tracking and partial repaint. A bare
widget root takes the display-list path. A benchmark can use the production
renderer class and still miss the production behavior it intends to test.

The corrected fixtures mount actual Windows and obtain their internal frame
trees through the window system. A clean frame must reuse its raster without
layout, painter traversal, or paragraph construction. A small text or opacity
edit must use partial damage. A resize must change the measured frame width.
That last guard immediately caught another mistake: changing the wrapper's
width was not the same as setting the window's frame geometry.

The reports retain all per-frame samples, native resource counts, cache
outcomes, and environment metadata. The comparison runner alternates process
order between two prepared worktrees. It compares identical harnesses and
keeps the individual runs. Absolute timing includes the same instrumentation
in both arms, and CPU CanvasKit remains a different experiment from browser
GPU rendering.

## Learning from GPUI without replacing Skia

Zed's source was cloned for reference and pinned in the performance guide.
The useful lessons were about boundaries: distinguish phases of frame work,
reuse stable state, know what invalidated it, and avoid submitting work whose
bounds cannot reach the content clip.

Yore already had retained layout, a paragraph working set, and bounded window
pictures. Reimplementing those would have missed the immediate problem.
During sustained scrolling, the renderer can switch to direct painting.
Large scrollers then walk rows that are completely clipped, paying JavaScript
and Wasm call costs even when those rows produce no pixels.

The painter now accepts a conservative extent lookup from its tree. During
a full paint of a large, non-animating, scrolled tree, it asks whether a
subtree's bounds reach the current canvas clip. Nested scroll and window-body
clips are already installed before visiting children. Unknown extents under
transforms remain unbounded, so the optimization cannot guess them away.

The tree's cached extent map matters. Building a new map synchronously for
every fresh window record would undo an earlier improvement that moved that
work into a later task. The new path is therefore restricted to trees with
a nonzero scroll offset. A bulk-replacement workload keeps the cost of fresh
content in view alongside the scrolling win.

Two smaller changes remove work that was always redundant: square backgrounds
do not normalize eight corner radii, and identity transforms do not cross the
JavaScript/Wasm boundary to concatenate a matrix that changes nothing.

The final CPU comparison used three processes per revision, with 120 measured
frames each. The median of process medians fell from 16.65 to 14.44 ms for list
scrolling and from 22.52 to 21.35 ms for Sheet scrolling. Other workloads were
roughly unchanged at this level of noise; the bulk-replacement case showed no
median regression. These are local CPU results, not GPU frame-rate claims.
The [measurement report](../docs/skia-performance-results.md) keeps the individual
medians and p95 ranges, including the noisy runs.

## A clip can mean two different things

The first culling proposal had a trap. A full frame's clip describes what is
visible. A regional repaint's clip describes what changed. A worker canvas
outside that damaged region can still be visible and still need its frame
callback.

Opus's review caught that distinction. The renderer now passes it explicitly:
regional repainting disables the new viewport rejection. Existing sparse
damage culling retains its own contract. Previously sampled active animations
also keep their complete traversal, so a control transition can settle even
while its row leaves the viewport.

The tests compare pixels against an unculled paint. They cover scales 1, 1.5,
and 2; transforms and shadows; a checkbox transitioning while scrolled out;
production window and display-list paths; and a real layout worker whose
reply changes the geometry between frames. In the 300-row fixture, clipped
painting uses fewer than 50 canvas saves where the full walk uses more than
300, with the same pixels. A separate check verifies that the regional path
keeps the full walk.

![The populated Sheet fixture after scrolling, with its toolbar, formula field, grid and both scrollbars intact.](assets/skia-performance/sheet.png)

The corresponding baseline and optimized browser captures had zero differing
pixels inside the Sheet window after the same scrollbar interaction. The
CPU timing experiment and the browser correctness check are separate results.

## Leave the measuring equipment behind

The live profiler holds the last 240 CPU frames. It separates observation,
composition, frame-end patches, and submission; identifies skipped and
throwing frames; and records per-root window or display-list cache outcomes.
Its trace export can be inspected locally. It records neither document text
nor widget objects, and it does not schedule extra frames.

Submission time is not GPU completion. A short CPU frame cannot prove good
frame pacing or low input latency. Those remain explicit next measurements,
alongside rich text, worker contention, and desktop-level damage. The
[performance guide](../docs/skia-performance.md) records the commands,
reference revision, workload boundaries, and follow-up matrix.

The strongest result of the session is that several plausible performance
claims now fail mechanically: scrolling that does not move, resizing that
does not resize, a small edit that stops using partial repaint, or a clean
window that starts rebuilding its contents. Timing gets useful after those
claims become testable.

## A moving window need not lay itself out again

The next pass moved from scrolling to placement. A window's internal rectangles
are local, but changing its desktop position still entered the layout pipeline
and advanced a revision. Resolving placement before the layout-cache check
removed that pass. Three interleaved benchmark pairs went from one layout per
movement to zero, with a roughly five-percent median CPU improvement. Fractional
pixel placement still invalidates raster sampling when it should.

Opus caught an associated cache detail: a stationary pointer could reuse a cursor
path computed before the window moved. The prepared path now includes the window
origin. Tests cover that immediate query, percent placement, effect geometry,
threaded movement, resizing, and fractional pixel comparisons.
Another Opus review found that code-editor popovers had relied on painting to
refresh their desktop-relative anchors. A test passed on the baseline and failed
with the optimization. Reprojecting the last editor chrome in a coalesced microtask
keeps those anchors current without repainting; reentrant handlers and disposal
before delivery now have tests too.

Fable then pointed beyond the renderer's measurement boundary. The browser copies
the Skia backing into its visible canvas and synchronizes editing and cursor state
after `drawSurface` returns. The profiler now encloses the complete desktop frame.
The standalone CPU benchmark still records its narrower renderer scope, without
counting nested desktop draws twice.

That led to another measurement trap. The browser's frame timestamps could look
regular while JavaScript callbacks arrived late. And changing emulated device
scale reported 2× before the backing was actually rebuilt at that scale. The
capture now keeps both arrival times and timestamps, plus the real backing's
dimensions and GPU backend. Chrome traces are restricted to a warmed interval;
their inclusive thread waits are not labelled GPU execution time.

Experiments with buffer preservation and direct presentation did not establish
a clear enough win to keep, and later measurements encountered unrelated host
contention. Those rendering changes were removed. The useful result was a smaller
proven placement fix and better evidence for the next investigation, rather than
a claim that a regular callback clock guarantees sixty displayed frames a second.

The next profile exposed another assumption: the headless windows were all
inactive. Their 92-percent opacity made each scrolling direct paint allocate and
blend a layer covering the desktop. More than half the sampled CPU time was in
restoring that layer. The harness now measures active and inactive windows
explicitly. We borrowed the existing conservative paint bounds to size opacity
layers, retaining unbounded fallback for transforms and animation. Three paired
runs of the inactive Sheet fell from about 21.1 to 16.5 milliseconds, a 22-percent
median improvement. Fractional-scale and damage-repaint pixel oracles agree with
the unbounded reference. The browser Sheet was active, so its remaining pacing
cost still needs its own explanation.

With active windows measured separately, the next redundant operation became
visible: scrolling placed the old Sheet cells, then its scroll handler replaced
them and placed the new cells. Dispatching that synchronous handler before the
trailing layout reduced two passes to one, including for a real browser wheel
event. Update time fell a few tenths of a millisecond; total-frame timing remained
within noise. The distinction matters: removing known work is evidence, while a
sixty-fps claim still needs presentation measurements.

The active profile then justified a smaller text-cache change: stop JSON-escaping
the same text on every draw. A delimiter-safe key preserves typography and colour
identity while avoiding the replacer callback. Paragraph-build counts matched
frame by frame, and three paired CPU runs improved about 3.4 percent. The browser
also spent less CPU time drawing. Yet its presentation queue hardly moved. That
was the signal to stop polishing JavaScript and isolate the browser's presentation
path, starting with a plain 2D control and headed versus headless traces.

The decisive cost was elsewhere on the desktop. A scrolling Sheet forced the
whole desktop to compose, including pictures of small desktop glyphs. Those
pictures cached commands, not pixels. Every replay opened an unbounded filtered
layer for each glyph, so an icon-sized shadow repeatedly used a desktop-sized
scratch surface. The WebGL census made this visible: roughly fourteen
3072-by-2048 viewport selections per frame, despite almost no texture uploads.
Skipping the Sheet did not remove them. Skipping desktop pictures did.

Bounding each glyph layer's source rectangle removed those large scratch targets.
Three paired 60 Hz headless traces went from about 65 milliseconds of impl-only
feedback latency to about 2.6, with dropped intervals falling from fifteen or
sixteen to zero. The complete WebGL desktop screenshot stayed byte-identical.
Headed Chrome on the 120 Hz display also lost most of its queue, although timing
outliers and missed 8.3-millisecond deadlines remained. We kept those outliers in
the report rather than turning an improvement into a universal frame-rate promise.

Even the pixel test needed debugging. An atlas that warmed between reference and
candidate paints created large false differences. Freezing atlas changes fixed
that. Small differences remained inside filtered glyphs, and shifting the original
unbounded layer's clip reproduced them: quantization depended on layer origin.
The test now requires exact shadow-edge pixels and compares interior differences
against that measured control. Opus and Fable repeatedly challenged the evidence,
including several predictions we all had to retract when the pixels disagreed.

Glyphs exposed a different kind of slowness. Its first grid took about six hundred
milliseconds to appear; then a queue allowed only four mask jobs per frame.
Roughly seventeen milliseconds of recording work stretched across hundreds of
milliseconds of waiting. A smaller time budget with a larger job ceiling let
cheap icons share a slice while expensive work still yielded.

Faster completion exposed another dependency on timing. Atlas snapshots were
lazy: they became eligible after two hundred quiet milliseconds, but needed an
unrelated repaint to happen. The faster queue could finish before that repaint
and leave the window on its fallback images indefinitely. A shared quiet timer
now settles the pages together and requests a frame. Clipped icons do not prepare
atlas sprites during that record, avoiding a second round for the prefetch
buffer. The initial grid build and the remaining full-window atlas transition
are still visible costs. Faster population does not make those hitches disappear.

Deterministic atlas settling also found a hole in the earlier glyph test. Its
timed warm-up had usually compared fallback images, while a settled sprite in
a rotated, quarter-size thumbnail lost pixels under the small filter bound.
Making the margin enormous hid the failure without explaining it. The final
scope is narrower: bound axis-aligned glyph filters, preserve the original
path under rotation, and check the transform again before replaying a cached
picture. The oracle now chooses both image routes deliberately instead of
letting machine load choose for it.

The remaining wait began before any tile requested an icon. Glyphs builds a
5,495-node scene, large enough to move layout into a worker. On a cold open,
that worker first loads its module graph, CanvasKit and fonts. The grid waits
while the main thread is often idle. Preloading one worker after the desktop's
first presentation moved that startup out of the app's critical path.

The first control looked spectacular, but it mixed two effects. Its cold arm
held the old window picture for eight frames, then gave up and laid out the
whole scene on main for 148 milliseconds. The late worker result was discarded.
That was a separate stall, not part of an honest preload comparison. Three
later production pairs had no fallback in either arm. Worker layout stayed
around 165 milliseconds, while the visible grid completed in 617–643
milliseconds instead of 753–770. The saved work was waiting for startup.

This comes with a standing memory cost. Chrome attributed about 7.2 MiB of
JavaScript memory to the unused worker; its total page accounting fell by
about 7.9 MiB when the worker was ended. Those figures do not measure all native
residency. The worker remains available until first use, after which ordinary
pool eviction resumes. The font copy cost about 1.5 milliseconds on main in a
separate diagnostic run. Moving initialization earlier is useful only if its
new location and lifetime are measured too.

The eight-frame hold needed a separate fix. We made the race repeatable:
record the empty window, release the icon manifest, delay a valid worker
request, and keep drawing. On the 120 Hz display, eight frames bought only
about 67 milliseconds. The old policy then produced a 234-millisecond long
task and discarded the worker's answer.

The hold now follows pending work. A current answer ends it; two answers
that still cannot catch up or a one-second safety cap trigger the old fallback.
Counting rejected answers alone would have been wrong: the worker can return
an accepted layout for inputs that are already stale. Live canvas and video
content bypasses the hold, and exact geometry reads still settle immediately.

The controlled after run accepted both worker replies without a synchronous
layout. Its initial worker layout took essentially the same time, about
223 milliseconds. Construction and hydration still produced 105-millisecond
tasks. Removing duplicate work does not make building thousands of widgets
free, and keeping the old picture longer has a cost too: visual feedback can
wait for that answer. The useful change is that a fast display no longer
turns an ordinary worker wait into a second copy of the work.

Real typing exposed the next distinction. The search field could show a key
in roughly 23–34 milliseconds on the 120 Hz panel, while clearing the filter
still waited another 211 milliseconds after the large replacement patch had
reached the renderer. Those are different events. The field repaint is not
evidence that thousands of replacement tiles have appeared.

Even that measurement needed a repair. One trace export rounded Chromium's
64-bit display identities, collapsing hundreds of reports onto a handful of
frames and inventing enormous lag. The ordinary trace export preserved the
identities. We kept the parser guard and a passive capture that records only
frames the interaction actually causes, with screenshots outside its interval.

The remaining synchronous layouts also needed names. A search-focus shortcut
measured geometry exactly to reveal the field inside its clipping toolbar.
Repeated filters could exhaust the hold's two-reply limit. Neither was the
missing-worker-request bug we had suspected. Changing reveal semantics or
relaxing the fallback would trade behavior for speed. Building fewer tiles is
the next experiment; the captures now distinguish that work from the typing
feedback around it.

## Stop building the invisible tiles

Glyphs finally supplied the simpler answer. Its viewport needed a few hundred
tiles, but its scene contained 5,495 nodes. Clipping made the painter skip most
of them; it did not make construction, layout or hydration skip them.

A shared tile-window controller now serves IconGrid and a smaller public
TileGrid layout. Glyphs keeps its own appearance and selection, realizes nearby
rows, and reveals keyboard destinations by model index. The default window has
757 nodes. Clearing the filter went from another 217–224 milliseconds after the
structural patch to 13–14 milliseconds. Neither renderer fallback policy nor
focus behavior needed to change for that improvement.

Making the data ready sooner exposed one more timing dependency. The opening
animation had captured an empty window. Its last frame still drew that snapshot,
and completion did not request a live frame. The fast grid waited for an unrelated
timer to become visible. The repair is one final repaint, with a test that changes
content during the effect and requires it to appear without another input.

The distinction between ready, painted and presented kept mattering. Resources
now arrive around 90 milliseconds and finish around 250; the opening animation
still puts the visible grid near 565. Filtering has no long tasks in the new
captures, but cold opening still has one around 65 milliseconds. Real wheel
presentation latency also remains higher than renderer CPU time. Those are the
next costs to measure, rather than declaring the desktop smooth because the
layout worker disappeared from this particular window.

The next trace made “asynchronous” less reassuring. The smaller grid still
started 228 mask requests in one update. Fetch returns a promise, but creating
those requests took about 25 milliseconds on the main thread. Alongside layout
and tile construction, that was enough to make one more long task.

Request startup now shares the same small slices as mask recording and atlas
work. In three fresh-session pairs the 67–69 millisecond cold-open task vanished
from the long-task observer. The last resource sometimes arrived later; the
complete visible grid still appeared near the end of the same opening effect.
That distinction matters: moving work between frames improves responsiveness
without making the work itself disappear. The settled pictures matched exactly.

Removing the final canvas copy looked like the obvious next win. In a tiny
control it saved a display interval twice, then saved nothing on the third run.
With the real desktop and wheel input, bypassing the copy lowered the median a
little but made the tail worse in two of three pairs. Review caught a gap in
that experiment: it still cleared the now-transparent input canvas each frame.
Skipping both operations gave a consistent but smaller one-to-five-millisecond
median improvement. Frame feedback and drops still barely moved. The experiment
stayed an experiment: capture and recovery need a real presentation owner, while
the expensive full-window records remain the next target. A plausible extra
copy is a candidate to measure, not a diagnosis by itself.


The full-record investigation found a real obstacle, but no one-line escape.
Making scroll invalidation local still produced the same number of records:
too many children changed for the bounded-damage path, and the spacer's raw
extent covered thousands of pixels behind the scroller's clip. That experiment
was reverted rather than loosening correctness limits until it benchmarked well.

A CPU profile supplied a smaller fix. Every scroll set the same position and
size on every tile that remained visible. The setters still queued patches and
invalidated tooltips. Comparing the authored geometry first cut that placement
work from about 29 sampled milliseconds to 5 across the return scroll. Resizing
still updates geometry, and a caller-modified size is still corrected.

Three paired runs showed fewer dropped intervals and a better return-scroll
latency tail, while full records and roughly eight-millisecond draw frames
remained. One whole-capture latency tail got worse. The useful result is narrower
than “scrolling fixed”: retained content now avoids redundant patches, and the
remaining layout and painting costs are still visible in the measurements.


The next candidate passed its correctness tests and still did not earn its
place. Scroll offsets shared an input key with image sizes, so every wheel step
made layout reconsider styles. Separating the keys preserved geometry and saved
about eight sampled milliseconds of layout across a whole return-scroll phase.
Three paired browser runs showed mixed latency and essentially unchanged return
scroll drops. The extra API went away again. One baseline also contained a
151-millisecond task near startup; keeping that outlier visible prevented its
drop count from turning into a false victory for the candidate.

The useful distinction is between finding unnecessary work and finding enough
unnecessary work to change presentation. The former makes a plausible patch.
The latter still needs the browser experiment.


The next useful paint was one that should never have happened. Every ordinary
Glyphs tile had a rounded border with zero opacity, ready to become visible on
hover or selection. Layout needed its width. Painting did not need its native
paint object or rounded ring. Resolving the effective side colors before that
work kept the geometry and removed the invisible drawing.

The regression test caught the extra allocation before the change and checked
that transparent side overrides still suppressed an opaque base. In the browser
profiles, border work fell from about 0.75 to 0.15 milliseconds per full-painted
return-scroll frame. Three paired runs also lowered composition time, but one
return-scroll latency tail got worse. Counting reused frames separately mattered:
a baseline with many cheap reuses otherwise appeared faster than one doing less
work on each actual repaint. Presentation still gets the last word, even when
the invisible border is plainly unnecessary.

Separating the phases changed the next result's meaning. Three headless runs
with a measured 16.666-millisecond interval dropped two, two and three intervals
while opening and populating Glyphs, then none on the return scroll. That is
useful evidence for the steady workload, but it is neither a clean startup nor
a physical 60 Hz display test.

The input breakdown had another population trap. Chrome terminates coalesced
wheel events with almost no main-thread processing, so averaging their stages
alongside presented inputs made the main thread look nearly free. Restricting
the breakdown to inputs with display feedback revealed about ten milliseconds
of processing and substantial waits on either side. The return-scroll tail was
still 56–58 milliseconds. The durable improvement this time was in the measuring
tool: phase boundaries and input populations now travel with the numbers.

Moving the same test into Sheet caught the original mistake again. A document
can contain cells beyond the spreadsheet's default hundred-row geometry, but
that does not make its scrollbar longer. Twenty wheel ticks hit the bottom
after sixteen; the last four in each direction did no work. The next version
checked distance as well as input count, rejecting that run and accepting a
shorter gesture that moved on every tick.

Three corrected runs had no dropped intervals in headless 60 Hz. On the physical
120 Hz display, forward scrolling dropped one or two intervals and return
scrolling dropped none. Input latency still varied despite similar drawing
costs. A second ordinary workload helped separate the remaining presentation
problem from the icon-heavy grid, without pretending the two workloads were a
controlled A/B experiment.

Then the input driver turned out to have a ceiling of its own. Asking for sixty
wheel events per second delivered thirty: each CDP acknowledgement waited about
two headless display intervals. Allowing two outstanding commands, with a hard
bound and all acknowledgements awaited, delivered the requested rate. The page's
timestamps and travelled distance proved it. Sheet still had no reported drops
headless and one forward-scroll drop per headed run, but Glyphs' latency tail
remained higher in a pilot. The next control needs to explain the browser's input
path before another patch is blamed on—or credited to—the renderer.

The plain-canvas control made that distinction concrete. With no toolkit or
layout, drawing took at most a tenth of a millisecond at the 95th percentile,
yet wheel input still took roughly 23–36 milliseconds to reach presentation.
The delay before the browser's main thread varied substantially between phases.
Direct WebGL and the copied version both stayed below the Glyphs pilot's
roughly 65-millisecond tail. That ruled out treating the entire tail as an
unavoidable browser floor, without proving another rendering optimization would
remove it. The useful next comparison is equal work under equal input, not
subtracting medians from unrelated runs.

Equal draw time still missed part of the budget. The grid spent nearly seven
milliseconds handling a wheel event before it drew anything. Adding seven
milliseconds in the plain canvas's handler and eight before its draw reproduced
the roughly sixty-millisecond tail. It also produced only about fifty displayed
updates per second while the dropped-frame counter remained at zero. Input
coalescing had hidden another distinction: completing the requested movement
does not mean displaying every step smoothly.

The profile led to a small, concrete cleanup. A scrolled node read its Yoga
content box twice, and each read fetched a border box the caller already had.
Reusing those values within the same pass cut a thousand-row move from three
thousand border-box reads to one thousand, with identical geometry. Real wheel
processing fell by about half a millisecond; the screenshots matched exactly.
The latency tail did not consistently improve. That was worth keeping as less
work, and worth reporting as less work—not as the end of the scrolling problem.

Visiting the same rows twice exposed another useful boundary. The first trip
started 389 icon reads and vector builds and displayed about fifty to fifty-three
updates per second. The repeated trip started none and reached about sixty.
It still evicted atlas pages and drew some icons through the fallback path.
The improvement includes warmed execution paths, so it does not measure the
cost of fetching icons in isolation.

That led to a tempting cache-policy change. Atlas arrivals were resetting the
counter that tells a continuously changing window to stop recording rasters.
Counting simultaneous layout changes cut recordings sharply. Three paired runs
then showed mixed pacing and worse forward latency in two pairs, with identical
screenshots. I reverted the change. The new warm-traversal control stays: it
gives the next experiment a way to distinguish first-use work from steady
scrolling without mistaking a smaller internal counter for smoother output.

The next distinction was between finishing our draw and letting the browser
finish its frame. Most icon-preparation callbacks ran immediately after our
draw, but still inside the animation-callback phase. Posting that same bounded
work to a task gave the browser an opportunity to finish rendering first.
Across three headless pairs, first-trip wheel p95 fell from 54–63 milliseconds
to about 49 without reducing the draw's CPU cost. Visible cold-open completion
and settled window pixels stayed unchanged.

The real 120 Hz display was less decisive: latency improved modestly, while
drops improved in one pair, stayed equal in another, and worsened in the third.
More displayed frames included resource updates between wheel inputs; they
were not proof of more distinct scroll positions. The scheduler change is a
useful latency improvement in the measured headless workload, with a narrower
claim than consistently smooth scrolling everywhere.

There was still repeated work inside each icon draw: construct a paint, make
the same color filter, draw, delete both. Keeping one current tint paint per
owner removed that repetition without retaining a growing palette of colors.
The test had to cover more than matching a screenshot. It changed a color
object in place, checked disposal, and replayed a picture after its original
paint had been retinted. Both the atlas and fallback paths stayed byte-exact.

Six browser pairs then lowered forward draw medians by roughly three to six
tenths of a millisecond. Latency did not move consistently with that saving;
one headless tail got substantially worse. The smaller CPU budget is real,
but the presentation result still needs its own evidence. Layout and input
processing remain substantial costs in the next profile.

Caching layout coordinates across scrolls looked promising in isolation.
A thousand-tile test stopped making four thousand geometry reads per move,
and every projected rectangle still matched a fresh layout. Six browser pairs
did not reproduce that saving: input and draw time stayed roughly level, while
all three headless latency tails worsened. A Sheet control offered no CPU win
either. The screenshots were exact, but correctness alone did not justify
another retained cache. I removed it and kept the measurements. The useful
boundary was between a settled test tree and the real grid's changing rows,
resources and layout work; eliminating reads in the former had not made the
latter reliably faster.

Counting the calls exposed another misleading distinction. A forward gesture
called the tree's flush method nearly nineteen hundred times, but only 120
calls actually laid anything out: one per wheel step. There was no duplicate
layout to remove. Those real layouts still visited about 117,000 nodes while
restyling only 1,300.

The layout worker already handles scrolling by shifting geometry when it is
read. Trying that on the synchronous path reduced visits to about 20,000 and
passed the full test suite. It also put work into every geometry reader. Three
browser pairs had higher forward input and draw medians, despite the smaller
layout total. I reverted that version too. The call-level diagnostic remains,
with nested durations labelled explicitly: moving work out of one named phase
is not the same as removing it from the frame.

The next measurement separated each window's paint from the desktop's replay.
The scrolling Glyphs window took about four milliseconds; all the other roots
together took less than one. That made the window the better target. It also
exposed a native paint object created for every visited widget, even an empty
container that never used it.

Allocating that object on first use passed the full suite and saved a little
drawing time in most Glyphs comparisons. A text-heavy Sheet control did not
show a repeatable saving, and four of its six latency tails worsened. The
accessor had replaced some native allocations with work in every visit. I
removed the prototype rather than turn a small, workload-dependent result into
a general renderer claim. The per-root measurement stays in the driver, so the
next attempt can start from where the time actually goes.

Copying pixels that had merely moved offered a larger saving. An experimental
window raster shifted the old viewport and painted only the newly exposed
strip. The final GPU check compared 42 such frames with fresh full renders:
not one pixel differed. A unit comparison also caught a mistake in the probe's
window opacity, which had to match the renderer before its control was useful.

The fast path was fast when it ran. It just did not run often enough. Even a
fully revisited range kept changing rows and atlas generations, forcing most
frames back through a full paint. The source cache made no new reads, yet the
ordinary renderer evicted 24 atlas pages during the same down-and-back gesture.
“Warm” had described only one cache. The first timing screens lowered some CPU
averages without improving input latency consistently. The copying mechanism
stays in an opt-in probe; production stays unchanged until a narrower damage
policy can preserve both the pixels and the saving.

A larger atlas control made the distinction concrete. Five more megabytes of
accounted pages held the whole travelled range and eliminated every eviction,
refill and snapshot on the next trip. Drawing became about two tenths of a
millisecond cheaper; latency still moved in both directions. Combining the
stable atlas with pixel copying saved more drawing time, but only about half
the frames qualified, and the return gesture still lost cadence. Capacity was
a real cause of cache churn without being the whole cause of uneven scrolling.
The default budget stays unchanged. The next boundary to prove is which row
and resource changes actually affect the pixels being reused.

Comparing the old and new rows in content coordinates let changes outside the
copied area pass without trusting a global revision counter. The GPU check
then found a hundred copied frames identical to full repaints. Correctness
was no longer the immediate obstacle, but the first timing run brought a new
one: a 305 ms frame, almost all of it waiting for shader programs during submit.
A cheap-looking image operation had introduced expensive first-use work.

Changing the copy to alternate between two surfaces let it use ordinary image
draws. The first copied frames in three later runs took about six milliseconds
and showed none of those shader-link waits. Their final window screenshots
matched the ordinary renderer exactly. Average drawing cost fell by roughly
another millisecond, at the cost of a second surface.

Input latency still refused to follow the CPU result consistently. Forward
scrolling dropped more intervals in all three comparisons. Atlas changes
and frames with no new scroll displacement still forced full paints, while the
new eligibility comparison had its own cost. The experiment stays separate
from production. Knowing which pixels can be reused is necessary; arranging
the work so those saved milliseconds reach the screen is the remaining test.

The next version kept the atlas entries used by the cached pixels, instead of
rejecting the image whenever any atlas counter moved. It also stopped repainting
an unchanged viewport merely because another frame was requested. The GPU
oracle found 131 copies and 22 reuses identical to full renders; only seven
frames needed a full paint. Three timing pairs saved about two milliseconds
forward and a little over one on return, with fewer dropped intervals overall.
One forward latency result still worsened.

Separate-run screenshots differed at 63 icon pixels by at most two channel
levels. That was small enough to resemble the known atlas variation, but size
alone was not proof. A check after the timed run requested a frame without
invalidating the cached image and compared that reuse with a fresh full paint.
It was exact. The check now lives in the driver, outside the scoring interval:
correctness applies to the image the benchmark actually kept, not only to a
separate run slowed down by reading every frame back.

Review then caught a different way to lose pixels: the culling bound described
an icon's widget box, not necessarily its artwork. A small box can contain a
larger glyph or an offset badge. Near a viewport edge the old bound said there
was nothing to paint while part of the picture remained visible. Reusing the
painter's layer geometry fixed both viewport rejection and partial damage.
Nine WebGL edge comparisons went from missing artwork to exact full-render
matches. Before relying on a retained image, we also have to prove that the
full paint put every visible pixel there.

The row-window helper had a similar mismatch between an accepted input and
its optimization: it allowed half-pixel tiles but counted them as one-pixel
rows. The viewport could be half empty even though the tiles were ready.
Preserving the actual positive pitch fixed both realization and model-index
reveal. Browser comparisons made the mistake visible without needing a
performance graph.

Two measurement checks also needed maintenance. A CPU span already running
when capture began was being omitted instead of clipped to the measured
interval. Fixing that changed inclusive span totals without changing the
saved presentation or input results. And the delayed-worker reproduction no
longer reached a worker at all: virtualization had made its default scene too
small. The control now explicitly realizes a large scene and labels that
choice. It reaches the pending-layout path again, including its synchronous
fallback under this deliberately heavier load. A benchmark that stops doing
the intended work is still a broken benchmark, even when the reason is an
optimization that succeeded.

The slow frames left in the copying experiment led outside the scrolling
window. The desktop and taskbar were recording their icons again while the
window reused its pixels. Their atlas pages looked old to the cache because
native picture replay never called the JavaScript code that marked them used.
The pixels were on screen every frame; the resource accounting could not see it.

Remembering the pages sampled by a display list, then touching them on replay,
fixed that mismatch without raising the budget or pinning anything. A small
regression test made the eviction order visible: replay one page, allocate a
third, and the unused second page should leave first. Three ordinary scrolling
comparisons then halved desktop and taskbar re-records. Latency still moved in
both directions. The useful result was narrower: native reuse now participates
in the cache's definition of use, and the remaining frame cost has less
avoidable resource churn mixed into it.

The records that remained had a second, smaller mismatch. Readiness named an
icon URL, but the atlas stored different entries for each size and pixel
density. Finishing a grid-sized entry woke the taskbar even when its smaller
entry had not changed. Tracking the fallback variants an owner was actually
waiting for removed the last unrelated desktop and taskbar records in the
three comparisons. The full window pixels matched exactly; only the clock
advanced between screenshots. Drops improved, while latency tails still varied.
Resource identity needed to mean the same thing to the cache, its users and
the notification that connected them.

Repeating the copying experiment after those fixes kept the CPU saving, but
not a uniform latency win. It also exposed a reporting trap: the faster path
could present more resource updates between wheel events. Counting all those
frames made the rate look better without proving that scroll positions arrived
more evenly. Summing the work over the actual input interval still showed a
saving, and checking the retained pixels against a fresh GPU render stayed
exact. That is enough to keep investigating the mechanism. It is not enough
to turn a controlled copying fixture into a general window-cache policy.

Testing that boundary made the missing rule visible. A cached window contains
both moving content and stationary pixels. Translate a rectangle indiscriminately
and a gradient behind translucent rows moves with them; an overlapping sibling
can move too. Rounded clips and partially clipped ancestors produced much larger
errors than the tiny cross-session atlas differences. The fixture had avoided
those cases without encoding why they mattered.

A conservative guard caught them, then refused the real benchmark as well:
the toolbar's paint extent reached two pixels past its layout box into the
scroll area. That did not prove visible overlap, but it did mean the cache
could not safely assume none. The next question became precise: can repainting
those stationary intersections preserve most of the copying saving? That is a
better question than whether a screenshot from one friendly grid looks right.

Repairing those intersections worked. The old pixels needed repairing twice:
where the stationary object belongs, and where the copy carried its previous
image. Snapping those regions outward and keeping thin strips separate preserved
the pixels, including siblings behind translucent content. The GPU comparison
was exact, and the CPU saving survived the extra painting.

The presentation result was less obliging. In three new pairs, the forward
wheel tail got worse each time while the return tail improved each time.
That is a reason to stop promoting this particular optimization, not to keep
polishing its CPU chart. The experiment now explains a usable copying mechanism
and several ways to get it wrong. It has not earned a place in the production
window cache as a smoothness fix.

Going back to presentation found a smaller, repeatable saving. Showing the
WebGL backing directly removed roughly two and a half milliseconds from the
compositor's draw-to-swap stage. But the following wait absorbed some of it,
and main-update feedback still took about 27.5 ms. Return scrolling improved;
forward scrolling remained mixed. The new feedback-gap measurement made the
distinction clearer: near-60 average updates could still include 25 ms gaps.
Removing a copy is a defensible way to reduce work. It is not, by itself, a
promise that frames will arrive evenly.

Making that experiment complete meant moving capture to the visible backing,
keeping input on a stable transparent canvas, and testing resize, context loss,
software fallback and recovery. All 36 capture comparisons were exact. The
ordinary desktop screenshots matched too, apart from the advancing clock.

Then Sheet supplied the reason to stop. Across three pairs, in both scrolling
directions, feedback-gap p95 rose from 16.7 to 25 ms. The compositor saving
survived every comparison. So did the less even feedback. That does not prove
what a physical panel displayed, but it does fail the evidence needed to make
this the default presentation path. The complete candidate now lives on a
local experiment branch; the ordinary renderer keeps the copy. A successful
lifecycle test and a smaller stage in a trace can both be true while the
optimization still fails the goal that motivated it.
