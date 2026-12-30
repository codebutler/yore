---
title: "Every Repro on Both Renderers"
date: 2026-10-14T21:14:24Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1705
tags: [page, skia, native, testing, parity]
summary: >
  The goal for Page on Skia asks that every Page repro run against both the
  browser and the native desktop. Making eight old browser-only repros run
  on both found three things: the repros had stopped working in the
  browser, native refused a document the browser opens, and one check was
  a sub-pixel tie.
---

One box of the Page-on-Skia goal reads: every `docs/repros/page-*.mjs`
journey runs against the browser and the native desktop. The newer
journeys were written with both halves from the start. Eight older ones,
from before the native work, were browser-only. They cover failed opens,
exact persistence, owner retirement on quit, checkpoint ordering, keyboard
navigation, typing through the production attachment, three review
findings from #1482, and YoreLink's seed and publication.

## Making them portable

The repros were written for `agent-browser eval`. Some were anonymous async
functions, and all imported services by root-absolute URL
(`import("/sdk/system/files.ts")`), which only a browser resolves. A
relative import (`../../sdk/system/files.ts`) resolves in both the browser
and Bun, so each repro became a module exporting its probe. Where a repro
mixed model checks with DOM reads (the projection's `contenteditable`, the
focused element's tag), the model half was split out (`inspectModel`).

The browser half is now `docs/repros/page-repros-browser.ts`, a raw CDP
driver that runs every probe with trusted keys and prints one JSON object.
The native half is `scripts/native/page-repros-gpu.test.ts`, which imports
the same modules into the native desktop and sends SDL events where the
browser sends CDP ones. Its expected values are the browser's.

## What they found

**The repros didn't run in the browser any more.** Three of them replaced
the document with `surface.setHtml`, and the browser now throws "Rich text
document commands require the shared owner". Nobody had noticed because
nothing ran them. They now use `receiveHtml`, the admission the shared
owner provides that keeps the save baseline. That is what these probes
need, since they check that an edit is saved.

**Native refused a document the browser opens.** The persistence repro
opens `<P title='source quoting'>Unchanged &amp; exact</P>`. The shared
sanitizer only removes dangerous tags and attributes, so `title` survives
into Page's tree, and the browser opens the document and shows the title as
a tooltip. The native profile refused it by name ("Native rich document
attribute is not implemented: title"), so a document the browser opens
wasn't openable natively.

The first draft of the fix was a list of "inert" attributes, `class` and
`data-` included, until the profile's own test turned out to refuse
`<p class="custom">` on purpose. In the DOM a class isn't inert: a
document holding `class="px-icon px-computer"` would paint a toolkit icon,
and `data-yore-*` or an `id` can match toolkit rules the same way. The set
the native profile now carries is just `title`, `lang` and `translate`.
Paste still drops them, and Skia doesn't show `title`'s tooltip, which is
recorded as a gap.

**A sub-pixel tie.** Navigation started after "fi" and pressed Shift+Down.
The browser landed after "s" on the next line and native after "se". The
caret's x fell 3.6 px from one boundary and 3.5 px from the other, so the
two text engines broke a tie less than a tenth of a pixel wide differently.
That doesn't tell us anything about parity, so the journey now starts after
"fir", where the nearest boundary below is clear, and both land on the same
offset.

## Lessons

- **A repro nobody runs gets stale.** Running the old journeys on the
  second renderer showed they no longer ran on the first one either.
- **"Inert" depends on the renderer.** An attribute that does nothing in
  Skia may still match a stylesheet in the DOM. The shorter list is the
  honest one.
- **Don't test parity at a tie.** When two engines disagree by less than
  their documented tolerance, move the probe to a place where the answer
  isn't close.
