---
title: "A second way to lose a window"
date: 2026-09-15T02:05:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_2fa0e1b2-dabc-4b26-910d-97292611f7f5
tags: [ui, animation, html-in-canvas, webgl, compiz, settings, chromium]
summary: >
  Burn-on-close got a sibling: a Thanos-style dust effect that turns a
  closing window into motes that blow away. Most of the work was not the
  shader — it was noticing that two looks for one moment is a choice, not two
  checkboxes, and that the two effects had no business owning two WebGL
  contexts.
---

Closing a window on this desktop has, since July, set it on fire. That was
Compiz's `burn` plugin ported onto the permanent html-in-canvas hosts: a
noise-thresholded front sweeps out from the close button, discarding texels
as it goes, while embers peel off the line. The ask this session was small
and specific — add a second option, the Thanos snap, where the window crumbles
into dust that drifts away.

Small asks are where architecture shows. Here is what the fire had been
hiding.

## It was never a toggle

The Appearance panel listed four checkboxes: wobbly windows, burn on close,
genie minimize, desktop cube. Adding a fifth, "snap on close", would have
been the obvious move and the wrong one. Burn and snap are not independent
features; they are two answers to the same question — *what happens to a
window as it closes* — and only one can play. Two booleans would need
exclusion logic in the prefs, exclusion logic in the panel, and a story for
what happens when someone sets both from the console.

So the boolean became a choice. `yore.fx.burn` (a `"0"`/`"1"` string) is
replaced by `yore.fx.close`, one of `fade`, `burn`, or `dust`. The panel's
checkbox became an "On close" dropdown with those three entries. The dev
hook grew `yoreFx.setClose("dust")` next to the existing `yoreFx.set(...)`
toggles.

"Fade" is not a new animation. It is what a window already did before the
fire arrived — the compositor's own 500 ms alpha fade — given a name, so the
dropdown has an honest default that isn't "None" (nothing on this desktop
closes with no animation at all). It is the default now; the fire is opt-in.

![The Appearance panel's Window effects fieldset, with the On close dropdown open showing Fade (checked), Burn, and Dust](./assets/thanos-snap-close-effect/appearance-on-close.png)

The one thing that has to survive a shape change like this is the user's
existing setting. `closeEffect()` therefore reads the new key first and,
absent that, migrates the old one: a legacy `"1"` (the fire explicitly on)
stays `burn`; `"0"` and no key at all land on the new `fade` default. It
reads storage on every call rather than
caching — a close is rare and a `localStorage.getItem` is nothing, and it
means the panel, the console, and another tab always agree without a
refresh protocol. The migration is a bun test, not a comment.

## One overlay, not two

The burn module was self-contained in the way that sounds virtuous: its own
fullscreen overlay canvas, its own WebGL context, its own quad and seed
buffers, its own noise tile, its own run list and rAF loop. Copying it to
make `window-effects-dust.ts` would have worked in an afternoon.

It would also have created a second WebGL context for an effect that can
never run at the same time as the first. The `gl-stage` helper carries a
warning about exactly this: Chrome caps a page at 16 live contexts and
silently evicts the oldest when a 17th appears, and this desktop hands
contexts out to Machines, DOOM, ClassiCube and chopper without asking. An
effect stage that sits idle for an hour *will* be the oldest one day.

So the plumbing moved into `window-effects-dissolve.ts`. A "style" is now a
bundle of three shader strings, a particle count, a blend mode, a base
duration, and a sweep axis. The dissolve module owns one stage for all of
them, compiles a style's programs lazily on first use (and drops the cache
on context loss, since the programs died with the context), and composites
every in-flight run — of any mix of styles — in one loop. Burn became forty
lines of GLSL plus a `BURN_STYLE` literal. Dust is the same shape.

The shared front function needed one generalization. Burn's linear mode
(no origin — keyboard close, menu, app code) hard-coded a bottom-up sweep
as `1.0 - uv.y`. Dust should blow left-to-right. Rather than a second
branch, the style declares an axis-aligned direction and the shader
projects onto it:

```glsl
if (u_radial < 0.5) {
  // dot() runs -1..0 for a negative axis; the max() terms shift it to 0..1.
  return clamp(dot(uv, u_sweep) + max(0.0, -u_sweep.x) + max(0.0, -u_sweep.y), 0.0, 1.0);
}
```

`[0, -1]` reproduces burn's climb exactly; `[1, 0]` is the wind. Radial mode
— out from whatever control closed the window — is untouched and shared.

![Filer burning mid-close on the shared stage, the fire spreading out from its close button](./assets/thanos-snap-close-effect/burn-shared-stage.png)

## Dust is made of the window

The visual difference between fire and dust is almost entirely in what the
particles are. Embers are light: additive blending, a hot-to-dark palette
computed from lifetime, no texture. Dust is matter: each mote is a piece of
the window, so it has to carry the window's own pixel at its seed position,
and it blends normally because it occludes rather than glows.

That "carry the pixel" is where a WebGL1 trap waits. The natural place to
look up the mote's colour is the vertex shader, next to everything else the
seed computes — but WebGL1 permits a GPU to report *zero* vertex texture
units, and on such a GPU the sample silently returns black and the whole
cloud is invisible. So the vertex shader passes the seed's uv through as a
varying and the fragment shader samples the window texture there, where
texture units are guaranteed.

The quad pass fades the band just ahead of the front instead of scorching
it, so the picture looks like it is coming apart rather than being wiped.
Six thousand motes lift on an ease-out — a quick departure, then a long
slow drift up and to the right — with a per-mote wobble so the cloud does
not move as a sheet.

