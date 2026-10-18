# Desktop CSS belongs to the DOM renderer

Epic [#1264](https://github.com/codebutler/pc/issues/1264), CSS-containment work.

**Scope correction:** `sdk/platform/vendors/` is deferred at the user's direction and requires separate handling. Its 21 relocated adapter/test files are restored to their original paths, with CSS/DOM and behavior preserved. Only import references to the retained DOM moves change. The third-party `vendor/` tree is unchanged. This PR does not claim the full CSS-containment milestone complete while that integration work remains.

The source boundary is **`sdk/platform/renderer/dom/`**. Within the checked scope, first-party desktop stylesheets, stylesheet construction/adoption, CSS values and selectors, class projection, computed-style reads and DOM geometry measurements live here. This includes browser peers for editors, Canvas, terminal and engine surfaces, document previews, window effects, and desktop composition. It does not move browser input, storage, networking or OS observations merely because they use browser APIs.

Apps, shell and toolkit code express layout and paint as toolkit values and interaction as shared state. A DOM peer may project those values to CSS; it may not own a different feature sequence. Native Skia consumes the same retained widget state. `index.html` loads backend-owned stylesheets; early JavaScript boot failure presentation is also backend-owned and does not require service-worker TypeScript control.

## Inventory and owners

[dom-css-inventory.json](dom-css-inventory.json) records every audited production path, operation categories with line locations, and exact literal consumers (including tests). The inventory is deliberately broader than violations: a chat message's `style`, a pixel matcher, Wren `classNames`, typed widget paint and serialized document HTML are not DOM styling. The typed enforcement gate distinguishes those from DOM operations. Literal consumer resolution is not proof about computed runtime imports; browser and native checks complement it.

Generate it with:

```sh
bun scripts/renderer/inventory-css.mjs --out docs/dom-css-inventory.json
```

[dom-css-moves.json](dom-css-moves.json) records old and new source paths, including co-located tests. The reference revision is `b6dec88e3bfe2a0862332f81699b44fc51cc17e0`; the implementation branch starts from `8c0c369fd` (the subsequent blog-feed rebuild).

| Family / owner | Backend modules | Actual callers / contract |
| --- | --- | --- |
| Bootstrap and common theme | `styles/`, `base-styles`, `toolkit-styles`, `app-styles`, `shell-styles`, `build-theme-colors`, `dom-fonts`, `boot-curtain`, `boot-failure`, `boot-theme` | `index.html`, DOM environment/bootstrap, app window mount; theme data remains in `sdk/platform/theme-palette.ts`, fonts in `font-assets.ts` |
| Retained widgets and typography | `dom-renderer`, `dom-ui-environment`, `dom-styled-text`, `dom-styles`, `dom-tooltips`, `style-rule`, `stylesheets`, `css-*`, `glyph-painter` | Toolkit render commands and closed layout/paint/content values; semantic color interpretation is in shared `renderer/color-value.ts` |
| Window and desktop presentation | `window`, `window-frame-renderer`, `dialog-host`, `compositor`, `desktop-bootstrap`, `desktop-obstacles`, `dom-window-effects`, `window-effects-*`, `host-classes`, `frame-grip` | Semantic window mounts/actions and shared frame state; effects contracts remain outside the DOM directory |
| Browser observations and peers | `chrome-hit`, `document-state`, `theme-observations`, `theme`, `file-picker-peer`, `dom`, `browser-ui-services` | Platform input/display/mobile/preferences/files/shell-state modules; these receive values, dispositions or explicit domain operations, not CSS strings |
| Editor/document realization | `code-editor*`, `rich-text*`, `sheet-surface`, `pdf-raster`, `print*`, `iframe-host`, `web-view-navigation`, `color-scheme-preview` | Retained CodeEditor/RichText/Sheet/HtmlView/WebView contracts, print/export services; DOM, editor vendor and document isolation remain private |
| Canvas/engine/terminal realization | `canvas-surface`, `canvas-ui-environment`, `vector-canvas-surface`, `engine-host`, `engine-surface`, `terminal-surface` | Canvas and engine surface commands, terminal/Wayland protocols; vendor integrations remain under `sdk/platform/vendors/` for separate handling |

The existing public-import and layer-direction ledgers have only path translations for moved peers. The GUI concrete-realization gate now rejects the entire DOM backend directory, including transitive runtime imports. These boundary checks do not imply new native app support.

## Policy recovered from CSS

- Window manifests no longer accept `classNames` or a generic dialog `windowClass`. Dialogs declare `alert`, `resizable` or `floating` presentation. The shared frame builder owns alert width/height bounds, resizable floors, collapse admission, mobile viewport sizing and touch chrome. Attached sheets omit the titlebar before measurement and use shared viewport margins; the post-measurement CSS-hide/height correction is removed. Dialog paint remains active on the retained renderer even though dialogs are outside normal window activation.
- Narrow taskbar behavior uses the selected viewport service with one 640-pixel threshold. Clock, Quick Launch and Start subscribe to that shared threshold, including native host geometry; callers no longer supply CSS media queries.
- Safe-area padding and arithmetic dimensions use `environmentLength` and `calculatedLength` values. Shared code no longer parses or authors `calc(...)` / `env(...)` strings. Unsupported strings fail rather than reaching a CSS escape hatch.
- Screensaver visibility belongs to a shared bus property. Desktop icons and taskbar subscribe and release their subscriptions with their owners. CSS only realizes backend backdrop/compositing effects.
- Desktop icon/marquee layout comes from the existing shared surface; the duplicate DOM desktop sheet is removed.
- Group subordinates' window controls and mobile visibility come from shared frame construction and update when the group role or independent-close policy changes. `mobileGroupStack` is an explicit group-layout capability used by Amp; there is no renderer branch on Amp's app/group name.
- Shared frame geometry/path constants remain renderer-neutral. CSS SVG-mask generation for the resize grip is private to the DOM backend.

Removed dead source files: `css/clipart.css`, `css/yore-shareinfo.css`, `sdk/system/scripting/internal/droplet-console.css`. Removed `css/yore-file-picker-dialog.css` after its sizing moved into the semantic dialog/frame contract. Remaining `css/` sources moved to `dom/styles/`; no top-level desktop CSS directory remains. Asset URLs were rebased to the existing root font/image assets and checked in the browser.

## Every look is a typed value

Inside the DOM backend, CSS is a realization, not a source of looks. Every
colour, size and state a widget shows is a typed value the Skia renderer
reads too, and the DOM's CSS is generated from it:

- **Recipes and their states** — no stylesheet. The renderer resolves each
  widget's look with `resolveWidgetStyle` (its recipe's `RECIPE_DEFAULTS`,
  the states it is in, its authored values) and writes it inline through
  `style-declarations.ts`, exactly as Skia resolves it. Hover, press and
  focus come from an `InteractionTracker` fed by browser events
  (`dom/interaction-events.ts`), not from `:hover`/`:active`/`:focus`; the
  press target is the shared `isPressTarget` rule both renderers use.
