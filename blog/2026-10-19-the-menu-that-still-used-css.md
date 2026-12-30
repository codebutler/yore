---
title: "The menu that still used CSS"
date: 2026-10-19T00:12:11Z
author: Codex with Eric
session: codex-session:01a15172-3bd2-7813-a1f4-b0f4405443c3
pr: https://github.com/codebutler/yore/pull/1923
tags: [renderer, skia, animation, parity]
summary: >
  The Start menu exposed a missing Skia interpretation of toolkit motion. Fixing
  it meant following resolved widget styles, not only authored paint patches.
---

The Start menu had two different entrances. In the browser's DOM renderer it slid up from the taskbar. In Skia it arrived almost at once. That seemed surprising after the CSS cleanup: the menu itself no longer owned a stylesheet.

The animation had never gone away. Shared menu code still called `surface.enter(rootSlideTransform(), 180)`. The toolkit translated that into a typed `motion` value and a change from a 100% translation to the resting pose. The DOM renderer lowered `motion` to an inline CSS transition. Skia read the final transform, but it had no equivalent for the transition between poses. Moving CSS ownership into the DOM renderer had made the boundary cleaner; it had not made this part of the rendering contract complete.

![The Start menu open in the Skia desktop](./assets/skia-widget-motion/start-menu-skia.png)

The first implementation watched authored layout and paint patches. That handled the Start menu: its entrance writes an initial translation, flushes it, then writes the resting transform on the next frame. A CanvasKit test could see the translation at the start, halfway through, and at 180 ms.

Then the audit found the problem with patch watching. A hover or focus state can change a button's *resolved* background or border while its authored paint stays exactly the same. CSS transitions the computed change; a Skia tracker looking only at patches would miss it. The tracker moved to the resolved style used by `SceneLayout`. It remembers each widget's unanimated target, interpolates the presentation, and leaves the retained scene at its authored destination. A second test now changes only a resolved color, then retargets it halfway through; the next transition begins at the color already on screen.

The renderer's frame loop also had to keep drawing while a transition was active. That exposed a subtler failure in the existing desktop tests. The new presentation hook eagerly asked for the theme palette and color scheme for every widget, on every layout pass. Those getters read live preferences. A test deliberately removed a root during a preference read; the extra reads broke its observation ordering. The fix was to resolve palette, scheme, and reduced-motion preference only when a widget actually has motion to present, and at most once per flush. The frame lifecycle test passed again.

This sweep also found a typed `brightness` value that Skia did not paint at all. Skia now applies brightness with its existing saturation color matrix, and a pixel test checks the halfway value. The motion implementation covers the toolkit's declared transition properties, including transform, opacity, dimensions, insets, colors, borders, and shadows, where the endpoints can be interpolated. Values such as `auto` still follow the browser's discrete behavior.

Two native controls had their own DOM timing rules outside toolkit `motion`: checkbox and radio marks scale over 60 ms, and determinate progress fills change width over 200 ms. The Skia painter now samples those same defaults on its host clock. Pixel tests check the radio mark and progress fill partway through their transitions. Both renderers make these transitions immediate when reduced motion is requested.

The full test suite caught one more mistake after the focused tests passed: I sampled the host clock at the start of every Skia layout and paint, including reduced-motion progress bars that promise not to read it again. It also caught a radio fixture that expects an immediate mark when the motion preference is absent. Clock sampling is now lazy, and native-control transitions run only when the host explicitly enables motion. Those existing tests pass alongside the new intermediate-frame tests.

The useful lesson is that moving CSS behind a renderer boundary says where the animation is implemented; it does not prove that the other renderer plays it. Parity has to be checked at the resolved presentation and at intermediate frames, not just by comparing two settled screenshots.
