# Renderer capability matrix — 2026-09-19

This is the current-tree inventory requested by
[`renderer-reorientation-20260919.md`](./renderer-reorientation-20260919.md).
It describes `6fe6311af` before renderer-completion runtime work. It is an
inventory, not an assertion that the two adapters are equivalent.

The key result is that the retained vocabulary is substantially broader than
the Skia implementation. The DOM adapter has an implementation branch for every
`RenderCommand`, while Skia has a generic late throw for 18 command families and
10 frame commands. Skia also admits every `WidgetKind` even when it can only
lay out and paint the ordinary box around a browser/vendor-backed capability.
Consequently, a successful Skia mount is not currently capability admission.

## Reading the tables

Host-service abbreviations used below:

- **E** — `UiEnvironmentServices`: geometry, preferences, scheduler, keyboard,
  assets, and fonts.
- **DOM** — document/window, native focus and controls, observers, events,
  clipboard, media/camera, iframe, pointer lock, and OffscreenCanvas.
- **COMP** — the browser html-in-canvas compositor and window-host bitmap
  registry.
- **VENDOR** — CodeMirror, xterm, PDF.js, Ruffle, engine hosts, Sheet/Slide SVG
  hosts, or other capability-specific runtime.
- **SK** — CanvasKit, the native font collection, Yoga, a CanvasKit surface,
  display scale, palette, clock, and invalidation callback.
- **PERSIST** — the current module-global persistent-value store. This is
  intentionally marked as a gap; it is not an environment-owned service.

Test/evidence abbreviations:

- **R** — recording-renderer/widget contract tests.
- **DU** — DOM implementation source/unit evidence; this does **not** mean the
  code executed in a browser.
- **D** — actual browser integration behavior. The rows below do not claim D
  unless a browser-driven test executes the behavior.
- **S** — Skia/Yoga/CPU behavior.
- **L** — lifecycle, failure, reentry, disposal, or stale-completion behavior.

The DOM-behavior column is an implementation audit. It is not itself test
evidence; the final column distinguishes indirect source/unit checks from
actual browser execution.

## All 78 `WidgetKind` values

### Window and shell kinds

| Kind | Semantic owner and production callers | DOM behavior | Skia behavior | Services and evidence |
|---|---|---|---|---|
| `application-window` | Private `WindowFrameNode` owned by public `Window`; every windowed app through `mountWindow`/`toolkitApp` | `<section>` plus `DomWindowFrameAttachment`; renderer owns chrome, body binding, effects, geometry, native input, and handle registration | Full retained frame/body layout and frame/chrome paint; shared input for the implemented controls. Only a subset of frame commands is implemented | DOM/COMP/E versus SK. R/L: `widgets/window.test.ts`; DU: `window-frame-renderer.test.ts` inspects helpers/CSS/source without a browser; S/L: Calculator and Skia composition/control tests |
| `window-body` | `WindowBody`, inherited by `Window`; every windowed app | `<div>` with an open shadow root and renderer stylesheet/content host | Special body viewport/clipping inside an `application-window` | DOM versus SK. R/L: `widgets/window.test.ts`; S: `scene-layout.test.ts`, Calculator |
| `surface` | `Surface`, `MenuSurface`; Start/taskbar/context menus, quick look, overlays, notifications | `<div class="yore-popup">`, optional shadow root, backdrop and context-menu marker | Ordinary retained box only; no DOM shadow/backdrop semantics | E/DOM. R/L: `widgets/surface.test.ts`, `environment-overlays.test.ts`; no cross-adapter surface test |
| `screensaver-backdrop` | `ScreensaverBackdrop`; `shell/screensaver-runner.ts` | `<section id="saver-backdrop">` | Ordinary retained box | E/DOM or SK. R: widget test; no adapter parity test |
| `preview-stamp` | `PreviewStamp`; `shell/preview-stamp.ts` | `<section id="preview-stamp">` | Ordinary retained box | E/DOM or SK. R only |
| `desktop-icon-label` | `DesktopIconLabel`; desktop icon composition | `<div data-role="name">`; CSS supplies the desktop-label presentation | Shaped text in a generic box; pre/wrap-anywhere requests hit current Skia Paragraph rejection | DOM or SK/fonts. R: widget test; missing cross-adapter whitespace fixture |
| `selection-marquee` | `SelectionMarquee`; desktop selection machinery | `<div data-yore-system="selection-marquee">` | Ordinary painted box | DOM or SK. R only |
| `assistant-character` | `AssistantCharacter`; Butler | `<div>` plus renderer-owned `AssistantCharacterSurface` and its animation resources | Ordinary box; `assistantCharacter` content is ignored, with no admission failure | DOM/VENDOR. R: widget test; no DOM construction/disposal or Skia-rejection test |
| `window-close`, `window-minimize`, `window-maximize`, `window-collapse` | Private `WinButton`; all normal window chrome according to frame options | `<div>` with exact frame-host class; native frame attachment emits typed intents | Painted control glyphs, shared hit testing and typed intents | DOM/COMP versus SK. R: frame-button/titlebar tests; S: Calculator and `skia-button-*`; DU: source-level class checks, not browser execution |
| `window-resize` | Private `WindowResizeHandle` | Frame-host `<div>`; pointer capture and typed resize events | Painted/hit-tested frame part | DOM/COMP versus SK. R: resize-handle; DU: frame renderer helper/source tests, not browser execution; partial S through window tests |
| `window-titlebar`, `window-title`, `window-title-label` | Private titlebar composition; all application windows, with document-title editing where requested | `<div>` frame hosts; drag gestures, label projection, and temporary native title editor | Title text/chrome and drag intent paint/input. `window-title-label` edit commands are unsupported late | DOM/COMP versus SK. R/L: title tests and `widgets/window.test.ts`; DU: frame renderer helper/source tests, not browser execution; missing Skia admission for editable title |