- **Root type and ink** — `WINDOW_TYPOGRAPHY` and `WINDOW_FOREGROUND`,
  written on each mount target (Skia starts its scene from them). There is
  no `html, body` font or colour rule.
- **Native parts** — check box, radio and range (`native-controls-css.ts`,
  from `CHECK_CONTROL_DEFAULTS`/`SLIDER_DEFAULTS`), scroll bars
  (`scrollbar-css.ts`, from `SCROLLBAR_DEFAULTS`), progress bars
  (`progressCss`, from `progressDefaults`), the frame's paper skin and
  titlebar (`FRAME_PAPER`, `FRAME_TITLEBAR`), phone-mode touch sizes
  (`MOBILE_CONTROL_DEFAULTS`). Only a stylesheet reaches a UA
  pseudo-element, so these stay rules; their values are the shared ones.
- **Glyphs** are placed inline with Skia's geometry (`glyph-layout.ts`);
  the vignette is a toolkit layer (`shell/desktop/vignette.ts`).

Native form controls start plain (`NATIVE_CONTROL_RESET_CSS`): the face and
ink of where they sit, no browser border, padding or background. A recipe
that names no border therefore has none, as in Skia.

Remaining CSS serves browser mechanics: resets, selection, native control
pseudo-elements, print and font faces. The desktop palette is generated from
`theme-palette.ts` into `theme-vars.js`, which writes root variables before
TypeScript loads. Script-disabled content previews link the matching generated
`theme-colors.css`, which also carries the default monospace stack. The early
script writes the boot band and the selected monospace stack; `tokens.css` is
gone. `boot-document.js` writes the document and virtual-screen geometry,
background, touch action, and native colour scheme before TypeScript loads;
those global rules are no longer in the base sheet.
The early document script also pins the window-content layer to the desktop
z band and gives it the initial hidden opacity. The font-ready callback writes
the revealed opacity directly; `fonts-loaded` remains a readiness marker.
Blueprint glyph tint now uses a generated root theme value on the image
itself. That value points to the same SVG whose matrices the Skia painter
uses; the base sheet no longer needs a light/dark selector for the glyph.
Phone window layout now applies the same editable-field touch defaults in
the retained Skia scene that the DOM renderer applies to phone documents.
Standard dialog buttons already take their mobile size from the toolkit;
toolbar, icon and caption buttons keep their desktop sizes.
Workspace parking and minimization now share one DOM display projection.
The frame and canvas-host compositor both call it, so a minimized window
held for a taskbar preview retains a box without a CSS `!important` rule.
The host reads that projection's result directly instead of forcing another
computed-style read. Hosted window presence uses an inline filter projected
from the shared frame state; no class selector decides whether it applies.
The remaining frame transition values live in shared `window-motion.ts`.
The DOM frame writes its background, carried and settling transitions inline;
the frame sheet only retains the global drag cursor rule. Skia's programmed
window movement samples the same ease-in-out curve as the DOM transition.

