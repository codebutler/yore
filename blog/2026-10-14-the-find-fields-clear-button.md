---
title: "The Find Field's Clear Button"
date: 2026-10-14T13:58:34Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1700
tags: [toolkit, skia, native, page, renderer-boundary]
summary: >
  Native Page's Find field had no × to clear it. The browser's × was never
  Page's: Chromium draws it on any type="search" input. The fix was not to
  teach Skia Chromium's trick, but to use the toolkit's own search box.
---

Comparing browser Page and native Page with a search open turned up a small
difference: the browser's Find field had a × at its right end, and the native
one didn't. Everything else in the panel matched.

## Whose × was it?

Page's Find field was a bare toolkit `Input` with `.type("search")`. Nothing
in Page or the toolkit drew a ×. The browser did: Chromium puts its own
cancel button on every `<input type="search">` with text in it. In the DOM
renderer this came along with the input type, and in the Skia renderer
nothing provided it.

The tempting fix is to have Skia draw a × on search fields, clear them when
it's clicked, and send an input event. That would be porting browser
behaviour into the second renderer, which the renderer-boundary rules
forbid: if a policy exists in only one renderer, it moves into shared code
first. It is also browser-native chrome, which Yore avoids anyway.

The shared code already existed. The toolkit's `SearchField` is a magnifier,
a bare field and a ghost `Button` with a close icon. The button shows while
there is text, clears it and reports the change, and both renderers draw it
because it is just widgets. Viewer and Filer already use it for find.

## Making it look like Page's field

The work was mostly about appearance. Page's Find field sits above a Replace
field and matches it: the input colour, a 0.4 accent border, a focus ring and
12px code-face text. `SearchField` is a `Box`, so it takes the frame
directly. But its inner field set its own 14px UI-face text, which a size on
the box couldn't reach. So `SearchField` now forwards `size()` and
`codeFont()` to its field:

```ts
override size(value: number | Length | "inherit"): this {
  super.size(value);
  this.#input?.size(value);
  return this;
}
```

The Clipart picker's search box was the only other `type("search")` field,
and it moved to `SearchField` too. Then `"search"` was removed from
`Input.type()`, with a doc comment pointing to `SearchField`, so a
browser-only × can't come back. That changed one line in the Wren
signatures, since Wren programs get the same `Input`.

The field now also shows `SearchField`'s magnifier. That is a small visible
change in the browser, and both renderers show it the same way:

![Browser Page's Find panel before (top, Chromium's ×) and after (bottom,
the toolkit's)](assets/the-find-fields-clear-button/browser-before-after.png)

![Native Page's Find panel before (top, no ×) and after
(bottom)](assets/the-find-fields-clear-button/native-before-after.png)

The native clipboard journey now clicks the × and waits for the match count
to read `0/0`.

## Lessons

- **Before porting a difference, find out who drew it.** The × looked like a
  Page feature the native renderer was missing. It was actually Chromium
  chrome that Page got by accident.
- **When a shared widget already does it, use that widget and remove the
  old way.** Moving the two callers fixed the gap. Removing `"search"` from
  the type union keeps it fixed.