### Structural and text kinds

| Kind | Semantic owner and production callers | DOM behavior | Skia behavior | Services and evidence |
|---|---|---|---|---|
| `box` | `Box`; pervasive throughout all apps | `<div>` | Generic Yoga box and Skia paint | DOM or SK. Broad R/S coverage |
| `row`, `column` | `Row`, `Column`; pervasive | Default `<div>` with flex layout projection | Yoga row/column | DOM or SK. `layout-contract`, `scene-layout`, Calculator |
| `grid` | `Grid`, `IconGrid`; Calendar, Calculator, galleries, desktop grids | Default `<div>` with CSS grid | Pinned Yoga grid implementation, including fixed empty-grid behavior | DOM or SK. S: `skia-grid`, `yoga-layout`, `check-yoga-grid.mjs` |
| `stack` | `Stack`; overlay compositions | Default `<div>` with stack layout projection | Mount succeeds, but Yoga rejects `layout.mode === "stack"` only when layout is realized | DOM; explicit late Skia layout rejection. No production-demand admission test |
| `scroll-view` | `ScrollView`; general scrolling | Default `<div>` with overflow/scroll events | Yoga box plus retained scroll offsets, clipping, wheel and scroll commands | DOM or SK. R: widget/kernel; S/L: `skia-scroll.test.ts` |
| `split-view` | No producer. `SplitView` is currently a composite `Box`, panes, and divider boxes | If constructed manually, falls through to `<div>` | Generic box | Stale/dead protocol member; production `SplitView` callers include Mail, Beacon, Help, Filer, Text, Spin, Machines, Viewer, and others, but none emit this kind |
| `label`, `text-run`, `text`, `paragraph`, `article`, `code-block`, `heading` | `Label`/`Span`/`Bold`/`InlineCode`, `Text`, `Paragraph`, `Article`, `CodeBlock`, `Heading`; pervasive text and document UI | Respectively `<div>`, `<span>`, `<span>`, `<p>`, `<article>`, `<pre>`, and default `<div>`; content and semantics are projected | All are shaped through Skia Paragraph from retained `content.text`; whitespace/emergency-break modes remain explicitly unsupported | DOM/fonts versus SK/fonts. S: `skia-text`, `skia-paragraph`, font-fallback; missing demanded preformatted/break fixtures |
| `field-label` | `FieldLabel`; forms throughout apps | Native `<label>` | Shaped text/generic box; no native label/control association | DOM or SK/fonts. R only for composition |
| `icon` | `Icon`; pervasive | `<span>` with private icon-class projection | Closed icon-vector lookup and paint; raster fallback is asset-backed | DOM/assets versus SK/assets. S/L: `skia-icons`, `skia-images` |
| `glyph` | `Glyph`; file/application glyphs | `<span>` with renderer-private composed glyph projection | Vector/raster glyph layout, image loading, overlays and badges | DOM/assets versus SK/assets. R: glyph widget; S/L: `skia-icons`, `skia-images` |
| `icon-grid-label` | `IconGridLabel`; icon grids | `<div data-role="name">` | Shaped text/generic box | DOM or SK/fonts. R only |
| `link` | `Link`; Help, Mail, rich app content | Native `<a target="_blank" rel="noopener noreferrer">` | Generic painted text/box; link activation has no Skia-specific default | DOM navigation versus SK. R event coverage only; needs explicit admission/default test |
| `image` | `Image`/`Img`; pervasive media and document UI | Native `<img>` with load/error events and fit/loading projection | Renderer-owned async asset decode, intrinsic size, raster paint | DOM/network versus SK/assets. R: image widget; S/L: `skia-image-widget`, `skia-images` |
| `separator`, `badge` | `Separator`, `Badge`; menus/toolbars/status UI | `<hr>` and `<span>` | Generic retained paint/layout/text | DOM or SK. Recipe/visual coverage is partial |

### Native controls and collections

