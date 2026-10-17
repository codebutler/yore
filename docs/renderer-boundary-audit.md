# Renderer and host boundary audit

Audited at `a5ffcbc2d` (origin/main, 2026-10-07). Read-only: every finding
was taken from the code, with a file and line. Items marked **unverified**
come from reading code paths and were not reproduced at runtime. Line numbers
drift; search for the named symbol when one no longer matches.

The audit started from one question: why must Sheet, Slide and Burst each be
rewritten for the Skia renderer? The answer turned out to be general. The
same handful of mistakes repeat across the tree, and each one multiplies work
by the number of renderers (DOM, Skia/CanvasKit in the browser, Skia/Metal on
native) and hosts (browser, native).

Tracking epic: see the issue that links this document.

## The rule being checked

`.claude/rules/platform-layering.md`: shared code owns semantic behavior —
activation, selection, navigation, editing, committed values, and logical
focus — and renderers realize state (paint, layout projection, hit testing,
native capture, text shaping) and report closed observations. Native
delegation may execute a declared operation, but "does not permit a
backend-specific copy of activation, radio-group, slider-value, navigation, or
editing policy".

This audit applies that rule more strictly than the current text does. It
also treats document models, export formats and window policy as shared
semantics, holds that a renderer-only capability widget is justified only for
genuinely native or vendor behavior that cannot be composed from primitives,
and holds that a host binding supplies mechanism, never policy. Those are
**proposed** rules (see "Rules this audit argues for" at the end), not current
policy; the current guide permits narrow domain capabilities such as
`RichTextEditor`, `Sheet` and `Slide`.