## Reviewed exclusions

The vendor-adapter directory is an explicitly deferred integration area. The other exclusions below distinguish content and development tooling from desktop styling.

| Path | Purpose and isolation |
| --- | --- |
| `apps/beacon/service/rss.ts` | RSS article metadata markup inside isolated reader content |
| `apps/omnia/sections.ts` | Dictionary article markup passed to HtmlView |
| `apps/omnia/store.ts` | Encyclopedia contents document passed to HtmlView |
| `apps/omnia/content.ts` | Encyclopedia document styling passed to isolated HtmlView content |
| `apps/surf/store.ts` | About/error documents inside WebView |
| `apps/page/export.ts` | Serialized HTML export files |
| `sdk/lib/markdown.ts` | Standalone rendered Markdown documents, used in isolated reader views |
| `sdk/platform/native/web-document-host.ts` | Font stylesheet and bytes served inside isolated HTTP web documents on native Bun; no desktop styles or DOM operations |
| `sdk/system/web/internal/directory-page.ts` | HTTP directory listing response document |
| `shell/system-defaults.ts` | Seeded user website document, not shell chrome |
| `sdk/platform/vendors/flash/player.html` | Independently loaded Flash player document |
| `sdk/platform/vendors/emulatorjs/player.html` | Independently loaded emulator player document |
| `tracker-check.html` | Standalone tracker diagnostic page; not loaded by desktop boot |
| `web/welcome-to-yorenet.html` | System web page in `/System/Web`, rendered by Surf's Gecko engine; not loaded by desktop boot |
| `sdk/platform/vendors/` | Deferred vendor integrations, retaining their existing CSS/DOM unchanged; only imports follow the retained DOM moves |
| `vendor/` | Pinned third-party sources and styles, unchanged; their repo-owned adapters remain separately deferred |
| `docs/`, `blog/` | Static documentation and published articles, not runtime desktop presentation |
| `scripts/` except `scripts/native/` and `scripts/build-theme-colors.mjs` | Development, browser probes and test fixtures; not shipped desktop UI. The native production host and theme build entry **are checked** |
| `*.test.*`, `*.spec.*`, `*.fixture.*`, `fixtures/` | Isolated test markup and negative cases, never application styling sources |
| `sdk/wren/generated/` | Generated bindings; generated from checked public toolkit sources, not a desktop CSS source |
| Hidden directories and `node_modules/` | Git metadata, other worktrees, local tooling and installed dependencies |