| Kind | Semantic owner and production callers | DOM behavior | Skia behavior | Services and evidence |
|---|---|---|---|---|
| `fieldset`, `form`, `legend` | Corresponding widgets; dialogs/settings/forms | Native `<fieldset>`, `<form>`, `<legend>`; submit/default behavior routed as events | Generic boxes/text; no form-submit/native grouping realization | DOM versus SK. R form tests; no cross-adapter form-default test |
| `button` | `Button` and all recipe subclasses; pervasive | Native `<button>`, with correlated native pointer/key/programmatic execution while shared behavior owns semantics | Fully painted and shared-executed pointer/key/programmatic control | DOM or SK. Extensive R/L behavior tests; S/L `skia-button-input`, Calculator; browser fixture coverage remains narrower |
| `text-field`, `text-area` | `Input`/`TextControl`, `TextArea`; pervasive dialogs and apps | Native `<input>`/`<textarea>` with value, selection, IME/native editing, auto-grow, and input/change events | Generic painted box/text only. Canvas host reports `inText: false`; selection commands fall to generic unsupported throw | DOM editing. R/L: input/text-area/text-control-mount; no real Skia editor host or IME admission |
| `checkbox`, `radio` | `Checkbox`, `Radio`; settings/forms | Native input (or label/input/span compound); native peer isolated behind correlated shared state | Fully painted and shared semantic input, including radio groups | DOM or SK. Extensive check/radio R/L and S/L suites |
| `slider` | `Slider`; settings/media controls | Native range isolated behind correlated shared state | Fully painted, keyboard/pointer controlled, retained projection ledger | DOM or SK. Extensive R/L and `skia-slider.test.ts` coverage |
| `select`, `option`, `option-group` | No production widget emits these kinds. They are dormant native-control protocol members, distinct from the public `Select` composite used across settings, dialogs, Page, Slide, Viewer, and other apps | A manually emitted snapshot maps to native `<select>`, `<option>`, or `<optgroup>` | A manually emitted snapshot becomes a generic box/text node, with no native selection protocol | DOM only for these dormant kinds. Source audit confirms the element mapping; no production lifecycle test or reason to add a Skia native-control rewrite |
| `progress` | `Progress`; loaders throughout apps | Native `<progress>` plus indeterminate recipe/motion projection | Determinate and indeterminate paint with host clock and reduced-motion preference | DOM/E versus SK/E. R progress; S admission/presentation/motion tests |
| `list`, `tree` | `List`/`SelectList`, `Tree`; pervasive lists, Spin, file/navigation trees | `<ul>` for list; tree falls through to `<div>`; semantics/events stay retained | Generic Yoga/text/input; no adapter-owned tree policy | DOM or SK. R list scheduling/tree behavior; no tree cross-adapter visual/input fixture |
| `data-table`, `table-head`, `table-body`, `table-row`, `table-header-cell`, `table-cell` | `Table` and `DataTable`; Filer/folder view, Mail, Usage, Wire, Internals, Wine catalog, Archiver | Native `<table>`, `<thead>`, `<tbody>`, `<tr>`, `<th>`, `<td>` | Generic Yoga boxes; not an HTML table-layout implementation | DOM/PERSIST versus SK/PERSIST. R: DataTable/table model; no current DOM↔Skia geometry contract |
| `menu`, `dialog`, `tooltip` | No widget emits these kinds. Menus use `Surface` + role, dialogs use `Window`/role, tooltips use `content.tooltip` | Manual snapshots fall through to `<div>` | Generic box | Three stale/dead protocol members; remove or add an intentional producer before claiming coverage |
| `popover` | `Popover`, `Listbox`; menus/selectors and anchored UI | `<div class="yore-popup">` portaled to a renderer-owned fixed root | Ordinary root/box; explicit environment mount works, but the single-root canvas host cannot admit it beside an app root | E/DOM or SK. Shared environment/menu policy is covered by `environment-overlays` and `floating-layer`; native multi-root projection remains missing |

The actual public `Select` extends `Box`: `super("select")` passes the
`PaintRecipe` to `Box`, so its emitted kind is `box`, not `select`. Its label,
caret, open state, keyboard handling, selection, stale async-open guard, and
popup dismissal are shared widget/menu policy. `select.test.ts` verifies the
composite recipe/state contract, while `environment-overlays.test.ts` verifies
the environment-scoped menu lifecycle. Native hosts need to project the
existing second root; they do not need a separate native-select policy.

### Domain/native-surface kinds