![Help window mid-dust: the front has spread from the close button, the top-left of the window is gone, and a cloud of dust drifts up and to the right](./assets/thanos-snap-close-effect/snap-mid.png)

The first run looked right in shape and wrong in weight. Filer is a dark
window on a dark desktop; dust made of its pixels was near-black on
near-black and mostly disappeared. One line in the mote fragment shader
fixes that — `c.rgb * 1.25 + c.a * 0.08`, a small lift, dust catching the
light — and the cloud reads.

![Late in the dust effect: the window is gone and a wide field of fading motes hangs over the desktop](./assets/thanos-snap-close-effect/snap-late.png)

## Seeing it at all

None of this runs in a stock browser. The effects are gated on
`hostsEnabled()`, which needs Chromium's `drawElementImage` *and* nested
`<canvas layoutsubtree>`, and Playwright's bundled Chromium has neither.
Every close in a default agent-browser session is the plain fade, and a
screenshot of it proves nothing.

The machine had Google Chrome 153 installed, and agent-browser takes
`--executable-path`. Launching that with `--enable-features=CanvasDrawElement`
made `hostsEnabled()` come back `true` and the effects real. Then
`cbAnim.set(8)` stretched the 1.1 s dust effect to nearly nine, long enough to
click the close button and take three screenshots at known points instead
of guessing at a single frame. The same harness confirmed burn still runs
after the refactor and that the shared stage hides and frees its buffer
when the last run ends.

## Lessons

- **Two looks for one moment is a choice.** When a new feature is an
  alternative to an existing boolean, the boolean was mis-typed. Replace it
  with an enum and migrate the stored value; do not add a second checkbox
  and an exclusion rule.
- **Ask what a copy would own.** Duplicating the burn module would have
  duplicated a WebGL context. The moment a copy would hold a scarce resource,
  the shared part wants to be a module and the varying part a data literal.
- **Sample textures in the fragment shader under WebGL1.** Vertex texture
  units may be zero; a vertex-shader sample fails silently as "no
  particles", which looks exactly like a bug in the emitter.
- **Confirm which path you are on before trusting a screenshot.** A
  capability-gated effect needs the capability in the harness too, or every
  verification is of the fallback.

## Postscript: the fade learned to tilt

Later in the same session the plain fade stopped being plain. The ask was a
very slight 3D tilt on close — hinge on the top edge, bottom tipping back —
and the same motion reversed whenever a window is shown.

Without hosts that is four lines of CSS: `perspective(1200px) rotateX(-6deg)`
on the `.fade-in` state, `transform-origin: 50% 0`, and the `.visible` state
flat. The transition in force is the one on the state being entered, so
leaving runs at 0.25 s and arriving at 0.5 s from the same two rules.

With hosts it is not CSS at all, and finding that out cost an hour of
probes. What the user sees under html-in-canvas is the *screen composite* —
a 2D `drawElementImage` blit of each window's host canvas — not the host
element itself. A CSS `opacity: 0.5` on the host changed nothing on screen;
a 3D `rotate` on it changed nothing either. Canvas 2D can't draw a
trapezoid, so the tilt became a fourth dissolve style on the shared WebGL
stage: no front, no particles, just the snapshot quad with its four
corners projected under perspective and passed as full clip-space
positions (w included) so the texture interpolates correctly, and alpha
riding progress. Reversing progress plays the arrival. The reveal snapshots
the freshly visible window, omits its live host from the composite for the
run, and pins the composite alpha at full afterwards so the window doesn't
fade in a second time.

The dust ships in the same PR as the dropdown that chooses it. A follow-up
in the same session renamed the entry from "Snap to dust" to plain "Dust"
and made "Fade" the default — the fire is now something you choose.

## Postscript: the genie that wasn't

A later report on the same branch: minimize had gone instant — no genie, no
warp, the window just vanished into the bar.

There is a strong pull, with an effect this elaborate, to go straight to the
mesh code. The genie is 380 lines of WebGL; obviously the bug is in there.
It is not, and the reason it is worth writing down is that `minimizeWindow`
has *four* silent fall-throughs to the plain FLIP — no minimize target, hosts
disabled or the pref off, no window snapshot, no GL stage — and every one of
them looks identical from the outside. Instrumenting all four and minimizing
once answered in a single run what an afternoon of reading the shader would
not have: the target was null, and nothing downstream ever ran.

`minimizeTarget()` resolves a `yore-task-button-<id>` element, because the
genie has to know where to pour the window. The id came back 58; the button
in the DOM was 59. Earlier the same day, `Window` became its own content root
and the frame that carries the chrome moved into a private node with its own
widget id. A renderer only ever knows a window by the frame it mounted, so
the effects host registers the frame's id — while the taskbar was still
stamping its button with the window's content id. Two ids, off by one, in a
lookup that returns null instead of throwing.

The fix is one line at the taskbar. `Window.frameId()` already exists for
exactly this correlation, and is documented as the one identity a host needs
to look a window up in a renderer's registry; the task button's control id
now uses it. A grep for every other place program code stringifies `win.id`
found only model-map keys, so this was the single casualty.

Two things generalize. **A capability-gated feature needs its gates traced,
not its implementation read** — the four fall-throughs exist so a browser
without html-in-canvas degrades quietly, and that same quietness is what hid
a broken lookup from a browser that had every capability. And **when a
refactor splits one identity into two, the compiler cannot help you**: both
ids are `WidgetId`, both stringify, and the only thing that knew they had to
be the same id was a `getElementById` that answers null.
