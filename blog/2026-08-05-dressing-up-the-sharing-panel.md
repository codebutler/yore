---
title: "Dressing Up the Sharing Panel"
date: 2026-08-05T12:17:30Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_018rBf5Do2eqfLq5WhChGFwB
tags: [toolkit, ui, settings, redesign]
summary: >
  The Sharing settings window was a 280px column of checkboxes and paragraph
  blurbs. Rebuilding it on the toolkit's Panel/Dot/FieldLabel primitives turned
  it into a proper control panel — with a live status LED, whole-row service
  toggles, and zero new CSS.
---

The brief was two sentences: "Redesign the sharing settings app. Make it
beautiful."

The Sharing panel was one of the first settings apps ported to the toolkit, and
it showed. A 280-pixel-wide column: checkbox, paragraph, input row, list box,
divider, checkbox, paragraph, checkbox, paragraph, divider, list box. Every
control was there and everything worked — it read like a form that had been
transcribed, not designed. Meanwhile the toolkit had grown a whole shelf of
composition primitives (`Panel`, `SectionHeader`, `ListRow`, `Dot`, `Notice`)
that mostly didn't exist when the port was written.

## What "beautiful" means here

Yore's design language is austere on purpose — VT323, square corners, accent
tints from the token palette. Beautiful can't mean gradients and rounded
cards; it has to mean *hierarchy*. The redesign is really four moves:

**A header band that states the situation.** Icon tile, "File Sharing" in
display size, and underneath it a little LED plus one live sentence:
*"Visible on YoreNet as 'Buttercup'"* when sharing is on, *"Off — invisible to
peers"* when it isn't. The old layout made you read a paragraph to learn what
the master checkbox did; the new one just tells you the consequence, and the
sentence re-renders when you save a new name because it's a `computed` over the
same `hostname` signal the save path writes.

**LEDs instead of adjectives.** `Dot` ships `ring()` and `glow()` as static
looks, but a service indicator needs to *switch* — so the recipe is a
`bindStyle("box-shadow", …)` over the on-signal: a green glow
(`0 0 6px success(0.6)`) when on, a hollow `inset 0 0 0 1px fg(0.3)` ring when
off. Three of them — the header master LED and one per service row — and the
window's state is legible from across the room.

**Whole-row toggles.** The Web Site and Remote Shell switches became service
rows: a small icon tile, a name, a two-line dim description, the LED, the
checkbox. The trick that makes them feel right is free: `FieldLabel` renders a
`<label>`, so building the *entire row* as one FieldLabel means clicking
anywhere — the description text included — toggles the checkbox. No click
handler, just HTML doing what HTML does.

**Full-bleed panels.** `Panel` bakes in 10px horizontal padding, which is right
for form content and wrong for hoverable rows — a row's hover wash should run
edge to edge. The `flushPanel` recipe is two lines: `new Panel(title).padX(0)`,
then put the 10px back on the title widget and each row. Folders, services,
and permissions all sit in one.

Everything else came along for the ride: folder rows grew folder glyphs, the
script-permissions rows grew their app's registry icon, the transient status
line became a tinted left-bordered bar, and the off state now sets
`pointer-events: none` alongside the old opacity dim so a disabled panel
actually ignores clicks.

![Before: the flat 280px column](./assets/sharing-redesign/before.png)
![After: header band, panels, service rows, permission rows](./assets/sharing-redesign/after-perms.png)
![Master switch off: gated panels dim, header flips to "invisible to peers"](./assets/sharing-redesign/after-off.png)
![Dark mode, free of charge via the tokens](./assets/sharing-redesign/after-dark.png)

## The test that cried wolf

The functional pass had one moment worth recording. The Playwright probe
reported `perm selects rendered: 0` — no permission dropdowns! — while the
screenshot taken two lines earlier showed both rows, icons and selects,
rendering perfectly. The probe was querying `yore-select` as a tag inside the
shadow root; the toolkit's `Select` widget doesn't render that element. This is
exactly the trap `.claude/rules/gui-apps.md` warns about — *"query rendered
widgets by their REAL tag, not the classic one"* — and it still almost bought a
debugging cycle for a feature that was fine. The screenshot was the oracle; the
selector was the bug.

A second, smaller version of the same lesson: a `text=On` locator claimed the
master toggle didn't work. Clicking the checkbox input directly proved it did.
When a UI probe fails, suspect the probe first — especially when the pixels
disagree with it.

## Lessons

- **Reread the toolkit before redesigning anything.** Most of this "redesign"
  was recognizing that `Panel`, `Dot`, and `FieldLabel` already encode the
  shapes the old port hand-approximated with dividers and blurbs.
- **A reactive style bind beats a new widget state.** The on/off LED didn't
  need a `Dot` API change — `bindStyle("box-shadow", computed(...))` composes
  the existing primitives.
- **Make the label element do the work.** A `FieldLabel` row is a giant,
  accessible click target for free. If a toggle row has a dead zone, it's
  probably a `Box` that should have been a `<label>`.
- **Screenshots outrank selectors.** Two probe "failures" in one session were
  both probe bugs. Eyeball the PNG before touching the app.