| Kind | Semantic owner and production callers | DOM behavior | Skia behavior | Services and evidence |
|---|---|---|---|---|
| `canvas` | `Canvas`; games, emulator screens, Cam, Atlas, Brush, Teapot, task preview, performance views | Native `<canvas>` plus `DomCanvasSurface`; retained scenes are realized separately, while blit/pixel/camera/worker/mirror modes use typed commands | Only the surrounding generic box is realized; neither `canvasScene` nor any `canvas-surface` command is implemented or rejected at mount | DOM/COMP/assets versus SK. R commands in `widgets/canvas.test.ts`; no actual `DomCanvasSurface` lifecycle suite and no Skia admission test |
| `rich-text-editor` | `RichTextEditor`; Page | Renderer-owned contenteditable/rich-text surface and typed document/edit/embed/export operations | Generic box; all commands fail late | DOM/VENDOR. R in widget test; missing DOM lifecycle/failure and Skia admission |
| `code-editor` | `CodeEditor`; Text, Scribe, Spin | Renderer-owned CodeMirror surface and collaboration binding | Generic box; all commands fail late | DOM/VENDOR. R in widget test; vendor tests exist, but no cross-adapter admission |
| `media-player` | `MediaPlayer`, `AudioPlayer`, `VideoPlayer`, and `CameraSource`; Amp/Flick/Cam and other media UI | Native `<audio>`/`<video>`, playback events; optional renderer-owned camera source | Generic box; media and camera commands fail late | DOM/media/camera. R/L media request correlation; camera platform generation tests; missing adapter disposal/late-promise integration |
| `web-view` | `WebView`; Surf, Spin preview, Text preview, Beacon/Archiver/Retro | Sandboxed native `<iframe>`, same-origin typed navigation/message bridge | Generic box; postMessage fails late | DOM/iframe. R/L widget tests; missing Skia mount admission and DOM stale-load/message integration |
| `html-document` | `HtmlDocument`/`HtmlView`; Help and Omnia reader | Shadow-root document realization, closed markdown profile/resources/popover | Generic box; document content ignored | DOM. App/reader tests exist; missing Skia admission and full DOM lifecycle contract |
| `engine-surface` | `EngineSurface`; Surf engine, Doom, ClassiCube, TuxRacer | Renderer-owned engine controller and browser/vendor surface | Generic box; commands fail late | DOM/VENDOR. R widget tests and engine-specific tests; missing admission/partial-construction test |
| `terminal-surface` | `TerminalSurface`; Terminal and Machines console | Renderer-owned xterm surface; leases preserve a surface across retained release/reinsert and rebind events | Generic box; commands fail late | DOM/VENDOR. R/L widget stale-event tests and platform terminal tests; no Skia admission |
| `flash-console` | `FlashConsole`; Flash | Renderer-owned Ruffle/catalog surface | Generic box; commands fail late | DOM/VENDOR. App model tests only; missing adapter lifecycle/admission |
| `pdf-pages`, `pdf-thumbnails` | `PdfPages`/`PdfThumbnails`; Viewer | Renderer creates and couples a `PdfViewerSurface` over the two mounted peers | Generic boxes; coupling command fails late | DOM/VENDOR/assets. Viewer/vendor tests; missing wrong-peer/disposal/admission matrix |
| `wasm4-console` | `Wasm4Console`; WASM-4 | Renderer-owned console surface with cart/error commands and open-file event | Generic box; commands fail late | DOM/VENDOR. R widget only; missing adapter lifecycle/admission |
| `sheet` | `Sheet`; Sheet app | Renderer-owned `DomSheetSurface`, semantic grid/image/history events, focus command | Generic box; command fails late and retained sheet state is ignored | DOM/VENDOR. R widget + app model/image tests; missing DOM failure/disposal and Skia admission |
| `slide` | `Slide`; Slide app | Renderer-owned `DomSlideSurface`, editing/presentation/PDF commands and events | Generic box; all commands fail late | DOM/VENDOR. R widget + app adapter/model tests; missing DOM failure/disposal and Skia admission |
| `vector-canvas` | `VectorCanvas`; Burst and FancyText | SVG realized from the shared encoder (`vector-canvas-svg.ts`); measure; PNG rasterizes the shared SVG. Text editing is a toolkit TextArea, SVG export is shared | Scene drawn natively (`skia-vector-canvas.ts`): paths, gradients, aligned strokes, dash, effects, images, styled text, overlay hit-testing, measure, PNG. Refuses gradient/outline/blur on text | DOM/SK. S/L: `vector-canvas-svg` (byte fixture), `vector-canvas-geometry`, `skia-vector-canvas` (pixel parity with the DOM PNG) |

## Widget command families

The owner column names the public semantic API. “Late unsupported” means the
tree has already mounted and `SkiaWidgetRenderer.command()` reaches its generic
default throw.

