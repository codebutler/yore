# Shared native window presentation

This follow-up to epic [#1264](https://github.com/codebutler/pc/issues/1264)
removes the separate browser document/modal/sheet mount transaction. It does
not close the native editing or complete Brush/Text workflow milestones.

## Ownership

`createDesktopWindowMounts` composes `createSemanticWindowMounts` for every
window kind. Cache identity, process ownership, setup rollback and registration
remain in one transaction. Document policy keys configuration and title actions
by semantic `Window`, including dirty tracking and draft-close authorization.

`transient-window-presentation.ts` owns admission, parent retirement, dismissal
and visibility, and is the one modal/sheet policy for every host (#1503):
placement, the parent's move out of the way and back, the backdrop's rect and
z, Escape on a screen modal, and focus returning to its previous owner. `DesktopWindowSystem` selects modal/sheet input leads; the input
router rejects blocked windows without clicking through and invalidates held
routes when presentation ownership changes. Sheets track their parent's geometry
and visibility, while a screen modal restricts the desktop. Group topology,
placement and border coverage operate on semantic windows. Detached membership
is read from semantic appearance, including changes made by guest window owners.
DOM and Skia use the same drag threshold and elastic grid/clamp geometry; native
frame gestures retire on cancellation, hide and failure.

A host realizes a transient through the closed `WindowPresentationPeer`
(`sdk/platform/renderer/transient-presentation-contract.ts`): it shows the
backdrop at the rect it is given and animates the arrival and departure,
stepping the shared `SheetMotion` from its own clock or playing the shared
slide. The DOM root adapter supplies host destinations, the backdrop fade,
`inert` (its form of the window system's block) and the sheet genie. The
retained peer supplies a Surface backdrop and the registered window effects.
Neither decides geometry, z, keys or focus, nor chooses application features. Browser platform/vendor
adapters and vendored sources were not moved or edited.

Normal dialog completion awaits the host effect before resolving. Forced window
removal disposes its exact peer immediately. Failed admission/appearance/dismissal
releases independent owners and preserves the originating failure. Late parent
retirement cannot leave a sheet's dim or keyboard handler behind.

## Reproducible checks

Run the ordinary gates:

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
bun test --parallel=1
```

The configured test runner isolates files. An unisolated `bun test` run exposes
existing cross-file module mock contamination (for example the TIC-80 fixture's
`toolkitApp` mock reaching Calculator). Isolated catalog controls and the
configured suite are the relevant controls; the same TIC-80/Calculator failure
reproduces on `d9880b421`. No budgets or CI settings changed.

The full isolated run passed **6,670 tests**, with 11 optional skips. The
configured CI suite passed **6,447 tests**, with 8 optional skips. The real
native two-process test passed separately with GPU prerequisites enabled.

Shared regressions:

```sh
bun test sdk/system/windows/internal/transient-window-presentation.test.ts \
  sdk/system/windows/internal/window-title.test.ts \
  sdk/system/windows/internal/desktop-input-router.test.ts \
  sdk/platform/renderer/dom/dialog-host.test.ts \
  sdk/platform/renderer/skia-paragraph.test.ts \
  sdk/platform/renderer/skia-window-drag.test.ts
```

Real native integration requires the verified library and a macOS GUI session:

```sh
YORE_SKIA_FFI_LIBRARY="$HOME/Library/Caches/Yore Native/skia/ffi/libyore-skia.dylib" \
YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/desktop-window-presentation.test.ts
```

That test runs two fresh Bun processes, with a disposable profile it owns. The
first opens a real saved Brush document through the catalog, sends synthetic
pointer input through `DesktopInputRouter`, and awaits app quit/save. The second
checks the same SQLite file ID and exact PNG bytes, decodes and checks the stroke,
and reopens the document. It then checks sheet button input, modal backdrop
cancellation, sheet-backdrop dismissal, dragging whole docked groups and detached
members, and explicit Text admission rollback. Both
processes require zero tracked native resources and exit naturally. This is
actual GPU/application/storage integration, not OS-queued or physical HID input.
Optional native tests remain skips when their prerequisites are absent.

## Browser evidence

The prescribed `bunx agent-browser` driver exercised the changed checkout and a
clean `d9880b421` reference with welcome and saver disabled. At matching geometry,
Brush's 580×440 window crop and the 400×250 parent/sheet region each had
**zero changed pixels**. The inspected window
includes title/document affordances, all eight tools, stroke sizes, canvas,
palette and status bar. Browser Text accepted editing, saved through its actual
Save sheet, quit and reopened `/Home/Documents/Text/WindowPresentationText` with
the exact body `Shared document window test`. The sheet retired from the roster.

A dropped Save click was diagnosed with pointer traces: a titleless sheet's
frame captured a shadow-root button press as a drag. Sheets no longer initiate
frame dragging, and generic frame drag exclusion examines the composed event
path. Browser Amp also moved its lead, visualization and playlist by the same
30-pixel displacement through actual titlebar input. The persistent `yore.window.presentationDebug=1` trace covers title presses,
menu readiness and dialog mount/resolve/close for future diagnosis.

## Remaining acceptance

- Native Text still rejects `code-editor-surface` explicitly. Its rollback is
  tested; no fallback editor or vendored editor changes were introduced.
- Native text/IME/selection, filename entry, inline rename and clipboard need the
  separate editing milestone. Native saved-file Brush persistence does not prove
  every Save As/import/export/confirmation journey.
- Native `/Home` document version sessions support `beginSessionById`, named
  checkpoints and restore through SQLite. Read-only mounts still have no history.
- Plain pre-wrap dialog text now preserves spaces and newlines. Tab stops,
  styled pre-wrap, `pre` and `pre-line` still reject explicitly.
- Native interactive resize and animated frame movement remain renderer gaps;
  the grouped acceptance here covers placement, movement and detachment.
- Physical HID, IME, accessibility, audio and release packaging are not covered
  by this presentation change. No new performance claim is made.
