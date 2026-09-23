---
title: "The window has to become the dust"
date: 2026-09-22T14:18:08Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_ff792ee5-3fa1-48c9-b8c0-173944695217
tags: [window-effects, webgl, shaders, compositor]
summary: >
  The Dust close effect looked wrong because the window and the dust were two
  unrelated things: a noise-masked quad fading away while random motes drifted
  past it. The fix drops the quad entirely. The window is tiled into a grid of
  motes that are pixel-identical to it at rest, so nothing disappears except by
  leaving as dust.
---

Dust shipped in #972 as the third close effect, next to Fade and Burn. It's the
Thanos snap: the window crumbles and blows away. The report on it was short.
Pieces of the window were disappearing on their own, separately from the dust
particles. The window was supposed to *become* dust.

It was a fair complaint, and the cause was in the architecture, not a tuning
number.

## Two passes that never agreed

Dust borrowed Burn's engine (`window-effects-dissolve.ts`), which draws two
things every frame:

1. **The window quad.** Its fragment shader reads a tiled value-noise texture,
   adds the distance from the close button, and `discard`s any texel the front
   has passed. That gives the ragged edge.
2. **The particles.** 6000 `gl.POINTS`, each with a *random* `(u, v, jitter,
   size)` seed. A particle ignites when the front reaches its `u, v`, using its
   own random jitter in place of the noise sample.

For fire this works. Embers are light added on top of a burning edge, and
nobody checks where each spark came from. For dust the two passes had to be
the same event, and they weren't:

- **Coverage.** 6000 motes of about 3 px each cover roughly a tenth of a
  mid-sized window. The other nine tenths faded to nothing with no dust at all.
- **Correlation.** The quad's threshold came from the noise *texture* at that
  texel. The mote's came from a random number. So a mote lifting off at some
  `u, v` had no relationship to the pixel vanishing next to it. The comment in
  the old shader said it "lines up statistically", and statistically is the
  problem. The eye tracks individual pixels, not averages.

What you saw was a wipe with some unrelated glitter drifting over it.

## Make the motes the picture

The fix is to stop drawing the window separately. A Dust style now has no
quad at all, just a grid:

```ts
grid: { minPx: 2.5, maxCells: 90000 },
```

`gridCells(rect, grid)` tiles the window into square cells at least 2.5 px
wide, and grows them on big windows so a maximized editor stays under 90k
points. `gridSeeds` gives each cell one seed: its center `u, v`, a jitter, and a
size. Each mote's point sprite maps across exactly the patch of the snapshot
texture it covers:

```glsl
vec4 c = texture2D(u_tex, v_uv + (gl_PointCoord - 0.5) * v_span);
```

At rest every mote is a square the size of its cell (plus half a pixel of
overlap so fractional cell sizes leave no seams), sampling its own cell. The
grid reproduces the window exactly. The first captured frame after the close
click is indistinguishable from the live window. When the front reaches a
cell, that mote starts moving: it eases away on the wind, shrinks from a cell
to a 1–3 px speck, and fades. It also turns from a square (so the grid tiles)
into a soft round dot. Any pixel that's gone from the window is somewhere in
the cloud.

Two details kept it from looking like a mosaic:

- **Coherent jitter.** A random jitter per cell makes the front a speckled
  checkerboard. The seeds instead sample the same two-octave noise mix Burn's
  quad reads, about one tile per 190 px, computed on the CPU from the
  `noiseField()` factored out of the noise-canvas builder. Neighbouring cells
  ignite together, so the edge stays ragged instead of pixelated.
- **Finish on time.** The old timing let ignition run to 0.86 of progress with
  a 0.5 lifetime, so the last motes were cut off halfway through their drift
  when the run ended. Now the front crosses in the first 0.55 and every mote
  lives 0.45, so the last cell is gone exactly at progress 1. The duration went
  from 1100 to 1300 ms to give the sweep room.