| `RenderCommand.type` | Semantic owner / production demand | DOM execution | Skia execution | Result and test status |
|---|---|---|---|---|
| `focus`, `blur` | `Widget.focus/blur`, shared focus coordinator; pervasive | Native control focus/blur | Shared Skia focus ledger and typed focus observations | Implemented both. Strong R/L and S/L; DOM browser focus coverage exists only in focused fixtures |
| `activate` | `Widget.activate`, Button/check behavior | Native `.click()` | Shared press path, except Button/check/radio must enter through their mounted semantic controllers | Implemented both, but misuse throws differently. Strong R/S behavior tests |
| `measure`, `measure-layout` | `Widget.measure/measureLayout`; popover/menu/split/table positioning | `getBoundingClientRect` and untransformed `layoutRect` | visual transformed rect and Yoga layout rect | Implemented both. S transform/scroll tests; needs one cross-adapter geometry fixture |
| `scroll-into-view`, `scroll-to`, `scroll-to-end` | Widget scrolling; lists/editors/consoles | Native scroll APIs on the resolved scroll owner | retained scroll offsets/metrics and clipping | Implemented both. S/L `skia-scroll`; DOM parity is unproven |
| `read-text-selection`, `set-text-selection` | `TextControl`/Widget selection helpers | Native input/textarea selection; wrong kind throws for set | **Late unsupported** | R text-control scheduling exists; no typed capability rejection or Skia editing host |
| `capture-pointer`, `release-pointer` | generic widget pointer/drag behavior | Native pointer capture plus renderer ledger; disposal releases | Skia active-pointer/capture ledger; capture rejects an inactive pointer | Implemented both. Strong S/L pointer tests; DOM generic disposal is source-covered, not browser-tested |
| `write-clipboard` | `Widget.writeClipboard`; guest/editor actions | Best-effort `navigator.clipboard.writeText`; unavailable or rejected writes only warn and still return `none` | **Late unsupported** | Failure is not typed in DOM. Move to an environment clipboard service returning an explicit result |
| `window-frame` | `Window`/private frame policy | See complete frame table below | See complete frame table below | Mixed; required commands can reach generic late Skia throw |
| `window-title-label` (`begin-edit`, `cancel-edit`) | private document-title label | Installs/removes renderer-owned edit input | **Late unsupported** | R title-label tests; DU frame helper/source tests, not browser execution; mount must reject editable-title demand on Skia |
| `rich-text` | `RichTextEditor` | All closed document/edit/embed/print/export actions | **Late unsupported** | R routing only. Mount-time required capability admission needed |
| `code-editor` | `CodeEditor` | CodeMirror document, selection, history, focus actions | **Late unsupported** | R routing only. Mount-time admission needed |
| `web-view-post-message` | `WebView.postMessage` | Same-origin iframe `postMessage`, optional transfer list | **Late unsupported** | R/L disposed no-op; no DOM stale-frame test; mount-time admission needed |
| `engine-surface` | `EngineSurface` | `load`, `reload`, `back`, `forward` on renderer-owned controller | **Late unsupported** | R routing and engine tests; mount-time admission needed |
| `terminal-surface` | `TerminalSurface` | `write`, `fit`, `focus`, mark/viewport reads, scroll-to-line | **Late unsupported** | R/L includes stale events/disposal; mount-time admission needed |
| `media-player` | `MediaPlayer` | `play`, `pause`, `seek`; play completion emits correlated result | **Late unsupported** | R/L request abandonment; DOM promise completion lacks an adapter-current attachment guard test |
| `camera-source` | `CameraSource` | `start`, `stop`, frame acquisition through private media objects | **Late unsupported** | Platform generation logic exists; mount-time admission needed |
| `wasm4-console` | `Wasm4Console` | `open-cart`, `show-error` | **Late unsupported** | R only; admission needed |
| `flash-console` | `FlashConsole` | `load-movie`, catalog, rewind, play, pause | **Late unsupported** | App tests only; admission needed |
| `pdf-viewer-surface` | `PdfPages.connect(PdfThumbnails)` | Resolves both mounted peers and returns one renderer-owned viewer capability | **Late unsupported** | No exact wrong-kind/stale-peer matrix; admission needed |
| `canvas-surface` | `Canvas` | All actions listed below via `DomCanvasSurface` | **Late unsupported** | R command shape only; no actual surface lifecycle/admission suite |
| `sheet` | `Sheet.focus` | Renderer-owned sheet focus | **Late unsupported** | R only; admission needed |
| `slide` | `Slide` | `focus`, presentation start/navigate/stop, PDF export | **Late unsupported** | R routing/export only; admission needed |
| `vector-canvas` | `VectorCanvas` | `focus`, key measurement, `rasterize` (PNG) | Implemented | R routing; SK command tests in `skia-vector-canvas` |

The nested action inventories are closed and currently all-or-nothing by
adapter:

- `rich-text`: `read-html`, `set-html`, `read-offset-text`, `read-plain-text`,
  `read-length`, `read-nodes`, `read-selection`, `set-selection`,
  `read-selected-text`, `format`, `read-format-state`, `insert-inline`,
  `read-link`, `set-link`, `set-highlights`, `clear-highlights`,
  `reveal-highlight`, `replace-range`, `read-selected-embed`,
  `read-embed-rect`, `read-embed-layout`, `read-embed-attribute`,
  `replace-embed`, `remove-embed`, `select-embed`, `set-embed-layout`,
  `set-editable`, `focus`, `read-host-rect`, `print`, and `export-pdf`.
- `code-editor`: `read-document`, `read-selection`, `set-document`,
  `insert-at-cursor`, `insert-at-end`, `append-line`, `replace-all`,
  `can-undo`, `can-redo`, `undo`, `redo`, and `focus`.
- `canvas-surface`: `set-backing`, `fit-backing`, `client-box`,
  `measure-text`, `transfer-to-worker`, `worker-frame-committed`,
  `mirror-window`, `stop-mirror`, `blit-image`, `blit-pixels`,
  `camera-sample`, `camera-frame`, `camera-overlay`, `camera-snapshot`,
  `camera-mask`, `pixel-resize`, `pixel-clear`, `pixel-fill`,
  `pixel-stamp-line`, `pixel-stroke-rect`, `pixel-stroke-ellipse`,
  `pixel-flood-fill`, `pixel-pick-color`, `pixel-read`, `pixel-overlay`,
  `pixel-snapshot`, `request-pointer-lock`, and `exit-pointer-lock`.