The good pattern exists: Text and code editing (#1400) is one TypeScript
editing session with a DOM projection and a Skia projection. Most findings
below are places that predate it or never adopted it.

## Root causes at a glance

| | Root cause | Findings |
|---|---|---|
| A | App or domain behavior inside a renderer capability widget | A1–A14 |
| B | The same policy written once in the DOM renderer and again in Skia | B1–B12 |
| C | Styling that exists only as DOM CSS, so Skia paints plain boxes silently | C1–C5 |
| D | Shared system code (`sdk/system`, `shell`) tied to the DOM renderer | D1–D7 |
| E | The browser and native hosts compose boot and services differently | E1–E13 |
| F | Too many overlapping drawing primitives | F1–F4 |
| G | Browser vocabulary in renderer contracts | G1 |
| H | Dead code and stale docs | H1 |

Three findings fail **silently** on Skia today rather than refusing loudly:
A2 (Slide author objects admitted, never painted), C1/C2 (recipes painted as
plain boxes) and B5/B6 (links and forms do nothing). They are the first fix.

---

## A. App behavior inside renderer capability widgets

### A1. `sheet`
The DOM `sheet-surface.ts` (~1,080 lines) owns grid selection, keyboard
movement, fill-handle drags, column/row resizing, undo keys and
`contenteditable` cell editing; the contract (`sheet-contract.ts`) only
reports results (`onSelectionChange`, `onFill`, `onResize`, `onHistory`).
Skia rejects the kind. A spreadsheet is a virtualized grid of text cells, not
a drawing.
**Fix:** a shared grid model in `sdk/gui` (selection, navigation, fill,
resize, virtualization, history keys) rendering ordinary retained widgets,
cells edited through the shared editing session — the move `DataTable`
already made. Measure a large retained grid on both renderers first.

### A2. `slide`, `slide-object`, `slide-paint-layer`
Text objects are `contenteditable`, shapes are SVG, the paint layer is a 2D
canvas with its own tools (`dom/slide-object-dom.ts`, `dom/slide-paint.ts`),
and the player owns transitions, Present and PDF (`dom/slide-surface.ts`).
`skia-capability-admission.ts` rejects `slide` but **admits `slide-object` and
`slide-paint-layer`, which `skia-renderer.ts` never paints** — Slide's author
view opens on Skia with its objects invisible and no error.
**Fix:** compose. Text → `Label` with styled runs (rich editing while
editing), button → `Button`, image → `Image`, shapes → `VectorCanvas` nodes,
paint layer → `Canvas` pixels (Brush's path), player → the same views plus
window-effect transitions, Present → a full-screen surface, PDF → print.
Delete the three kinds.
**Resolution (#1513):** done as written. Text is a `Text` of styled runs (a
`RichTextEditor` with the new `text-box` profile while editing), buttons
`Button`, images `Image`, shapes one-node `VectorCanvas` scenes, the paint
layer a Painter-drawn `Canvas`; the player builds cards from the same views,
Present is a full-screen `Surface`, transitions are toolkit motion, and PDF
export became printing (`Slide.printCards`). The three kinds, their DOM files
and Skia's refusals are deleted.

### A3. `vector-canvas`
The contract (`vector-canvas-contract.ts`) is a good closed scene, but in-place
text editing is a renderer-owned native `<textarea>` (`textEditor`), and
SVG/PNG export happens in the renderer (`export-svg`, `export-png`). Text has
no styled runs.
**Fix:** text edits through the shared editing session overlaid at scene
coordinates; SVG export a pure function of the scene; PNG a shared
"rasterize scene" renderer action; styled runs on text. Then implement the
scene once in Skia — mostly a direct mapping.

### A4. `rich-text-editor`
The live HTML DOM is Page's document model, not a codec. Formatting, browser
undo and clipboard run in the renderer. `RichTextHtmlNode {nodeType,
childNodes, outerHTML}` (`rich-text-contract.ts:101-118`) is a method-level
facade over `HTMLElement`; `RichTextFormatCommand` uses `execCommand` names
(`:120-141`); `execCommand` stays "for zero behaviour change"
(`dom/rich-text.ts:560-567`). The blocks⇄HTML converter lives in the DOM
renderer (`dom/rich-text-document.ts`), export-pdf rasterizes the DOM element
(`dom-renderer.ts:3866-3874`), Page has a second converter over the node
facade (`apps/page/export.ts:45`), and a live share falls back to browser undo
(`apps/page/driver.ts:457-462`).
**Status:** `feat/native-rich-text` moves editing onto a shared session with a
Skia projection, but at the time of this audit still keeps `RichTextHtmlNode`
and HTML-snapshot collaboration.
**Fix:** `StyledDocument` (or a richer successor) is the model; HTML is
import/export in `sdk/gui`; PDF export is shared.

### A5. `code-editor` chrome
The editing session is shared, but find/replace, go-to-line, the completion
list, signature help and data tips are built twice — DOM elements with raw
`<button>`/`<input type=checkbox>` (`dom/code-editor.ts:280-480, 1840-2121`)
and hand-painted Skia (`skia-editor.ts:1672 #drawTip, 1769 #drawCompletion,
1879-2100 #drawPanels`, plus a second hand-painted text field ~1960-2010).
Labels already differ: "Previous / Replace all / Match case" vs
"Prev / All / Case".
**Fix:** build the chrome from `Input`, `Checkbox`, `Button` and a
`SelectList` in a `Popover` (`openQuickOpen` is already that shape). Renderers
paint text, gutters and overlays only.
**Resolution (#1516):** `CodeEditor` owns `EditorChromeWidgets`, composed from
Input, Checkbox, Button, Text and ListView (the current replacement for
SelectList). DOM and Skia report closed state/caret/pane values. Both hand-built
chrome copies and the session's nested find/go-to-line field models are removed.

### A6. `terminal-surface`
The VT model, scrollback, search, OSC 133 marks and notifications live in
vendor code under the renderer, and the vendor name is app-facing
(`terminal-surface-contract.ts:15-18` `renderer: "xterm" | "ghostty"`, stored
by `apps/terminal/terminal-model.ts:32,56`). OSC handling is written twice
(`vendors/term/term-protocol.ts:1-11`). `ghostty.test.ts` already runs
`ghostty-vt.wasm` headless.
**Fix:** a shared VT model emitting a closed cell grid, cursor and selection;
renderers paint cells; search and marks move up; the vendor becomes an
internal setting.

### A7. `pdf-pages` / `pdf-thumbnails`
The renderer owns the whole viewer: page layout, lazy rendering
(IntersectionObservers `vendors/pdfjs.ts:410, 655`), fit maths (`:595-610`),
find (`:723-753`) and the password flow (`:901-910`).
**Fix:** pdf.js becomes a narrow raster + text-extraction capability; page
list, thumbnails (`VirtualList` of canvases), outline (`Tree`), zoom and find
are shared widgets.

### A8. `media-player`
`mediaControls: true` (`widgets/media-player.ts:23`) shows the browser's own
player controls (`dom-renderer.ts:2326` `element.controls`) — browser chrome,
banned by CLAUDE.md, with no Skia equivalent. Chirp
(`apps/chirp/view.ts:310,313,586`) and Archiver (`apps/archiver/view.ts:271,
280`) ship it.
**Fix:** a controls-less player surface plus a toolkit `MediaControls`
(`Button`, `SeekBar`, volume `Slider`).

### A9. Markdown → HTML in the DOM renderer
Two `marked` pipelines: `dom/markdown-source.ts` (HTML + stylesheet) and
`gui/styled-document.ts`. Public, Wren-exposed `sdk/lib/markdown.ts:28`
imports the DOM file. Text's `.md` preview (`apps/text/view.ts:113-118`) and
Beacon articles use `WebView` where `MarkdownView` would do.
**Fix:** `markdownDocument` + `MarkdownView`; `WebView` only for real HTML
and remote pages; HTML conversion out of `renderer/dom`.

### A10. `flash-console`, `wasm4-console`
Each is a complete catalog UI built in the renderer — search field, infinite
tile grid, back button, loading logo, error overlay — nearly identical to each
other (`flash.ts:105-200`, `wasm4.ts:169-240`), with native `title` tooltips
(`flash.ts:137`, `wasm4.ts:182`) and a hard-coded archive.org proxy
(`flash-catalog.ts:25`).
**Fix:** the capability is the player only; catalogs are app UI
(`SearchField` + `IconGrid`/`VirtualList`) with fetching in the store.

### A11. `engine-surface`
The renderer contract names apps (`engine-surface-contract.ts:4`
`"doom" | "classicube" | "tuxracer" | "gecko"`, `:15-22` `DoomBootPolicy`);
the DOM renderer imports each engine and switches on it
(`dom/engine-surface.ts:3-6, 96-108`); the boot overlay is inline DOM with a
CSS font string (`:201-204`). CLAUDE.md bans shared layers knowing apps.
**Fix:** one generic main-thread engine canvas with an injected engine
factory registered by the composition root; status as a composed
`Label`/`EmptyState`.

### A12. `assistant-character` — composed (#1522)
The renderer kind and DOM character surface are deleted. `AssistantCharacter`
in `sdk/gui` composes `Icon`, `Text` (the former Label), and a plain
`VectorCanvas`; its waveform envelope is pure shared math and its closed
`AssistantGesture` union selects shared typed keyframes. The toolkit's host-clock
keyframe player supplies the same transforms, opacity and saturation to both
renderers. With VectorCanvas support (#1539) merged, the complete character is
verified on DOM and real CanvasKit, including gestures, sleep and speaking.

### A13. `canvas` camera profile
Cam's decisions live in the renderer: the mask's chroma green `#00b140`, an
always-mirrored sample, JPEG at quality 0.9 (`dom/canvas-surface.ts:418-425,
479-480, 492-496`). `CameraSource` passes Skia admission but its commands hit
the `default` throw in `skia-renderer.ts` (by absence).
**Fix:** mirror and mask become parameters; encoding moves out; longer term
the camera is a `DrawableFrame` drawn through Painter.
**Resolved (#1803):** there is no camera widget or camera canvas profile any
more. The host camera service (`sdk/platform/camera.ts`, bound by the browser
and native hosts) gives frames and masks as copied RGBA, read
asynchronously; Cam samples and filters them in plain code and paints a
picture with `Painter.drawPixels`, rects, text and blend modes; a snapshot
reads the picture back (`readCanvasPicture`). The six `camera-*` operations,
`DrawableFrame` and its DOM WeakMaps, and Skia's `camera-surface` refusal are
deleted.

### A14. FancyText converter
FancyText → SVG markup lives in the DOM renderer (`dom/fancy-text.ts:1-5`)
and is imported by `sdk/lib/fancytext.ts:9-11`.
**Fix:** generate SVG from a shared `VectorCanvas` scene.

---

## B. Policy written twice (DOM and Skia)

### B1. Tab stops
The kernel admits only button/checkbox/radio/slider, `focusStop`, or the
renderer's `legacyTabStops` (`widget-kernel.ts:2624-2650`). DOM derives those
from native `tabIndex` (`dom-renderer.ts:5645-5662`); Skia returns `[]`
(`skia-renderer.ts:4797`). `Select` (`select.ts:43`), `List`, `Tab` and `Link`
are Tab stops in DOM and unreachable in Skia.
**Fix:** derive Tab stops from `semantics.focusable/tabIndex` in the kernel;
delete `legacyTabStops`.

### B2. Scrolling
Skia has its own wheel policy — shift swaps axis, chaining, line/page steps
(`skia-renderer.ts:2673-2760`); DOM gets the browser's. Keyboard scrolling
(arrows, PgUp/PgDn, Space) exists only natively in DOM. Skia `#focus` never
reveals the focused widget and ignores `preventScroll`.
**Fix:** shared scroll policy in `sdk/gui` (wheel/key → intent, reveal on
keyboard focus) issuing `scroll-to`/`scroll-into-view`; renderers clamp and
realize.

### B3. Modal and sheet presentation
The retained path (`transient-window-presentation.ts:32-215`) places sheets,
moves the parent, picks z values and dims, but has no Escape. The DOM path
(`dialog-host.ts:283-290, 421-809`) re-does placement, the parent move, dim z
and adds Escape-dismiss (`:233-243`) plus inert-based modality and focus
restore (`:302-400`). `dialogPolicyState` (`:198-213`) is dead. Dialog
Enter/Escape and the default button are correctly shared
(`open-dialog.ts:440-461`).
**Fix:** `retainedPresentation` + `DesktopWindowSystem.modalityState()` are
the only policy, Escape and focus restoration included; DOM realizes backdrop
and animation.
**Status:** fixed (#1503). `transient-window-presentation.ts` decides
placement, the parent's move and move-back, backdrop rect and z, Escape on a
screen modal and focus restoration for every host; hosts implement the closed
`WindowPresentationPeer` (`sdk/platform/renderer/transient-presentation-contract.ts`),
and the DOM dialog host keeps only the backdrop fade, `inert` and the sheet
genie. `dialogPolicyState` is deleted.

### B4. Tooltips
Delay (350 ms), placement and flip, coarse-pointer suppression and
hide-on-press are DOM renderer code (`dom-tooltips.ts:36-118`); Skia has no
tooltips. DOM also sets a native `title` (`dom-renderer.ts:2352-2357`).
**Fix:** a shared tooltip controller (hover → timer → `Surface` in the
tooltip z-band); remove `title`.

### B5. Link activation
`Link` is a browser `<a target=_blank href>` (`dom-renderer.ts:1246-1250`,
`externalHref` `:2278`), bypassing the links service; Skia has no activation,
no Enter and no focus for kind `link` (only styled-text runs, `:4262-4270`).
**Fix:** press/Enter → `link` event → `dispatchUrl` in shared code; drop
`externalHref`.

### B6. Form submit
`FieldGroup.onSubmit` relies on the browser's implicit submission
(`dom-renderer.ts:4987-4990`); Skia has no submit path, so Enter in Surf's
URL bar (`apps/surf/view.ts:341-347`) does nothing on Skia.
**Fix:** a shared rule — Enter in a single-line field inside a `FieldGroup`
emits `submit`; `form` becomes a plain box.

### B7. Window drag-blocking — fixed (#1507)
The kernel sets `interactions.dragBlock` on every pointer-owning kind
(`sdk/gui/internal/pointer-ownership.ts`: buttons, checks, sliders, text
fields, the code, rich-text and terminal editors, the frame's own buttons and
grip); `Select`, a `box`, marks itself. Skia reads only the flag; the DOM
projects it as `data-no-drag`, and its frame and toolkit drags share one rule
(a mark between the press and the drag's owner blocks it). The DOM selector
list and the Skia kind list are gone. Measured in a drag-anywhere window: on
`main` the DOM moved the window from a `Select` and a `CodeEditor`; now
neither renderer does, and a plain box still drags on both.

### B8. Word boundaries and click sequences — fixed (#1507)
`wordAround` (`sdk/platform/renderer/word-boundary.ts`) is the one word
lookup; `click-sequence.ts` holds the 500 ms / 4 px thresholds,
`continuesClickSequence` and `withinClickSlop`, and absorbs `EditorClicks`.
Callers keep their own counting (an editor cycles 1-2-3; a press counts up per
widget and pointer). The DOM document title's 400 ms double-click is the
browser frame's own gesture and stays.
**Shadow-root lookup follow-up (2026-10-15):** DOM now passes the double-click
event's composed shadow roots to `caretPositionFromPoint`, then uses the same
`wordAround` helper. A nonselectable text fixture that previously returned no
word now resolves it without a selection; older browsers retain the range and
selection fallbacks. Omnia's article is selectable in its default state.

### B9. Glyph layout and badges
DOM uses CSS custom properties and pseudo-elements
(`base-styles.ts:740-870`), Skia uses `glyph-layout.ts`
(`skia-painter.ts:747-880`); the syncing spin is a CSS keyframe vs a Skia
clock rotation.
**Fix:** drive both from `glyph-layout.ts`, or compose badges from `Icon` and
`Box` with a shared motion.

### B10. Text fields — contract (#1507)
DOM text fields stay native; their behaviour is held to
`TEXT_FIELD_DELEGATION` (`sdk/gui/internal/text-field-delegation.ts`): word
delete and movement, undo after paste, input-method commit, select-all and a
word selection replaced by typing. The shared session is tested against it on
both keyboard platforms. Replayed with real keys in Chromium on macOS (CDP
keys carrying the editing command macOS would send; the headless clipboard
filled by the browser's own copy), DOM native fields passed every case on
`main` and on the branch. Skia failed one on `main`: a paste from the
browser's paste event merged into the typing before it, so one undo removed
both. The session now makes a platform paste its own step, and Skia passes
every case. Copy, cut and paste then agree on both renderers.
Projecting DOM fields from the session (as the code editor does) was not
needed to make them agree; the contract is the gate if either side changes.

### B11. `legacyKeyDefault` — fixed (#1507)
`RendererInputConfig.editingExecutor` (`"shared"` | `"native-peer"`) replaces
it. Ctrl/Cmd+C/X/V are recognized once (`editorClipboardChord`); the editing
session turns the chord into a clipboard request (what to copy, or paste) and
the Skia editor fulfils it with the host clipboard (`fulfilEditingClipboard`),
so `keyDefault` holds no chord policy. The DOM code editor and the browser
Skia host use the same recognizer to leave the chord to the browser's
clipboard event. `#legacyKeyDefault` and its dead Space-up branch are deleted.
**Browser Skia follow-up (#1785):** a chord queued behind async navigation
layout can reach the editor after the browser's `copy`/`cut` event. The host
now starts a deferred `ClipboardItem` write inside that event; the editor
supplies its selected text in input order and cuts only after the OS write
succeeds for the same editing session, replacement, and revision. Tests cover
the delayed cut, duplicate event, failed write, and stale replacement. Native
hosts retain their synchronous clipboard path.

### B12. Title editing
The shared editor is `gui/internal/window-frame/title-label.ts:22`; two DOM
copies (`dom/window.ts:933-970`, `dom/window-frame-renderer.ts:1775-1810`)
are reachable only via `begin-title-edit`, which nothing issues.
**Fix:** delete both copies and the command.

---

## C. Styling that exists only as DOM CSS

### C1. Control recipes
`select`, `input`, `listbox`, `list-row`, `throbber`, `taskbar-start`, `link`,
`window` and `scroll-region` recipes are DOM CSS strings, hover and
focus-within included (`dom-renderer.ts:492-512`). `resolveWidgetStyle`
covers only toolbar/button/tab/segmented/status/data-table-header
(`widget-defaults.ts:534-570`), so Skia paints the rest plain.
**Fix:** typed `*_DEFAULTS` in `widget-defaults.ts` with DOM CSS generated
from them, as `buttonRecipeCss()` already is.
**Resolution (#1553, #1508):** done. Every recipe with a look is a typed
`*_DEFAULTS` value both renderers resolve with `resolveWidgetStyle` (the
DOM writes the result inline, states included, since the interaction-state
change that followed #1810), including the sticky's `paper-window`/`ruled-note`
(paper tokens, `ruledLines`), `empty-state` and the icon grid (`gridLines`,
the drop-target refinement). `SkiaRecipeDisposition` has no `unrealized`:
a recipe is realized or structural, and one a DOM stylesheet styles must be
realized (`skia-degradation.test.ts`).

### C2. CardTable looks
`lcd-*` and `card-*` recipes (bezel, glow, felt, piles, hatch) exist only as
DOM CSS (`dom-renderer.ts:536-554`); Skia's only recipe branch is `progress*`
(`skia-painter.ts:898`).
**Fix:** `PaintState` values (gradients, borders, shadows exist) in widget
defaults.

### C3. Tables
`table-*` kinds mirror HTML. Skia re-implements CSS fixed-table distribution
(`fixed-table-layout.ts`) only for `tableLayout: "fixed"`, which `DataTable`
sets (`data-table.ts:511`) and plain `Table` callers don't
(`markdown-view.ts:560`, spin, settings-yorenet, settings-network);
`borderCollapse` is unrealized in Skia.
**Fix:** `Table` emits grid tracks/subgrid from the toolkit; retire
`tableLayout`/`borderCollapse` from the contract.

### C4. Group boxes
`GroupBox` uses `fieldset`/`legend` for the browser's notched border
(`group-box.ts:21-33`); Skia never references those kinds (notch through the
title is **unverified**).
**Fix:** a titled-frame paint value; delete the two kinds.

### C5. Desktop kinds that are CSS hooks
`screensaver-backdrop`, `preview-stamp`, `desktop-icon-label`,
`icon-grid-label`, `selection-marquee` exist mainly to attach ids/data
attributes for CSS (`dom-renderer.ts:493, 2778-2782`; `yore-screensaver.css:7`).
**Fix:** `box` + typed recipe defaults.
**Resolution (#1553, #1508):** done. The four desktop hooks are boxes with
typed recipes (#1553); the preview stamp is a `Surface` with
`layer: "desktop"`, mounted through the UI environment and placed beneath
the windows by each renderer, with no kind, id or DOM mount module (#1508).

---

## D. Shared system code tied to the DOM renderer

### D1. Window state through the DOM `WindowHandle`
`sdk/system/windows/internal/index.ts` ("DOM-free window policy", line 1)
imports `dom/window.ts` (`:10`) and `dom/dialog-host.ts` (`:23`). Policy reads
and writes through the handle, which is `null` on native, so those paths do
nothing there: `window-actions.ts:55,65-66,134,139,252,276,284,361,453,490`
(`setFlags`, `closeAction()`, `minId()`, `applyHeight`), `desktops.ts:38,46,74`
(workspace membership kept twice), `cluster.ts:40,292,380,401-404,422`
(dock, edge, drag visuals DOM-only), `dialog.ts:545-556` (`progressDialog`
throws "Dialog mount has no browser frame" on native). The burn-down list is
`grep semanticWindowHandle( sdk/system`.
**Fix:** min id, workspace, tray id, dirty/userClosed/animating/snapped and
drag visuals live on the semantic `Window` or `window-policy-state.ts`;
renderers project them; no `renderer/dom` import in `sdk/system/windows`.

### D2. Close policy stored twice
The DOM `WindowPolicyState` (`dom/window.ts:257-275, 874-880`) and the
semantic one (`window-policy-state.ts:41,106`) both hold `closeAction`;
`window-actions.ts:252` reads only the DOM copy.
**Fix:** one store; delete the DOM struct.

### D3. Mount and boot call DOM functions
`browser-window-mounts.ts` (used by both hosts) imports
`dom/desktop-bootstrap` and `dom/desktop-window-root` (`:16,30-33`) and
branches on `frame` being null for reveal (`:204, 214-225`).
`shell/boot.ts:33,36-39,154,217,232` calls DOM `installDesktopHost`,
`prepareGridHighlightTitles`, `notifyDesktopHostLayoutChanged`
unconditionally.
**Fix:** inject the root factory and one reveal gate; the browser host
installs the DOM compositor.

### D4. Shared code reads the DOM compositor
`appearance.ts:38,81` `effectsAvailable()` returns DOM `hostsEnabled()` —
false on native although Skia has effects; the contract already has
`windowEffects().hostsEnabled()`. `renderer/window-preview.ts:1,22` defaults
to the DOM compositor; `shell/taskbar/composition.ts:79-89` switches layout
per active renderer.
**Fix:** read the contract; registered preview owners; renderer-neutral
taskbar placement.

### D5. Renderers find shell elements by string
The minimize target is element id `yore-task-button-${id}` in both renderers
(`dom-window-effects.ts:80-93`, `skia-window-effects.ts:86-94`); only DOM
falls back to the tray and writes `morphing`. Desktop obstacles are selectors
in DOM (`dom/desktop-obstacles.ts:8-10`) and `paint.recipe === "desktop-icon"`
/ `elementId === "yore-taskbar"` matches on native
(`scripts/native/desktop.ts` ~954-1000); native `punch` throws.
**Fix:** the taskbar publishes a window→anchor registry and window actions
pass a rect; the window system and shell publish obstacle roles; hosts
measure.

### D6. Focus capture is DOM-only
`platform/focus.ts:10-28` reads `document.activeElement` with no seam; the
native screensaver takeover restores nothing (`screensaver-runner.ts:23`).
**Fix:** a logical focus-scope token; renderers apply physical focus.

### D7. `sdk` importing `renderer/dom`
18 files under `sdk/system|lib|net` import `sdk/platform/renderer/dom/*`.
The tier ladder permits it, but it binds shared code to the DOM host
(e.g. `accent-prefs.ts` → `renderer/dom/theme.ts`).
**Fix:** a gate that forbids it, with a delete-only ledger.

---

## E. Two hosts, two compositions

Root pattern: most non-storage seams treat **unbound** as "use the browser",
with `typeof window/document` branches inside the seam (`lifecycle.ts`,
`clipboard.ts`, `display.ts`, `input.ts`, `desktop-obstacles.ts`,
`speech.ts:46`, `media.ts:17`). The browser host binds only storage, service
storage, identity and files.

### E1. Boot composition
`shell/main.ts` runs `import "./bsod.ts"` (:13), `setShortcutPlatform` (:64-66),
`installLinkOpener` (:66-68), `consumeLinkOnBoot` (:109) and cyber sounds;
native (`scripts/native/desktop.ts` → `createDesktopRuntime` → `shell/boot.ts`)
runs none. Native drops styled-text links with a warning
(`link-opener.ts:14`), shows Ctrl shortcut hints on macOS
(`gui/shortcuts.ts:11`) and never reaches the BSOD. `isApplePlatform()` is
true on native only because Bun reports `navigator.platform` "MacIntel".
**Fix:** host-independent boot policy in `createDesktopRuntime`/`boot.ts`;
hosts supply `isApple` and a fault source.

### E2. Input routing
`DesktopInputRouter` (the shared design) is created only by native hosts
(`scripts/native/desktop.ts:1052`). The browser re-does desktop-click
deactivation with a hard-coded chrome selector list
(`dom/window-frame-renderer.ts:461-471`), Escape-dismiss and inert modality
(B3). Native has two input decoders that diverge: on focus loss
`desktop.ts` (~1120) skips `deactivateDesktop` while
`native-desktop-value-adapter.ts:551` calls it; router dispatch hard-codes
`inText: false` (`desktop.ts:1056-1062`) (**behavior unverified**).
**Fix:** the browser host adapts DOM events into the router; one native
decoder.

### E3. Input observers
Which raw input counts as activity, idle reset or awareness is encoded twice
(`input.ts:313-347` vs `desktop.ts:1151-1155`); the context-menu shield
differs (`input.ts:376` vs `desktop.ts:1144,1187,1200,1274`).
**Fix:** hosts deliver one normalized raw stream; shared `input.ts` derives
the rest (`InputObservers` shrinks from 13 methods to about 2).

### E4. Tone and noise synthesis
Three synthesizers. Native `tone()` rejects `"noise"` and ignores
`at`/`filter` (`native/audio/output.ts:136-155`); `playSystemTone` calls
`host.tone` outside its try, so `Audio.tone({type: "noise"})` throws on
native (`sdk/system/audio.ts:176,232`); `audio-synth.ts:30-140` has no host
route (card sound effects are silent on native) and different pink-noise
coefficients.
**Fix:** one pure PCM renderer played through `PcmOutput` on both hosts.

### E5. Clipboard policy
Portable-link rewriting and `rememberCopied` run only as DOM `copy`/`paste`
listeners (`clipboard.ts:68-117`); native editor copy skips them
(`desktop.ts:571-573, 991`); images have no host route (`clipboard.ts:44-66`).
**Fix:** a shared clipboard policy; hosts read/write text and images.

### E6. Accent and reduced motion
Browser reads `data-accent` (`browser-ui-services.ts:88-89`), native a
hard-coded `"yore.accent"` instead of `ACCENT_KEY` (`desktop.ts:116,130`);
`applyShellAccent` needs a document (`accent-prefs.ts:36`). Boot reads
reduced motion from matchMedia (`boot-session.ts:674`), always false on
native, while native preferences carry the OS value (`desktop.ts:148`).
**Fix:** the appearance service publishes into `UiEnvironment.preferences`;
everything reads that.

### E7. Frame scheduling
`scheduleFrame` falls back to `setTimeout(16)` with `Date.now()` on Bun
(`scheduling.ts:6-9`) while the environment clock (`ManualUiScheduler`)
starts at 0; shell callers (`tray-instance.ts:221`, `boot-session.ts:423`,
`task-buttons-instance.ts:312`, `start-menu-instance.ts:968`,
`task-preview.ts:154`, `midi-playback.ts:112`) run on a second clock.
**Fix:** route through `environment.services.scheduler`; delete the global.

### E8. Storage seams
The service-storage `STORES` table and validation are duplicated, and
upload-row id checks run only in the browser
(`browser-service-storage.ts:8-11,58,98` vs `desktop.ts:300-303,316`). The
storage host mirrors Web Storage method for method (`storage-host.ts:2-17`);
native runs `key(index)` as SQL `OFFSET`, native `resetDatabases` throws,
`onLocalChange` origin semantics differ (impact **unverified**),
`mobile.ts:41` bypasses the seam.
**Fix:** the contract owns `STORES` and validation; the storage host becomes
a key/value map with `entries(prefix)` and origin-tagged change events.

### E9. Session host
The browser uses `createSessionHost` (`session.ts:28`); native re-implements
it inline (`desktop.ts:1037-1049`); logoff is a sessionStorage key vs a
launch option.
**Fix:** both hosts use `createSessionHost`.

### E10. Worker capability
"Is there a document?" checks really mean "can I spawn a worker"
(`lifecycle.ts:41`, `packages/internal/verify.ts:181`, `runtime.ts:4`,
`state-baseline.ts:49`). Bun has `Worker`, yet native hashes multi-GB ISOs
and gunzips the Linux baseline on the main thread, against
`.claude/rules/workers.md`.
**Fix:** a worker capability each host binds.

### E11. Silent native gaps and unguarded `window`
Silent: `openExternal`, `network-probe` (`rtcpc-unavailable`, so YoreNet is
offline — fixed: the native host binds an `RTCPeerConnection` over
libdatachannel, `sdk/platform/native/rtc/`, through `NetworkHost.peerConnection`,
and without that library the probe says `native-webrtc-unavailable`), `pointerLock(HTMLElement)` (also a native-handle handout),
`fontsReady`. Throws on native: `onBrowserOffline` (Buzz
`apps/buzz/index.ts:1028`), `onUnhandledRejection` (Butler `:795`),
`system-info.onNetworkChange`.
**Fix:** unbound seams fail loudly; each gets a host binding or an explicit
"unavailable".

### E12. Native duplication
The audio producer pattern ("drain → wait 100 ms → close") is copied three
times (`native/audio/output.ts:163`, `speech.ts:30`, `media.ts:25`); native
has three bespoke SQLite stores (`desktop.ts:165,289,413`).
**Fix:** one `PcmProducer`; one transactional record store.

### E13. Copied helpers
`appsByCategory` (`vfs-instance.ts:103-118` vs `app-runtime.ts:1633-1647`)
and the `participants` lambda (`browser-file-operations.ts:68` vs
`desktop.ts:779`); the accent id list (`accent-prefs.ts:46-57` vs
`theme-palette.ts:107`).
**Fix:** export once.

---

## F. Drawing primitives

### F1. Worker canvases only by transfer
Every Painter canvas reaches its surface through `transferToWorker`
(OffscreenCanvas) (`canvas-painting.ts:216-228`). Skia admits only
`unclaimed`, `mirror` and `skia` profiles (`skia-capability-admission.ts:
123-136`) and rejects the rest loudly (`skia-renderer.ts:1170-1188, 1897`).
So the clock, Usage's sunburst, Atlas, Amp's visualizers, the toy games, the
wallpapers and Wren `Canvas` cannot run on Skia. `blit-pixels` is
unsupported on Skia too (emulators, Internals, Wayland).
`PictureCommand`/`replayPicture` already exist (`surfaces.ts:274-349`).
**Fix:** the worker→surface link becomes a stream of closed
`DrawingBackend`/`PictureCommand` values any renderer replays; OffscreenCanvas
transfer is a DOM optimization. Skia realizes `blit-pixels` with an RGBA image.
Target: Painter (immediate) + `VectorCanvas` (retained) + pixel blit, with
`rasterizeRects` and the camera operations folded in.

**Status (2026-10-13):** #1566 shipped the closed worker command transport
and Skia RGBA blits. The remaining `rasterizeRects` caller was Internals'
Performance tab (LcdDevice had already been removed). Its four graphs now
submit retained rectangle pictures through `canvasPicture`, using the shared
picture worker and the same renderer-owned drawing targets; the CPU
rasterizer and its rectangle type are deleted.

**Camera follow-up (A13 / F1), resolved by #1803 (see A13):** #1545 moved mirror, mask-background and
snapshot encoding choices out of the renderer. The remaining operations are
`camera-sample`, `camera-frame`, `camera-overlay`, `camera-text`,
`camera-pixels` and `camera-mask`. They are not a clean command-only migration:
`DrawableFrame` currently resolves through a DOM-owned WeakMap to live video
or mask images (`sdk/platform/camera-frame.ts`), filters synchronously sample
pixels, and snapshots read the composed frame. Painter images carry encoded
bytes rather than live frames; Skia explicitly refuses CameraSource and the
camera canvas profile. A follow-up needs a host-owned, lifetime-safe live-frame
transport plus asynchronous sampling/readback before frame drawing, masking,
overlays and text can share Painter. Do not add a DOM-frame lookup to the
command stream or migrate just overlays while leaving a second camera canvas
pipeline in place.


### F2. Raw CanvasKit handed to Brush
`CanvasKitSurfaceReceipt` gives the app `kit` and `surface`; Brush calls
`kit.Paint`, `getCanvas()`, `MakeImageFromEncoded`, `encodeToBytes`
(`apps/brush/strokes.ts:48-218`). A vendor instance crosses into an app, and
`SkiaApi` is a method-level facade. The profile is implemented per renderer
for one consumer.
**Fix:** Brush on Painter plus a closed pixel read/write for flood fill;
delete the `skia` profile and the receipt.

### F3. Dead pixel profile
No production callers; it holds renderer-owned Bresenham stamping, flood fill
and colour pick (`pixel-editor.ts:80-133`, `dom/canvas-surface.ts:327-417`);
flood fill also lives in Brush (`strokes.ts:94-143`).
**Fix:** delete; one pure flood fill/stamp in `sdk/std/pixel.ts`.

### F4. `pointer-stream-contract`
DOM-event-shaped samples with `preventDefault()`/`consume()` methods,
`clientX`, `detail`, hard-coded `overInteractiveChrome: false`
(`pointer-stream-contract.ts:7-24`, `pointer-stream.ts:48`); duplicates
`Widget.onPointer`.
**Fix:** move its 16 callers to `onPointer`/`capturePointer`; delete.

---

## G. Browser vocabulary in contracts

### G1
- Layout/paint: `LayoutState.mode: "contents"`, `tableLayout`,
  `borderCollapse`, `tableColumnSpan` (`types.ts:457, 516-518`);
  `PaintState.touchAction`, `userSelect` (`:1035-1036`); recipe names that
  become `data-yore-recipe` CSS keys.
- HTML: `ContentState.externalHref`, `webReferrerPolicy` (`:1113, 1128`);
  `inputType` includes `date`/`time`/`range` (`:1199-1207`); `imageLoading`
  `lazy`/`eager` (`:1118`); `richTextHtml` (`:1132`).
- `WebView.sandbox(string)` takes raw iframe tokens (`widgets/web-view.ts:68`;
  callers spin, beacon, text, quick-look).
- Frames: `WindowFrameKeyInfo.preventDefault`,
  `WindowFrameContextSample.clientX/preventDefault`
  (`window-frame-contract.ts:395-413`); `set-key-handler` is a DOM no-op
  (`:1392`) and Skia throws on it and on set-owner/detach/begin-title-edit
  (`skia-renderer.ts:2206`); `stacking-order.ts` takes a CSS z-index string yet
  sits in shared `renderer/`.
- Rich text: `RichTextInputSample.inputType` from `InputEvent`, `clientX/Y`
  in its context menu, HTML strings in `insert-inline`/`replace-embed`,
  `"data-text"`/`"data-style"` embed attributes.
- `CanvasImage.src` is a URL/data-URL string; snapshots return data URLs.

**Fix:** closed enums and semantic values (e.g. a sandbox
`{scripts, sameOrigin, forms}` record; consume/default as returned values).

---

## H. Dead code and stale docs

### H1
- `sdk/platform/code-editor-search.ts`, `sdk/platform/code-editor-history.ts`
  (CodeMirror era; only tests import them).
- The `pixel` canvas profile (F3); DOM title editors (B12).
- Never-constructed widget kinds: `select`, `menu`, `dialog`, `tooltip`,
  `split-view`; `Option` only via `OptionGroup`, which nothing builds.
- `renderer/dom/dom.ts:672,685,833,841` re-define `isMobileUserAgent`,
  `fontsReady`, `onBrowserOffline`, `onVisibilityChange` (last one unbound).
- `HtmlView` is gone from the code, but CLAUDE.md and
  `.claude/rules/gui-apps.md` still describe it.

---

## Boundaries drawn correctly

Patterns to copy:

- Code and plain-text editing: one shared session, DOM and Skia projections
  (#1400).
- `Select` open/close/pick through the shared menu engine; `Tree`,
  `DataTable`, `SelectList`, `List` keyboard via `list-navigation.ts`;
  `SplitView` drag/clamp/persist; `DataTable` resize/reorder/sort; reorder
  strips; menu typeahead and submenus; `Popover` placement and dismissal.
- Button/check/slider executors declared per renderer; radio arrows shared.
- `MarkdownView` builds documents from existing widgets with no renderer of
  its own; styled text runs are a closed state both renderers draw.
- Z order (`DesktopWindowSystem`, `z-bands.ts`), `window-frame-math.ts`,
  `window-resize.ts`, `window-effects-contract.ts`, `file-transfer-contract.ts`,
  `desktop-icon-contract.ts`; desktop selection/marquee/drag in shell;
  `UiKeyboard` shared by both hosts; `skia-desktop-environment.ts` is
  realization only.
- The canvas `mirror` profile; `ICON_ASSETS` as the single source for DOM
  masks and Skia vectors (gate-enforced); `DrawingBackend`/`PaintSpec` as a
  closed vocabulary; Usage, Atlas and the toy games keep meaning and hit
  testing in the app; CardTable geometry and motion shared.
- Host seams: `user-fs` core over `UserFsStorage` with a conformance test for
  both backends; `createVfsInstance`; `identity-persistence.ts`;
  `service-storage-host.ts` logical stores; `media.ts` over `AudioMediaPeer`;
  `theme-palette.ts` and `font-assets.ts` as single tables.
- `check-layer-direction.ledger.json` has no `sdk/platform` upward edges.

## Unverified

- Whether a native desktop click fails to deactivate windows (E2), and
  whether native `inText: false` dispatch changes key behavior.
- Skia's group-box notch (C4), plain non-fixed `Table` layout in Skia (C3),
  popover clipping inside Skia scroll ancestors.
- DOM double tooltip (B4).
- Text-field behavior parity (B10).
- `onLocalChange` timing impact on native (E8); whether native's wider
  context-menu shield is deliberate (E3).
- Whether native resolves VFS `blob:` URLs for `Image`.

## Rules this audit argues for

To add to `.claude/rules/platform-layering.md`:

1. A renderer capability widget is for vendor or native behavior only. App
   and domain policy (selection, navigation, editing, catalogs, document
   models, export formats) composes shared primitives.
2. Skia admission rejects anything it does not paint. A plain-box fallback is
   a silent failure.
3. An unbound host seam fails loudly. It never falls back to the browser.
4. `sdk/system`, `sdk/lib`, `sdk/net` and `shell` do not import
   `sdk/platform/renderer/dom/`.
5. A policy that exists in one renderer must be shared before a second
   renderer implements it.