The ten content modules are exempt only from CSS **literal** checks. Selectors, style writes, stylesheet injection and DOM measurement remain forbidden there. The two independent player HTML documents, the tracker page and the welcome web page are exact-path exclusions. The vendored stylesheet paths are `vendor/xterm/xterm.css`, `vendor/wasm4/wasm4.css`, and `vendor/emulatorjs/data/emulator.css`. Vendor CSS is not copied into a new first-party stylesheet: the existing integration adopts the vendor-owned resources.

## Enforcement

```sh
bun scripts/check-dom-css-boundary.mjs
bun test scripts/check-dom-css-boundary.test.mjs
bun run typecheck
```

`typecheck` runs the boundary gate in CI, and the configured full test command runs its negative fixtures. It scans TypeScript/JavaScript and HTML as well as `.css`, including new untracked production files. It rejects inline styles, class toggles/attributes, constructed/adopted/injected stylesheets, CSS references outside the backend, selector calls, computed-style reads, DOM dimensions and geometry, CSS length expressions, and imported CSS authoring helpers. TypeScript symbol declarations distinguish DOM members from semantic data with the same names; structural checks also catch common untyped and bracket-access patterns. HTML entry points may link only backend-owned stylesheets. Comments are not code.

This is an architectural guard, not an adversarial JavaScript information-flow proof: computed property names or intentionally concealed code require ordinary source review. The checked scope has no violation ledger; vendor-adapter styling is explicitly outside this PR’s enforcement scope and remains visible in the inventory as `deferred-vendor-adapter`.

## Verification

The reference is the merged foundation revision above, served with the same pinned browser dependencies. Production service-worker servers run on ports 8931 (reference) and 8932 (changed). Reproduce with fresh test profiles; the scripts create scoped browser sessions.

```sh
bun run visual:shell:compare -- \
  --before-url http://127.0.0.1:8931/ --after-url http://127.0.0.1:8932/ \
  --out /private/tmp/css-compare \
  --apps calc,text,brush,page,sheet,slide,terminal,settings-display --scenes all
bun scripts/visual/check-dom-css-matrix.mjs \
  --before http://127.0.0.1:8931/ --after http://127.0.0.1:8932/ \
  --out /private/tmp/css-matrix
YORE_E2E_URL=http://127.0.0.1:8932/ bun scripts/e2e/retained-sheet-formula.mjs
YORE_E2E_URL=http://127.0.0.1:8932/ bun scripts/e2e/retained-display.mjs
```

- **61 browser captures:** manifest geometry and computed styles exact. Of pixel-compared captures, two differ only at the blinking caret: Text (14 pixels) and Terminal (127 pixels). Four existing volatile captures remain marked `pixelCompare:false`; no tolerance or masking was added. Full screenshots and both difference images were inspected. The committed [Brush screenshot](../blog/assets/css-belongs-to-the-renderer/brush-desktop.png) shows toolbar, palette, canvas, desktop icons and taskbar.
- **Seven additional matrix states:** dark/bottom, light/top, light/narrow/left, dark/retina/right, mobile alert, mobile Amp group and an attached sheet. Geometry matches across revisions at 1×/2× scale; real Calculator input produces `9`, and Enter dismisses both the modal alert and attached sheet. Screenshots were inspected for complete chrome and content. Live-clock pixel differences are separate from geometry. The pre-existing mobile Amp offscreen panel placement is unchanged.
- **Editor/display E2E:** Sheet formula editing, keyboard commit and geometry pass; Display swatch/checkbox persistence, refresh and close lifecycle pass. The moved plain-JavaScript fatal-boot helper also renders its title/detail in a fixed full-screen panel.
- **Known baseline E2E failures:** `retained-dom-renderer.mjs` reaches a radio fixture missing the required keyboard composition (`bindDesktop` on undefined). `retained-terminal-surface.mjs` reads initial terminal fit before asynchronous readiness (0 columns/rows). Both fail identically on the reference with the same pinned dependencies. Production fallback, timeouts and expectations were not weakened.
- **Shared regressions:** mutable group role/control visibility, mobile dialog constraints, modal work-area resize/centering, responsive threshold subscription cleanup, typed arithmetic rejection, and saver hide/restore have focused coverage. The full shared shell scenario passes 122 assertions in 13.15 seconds under its unchanged 60-second limit.

