# S5 verification — deleting the old author path

Reference: the current S4 tip `origin/wrench-i14-s4-design-surface-parity`
(`7da308d02`, which already carries the post-review fixes and `main`), in one
worktree on port 8015; this tree on 8014. Two agent-browser sessions, both
asserted 1280x900 / dpr 1 / dark before every capture; window 720x540 at
(100,60); other windows hidden; PNGs read. Real mouse and keys via CDP on the
same sessions, as in S3b–S4.

## What was deleted

`git diff --shortstat` against the S4 tip: 20 files, +189 / −1130 (code only,
excluding docs/blog/rules: 17 files, +157 / −1125).

- `sdk/platform/slide-surface.ts` 748 → 338 lines. `DomSlideSurface` keeps
  in-window Play, the Present overlay and PDF export; gone are pointer-down
  hit testing, `#move` / `#resize` / `#beginCreate` / `#globalDrag`,
  `#doubleClick`, the author half of `#keyDown`, `#emitSelection` /
  `#syncSelection`, the `SlideTextEditor` and `SlidePaint` instances it held,
  the format bar in the frame, and the author CSS (selection outline, corner
  handle, layer dimming, tool cursors, paint-active, contenteditable ring).
- `SlideState` is `{ document, card, mode }`; `tool`, `paintTool`,
  `paintColor`, `paintSize`, `selectedId`, `editable`, `layer` are gone.
- Contract/kernel/renderer: `SlideTool`, `SlideObjectChange`,
  `SlideSelectionChange`, `SlideImageRequest`, `SlideObjectEditRequest`,
  `SlideHistoryAction` and the six events `slide-selection-change`,
  `slide-object-change`, `slide-image-request`, `slide-object-edit-request`,
  `slide-paint-change`, `slide-history` (types, capability flags, kernel
  `onSlide*Event` methods, DOM-renderer callbacks, toolkit re-exports).
- `Slide` widget: `layer/tool/paintTool/paintColor/paintSize/selection/
  editable` and the seven old `on*` handlers; keeps `document`, `activeCard`,
  `mode`, `startPresentation`, `navigatePresentation`, `stopPresentation`,
  `exportPdf`, `onPlayLink/Navigation/Stop`.
- `objectElement(object, layer)` — no author mode (the south-east handle was
  its only mode-specific output); `SlideObjectView` / `SlideObjectViewState`
  lose `mode`. `SlidePaint` takes a narrow `SlidePaintState` instead of the
  widget state. `SlideTextEditor`'s card-coordinate default placement is gone
  (only the author path used it).
- App: `slideDesignSurfaceEnabled` and `localStorage["yore.slide.designSurface"]`
  deleted; the author view is unconditional; the driver's old-host wiring,
  `applyObjectChange`, `toModelObject` and the `selectedId` mirror (its only
  reader was `host.selection()`) are gone. The player is fed only while Play
  is on, as the S4 tip did.
- Tests: the two `Slide` widget tests of the removed API rewritten to the
  player API; the flag test and the old `mapSlideState` options test removed;
  `mapSlideState(stack, mode)` test added. Nothing that pinned behaviour the
  new path must preserve was dropped (DesignSurface, slide-content and
  adapter tests all still run: 35 tests in the Slide files).

## Known differences vs the S4 tip

| Scene | Result | Class |
| --- | --- | --- |
| Author view at rest, card layer | 0 px | — |
| Author view, background layer | 0 px | — |
| Present overlay | 0 px | — |
| After Present | 0 px | — |
| In-window Play started from background editing | the card layer, previously dimmed to 0.35, renders at full opacity; nothing else differs (background band 0 px) | intended: dimming dropped (S5 decision 1) |
| In-window Play started from card editing | the background layer, previously dimmed to 0.55, renders at full opacity (18,515 px in that band); plus 50 px ≤ 52/255 of edge antialiasing on the card layer's diagonal line and one button corner — see below | intended (dimming) + one bounded residual |
| PDF export | page rasters differ only in the background layer, previously exported at 0.55 (both pages, 46.8k px, bbox = the background band); PDF export now matches Present | intended: the same dimming leaked into the export on S1–S4 |

The 50-pixel residual is deterministic (0 px run-to-run on both trees) and
was measured against every candidate: the card's DOM is identical apart from
the old `data-tool="pointer"` attribute and a hidden `.slide-text-format`
div (both re-injected on S5: unchanged); computed styles and geometry of the
stage, frame, card, line and button are identical; re-injecting the deleted
author CSS (all of it, the opacity rules alone, the rest alone) is unchanged;
a forced full repaint of the card is unchanged. It is edge antialiasing on
two card-layer objects only while the player shows the card, invisible at
1x, and not attributed.

## Gestures, editing, keys (S5 tree)

Seven object kinds x both layers, move + all eight handles: 128 checks pass
(the six "fails" are the 10 px minimum-size clamp holding, as in S3b/S4).
Shift multi-select, group move, Shift toggle-off, marquee on both layers pass.
Real double-click opens text edit, and opens the Button / Shape dialogs (now
`yore-dialog-sheet`s since #999). The text-edit probe (edit during card
switch, layer toggle, collab echo; Shape dialog) gives the same results on S5
and the S4 tip, including the tip's new "abandon the edit on a remote
replace". Zero page errors.

## Budget (<= 8 ms / <= 2 ms)

| | 50 objects median / p90 | 3 objects median / p90 |
| --- | ---: | ---: |
| S4 tip (two runs) | 5.88 / 6.99 ms, 6.65 / 7.75 ms | 1.38 / 1.78 ms |
| S5 (two runs) | 6.06 / 8.38 ms, 6.68 / 7.96 ms | 1.38 / 2.13 ms |

Measured under a host load average of about 35 (other agents); the two trees
track each other run for run and both medians sit inside the budget.

## Gates

lint, format:check, typecheck: exit 0. `bun test` on the merged tree: 3,787
pass, 0 fail; the final run after the player-feed change: 3,787 pass, 0 fail.
Browser sessions, both servers and the reference worktree were removed; no
PNG is committed (no R2 credentials).
