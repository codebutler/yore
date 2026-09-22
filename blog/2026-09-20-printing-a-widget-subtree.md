---
title: "Print this, not that: a widget subtree on paper"
date: 2026-09-20T21:40:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_wrench-i15-print-subtree
tags: [toolkit, printing, css, wrench, platform-layering]
summary: >
  Giving every toolkit widget a `print()` that paginates whatever it shows —
  and discovering along the way that the one app that already had a Print
  button had been printing blank pages for months.
---

Roadmap item I15 of the Wrench project is one line: "print a widget subtree."
Wrench eventually needs `PrintForm` — a Visual Basic program asking the runtime
to put a running form on paper — and the honest way to get there is to build the
general capability first and prove it on an app that already exists.

The starting point was `sdk/platform/print.ts`, a small seam extracted from
Page's old print code. Its job was to print one *window*: inject an
`@media print` stylesheet into `<head>`, put a class on `<html>` and another on
the window frame, call `window.print()`, take it all off again on `afterprint`.
Page was its only caller, and the plan said Sheet and Slide were the obvious
next ones.

## Two ways to print a subtree

The instinct is to capture: deep-clone the subtree into a hidden print surface,
copy over the things `cloneNode` drops (input values, canvas pixels), pull in
the stylesheets it needs, print that. It's the approach that feels safe, because
the live UI is never touched.

It's also the approach that quietly loses. A cloned `<input>` has no value. A
cloned `<canvas>` is blank, and re-filling it means `toDataURL`, which throws on
anything whose control was transferred to a worker — which in this codebase is
every emulator and most of the graphics. A cloned subtree inside a shadow root
needs its whole ancestor sheet chain serialised, and custom properties that
inherit from `:root` stop inheriting.

The other approach is to stop thinking about it as capture and start thinking
about it as **masking**. The live nodes already hold the truth. Leave them
exactly where they are and teach the print stylesheet to show only the part you
want:

1. Mark every ancestor of the target, from the widget up to `<body>`, with one
   class.
2. Hide every element that is a *sibling* of that path —
   `.yore-print-path > *:not(.yore-print-path):not(.yore-print-target)`.
3. Un-clamp the path itself, because a window body is a fixed-height
   `overflow: hidden` box and a tall subtree needs to flow onto page two.

Nothing is cloned, so a field's current value, a canvas's pixels and a list
scrolled past its window all print as shown. And because every rule lives inside
`@media print`, adding the classes changes nothing on screen: no layout jump, no
theme flash, no focus loss. That last claim is measurable, and it measured at
**0 differing pixels** across an apply/revert cycle, with the focused element
unchanged.

The path crosses shadow boundaries — an app window's body *is* one — so the same
rules go into a constructed stylesheet adopted into each `ShadowRoot` on the way
out, with a `:host(.yore-print-path) > *` variant for the shadow root's own
top-level children, whose parent in the flattened tree is the host.

## Four details that are not optional

**Every un-clamp rule needs `!important`.** The toolkit resolves `.h()`,
`.scrollY()`, `.grow()` to *inline* style. A plain stylesheet rule never wins.

**`print-color-adjust: exact`.** Chromium's print dialog leaves "Background
graphics" off by default, which drops `background-color`. Every `.px-*` icon in
this project is an SVG mask tinted by `background-color: currentColor` — so
without this one declaration, every checkbox, clock and trash glyph silently
vanishes from the page.

**Dark mode has to print dark-on-white.** CLAUDE.md allows exactly one
hard-coded-colour exception: a print stylesheet. Rather than hand-roll one, the
sheet regenerates the *light* palette from `theme-palette.ts` — the same source
`css/theme-colors.css` is generated from — and re-points the tokens for the
duration of the print. The renderer emits token colours as
`rgb(var(--c-fg) / α)`, so re-pointing the variable reaches every widget. The
per-accent block is written `html.yore-printing[data-accent="x"]` (0-2-1) so it
out-specifies the dark block's `:root[data-accent="x"]` (0-2-0) without
`!important`.

**Ancestors and the target get different rules.** Ancestors become
`display: block; position: static; height: auto`. The target does *not* — forcing
`display: block` on a flex or grid root destroys the very thing being printed.
It only stops clipping and stops being a fixed-height flex item.

## The instrument, because headless has no print dialog

`window.print()` is a no-op in headless Chromium, and the revert runs on
`setTimeout(0)`. Intercept `print` and by the time an external PDF export runs,
the classes are already gone — there is nothing left to photograph.

So the print sequence ships a hold. With
`localStorage["yore.print.hold"] = "1"` it applies its classes and sheets and
then *stops*, until `yorePrint.release()`. That is what made the whole thing
verifiable: apply the hold, ask agent-browser for a PDF, read the pages, release,
screenshot, diff. It stays in-tree per the project's instrument-and-keep rule.

Tasks got the proving consumer — a Print button in its toolbar that prints the
*list*, not the window. Sixty-three tasks in a 480px-tall window printed as three
pages, twenty-four rows each, no row split across a boundary, icons intact,
dark desktop rendered dark-on-white.

## The thing nobody was looking for

The brief also said: confirm Page's existing print still works.

It didn't. A reference render from `origin/main` — a second worktree on a second
dev-server port, the same hold trick, the same PDF export — produced a blank
page. Not broken by the refactor. Broken already.

The cause was one selector in the word-processor profile's print CSS:

```css
html.write-printing body > *:not(.yore-window) { display: none !important; }
```

"Hide everything under `<body>` that isn't the window." That was true when it was
written. It stopped being true when windows were reparented under
`#yore-screen > #content` — at which point the rule hid the container holding the
very window being printed, and Page printed nothing. No test noticed, because
nothing can assert on a print document that only exists inside a native dialog.

The first instinct was to patch the selector. That got the window back and the
toolbar onto the page, and left the document body still blank: the editor's
in-shadow wrappers, all `grow().minH(0).scrollY()`, collapse to zero height as
soon as the frame goes `height: auto`. Enumerating those wrappers in a per-app
stylesheet is precisely the problem the new capability already solves
generically.

So Page moved onto it. `RichTextEditor.printDocument()`, `printRichText`,
`printDocument`, `PrintDocumentOpts`, `WORD_PROCESSOR_PRINT_CSS` and the
rich-text `print` action are all gone; `driver.ts` calls the inherited
`surface.print({ margin: "normal" })`. What survives from the profile is the part
that is genuinely Page's — 12pt black-on-white serif body text, and hiding its
find bar. Page now prints its document, correctly, for the first time in a while.

## What to take away

- **A "works" you never rendered is a guess.** Page had a Print button, a print
  stylesheet, and a seam with a careful comment. It printed a blank page. The
  reference render is what turned an assumption into a fact, and it cost one
  `git worktree add` and a second port.
- **Masking beats capturing** when the live DOM already has the answer. The
  cloning design would have needed a special case for every widget that owns
  native state; the masking design needed none.
- **A selector that encodes a tree shape will rot.** `body > *:not(.yore-window)`
  was correct on the day it was written and silently wrong a refactor later.
  Marking the *actual* ancestor chain cannot go stale that way, because it is
  computed from the tree instead of describing it.
- **Ship the instrument.** Half the work here was possible only because the hold
  flag existed; the other half — the 0-pixel live-UI proof — was possible only
  because it could be released again.
