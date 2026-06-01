# pc-ui v2 — Widget Pixel-Parity Harness + Re-creation Plan

> **Driver:** Eric, 2026-06-01. "We re-create v1's styles correctly using our styled Solid
> components, our emotion + recipe helpers — NOT by reusing v1's CSS. Capture renderings of
> every v1 *widget* (the messy mix of web components + ad-hoc code), compare our new widgets
> for pixel accuracy, build an HTML page with v1 | v2 | diff side by side (like the window
> parity page). Done entirely by a workflow. The v2 spec widget catalog is the master list."

> **Master list = the spec's widget catalog.** `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md`
> §"Widget catalog (63: 10 primitives + 49 universal widgets + 4 DOM-only)". Every widget there
> is a parity target.

## Goal
For **every visually-rendered widget in the spec catalog**: the v2 widget (built from our
primitives + `styled()` + emotion `style:{}` + `recipe()`) renders **pixel-identical** to its
v1 counterpart. Verified by a **deployed HTML page** (`/widget-parity/index.html`) showing, per
widget, **v1 | v2 | diff** at matched dimensions + the diff %. The bar is **~0% per widget**
(only unavoidable edge-AA). We re-create v1's look in OUR components — we do NOT adopt v1's CSS.

## Non-goals / rules
- **Emotion + recipe only** (the v2 model). NO adopting `css/cb-*.css`, NO `.cb-*`/`px-*` class
  hooks, token colors only, `var(--cursor-*)`. We REPRODUCE v1's computed style in `style:{}`.
- Pixels are determined by the computed layout, which we fully control → identical layout =
  identical pixels. "Close" is not acceptable; drive each widget's diff to ~0, measured.
- Non-visual widgets are EXEMPT from pixel-diff (no visible DOM): `Audio`, `TrayIcon`,
  `KeyboardShortcut`, `Transition`, `AppRoot`, `KeyboardShortcut`. They get a behavioral check, not a shot.
- Heavyweight DOM-only widgets (`RichTextEditor`, `CodeEditor`, `Video`, `Webview`) wrap
  third-party/native surfaces — capture the CHROME we own around them; the inner editor/video
  is out of scope for pixel-diff.

## Master widget list (from the spec catalog)
Each agent resolves the **v1 source** for its widget by reading the v1 tree (origin/main), and
the **v2 file** under `js/lib/pc-ui/widgets/` (or `pc-ui-dom/widgets/`). Known v1 sources:

| Group | Widgets | v1 source (origin/main) |
|---|---|---|
| Primitives (11) | Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range, NativeSelect, FileInput | `css/base.css` (form controls), native |
| Layout (3) | VStack, HStack, Grid | (layout primitives — flex/grid; no v1 component) |
| Foundation (4) | Label, Button, Icon, Tooltip | `css/base.css` (`.cb-*` buttons/labels), `css/icons.css` (`px-*`), `js/tooltip.js` |
| Form (9) | TextField, Slider, Select, ColorPicker, DatePicker, TimePicker, Autocomplete, TokenField, FormField | `css/base.css`; v1 has no dedicated component for most — match v1's form aesthetic + closest in-app usage |
| Content (4) | Identicon, Badge, Banner, Chip | `js/identicon*`, ad-hoc badge/banner/chip markup in v1 apps |
| Layout/chrome (8) | Card, Expander, Splitter, Divider, Sidebar, Toolbar, Statusbar, AppBar | `js/components/cb-sidebar.js`, `cb-toolbar.js`, `css/cb-window.css` (cb-statusbar), `js/splitter.js` |
| Nav/selection (8) | Tabs, Menu, ContextMenu, Popover, ListTile, ListView, VirtualGrid, Tree | `js/components/cb-tabs.js`, `js/menu.js`, `js/context-menu.js`, `js/icon-tile.js`, `js/components/cb-tree.js` |
| Data (4) | Table, Spreadsheet, Empty, Progress | `js/components/cb-table.js`, `cb-empty.js`, native `<progress>` (base.css) |
| Window/root (4) | AppRoot*, Window, DocumentWindow, Dialog | `js/components/cb-window.js` + `css/cb-window.css`, `js/dialog.js` |
| Media (2) | Img, Audio* | native `<img>`/`<audio>` |
| Effects (3) | Transition*, TrayIcon*, KeyboardShortcut* | — (non-visual / behavioral) |
| DOM-only (4) | RichTextEditor, CodeEditor, Video, Webview | `js/code-editor.js` (CM), native |