- The remaining action sets are: engine (`load`, `reload`, `back`, `forward`),
  terminal (`write`, `fit`, `focus`, `read-marks`, `read-viewport`,
  `scroll-to-line`), media (`play`, `pause`, `seek`), camera (`start`, `stop`,
  `frame`), WASM-4 (`open-cart`, `show-error`), Flash (`load-movie`,
  `back-to-catalog`, `rewind`, `play`, `pause`), Sheet (`focus`), Slide
  (`focus`, `start-presentation`, `navigate-presentation`,
  `stop-presentation`, `export-pdf`), and vector canvas (`focus`, `measure`,
  `rasterize`; SVG export is the shared encoder, not a renderer action).

## Window frame command family

| `WindowFrameCommand.type` | DOM | Skia | Required correction/evidence |
|---|---|---|---|
| `configure` | Applies native identity/closed/tray/application metadata | **Late generic unsupported** | Required by every `mountWindow`; Skia desktop cannot launch through current bridge |
| `set-appearance` | Applies client decoration, stacking/group/icon/task appearance and body edge paint | **Late generic unsupported** | Required for desktop windows; admit or implement before mounting |
| `set-owner` | DOM renderer resolves semantic frame ID to mounted native owner and applies ownership | **Late generic unsupported** | Needs renderer-neutral ownership implementation or typed rejection |
| `detach` | DOM renderer detaches policy then removes the native frame | **Late generic unsupported** | Required lifecycle operation; must not fail during teardown |
| `set-geometry` | Validates/canonicalizes and applies native geometry, preserving collapsed height | Implemented through retained root geometry | Both implement; failure rollback is stronger on Skia body sizing than ordinary geometry |
| `move-to` | Host-clock/CSS motion with cancellation generation; returns completion | Only `durationMs === 0`; animation throws specifically for missing host clock | Add host clock animation or reject nonzero motion before issuing command |
| `read-frame` | Native layout frame | Retained root rect | Implemented both |
| `read-authored-geometry` | Reads authored native host geometry, including collapsed expanded height | Reads root layout but throws late for authored lengths other than px/percent; z-index always null | Preflight supported length vocabulary or implement complete authored geometry |
| `set-geometry-persistence-key` | Delegates to native window handle persistence | **Late generic unsupported** | Move persistence to environment-owned window policy; do not add a Skia global fallback |
| `on-context-menu` | Installs handler and returns disposer | **Late generic unsupported** | Typed optional operation or renderer-neutral frame event route |
| `set-title` | Sets frame label and leading title | Updates retained `window-title-label` nodes | Implemented both |
| `set-key-handler` | Accepted; actual handler ownership remains semantic `Window` | **Late generic unsupported** | This command is effectively a DOM no-op and should be removed from renderer protocol or accepted uniformly |
| `begin-title-edit` | Creates renderer-owned editor and returns disposer | **Late generic unsupported** | Mount-time editable-title capability admission |
| `set-body-size` | Measures native body/chrome and applies exact body size | Iterative Yoga realization with rollback/AggregateError cleanup | Implemented both; strong validation tests, but no cross-adapter exact-size fixture |
| `activate` | Emits typed activate intent | Emits typed activate intent | Implemented both |
| `set-drag-clamp` | Stores live clamp sampled by native drag | **Late generic unsupported** | Shared desktop drag policy needs a host mechanic contract |
| `set-snap-to-grid` | Stores live boolean source sampled during drag | **Late generic unsupported** | Same as drag clamp |

`window-frame-contract.test.ts` verifies that all 17 commands are closed and
value-shaped, but it does not execute them against both adapters. The DOM frame
tests indirectly cover native gesture helpers and presentation by executing
pure helpers and inspecting CSS/source; they do not run a mounted frame in a
browser. `widgets/window.test.ts` covers recording routing and substantial
shared projection rollback/reentry. No test currently asserts that required
commands are admitted before a Skia mount.

## Worker frames, mirrors, suspension, and content generations

These four lifetimes are related but intentionally distinct.

### Worker-owned canvas frames

`Canvas.transferToWorker()` is a one-way mode transition. DOM rejects a second
claim if an OffscreenCanvas, a native 2D context, or worker ownership already
exists. `workerFrameCommitted()` becomes a no-op after the semantic canvas is
unmounted, otherwise the DOM surface invalidates the hosted descendant, adds a
one-frame trailing resample, and schedules at most one display callback.
Callbacks stop while `hostedDescendantPresentation()` is `none`; one owed frame
is delivered after `HOST_PRESENTED_EVENT`. A surface visible only in a live
preview is capped near 30 Hz. Without compositor hosts, `displayPaced` is false
and commits do not start a competing callback loop.

