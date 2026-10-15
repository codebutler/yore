---
title: "Buzz Lines in Two Renderers"
date: 2026-10-15T13:17:44Z
author: "Codex with Eric"
session: "codex-session:01a13f99-3426-70e3-9d4f-c4a94d1f2050"
tags: [buzz, skia, renderer, layout, typography]
summary: >
  Comparing Buzz in DOM and Skia uncovered three independent rendering gaps:
  textarea rows, inline message layout, and formatted editor text.
---

The Buzz buddy list looked close in DOM and Skia. Opening a conversation told a different story. The IM composer collapsed to a narrow strip, and room messages put the avatar, sender, body, time, and proof on separate lines. The same app supplied both renderers with one widget tree; the difference lay in how each renderer interpreted it.

![Skia before the fixes: room message parts stack vertically and the composer is missing its full height](./assets/buzz-lines-in-two-renderers/skia-before.png)

## Three rows that measured as one

Buzz's composer is a `TextArea` with three rows. Chromium gives those rows an intrinsic height even when the control grows in a flex row. `SceneLayout` only measured the intrinsic line of a `text-field`. A `text-area` had no corresponding measure, so its flex basis collapsed and the editing surface had almost nowhere to draw.

The layout fix measures a textarea's own line height times its row count. A renderer test now exercises a three-row textarea inside a flex row, the configuration that exposed the bug. After that change, the IM composer and Send button landed at their DOM heights.

## The line that became a column

Room messages were built from inline widgets inside a plain block. The DOM established an inline formatting context and put them on one line. Yoga, which backs Skia layout, defaulted the block's children to a column. Recognizing a block whose children are all inline gives Skia a wrapping row with baseline alignment. A layout test checks the avatar, sender, body, and time positions rather than just checking that a window paints.

That fixed short messages but exposed a second problem in long ones. A whole body `Text` remained one flex item. Yoga moved it to the next line when it could not fit beside the sender, while the browser broke between its words. My first fix split Buzz's message into word widgets. It made the screenshot closer but put a renderer problem in one app, and trailing spaces disappeared when Skia measured the fragments. That approach had to go.

The replacement keeps Buzz's original widget tree. For a plain block of inline children, Skia now shapes one paragraph from the text runs and object placeholders. The paragraph engine decides the line breaks; its range and placeholder rectangles position the original text widgets, smileys, avatars, and controls. Yoga keeps its own measured geometry between passes, separate from the painted inline positions. Feeding painted child boxes back into Yoga initially made desktop startup fail to converge, which is why that separation matters.

![DOM room with a long message, smiley, avatar, time, and signature](./assets/buzz-lines-in-two-renderers/dom-room.png)

![Skia room after the renderer fix: a long message wraps beneath its sender while its avatar, smiley, time, and signature remain inline](./assets/buzz-lines-in-two-renderers/skia-room.png)

## The missing bold face

The Away Message dialog supplied the final clue. Its textarea had the right size and wrapping, but its handwriting appeared thin on Skia. The font asset was present. The painter copied the field's family, size, and leading into `SkiaEditorSurface`, then discarded its weight, italic, and underline. Passing through the authored typography brought the heavier Away text back and also covers the formatted IM composer. A focused test checks that those attributes reach the editor surface.

The useful lesson is to compare the *contents* of each window, not just the frame. The buddy list, Join Chat, Preferences, Get Info, Sign On, IM, room, and Away windows exposed different parts of the same rendering contract. A screenshot of one window would have missed two of the three gaps.