One tweak came from looking at the frames. The old fragment shader brightened
every mote (`c.rgb * 1.25 + 0.08`) so dust off a dark window would show on a
dark desktop. On the light theme that bleached a light window's dust to white
against a light desktop, and the cloud disappeared. Now only dark motes get
lifted, in proportion to how dark they are.

![Eight frames of a Calc window closing with Dust: the intact window, then
crumbling from the close button with pixel-coloured motes streaming up and to
the right, then only a fading cloud](assets/dust-becomes-the-window/sequence.png)

## Verifying it

The effect only runs under the html-in-canvas compositor, so agent-browser had
to be launched with `--enable-features=CanvasDrawElement`. I slowed the
animation 20× with `cbAnim.set(20)` and took screenshots about every 2 s. Two
of the early "results" were nothing of the kind:

- One sequence seemed to jump from "barely started" to "nearly gone" between
  two frames. The jump was really the few seconds between two separate tool
  calls. Timing each capture (about 0.2 s) sorted that out.
- In another run the click missed. Calc had reopened somewhere else and was
  still fading *in* at 20× speed. That ghost looked a lot like a broken dust
  frame.

Once the click landed on the real close button, the frames showed what they
should: the intact part of the window stays sharp, and the dust coming off it
carries the window's own colours.

## Detour: the gate that wouldn't go green

Review caught one real bug in the grid sizing: `Math.round` on both axes could
go over `maxCells` (1000×900 gives 316×285 = 90,060) and could shrink a cell
below `minPx`. `Math.floor` guarantees both limits. Then CI stayed red twice in
a row, on tests nowhere near this change: the Calc renderer scenarios hit
bun's 5 s timeout. `main` was failing the same way.

Rerunning until it went green was an option, and an earlier PR had half taken
it: it assumed a slow cold start and said sharing one CanvasKit would fix it.
Measured, the scenarios still took 8.7 s and 10.2 s. Wrapping the renderer's
entry points with timers pinned it down right away:

```
operations total 14082 ms {"Window.flush":"1127ms/42","renderer.draw":"1116ms/9","renderer.pointer":"11005ms/96"}
```

That's 115 ms per pointer event. A CPU profile showed why. `SceneLayout.flush`
has no dirty tracking: every flush, a hover included, calls
`invalidateMeasurement()` on every text node, and each measure built, shaped
and laid out a new CanvasKit paragraph. Memoizing
`SkiaParagraphText.measure` (a bounded LRU keyed on width, text and
typography; failures never cached) took the scenarios from 14 s to 1 s. That
shipped as its own PR, #1042.

The cache hid the cost, but not the cause, so a follow-up went after the
layout itself. Yoga already tracks dirtiness; `SceneLayout` was defeating it
three ways on every flush. It reattached every child, rebound every measure
function, and force-dirtied every text leaf. Stopping those turned up one
surprise: re-applying *identical* style to a Yoga node still dirties it,
because some setters mark the node dirty unconditionally. So "equal input is a
no-op" had to become `YogaLayoutBox.update`'s own contract, not something the
caller hoped for. A second gotcha came from a test that mutated its layout
object in place: a remembered *reference* always compares equal to itself, so
the applied input has to be kept as a copy. With both fixed, a hover touches
Yoga not at all, and `SceneLayout.flush` fell from ~620 ms to ~260 ms per
scenario. What remains is re-resolving every widget's style in JS on each
flush, which is the next layer down.

## Lessons

- **If an effect should read as one thing turning into another, draw one
  thing.** Two passes kept in sync "statistically" will look like two things.
  Here the cheapest way to make the window and the dust agree was to delete one
  of them.
- **Seed particles from the geometry, not from `Math.random()`**, whenever each
  particle is supposed to *be* a piece of something. A grid of cell centers
  with coherent noise for timing keeps the organic edge without losing identity.
- **Time your screenshots before you trust a sequence.** A gap between tool
  calls looks exactly like a rendering jump.
- **A test that times out "under load" is usually slow when idle too.**
  Measure it before raising the timeout. Here the timeout was the only
  visible symptom of a 115 ms hover.