Native verification uses the existing verified 21-archive Skia cache, with the actual FFI library and GPU tests enabled:

```sh
YORE_SKIA_FFI_LIBRARY="$HOME/Library/Caches/Yore Native/skia/ffi/libyore-skia.dylib" \
YORE_SKIA_GPU_TESTS=1 bun test --parallel=1 \
  sdk/platform/native/skia/ffi.test.ts scripts/native/desktop.test.ts \
  scripts/native/skia-brush.test.ts \
  sdk/platform/renderer/skia-window-collapse-text.test.ts \
  sdk/platform/renderer/skia-dialog-presentation.test.ts
```

The mobile dialog test paints the same shared Window through actual native Skia and browser CanvasKit using supplied fonts. Geometry and the complete raster are byte-identical, and tracked native resources return to zero. This is component realization evidence, not native document/modal admission. The companion GPU tests exercise actual SDL/Metal frame acquisition/presentation and cleanup; Brush tests retain exact pixel/storage semantics.

Inventory reproduction:

```sh
bun scripts/renderer/inventory-css.mjs --out docs/dom-css-inventory.json
bun scripts/build-theme-colors.mjs --check
```

Final local gates (macOS arm64, Bun 1.4.2):

- `bun run lint`, `bun run format:check`, and `bun run typecheck`: pass. The initial boundary gate reported zero violations; after scope correction it explicitly excludes vendor adapters and reports that deferral.
- `bun run test`: 6,422 pass, 8 optional skips, 3 timing failures (Wren worker startup/prelude and Minesweeper's existing 5-second timeout) while other worktrees were active.
- `bun run test --parallel=1`: 6,424 pass, 8 optional skips, 1 timing failure; Wren all-module startup measured 149.9 ms against the unchanged 100 ms limit. This aggregate run is **not claimed green**.
- `bun test sdk/wren/bindings/bindings.test.ts` in fresh isolated processes: reference 129 pass (worker 30.5 ms, all modules 47.1 ms); changed 130 pass (worker 41.8 ms, all modules 63.5 ms). Both pass the original budgets. The additional JSX negative fixture was also rerun after the aggregate suite. No test timeout, performance budget or CI flag was changed.
- Native command above: **18 pass, 191 assertions**, no skip, including actual Metal presentation and exact mobile raster comparison.

The checked-in test and comparison commands reproduce the evidence; temporary screenshots and local caches are not required handoff inputs. Native document/modal/sheet admission, IME, OS drag/drop, media and accessibility remain the separately tracked epic milestones. Containing CSS neither admits those capabilities nor claims full catalog acceptance.


## Vendor-adapter scope correction

The adapter rollback restores original paths and code, including all existing CSS/DOM. An AST comparison against `8c0c369fd` verifies that changed adapter sources differ only in import specifiers required by the retained DOM relocation; original comments are restored. No third-party dependency pins, generated vendor bundles, worker behavior, engine lifecycle or styling implementation changes are included. The source-move inventory now contains 96 retained moves. The earlier browser/native evidence above records the CSS/DOM implementation; the correction passes lint, formatting, configured typecheck and the full single-worker suite (6,427 pass, 8 optional skips, zero failures, 88,096 assertions). The boundary test now also verifies the explicit vendor-adapter deferral.