Production callers are Teapot, TIC-80, ScummVM, DOSBox, Executor, Wine
rootless/BoxedWine, and related engine hosts. The semantic command/callback
shape is tested in `widgets/canvas.test.ts`; compositor presentation predicates
have source-level/unit coverage in `sdk/platform/compositor.test.ts`. Missing:
an actual `DomCanvasSurface` test for commit coalescing, hidden→presented owed
delivery, trailing-frame cancellation, dispose with pending RAF, and worker
commit after dispose. Skia neither admits nor implements worker canvas mode.

### Live window mirrors

`mirror-window` resolves a semantic `Window.frameId()` through the DOM
renderer’s mounted-frame registry, sizes the target to the requested maximum,
copies the warm compositor bitmap immediately, subscribes to host paint, and
uses `retainWindowLive()` so a minimized source continues producing the
preview. `stop-mirror`, a new mirror request, surface disposal, or widget
disposal releases both subscriptions. Missing/unhosted/zero-sized windows
return a typed 0×0 result, which `Canvas.mirrorWindow()` converts to `null`.

The production caller is `shell/taskbar/task-preview.ts`. Recording tests verify
the command/result/release shape and `semantic-shell.test.ts` guards the call
site. There is no live DOM test for warm image, repaint subscription,
minimized retention, replacement, or release, and Skia fails the command late.

### Semantic window suspension

`Window.suspended` is shared state, not a renderer observation. It is true when
the window is not mounted, not visible, closed, minimized, or off the active
desktop. It intentionally does not duplicate display pacing. Teapot is the one
current production consumer: it sends `running: !suspended` to its self-paced
simulation worker while separately using worker-frame callbacks for display
pacing. `widgets/window.test.ts` covers minimize, off-desktop, hide/close, and
mount disposal. Missing: a production-level test that a live mirror does not
clear semantic suspension, and a test that display-paced workers do not add a
second suspension loop.

### Content and attachment generations

`Window.beginContentGeneration()` snapshots the content root’s state,
children, handlers, owned cleanup depth, drag/drop providers, and Window key
handler. Disposal removes later children, runs later cleanups in reverse,
restores handlers/state, and leaves frame identity/geometry/state mounted. A
nested outer disposal retires inner marks. `mountView` uses this for HMR-style
rebuilds, and `sdk/system/windows/toolkit-app.ts` maintains generations for app windows.

Separately, the widget kernel increments attachment generations around
detach/remount and guards lifecycle publication, focus, check, and slider
completion. Hosted mutations after permanent disconnect no-op; headless
mutations after explicit disposal still throw. DOM `forget()` recursively
removes listeners, observers, captures, capability surfaces, pending control
timers, object URLs, frame attachments, and native nodes. Skia `unmount()`
clears scenes, layout, images, paint resources, focus/input/capture ledgers, and
frame projection state.

Existing L evidence includes `widget-kernel.test.ts` content-generation tests,
`view.test.ts`, the Window stale/remount/projection tests, the terminal stale
event test, and extensive check/slider reentry tests. The missing general
contract is correlation of every adapter-owned async completion with the
current attachment. In particular, media `play()` completion, image load/error,
iframe load/message, camera start, export promises, asset/image decode, and
mirror/worker callbacks do not have one shared cross-adapter stale-completion
suite. Widget IDs are process-global monotonic today, so “ID reuse” is not
exercised; retained release/reinsert of the same ID is. The acceptance suite
should explicitly cover partial mount construction failure, release/reinsert,
permanent dispose, late callback, and environment disposal for each async
capability.

## Environment contract gaps

### CPU Calculator font readiness baseline defect and bounded correction

`NativeFontAssets` is `{ faces, stacks }`. `NativeFontCollection` validates and
registers every physical face named by every stack, and `SkiaText` uses that
collection. `createCanvasUiEnvironment().services.fonts.ready()` correctly
tests `options.fonts.stacks[family]`. The CPU Calculator host instead tests
`fonts[family]`, a property that cannot exist on the manifest shape. Thus an
explicit readiness request rejects even though the same role stacks were
successfully registered into `SkiaText`.

All five CPU scenarios passed because none awaited the host font-readiness
service; text drawing reached `SkiaText` directly. The minimal correction is to
check the already-loaded `fonts.stacks` role map and make every scenario await
the Calc tree's required `ui`, `mono`, and `display` roles before
mounting/capture. `ui` is the window body default, `mono` is demanded by the
shared title composition, and `display` is demanded by the Calculator display.
This branch applies that bounded host correction and adds a missing-role
regression; `NativeFontCollection` remains the sole authority for validating
and registering physical faces.

### Persistence is a process-global import side effect

`persistent-storage.ts` owns one module-global `valueStore` with a silent
null/false fallback. Importing `sdk/system/windows/toolkit-app.ts` installs browser localStorage at
module evaluation with:

```ts
setPersistentValueStore(browserPersistentValueStore());
```

`UiEnvironmentServices` has no persistence capability. `SplitView` reads the
global in its constructor, before mount, and writes it from divider updates.
`TableGridModel` reads it from `setPersist()` (normally during DataTable
construction/configuration before mount) and writes it on model updates.
Concrete SplitView callers include Mail, Beacon, Help, Filer, Calendar, Cards,
Machines, Spin, Text, Scribe, Surf, Viewer, and the file picker. Concrete
DataTable callers include folder/Filer, Mail, Usage, Wire, Archiver, Internals,
Wine catalog, Executor compatibility, and network settings.

