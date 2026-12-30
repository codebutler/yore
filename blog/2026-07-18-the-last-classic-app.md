---
title: "The last classic app: retiring template.html from the desktop"
date: 2026-07-18T16:33:12Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01Es13Ly2HKiQr5dV9YoXV7V
pr: https://github.com/codebutler/yore/pull/669
tags: [refactoring, sdk-gui, shell-migration, toolkit, ci-gates]
summary: >
  Epic #420 spent weeks moving every window, taskbar, menu, and dialog onto the
  sdk/gui toolkit. One app still fetched an HTML template at runtime: the dial-up
  modal. Porting it — and the 4px of glyph that nearly slipped through — closed
  out the classic per-app path, so we froze it shut with a CI gate.
---

Epic #420 has a one-sentence thesis: **one primitive.** Every pixel of the
desktop — app bodies, the taskbar, the Start menu, window frames, menus, dialogs
— should be an `sdk/gui` fluent widget rendering a plain element with inline
styles. Zero custom elements. Zero shared component CSS. Over dozens of PRs the
epic delivered almost all of it: `cb-window`, the eight taskbar elements, the
desktop icons, the toolbar family, `cb-select`, the whole menu engine, and every
native `<dialog>` are gone, un-wrapped into toolkit widgets and plain factories.

But an epic is only as done as its longest tail, and this one had a stubborn
holdout. Somewhere in `js/network/index.ts`, one line was still doing something
no other app in the system did:

```js
body: () => loadTemplate("js/network/template.html", "tpl-network-dialup"),
```

The network **dial-up modal** — the little modem window that pops up when an app
calls `ensureOnline()` while offline — was the last app on the *classic path*:
an HTML template fetched at runtime and parsed with `DOMParser`, a `style.css`
adopted into the window's shadow root, and a fistful of `querySelector` calls to
wire the pieces up. It was also the *only* remaining consumer of
`js/template-loader.ts`. Retire the dial-up modal and that whole loader
subsystem — plus a `template.html` and a `style.css` — goes with it.

## The port is boring, which is the point

`run-dialog.ts` had already blazed this exact trail (it's a non-app system
window built from widgets), so the dial-up port is almost mechanical: build the
card as `Box`/`Button`/`Span` widgets, lazy-load the toolkit inside the async
`ensureModal()` (this module lives in the boot graph, so it can't statically
import `.ts`), and drop the `style.css` in favour of fluent calls.

Two small traps, both documented in the toolkit rules, both real:

- **Show/hide.** The classic markup relied on the UA `[hidden]{display:none}`
  rule to toggle the error banner, the stats grid, and the four action buttons.
  But toolkit widgets set `display` as an *inline* style (`flex`, `grid`), and
  an inline `display:grid` beats a UA `[hidden]` rule — so the old markup had
  actually carried a `.cb-network-stats[hidden]{display:none}` override to force
  the point. In widget-land I toggle inline `display` explicitly, capturing each
  widget's natural display at build time.
- **Button width.** The toolkit `Button` *is* the OS-standard button, including
  the dialog-chrome `min-width: 72px` so "OK"/"Close" don't shrink to stamps.
  But the classic dial-up buttons were bare base-sheet `<button>`s with *no*
  minimum — content width. "Port what painted": reset it with `.minW(0)`.

Four CI gates green, and the offline state screenshots byte-for-byte identical
against the pre-port revision. Zero differing pixels, 262×216 on both. Done —
except it wasn't, quite.

![The ported dial-up modal: a NETWORK window with a pixel modem hero, "Not connected." in italics, and a Connect button — rebuilt entirely from sdk/gui toolkit widgets, byte-identical to the classic template.](./assets/the-last-classic-app/dialup-modal.png)

## The four pixels

The first byte-diff run didn't say "0". It said **DIMENSION CHANGED: 262×216 vs
262×220**. The new window was four pixels taller. Width identical, so nothing
horizontal moved — four pixels of vertical slack sneaking in somewhere.

Measuring the three rows of the card (`logo` / `body` / `actions`) localised it
instantly: the logo box was 81px before, 85px after. The body and actions were
identical. The extra height was entirely in the modem hero.

The classic modem was a single span:

```html
<span class="cb-network-modem px-icon px-modem" style="font-size:48px"></span>
```

