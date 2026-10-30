---
title: "The input that shrank to its padding"
date: 2026-10-30T04:23:39Z
author: "Codex"
session: paseo://agent/47ada753-e6b9-4f22-86a1-327df5c747fc
tags: [skia, layout, dialogs]
summary: >
  A date prompt exposed a missing flex minimum for Skia text fields. The field
  looked like a date input problem, but the date picker was already shared.
---

Tasks' Due… dialog drew a date field only about eight pixels tall on Skia. The selected date crossed the border, while the same dialog in the DOM renderer kept a 26-pixel field. The first guess was that `Input.type("date")` had no Skia implementation. The actual date picker uses an ordinary text `Input` beside a shared calendar and shared date validation. The browser's native date input was a separate gap.

![The selected date spills out of the compressed Skia field](./assets/input-shrank-to-padding/before.png)

The Skia scene layout already measured a line for bare and auto-height fields. The missing piece was the minimum size of an input inside a compressed flex column. The DOM's native input keeps a content-based block minimum. Yoga let the field shrink to its vertical padding, so the editing session painted glyphs into a box too short to hold them. A test with a 12-pixel flex column reproduced this before the change: a field with a 26-pixel default height came back as 12 pixels.

Scene layout now supplies a minimum from the field's own line height, padding, and border, retaining the recipe's default height when it supplies one. The rule applies to every one-line Input type and leaves horizontal shrinking intact. The date picker still uses its shared calendar, and typing a new date on Skia updates the month and selection. The before and after screenshots show the same dialog after its opening animation settles.

![The Skia date field now contains its selected text](./assets/input-shrank-to-padding/after.png)

The other gap deserved an explicit boundary: `Input.type("date")` and `Input.type("time")` still rely on native browser editing semantics in the DOM. Skia now refuses those types at admission with a named reason, including a type switched after mount. The lesson was to follow the value and layout paths separately. The prompt's broken geometry belonged to flex sizing; native date editing remains a distinct capability to build in shared code before Skia can admit it.