This prevents two simultaneous environments from having isolated persistence
and makes import order select policy. Existing persistence tests only replace
the global and verify fallback behavior; simultaneous-environment tests cover
keyboard/overlays/preferences, not storage. The fix must be mount/environment
owned injection, with widgets deferring persisted reads until an environment
is known (or receiving an explicit store at semantic construction). Do not
replace the singleton with another global “fake fallback”; that would preserve
the isolation defect.

### Selecting a neutral environment does not select the desktop renderer

`sdk/system/windows/mount.ts` dynamically imports and directly constructs
`DomWidgetRenderer`, then passes `desktopRoot()` (or a DOM modal host) into
`appWindow.mount()`. Wrapping that mount with `environment.ownMount()` gives the
environment teardown ownership, but it does not invert renderer/target choice.
The selected environment therefore cannot launch a normal application through
a non-DOM desktop host.

Reproduction with Bun 1.4.2 (the explicit exit is needed because imported
application infrastructure leaves ambient timers):

```sh
/opt/homebrew/bin/bun -e '
const host = (await import("./sdk/gui/test-environment.ts")).recordingEnvironment();
const { installDesktopEnvironment } = await import("./sdk/system/environment/internal/ui-environment.ts");
const uninstall = installDesktopEnvironment(host.environment);
let exitCode = 0;
try {
  const { create } = await import("./apps/calc/index.ts");
  await create().show();
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  try {
    uninstall();
    host.environment.dispose();
  } catch (error) {
    console.error(error);
    exitCode = 1;
  }
  process.exit(exitCode);
}'
```

Importing `apps/calc/index.ts` without a browser succeeds. Launch then fails
with `ReferenceError: document is not defined` at `desktopRoot()` in
`sdk/platform/window.ts`, called by `app-mount.ts`. That is evidence of a
desktop mount boundary gap, not of an application import gap. The minimal
architectural fix is for the installed desktop host/environment to own root
mounting and renderer selection; `app-mount` should request a semantic window
mount and never import a concrete renderer or call `desktopRoot()`.

Shared menu/overlay policy is already on the correct side of this boundary and
must not be reimplemented in a host. `Surface.open()` and `Popover.openOverlay()`
require an explicit `UiEnvironment`; `menu.ts` keeps independent menu stacks in
a `WeakMap<UiEnvironment, MenuContext>` and routes outside-press exemptions by
semantic `WidgetId`. `environment-overlays.test.ts` proves independent stacks,
keyboard selection, dismissal, stale async menu suppression, semantic target
isolation, and environment disposal.

The concrete canvas-host blocker is native projection: the mount closure in
`canvas-ui-environment.ts` rejects every second root with “This canvas host
supports one root; use a desktop host for multiple roots.” Therefore an app
root mounted in that environment cannot open the already-correct shared
`Surface`/menu/popover as another stacked root. The remaining work is a genuine
multi-root desktop presentation/input host (ordering, hit testing, focus,
modality, capture, and disposal), not another menu engine.

## Concrete late exits and minimum repair queue

1. Add an explicit renderer capability/admission contract. Preflight the full
   initial snapshot before native allocation and every inserted subtree before
   mutation. Required native-surface kinds, editable controls/title labels,
   stack layout, canvas modes, and required frame operations must either be
   admitted or rejected with a typed, named capability result.
2. Replace Skia’s generic `RenderCommand` default with exhaustive branches.
   Commands that are impossible after successful admission should be
   unreachable assertions; optional operations such as clipboard should return
   typed rejection rather than warn/no-op or throw.
3. Replace Skia’s generic frame-command default with exhaustive handling.
   `configure`, `set-appearance`, `detach`, and the operations issued by normal
   desktop lifecycle are required, not optional. Remove protocol no-ops such as
   `set-key-handler` if shared state is the real owner.
4. Move persistence and clipboard into environment-owned services. Defer
   pre-mount persisted reads or inject the store explicitly so simultaneous
   environments cannot interfere.
5. Move desktop renderer/target selection behind the installed desktop host.
   `app-mount.ts` must not instantiate `DomWidgetRenderer` or call a DOM root.
   Extend the canvas/native desktop host to multiple stacked roots while
   preserving the existing environment-scoped menu/overlay semantics.
6. Add a shared adapter contract suite: every command result, wrong-kind
   failure, mount admission, partial-construction rollback, reentry, retained
   release/reinsert, permanent disposal, stale async completion, context loss,
   and environment disposal. Add real DOM tests for `DomCanvasSurface` worker
   pacing/mirroring and for native-surface cleanup.
7. Keep current explicit paint/layout rejections (Skia whitespace breaking,
   stack, border/texture/mask/3D) until their bounded semantic slices are
   implemented. They are preferable to silent partial output, but should move
   to admission when a mounted production tree requires them.

The fixed Yoga empty-grid behavior at `f42d532…` is current and is deliberately
not in this repair queue.