`*` = non-visual / wrapper → behavioral check, not a pixel shot.

## Harness architecture (`scripts/visual/widgets/`)
1. **`manifest.mjs`** — the master list as data: `[{ id, name, group, v1Source, v2File, sample, size }]`,
   where `sample` describes the representative render (props + content) used for BOTH v1 and v2 so
   the comparison is apples-to-apples, and `size` is the fixed capture box (so v1 + v2 are equal
   dimensions → clean diff). Derived from the spec catalog; one entry per visual widget.
2. **`v1-gallery/`** — a static page (`index.html` + a small boot script) that, for each manifest
   entry, renders the **v1** widget in a labeled fixed-size cell (`data-widget="<id>"`): instantiate
   the `cb-*` web component / apply the `base.css` class / mount the ad-hoc markup, with the entry's
   sample content. Served from an **origin/main worktree** (reuse `ref-v1.sh`'s worktree+serve
   mechanism). The v1 page loads v1's real stylesheets so each cell looks exactly as v1 renders it.
3. **`v2-gallery/`** — the parallel page rendering each **v2** widget (our emotion components) in
   matching cells with the SAME sample + size. Built on the existing widget-spec entries where they
   exist (`js/apps/widget-spec/entries/*`); add missing ones. Served from the current tree.
4. **`capture.mjs`** — headless chromium screenshots each `[data-widget="<id>"]` cell from the v1
   gallery (worktree-served) and the v2 gallery (current-served), at the manifest `size` → 
   `widget-parity/v1/<id>.png`, `widget-parity/v2/<id>.png`.
5. **`diff.mjs`** — pad-to-common-canvas + pixelmatch each pair (reuse the `parity.mjs` helpers) → 
   `widget-parity/diff/<id>.png` + a `% differ` per widget.
6. **page build** — emit **`widget-parity/index.html`**: a table grouped by catalog section, per
   widget a row **name | v1 | v2 | diff | %** (checkerboard bg, `image-rendering:pixelated`, relative
   paths so it deploys under the PR-preview subpath). Sorted worst-diff-first within each group.
   Committed (self-contained) so it deploys to `/pr-preview/pr-N/widget-parity/`.

## Workflow stages (executed entirely by agents)
**Stage 1 — Harness (parallel where independent).** Build `manifest.mjs` (one agent, the master
list from the spec catalog), the v1-gallery + v2-gallery (each its own agent — distinct dirs), and
the capture/diff/page scripts (one agent, reusing `parity.mjs`/`png-diff.mjs` helpers).

**Stage 2 — First page (sequential, after Stage 1).** Run `ref-v1.sh`-style worktree serve of the
v1 gallery + capture; serve the v2 gallery + capture; diff; build `widget-parity/index.html`. This
is the **first deliverable Eric asked for** — the side-by-side v1|v2|diff page for every widget.
Commit it.

**Stage 3 — Re-create to pixel parity (parallel, one agent per widget, distinct files).** For each
widget whose diff is > ~0%: the agent reads the v1 source (computed style + box structure) and
re-creates it EXACTLY in the v2 widget's `style:{}` / `recipe()` (emotion only), then re-captures
that widget + re-diffs in a closed loop until the diff is ~0. Each agent owns ONE widget's
file(s); the gallery cells give a fast, isolated inner loop (no full app needed). Report the final
% per widget.

**Stage 4 — Verify.** Regenerate the full `widget-parity` page; report every widget's final diff %
+ the gate (`tsc`/`bun test js/lib/pc-ui*`/`lint-dom-ban`/`escape-e2e` stays BLOCKED). Done = every
visual widget ~0%.

## Success bar
- `/widget-parity/index.html` deployed; every visual widget row shows ~0% (only edge-AA).
- All re-creation in emotion/recipe (no `.cb-*`/`px-*`, no adopted v1 CSS); gate green; escape BLOCKED.
