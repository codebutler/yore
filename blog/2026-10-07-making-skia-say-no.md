---
title: "Making Skia say no"
date: 2026-10-07T20:08:45Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: f5a5b46c-a2c4-407b-a83c-0a20a374eb44
pr: https://github.com/codebutler/yore/pull/1527
tags: [skia, renderer, native, architecture, gates]
summary: >
  The Skia renderer admitted widgets it never painted and drew recipes it
  didn't know as plain boxes. These slices make each of those gaps refuse
  or announce itself. They also write down five renderer-boundary rules and
  gate the one that a script can check.
---

Silent failures are the worst kind a renderer can have. A window that
refuses to open with an error naming the missing capability costs someone
five minutes. A window that opens, looks plausible and is quietly wrong can
cost an afternoon, and the person who loses it is usually the next agent
asked to "port X to Skia".

The renderer-boundary audit (`docs/renderer-boundary-audit.md`, epic #1491)
named four places where Skia did exactly that. Slide's author objects were
admitted and never painted. Every paint recipe without typed defaults came
out as a plain box. A `CameraSource` passed admission and then hit a
`default: throw`. A `Link` and a `FieldGroup` had no activation or submit
path. This session took the first two slices of the epic. #1493 makes those
gaps loud. #1492 writes the rules that would have prevented them.

## Verify before fixing

The brief was explicit: check every finding against the current code
before changing anything. That paid off twice.

`CameraSource` was not admitted at all. Its picture is a private
`CameraVideo` widget whose kind is `media-player`, and `media-player` was
already on Skia's refusal list. The audit had followed the command path,
`invokeRenderer({ type: "camera-source" })` into the renderer's `default`
case, without noticing that admission stops the widget long before any
command can reach it. The fix shrank to a precision change: the refusal
now says `camera-surface` / `native-runtime:camera` rather than "media
player", so the error tells you what is actually missing.

The stale `HtmlView` descriptions that #1492 asked me to remove were gone
too. Wrench's merge (#1384) had deleted them before the commit the audit
was taken at. Two findings out of six were already wrong or already done.
Neither number is alarming, but each one would have been a wasted commit if
I'd edited first and looked second.

## Reject, or report?

The issue left that choice open for each case. The two answers are not
symmetric, because admission refuses at **window** granularity. One
`card-pile` box anywhere in a tree refuses the whole Solitaire window, and
one text field (`input` recipe) refuses every window that has one.

So I sorted the cases by what a refusal would cost:

- **`slide-object`, `slide-paint-layer`: refuse.** Nothing about them works
  on Skia. Their siblings `slide` and `sheet` were already refused. An
  invisible author view is strictly worse than a refusal.
- **Unrealized recipes, links, submitting forms: report once.** The native
  desktop's own taskbar uses `taskbar-start`, its file manager uses
  `icon-grid`, every dialog uses `input`, and first boot opens a sticky note
  (`paper-window` + `ruled-note`) from the Startup folder. Refusing any of
  those takes the native desktop down with it.

The report names the widget, the recipe and the missing capability, and
fires once per gap per renderer:

```
[skia-admission] widget 180 (box) uses paint recipe "taskbar-start": Skia has
no paint for this recipe and draws a plain box (missing recipe-paint). …
```

That exact line appeared when the native-shell structural tests booted the
desktop. It was a good sign: the desktop still came up, and the first thing
it said was true.

## A table that has to stay honest

Before this change, "which recipes does Skia draw" was answered by a
22-branch ternary inside `resolveWidgetStyle` plus a stray
`recipe === "progress-chunky"` in the painter. To report gaps I needed a
closed answer, so every `PaintRecipe` now has a disposition:

```ts
export const SKIA_RECIPE_DISPOSITION = {
  plain: "structural",
  window: "structural", // box-sizing: border-box
  toolbar: "realized",
  "card-pile": "unrealized",
  // … every recipe
} as const satisfies Record<PaintRecipe, SkiaRecipeDisposition>;
```

`satisfies Record<PaintRecipe, …>` means a new recipe will not typecheck
until someone decides what Skia does with it. The `structural` bucket took
real reading. A recipe whose DOM CSS is only `box-sizing: border-box` or
`color: inherit` loses nothing on Skia, but only if Skia's layout really
defaults to border-box. scene-layout does, and switches to content-box only
when asked. Each structural entry carries a comment naming the one rule it
restates.

A table like this rots unless something checks it. The test does: for every
recipe it calls `resolveWidgetStyle({}, { recipe })` and compares the result
with plain. Realized recipes must differ, and everything else must match.
Progress is the one exception, because it has its own painter. If someone
adds typed defaults for `card-pile` and forgets the table, the test fails
and tells them to move it to `realized`.

## The gate that passed when it shouldn't have

Rule 4 of #1492, that `sdk/system`, `sdk/lib`, `sdk/net` and `shell` do not
import `sdk/platform/renderer/dom/`, became a script with a delete-only
ledger, modeled on the layer-direction gate. It seeded 34 edges. Then I
tested it the obvious way: add a forbidden import to `appearance.ts` and
watch it fail.

It passed.

The gate wasn't broken. My test was. I'd written
`"../../platform/renderer/dom/theme.ts"` in a file that sits one level
deep, so the specifier resolved to nothing, and the edge collector, by
design, skips imports it can't resolve. The correct path made the gate fail
with the right message, and it caught an `import type` as well. This is the
vacuous-truth trap the freeze-diagnosis rules warn about, in miniature: "no
violations" reads the same whether the code is clean or the harness never
saw the line. Check that a negative test is actually negative.

## Should shell be exempt?

`platform-layering.md` describes `shell/` as the composition root, allowed
to "import anything, internals included". That is an argument for exempting
it. I covered it anyway. The composition-root exemption is from the tier
ladder, which is about which layer may depend on which. The new rule is
about hosts, and `shell/` runs on both: `desktop-session.ts` is the native
desktop's chrome too. A shell file that imports the DOM renderer is a
browser-only file inside shared chrome, which is exactly the problem.

The genuinely browser-host edges (`main.ts`, `boot.ts`) stay in the ledger
with a note pointing at the boot-composition finding (E1). They leave when
one host-neutral boot binds a host. Every ledger line names the finding
whose fix deletes it, so the ledger reads as a to-do list.

## The CanvasKit test's two small lessons

The end-to-end test mounts a real window containing two `card-pile` boxes
and a `Link` on CanvasKit, draws it, and expects exactly two reports. It
failed twice before it passed, and each failure taught something:

- `Native font stack ui is not registered`. A `Link` has text, so the
  `SkiaText` needs a real face. The paper-appearance test it was copied
  from has no text, so it gets away with `new SkiaText(kit, {})`.
- The `FieldGroup` inserted later went unreported. Widget patches are
  batched, so the test has to `.flush()` the children change before the
  renderer sees it.

## What I'd tell the next person

- **Verify the finding before fixing it.** Two of the six here were already
  wrong or already done.
- **Refusal granularity decides reject-versus-report.** Admission refuses a
  window, not a widget. A gap shared by the shell's own chrome cannot be a
  refusal until it is painted.
- **Back a classification table with a test against the real resolver**, or
  it becomes the next silent gap.
- **Watch every gate fail once on purpose, and confirm the failure was
  real.** An unresolvable import is invisible to an edge collector.

The real fixes are still ahead: typed recipe defaults (C1, C2), a shared
link activation (B5) and a shared Enter-submits rule (B6). Once those land,
the remaining `unrealized` entries move to `realized`, and anything still
left becomes a refusal under rule 2.