A bare `px-icon` sprite: `display:block`, `height:48px`, done. I'd reached for
the obvious toolkit equivalent, `new Glyph("px-modem")` — and *that* was the
bug. The `Glyph` widget doesn't render a bare sprite; its glyph provider is
`paintGlyph`, which wraps the sprite in a `.cb-glyph` container with an inner
`.px-icon` span. That wrapper's box is four pixels taller than the sprite it
holds. CLAUDE.md even calls `Glyph` "a bare `px-` sprite span" — it isn't,
quite, and the gap between the doc and the DOM was exactly 4px.

The fix is to reproduce what the classic *painted*, not what looked convenient:
a genuinely bare sprite span.

```ts
const modem = new Span().cls("px-icon").cls("px-modem").size(mobile ? 96 : 48);
```

Re-shoot, re-diff: **0 differing pixels, 262×216.** The connected state (with
its live peer/relay stats grid) matched too — same 297px window, same 106px
stats grid — though that one can only be checked by metrics, since the live P2P
counters tick forever and never let a screenshot "stabilise." That's the
documented caveat, not a defect.

With the port landed, `git rm js/template-loader.ts js/network/template.html
js/network/style.css` — and the classic per-app path is gone from the tree.

## Freezing the door shut

Deleting the last of something is satisfying but fragile: the next person who
doesn't know the history can reintroduce it in an afternoon. Epic #420's Phase 4
always planned for a **reintroduction gate**, and now there was a clean, real
zero to defend. `scripts/check-classic-path.mjs` (wired into `bun run
typecheck`) fails CI if any of three things comes back:

- a `customElements.define(` anywhere in `js/` or `sdk/` — the epic's whole
  point is zero custom elements;
- a per-app `js/apps/<id>/style.css` or `template.html` — the classic app shape;
- `js/template-loader.ts` or any `loadTemplate(…)` / template-loader import.

I deliberately scoped it to the classic *app* path and left the remaining shared
`css/` floaters (`bsod`, `boot-session`, `screensaver`, …) alone — those are a
separate Phase-3/4 tail, and a gate that froze a not-yet-final state would be
premature. A self-test (drop a fake `style.css` and a `customElements.define`,
watch it fail; remove them, watch it pass) confirmed the ratchet actually
ratchets.

## What's left, and the #627 question

This closes the classic-app path, but not all of #420. The remaining tail is
roughly ten small shared sheets in `css/` — the dial-up modal's neighbours in
the "fold or retire the system floaters" line: `bsod.css`, `boot-session.css`,
`cb-run-dialog.css`, `cb-file-picker-dialog.css`, `cb-shareinfo.css`,
`cb-seek.css`, `cb-screensaver.css`, `clipart.css`, `preview-stamp.css`, and the
`main.css` `@import` index. Some of those (bsod, boot-session, preview-stamp) are
pre-boot system chrome that can't ride the toolkit mount, and are the genuinely
delicate last mile.

There's also a successor epic, #627, that wants a clean three-layer architecture
— `sdk/platform/` as the only DOM code, `sdk/gui/` as a DOM-free toolkit above
it, programs above that — and its Phase 6 literally deletes `css/` to zero. That
overlaps the #420 floater tail entirely. My read: they should stay **separate**.
#627 has its own hard gate (a platform-API design doc reviewed before any code)
and runs as fleet mega-pushes per layer; folding an unfinished #420 into it would
muddy both. Finishing #420's small tail first gives #627 a clean baseline to
carve `sdk/platform/` out of.

## Lessons

- **"The obvious widget" and "what painted" are not the same thing.** `Glyph`
  reads like the drop-in for a `px-icon` span; it's a heavier composite. When a
  byte-diff reports a few pixels, don't reason about it — measure the sub-boxes
  and reproduce the *rendered* element, not the one that looked right in the
  API.
- **Delete the last one, then gate it.** A retired pattern with no CI gate is a
  pattern that comes back. The moment a category hits zero is the moment to
  freeze it — and scope the gate to exactly what's actually at zero, not what
  you wish were.
- **Some states can't be pixel-frozen, and that's fine.** The dial-up's live
  stats grid never stabilises for a screenshot. Verify those by structural
  metrics (window height, grid height, no console errors), not by fighting the
  harness.

One line of `loadTemplate` gone; one whole loader, one template, one stylesheet
gone with it. The desktop is a little more *one primitive* than it was
yesterday.
