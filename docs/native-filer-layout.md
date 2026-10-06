# Native Filer layout

Follow-up to [#1397](https://github.com/codebutler/pc/issues/1397), under
[the native desktop epic](https://github.com/codebutler/pc/issues/1264).

Filer uses the same application, DataTable, Toolbar, icon grid and column-view
widgets on both hosts. No Filer-specific renderer or vendor change is involved.

## Changes and ownership

- `fixed-table-layout.ts` lowers the existing fixed-table layout contract to
  Yoga column tracks and nested column subgrids. Header/body groups, rows and
  cells retain their identities for painting, hit testing and selection.
  First-row widths define columns; pixel widths provide the table minimum and
  proportional expansion when all columns are specified. Unspecified columns
  share remaining space. Cell spans share the same tracks.
- `scene-layout.ts` applies that mapping before updating retained Yoga boxes,
  including after column-width changes. It does not flatten the scene or add
  application-name branches.
- `TOOLBAR_DEFAULTS` supplies the row direction, spacing, minimum height and
  appearance previously present only in the DOM recipe. The DOM stylesheet
  now derives those same values from the shared recipe.
- Shared ellipsis resolution clips composed descendants, matching the DOM
  contract so a long filename cannot paint into the next column.
- `skia-paragraph.ts` admits `wordBreak: "break-word"`, using SkParagraph's
  shaped emergency breaks and a zero-width layout for minimum intrinsic width.
  Text and offsets remain unchanged. This isolated implementation originated
  in the parallel native Text editing work; it does not import editing or IME
  changes. `break-all` and `wrapAnywhere` still fail explicitly.

This is the fixed-layout table contract used by DataTable, not a claim of a
complete HTML automatic table-layout or collapsed-border conflict algorithm.

## Reproducible checks

```sh
bun test sdk/platform/renderer/fixed-table-layout.test.ts \
  sdk/platform/renderer/widget-defaults.test.ts \
  sdk/platform/renderer/skia-paragraph.test.ts

YORE_SKIA_FFI_LIBRARY=/absolute/path/libyore-skia.dylib \
  bun test sdk/platform/renderer/skia-paragraph-break-word.test.ts

YORE_SKIA_FFI_LIBRARY=/absolute/path/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 \
YORE_NATIVE_DROP_SCREENSHOT=/private/tmp/filer.png \
  bun test scripts/native/external-file-drop-gpu.test.ts
```

The final command boots the real shared desktop with a disposable SQLite
profile, imports binary/empty/text/PNG/long-Unicode-name files through queued
SDL file-drop events, opens Filer, asserts header/body column alignment, switches
List → Icon → Column → List through SDL button events, widens the window, and selects a real file row.
It captures the complete GPU desktop after the opening effect, verifies a
fresh process can read identical persisted bytes, and requires natural process
exit with zero tracked native resources. Screenshot suffixes identify each view
and the widened list. These are queued SDL tests, **not physical OS-input
verification**; the latter remains deferred by the user under #1394.

Layout regressions cover narrow overflow, proportional expansion, column-width
updates, a spanning cell, hidden/restored groups and repeated retained layout.
Native/CanvasKit paragraph comparison covers long accented labels, combining
marks, ordinary word wrapping and nowrap behavior with supplied fonts.

Browser reference: merged file-transfer head `5a6c0f2b6` (squashed into main as
`2e627d32f`). Both revisions were served with `dev-server.py` and driven using
repository-pinned `bunx agent-browser`, with identical Filer Documents/List
journeys. Screenshots were inspected for toolbar controls, tree, headings,
rows and status. The settled 640×440 browser Filer window crop was pixel-identical before and
after (0 changed pixels). Browser fixed-column widths were 280/110/90/150 pixels in a
630-pixel table, matching native; at 1000 pixels the browser proportionally
expanded the columns to approximately 444.44/174.59/142.84/238.13 pixels.
Native and DOM font rasterization and table row baselines are not claimed to be
pixel-identical. A narrow Filer needs horizontal scrolling to reach Modified,
just as in the browser; the widened native capture shows all four headings.

The PR carries browser before/after and native screenshots. This does not
complete native text editing, accessibility, all document dialogs, or physical
HID/IME/clipboard acceptance. Those remain separate epic milestones.

## Validation result

Local final aggregate: **6,497 pass, 31 optional skip, 0 fail**. Lint,
formatting and configured typecheck pass. Renderer scripts: 23 tests / 259
assertions; inventory: 94 apps / 2,327 evidence records; browser-free Calculator:
16 scenarios. Native Unicode paragraph comparison: 37 assertions; Metal Filer
journey: two fresh processes, exact file bytes and zero tracked resources.

An earlier aggregate hit the unchanged Wren prelude worker-start timing gate.
After stopping this task's comparison browsers, its isolated worker median was
64.2 ms against the 100 ms budget, and the full suite passed. No budget, timeout
or CI flag was changed.
