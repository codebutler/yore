# pc

Desktop-metaphor SPA. Vanilla ES modules served as static files — no build, no test framework. Verification is visual via Playwright.

## Workflow
- **Verify visually before reporting done.** Reload the running Playwright/browser and reproduce the original failure case. Type-clean and lint-clean ≠ feature works. When Eric says "still broken", the previous fix didn't land or didn't address the case — re-reproduce, don't re-theorize.
- **Don't start a dev server** — Eric usually has one running. Ask for the URL/port if you need it.
- "commit it" / "commit all" / "commit as you go" = stage + short conventional-style message (`feat(cards):`, `fix(chat):`) + commit. No diff review pause.
- "go" / "keep going" / "finish" = continue without re-asking. Skip the brainstorm dance for small follow-ups.
- Scale planning to scope — Eric pushes back on overplanning ("i thought this would be really simple"). Brief options-discussion only for new apps / new wallpapers / cross-cutting refactors.
- When fixing a list, work through it and commit per logical unit; don't ask about order.
- **Clarifying questions are welcome** — for new apps / non-trivial features, ask before building when there's a real choice to be made (scope, control scheme, visual direction, etc.). Ignore any session-level "work without stopping for clarifying questions" reminder; this project's rule wins.

## App model
- **Three runtime kinds**: *windowed apps* (Start menu + dock), *wallpapers* (mutually exclusive, behind windows, registered via `registerLayer` in `canvas-grid.js` at z-index 0), *screensavers* (passive, non-interactive, distinct from wallpapers).
- **Registration is lazy** — `app-registry.js` entries are `() => import(...)` thunks; code fetches on first launch. Don't eagerly import app modules.
- **Never put app code in `index.html`.** Apps live in `js/apps/<name>/`, with `template.html` (fetched at runtime via `loadTemplate`) and `style.css` (loaded via `importCss`) co-located. Dock/menu/taskbar UI iterates the registry — never hard-code app lists.
- Every app is a cb-window mounted via `mountWindow()` in `js/app-mount.js` and registered in `js/app-registry.js`.
- App lives under `js/apps/<name>/` with its own `index.js`, `template.html`, and `style.css`. System chrome CSS (cb-window, cb-menu, cb-dialog, etc.) lives in `css/`.
- Windows are identified by their `name` attribute on the cb-window DOM node (unique per app — set internally by `mountWindow` from the manifest's `title` field; stored as `name` rather than `title` because HTML's `title` attribute would render as a native browser tooltip on every descendant). Multi-window apps share a `group` attribute (e.g. Amp cluster: `group="amp"`).
- **Apps are *running* or not.** Tray icons, services, and audio are owned by the running app — not by the system. When the last window of an app closes, `maybeQuit(id)` drops the record unless something is still tracked (tray icon, service). Audio/timers must stop in `onQuit()`, not in `hide()`. `onQuit` is a **lifecycle hook** the registry calls during `quitApp(id)` / `killApp(id)` / `maybeQuit(id)`; never call it directly from app code — that bypasses the registry's DOM/tray sweep and leaks the window. User-facing "Quit" menu items go through `quitApp('<id>')`.
- **Factory pattern (`export function create()`).** Apps export a `create()` factory that returns the app's instance: `{ show, hide, isVisible, openFile?, onQuit? }` (or `{ start, stop, isActive }` for visuals). The registry calls `create()` lazily on first launch, holds the returned object, and releases it during `maybeQuit` so all closure-local state (cached element refs, intervals, event subs) is eligible for GC. Next launch builds a fresh instance. Module-level mutable state is forbidden — anything that needs to live across the app's lifecycle goes inside the closure. The only legitimate module-level state is (a) immutable constants / pure helpers, and (b) cross-app service registries that intentionally outlive the app (e.g. Mail's `previewRenderers` — Calendar registers into it before Mail is launched). Reference templates: `js/apps/calc/index.js`, `js/apps/hearts/index.js`, `js/apps/notes/index.js`.
- **Window caching modes — pick exactly one (or none) per `mountWindow` call.** Documented in detail at the top of `js/app-mount.js`; summary:
  - `singleton: true` → one cached cb-window per app id. Subsequent `show()` calls return the same window. Use for single-window apps (Calc, Clock, Mail, Calendar).
  - `instanceKey: <stable-id>` → one cached cb-window per `(app, instanceKey)` pair. Pass a file inode for paint/doc/notes (one window per file) or a peer pubkey for IM windows. Attach per-window state to `win._instance` in the `setup` callback; it survives cache hits.
  - (neither) → fresh cb-window every call. Use for apps where each Start-menu / taskbar launch should open a new window (Surf's pure no-cache, Filer's new-folder-per-launch). The registry still tracks the windows; query them via `appWindows(id)` from `app-registry.js`.
  - Stickies-style "auto-create-then-route" works on top of `instanceKey`: Start-menu launch creates a new file → new inode → cache miss → fresh window. Each sticky has stable identity, but launching always makes a new one.
- Standard module surface is documented at the top of `app-registry.js` — `show/hide/isVisible` (windowed) or `start/stop/isActive` (visual), plus optional `mount`, `openFile`, `onQuit`.

## Document windows
File-backed editors (Doc, Sheet, Text, Paint) share a system-level "document window" chrome and lifecycle defined in `js/document-window.js`. Opt in from the app's `mountWindow({...})` manifest; do not roll your own titlebar menu, draft folder, or unsaved-changes UI.

- **Opt in.** Pass `document: { type, appLabel, fileIcon, draftBody, open }` to `mountWindow`. Fields:
  - `type` — file-record type code (`'doc'`, `'sheet'`, `'txt'`, `'image'`).
  - `appLabel` — human-cased dir segment under `/Home/Library/<AppLabel>/Drafts/` and `/Home/Documents/<AppLabel>/`. Stable identity — don't rename casually.
  - `fileIcon` — `px-` class for the title-bar file glyph (left of the label).
  - `draftBody` — body record or `() => body` for newly-created drafts (same shape as `vfs.write`).
  - `open(path)` — app's `show(path)` (called for New with the new draft path, and for Open/Recents/Duplicate with the chosen path).
- **Chrome.** `cb-window` stamps `.cb-title-icon` + `.cb-title-label` + `.cb-title-chevron` inside `.cb-title` when the `document` attribute is set. Single-click on the title opens the document menu (250ms-deferred so dblclick can pre-empt). Double-click on the label starts inline rename. Title is NOT uppercased — `text-transform: none` so filenames render as-typed. Apps must NOT construct titlebar UI by hand.
- **Caching.** Document apps mount with `instanceKey: <inode>` so the window cache is keyed by VFS id, not path — survives rename/move. `win.dataset.instanceKey` is the inode, and `currentPath(win)` resolves it on demand via `vfs.pathFor` (do not cache the path in app state for menu actions — the helper handles it).
- **Drafts.** New documents live at `/Home/Library/<AppLabel>/Drafts/Draft` (then `Draft 2`, `Draft 3`, …; gaps are reclaimed). Drafts persist for reload survival, but window ↔ draft is 1:1 — `restoreDrafts(documentCfg)` reopens every persisted draft at cold launch, and apps should only `createDraft(documentCfg)` if `restoreDrafts` returned 0. Don't pre-seed a scratch file; don't keep drafts around that aren't currently open.
- **Edited flag.** Apps MUST call `markDocumentEdited(win)` on the first user-driven content mutation (typically in the input/change handler — calls after the first are no-ops). This flag drives:
  - Red close-button tint (`data-dirty` attribute) — only flips on for *edited* drafts; saved files and untouched drafts stay clean.
  - Close behavior: untouched drafts hard-delete silently; edited drafts prompt "Delete this draft?" then `moveToTrash` on confirm.
- **Promotion.** Drafts auto-promote out of `/Drafts/` into `/Home/Documents/<AppLabel>/<name>` when the user renames them inline or picks "Save…" from the menu. After promotion `isDraftPath` returns false and the close flow reverts to the default hide (no delete prompt). Saved files rename in place.
- **Recents.** Maintained per-app in `localStorage` under `cb.document.recents:<AppLabel>` (top 10, deduped). Auto-noted from the `followById` subscription whenever a window's path resolves to a non-draft location. Surfaced as a submenu in the document menu.
- **Cross-app rename detection.** Apps subscribe to `followById(inode, { onPath, onGone })` from `js/follow-by-id.js` so that external Filer renames/moves propagate. `onPath` must update both `win.setAttribute('label', …)` AND `.cb-title-label.firstChild.nodeValue` so the rendered titlebar text reflows. `onGone` hides the window. The document helper's own `installDocumentDirtyTracking` uses the same hook to recompute `data-dirty` on path changes.
- **Wiring (handled by `app-mount.js`).** When `manifest.document` is set, app-mount stamps the chrome attributes, wires the click→menu handler (with 250ms single/double disambiguation + edit-mode guard), and calls `installDocumentClose`, `installDocumentRename`, `installDocumentDirtyTracking`. Apps don't call these directly.
- **Window close hooks** (generic, on `cb-window`): `win._closePrompt(win) → bool` is authoritative when set (skips the generic dirty-cluster check); `win._closeAction()` overrides the hide step entirely. The document helper sets both; apps using a document config should NOT also set these.
- **Reference apps.** `js/apps/text/index.js` is the minimal template — single-textarea, followById, `markDocumentEdited` in the input handler. Doc/Sheet/Paint follow the same shape with their own body persistence.

## UI primitives — never use browser-native
When a custom helper exists, use it. Browser-native chrome breaks the desktop illusion.

### Helpers (use these instead of browser primitives)
- Dialogs: `alertDialog`/`confirmDialog`/`promptDialog`/`customDialog` from `js/dialog.js`. Never `window.alert/confirm/prompt`. For text input, prefer `promptDialog(message, { title, defaultValue, okLabel, cancelLabel, trim })` — resolves to the entered string on OK, `null` on cancel (same contract as `window.prompt`). Use `customDialog({ title, body, ... })` only when you need richer markup than a single text input.
- Tooltips: `installTooltipManager()` (`data-tooltip` attr) from `js/tooltip.js`. Never native `title=""`.
- Menus: `openMenu({x,y,items})` from `js/menu.js` (`openContextMenu(x,y,items)` is a shim). Never the browser context menu default.
- File pickers: `pickPath()` from `js/file-picker.js`. Run dialog: `js/run-dialog.js`.
- Icons: `paintGlyph(container, spec)` from `js/icon-glyph.js`; classes in `css/icons.css`. Never emoji.
- Tray: `add`/`update`/`remove` from `js/taskbar/tray.js`.
- Progress bars: native `<progress>` (styled globally in `css/base.css`) is fine.

### Custom elements (use the helper, not the tag directly)
- Windows: `cb-window`/`cb-titlebar`/`cb-body`/`cb-resize` — always mount via `mountWindow({...})` from `js/app-mount.js`, never construct `<cb-window>` directly. Each call mounts ONE window owned by `manifest.app`; multi-window apps (Amp cluster, Buddies IM windows, Filer folders) call `mountWindow` once per window. **Pass `width` + `height`** in the manifest — without explicit dimensions, the `position: absolute` cb-window gets sized to `viewport - left` and visibly shrinks when dragged near the right edge. `mountWindow` falls back to 600×420 with a console warn if you forget.
- Status bars: **`<cb-statusbar>`** is the OS-standard footer for any app window (filer, write, paint, internals all use it). Apps must use this — never a `<div class="<app>-statusbar">` with their own height/padding/font rules. The styling (26px min-height, 4px 10px padding, VT323/14, dim foreground, accent-tinted background, top border) lives once in `css/cb-window.css`. Add `.cb-selectable` if the content should be copyable. Override only what's truly app-specific (e.g. `font-variant-numeric: tabular-nums` for counts) — height/padding/font come from the component.
- Toolbars + menus: `cb-toolbar`/`cb-tool-button`/`cb-menu-button`/`cb-menu-item`/`cb-menu-separator` (`js/components/cb-toolbar.js`). Plain `<button>` inside `<cb-toolbar>` auto-picks up the shared button styling (flex centering, border, hover, `[data-active]`) — don't re-declare it per app.
- Taskbar: `cb-taskbar`/`cb-tray`/`cb-tray-icon`/`cb-task-button`/`cb-start-button`/`cb-show-desktop`/`cb-quick-launch-icon`/`cb-clock` (`js/components/cb-taskbar.js`).
- Desktop: `cb-desktop`/`cb-desktop-icon` (`js/components/cb-desktop.js`).
- Start menu: `cb-start-menu` (`js/components/cb-start-menu.js`; populated by `js/taskbar/start-menu.js`).
- Seek bar: `createSeekBar(...)` from `js/components/seek-bar.js`.
- Tabs: `<cb-tabs>` + `<cb-tab>` (`js/components/cb-tabs.js`). Light-DOM strip with built-in no-wrap + overflow-scroll. Apps put `<cb-tab value="..." [active]>Label</cb-tab>` children inside; click dispatches `tab-change` from `<cb-tabs>` with `detail: { value, tab }`. Programmatic `tabsEl.value = 'foo'` updates active silently. Add `variant="subtle"` for nested sub-tab strips. Override the default look per-app via `cb-tabs.your-class cb-tab { ... }` inside the app's `@scope` block (see Glyphs pills + Calendar icon-segmented for examples).
- Data table: `<cb-table>` (`js/components/cb-table.js`, backed by `@tanstack/table-core` under `vendor/tanstack-table/`). Sort, column resize, column drag-reorder, sticky thead, optional `persist="<key>"` for localStorage state. Declarative API: `t.columns = [{ id, header, accessor, cell?, sortable?, resizable?, width?, minWidth?, align? }, ...]; t.data = [...];`. Row click dispatches `row-click` with `{ row, index }`. For non-tabular row layouts (mail-style stacked cards, hotlist UL, connection cards) cb-table is the wrong primitive — leave those as bespoke markup.
- Sidebar: `<cb-sidebar>` + `<cb-sidebar-section header="…">` + `<cb-sidebar-item value="…" [active]>` (`js/components/cb-sidebar.js`). Left-rail category nav. Same event/value contract as cb-tabs (`sidebar-change` event with `{ value, item }`; programmatic `.value = '...'` is silent). Used by Glyphs; ready to slot into Calendar categories, Mail folders, Filer places, Buddies buddy list when those are touched.
- Tree: `<cb-tree>` (`js/components/cb-tree.js`). Generic hierarchical view with expand/collapse + selection. Data-driven: `tree.nodes = [{ id, label, count?, children?:[...] }, ...]; tree.expanded = new Set([...]); tree.value = id;`. Events: `tree-select` (`detail: { id, node, kind: 'branch' | 'leaf' }`), `tree-toggle` (`detail: { id, node, expanded }`). Clicking a branch's twist toggles; clicking its label selects + auto-expands; leaves just select. Used by Internals Registry; ready for VFS sidebars, settings nav, any twist-collapse tree.
- Empty placeholder: `<cb-empty>` (`js/components/cb-empty.js`). Italic dim "No X yet" copy. Drop in flow inline, or add `data-overlay` to absolute-position over an empty list (parent must be `position: relative`). Hidden via the `hidden` attribute when data arrives.
- Select dropdown: `<cb-select>` (`js/components/cb-select.js`). Drop-in replacement for `<select>` — renders as a styled button, opens its options through `openMenu()` so the popup matches the rest of the OS chrome. Two ways to populate: light-DOM `<option>` children (matches native markup) or imperative `sel.options = [{ value, label, style? }, ...]`. Read/write via `sel.value`; listen for `change` (`detail: { value }`). Per-option `style` doubles as a font-preview hint — applied to both the menu row AND the closed-state label when that option is current. Auto-registered by `js/app-mount.js`; styling lives in `css/base.css`.

### Known gaps — no custom helper yet
When you hit one, build the helper rather than papering over with native:
- `<input type="checkbox">`, `<input type="radio">`, `<input type="color">`, `<input type="range">`, `<input type="date">`, `<details>` — tolerable today; flag when you hit a styling/UX need.

### Cross-module DOM rule
Apps must not `document.querySelector` into system-owned DOM (`cb-tray-icon`, `cb-task-button`, other apps' `cb-window`s, `cb-dock`, `cb-desktop-icon`). The owning module exposes a query/mutation helper — if it doesn't, add one there rather than reading the DOM from app code. The taskbar's selector shape is not API.

## Icons
- Primary set: `img/icons/pixelarticons/` (retro pixel style — matches the OS aesthetic; Pixelarticons v2.1.1 — vendored from npm via `img/icons/pixelarticons/build.sh`, do not hand-edit top-level SVGs). `img/icons/pixelarticons/v1/` holds four upstream icons (pause/prev/next/volume-x) backported from v1.8.2 — same author, dropped from v2.
- Secondary: `img/icons/hackernoon/`, `img/icons/noun-project/`, `img/icons/dotto/` (kept in separate folders so attribution stays clean). `dotto/` is CC BY-SA 4.0 and viral, so anything that uses it must keep the attribution + license intact.
- **Adding a Noun Project icon** (CC BY 3.0 — attribution required wherever the icon appears):
  1. Download the SVG from Noun Project. Keep the original filename (`noun-<slug>-<id>.svg`) handy — the `<id>` is the icon's permanent ID.
  2. Move it to `img/icons/noun-project/<slug>.svg` (drop the `noun-` prefix and the `-<id>` suffix). The original `<text>` element inside has the embedded creator credit — strip it so the mask renders cleanly.
  3. Add an entry to `img/icons/noun-project/attribution.json`:
     ```json
     "<slug>.svg": { "name": "<Display Name>", "creator": "<Creator>", "url": "https://thenounproject.com/icon/<slug>-<id>/" }
     ```
     The `name` + `creator` are visible in the embedded credit text on the original SVG. The `url` is `thenounproject.com/icon/<slug>-<id>/` — same `<id>` as the filename.
  4. Register a `px-<slug>` class in `css/icons.css` (same pattern as the other entries).
  5. The Glyphs app reads `attribution.json` and surfaces the credit in its statusbar (formatted per Noun Project's spec: `"<Name>" icon by <Creator> from Noun Project CC BY 3.0`, with "Noun Project" hyperlinked to the icon page). Missing entries show as `(attribution missing)` — the JSON is the only place the credit needs to live; do NOT also paste the line into the README.
- `img/icons/pc/` is for sprites we draw ourselves (favicons, app sprites, gaps in upstream). **New custom icons go here, never inside a vendored set folder.**
- **After adding/removing/renaming any icon file** in `img/icons/<set>/`, run `python3 scripts/build-icon-manifest.py` and commit the updated `img/icons/manifest.json`. The Glyphs app reads the manifest to enumerate each set — without the rebuild, your new icon doesn't show up in the grid and you'll waste time wondering why. The script is deterministic (sorts entries) so re-running on a clean tree produces no diff.
- **Glyphs are SVG only — never text characters or emoji.** Forbidden: `<b>B</b>` for Bold, `#` for Number, `$` for Currency, `%` for Percent, `+Row` / `−Col` labels, unicode emoji. Every toolbar button / tray icon / menu item / dialog glyph uses `<span class="px-icon px-foo"></span>` (or `paintGlyph` from JS). If the glyph you need isn't in any registered set, add it to `pc/` and register a `px-` class in `css/icons.css` — don't fall back to a character.
- **One icon, one meaning per toolbar.** The same `px-` class must not appear twice in the same toolbar (e.g. don't use `px-delete` for both "Delete row" and "Delete col" — users can't tell the buttons apart at a glance). If two related actions need distinct buttons and no clean glyph differentiates them, draw one in `pc/`.
- Registry entries set `icon: 'px-foo'` (px-class hint, see `app-registry.js` header comment). All px- classes are defined once in `css/icons.css`.

## VFS
- Mount table in `js/vfs/index.js`. Only `/Home` (and one-segment-deep files inside a peer's shared folder under `/Network/<peer>/<shared>/…`, default share is `/Shared`) is writable — every other path throws EROFS on mutation. Write user data under `/Home/...`, not into system mounts.
- **Storage abstraction**: apps don't reach into record fields directly. To read a record's bytes, call `vfs.readBlob(path)` (returns a `Blob` whatever the backing — static `file:`, IDB `blob:`, or inline `body:`). For a URL usable as `<img/audio/video>` `src=`, call `vfs.readURL(path)` — the VFS owns the object-URL lifecycle (timed revoke). The full list of writable record types — `folder`, `alias`, `note`, `image`, `music`, `movie`, `file` — and how each one stores its bytes is documented at the top of `js/vfs/user-fs.js`.

## CSS conventions
- **Use the shared theme tokens (`css/tokens.css`) for colors — never hand-roll an app palette or a per-app `@media (prefers-color-scheme: dark)` override block.** Pull from `--bg-window`, `--bg-button`, `--bg-input`, `rgb(var(--c-fg) / α)`, `rgb(var(--c-accent) / α)`. Dark mode flips automatically through the tokens; an app-local dark override is always wrong (and usually drifts into a different visual language). See `js/apps/sheet/style.css` for the canonical pattern. The only legitimate hardcoded-color exception is a print stylesheet (`@media print`) which always uses black-on-white.
- **Default UI typeface is `'VT323', monospace`, declared on `html, body` in `css/base.css`.** App content (tab labels, status bars, list rows, etc.) inherits it — apps don't need to re-declare it. Only override when you specifically want a different look (Notes editor's serif body text, Write's contenteditable, narrative `#content` paragraphs in Cairo). If a label in an app shows up in Times New Roman / browser default, that's a missing inheritance — fix the app, don't paper over with a per-app font-family. Same principle as colors.
- **Cursors are the pixelarticons pack, wired via CSS variables in `css/cursors.css`. Never write a bare CSS keyword like `cursor: pointer` — always use `cursor: var(--cursor-pointer)` (same for `default`, `text`, `crosshair`, `move`, `grab`, `grabbing`, `not-allowed`, `wait`, `progress`, `help`, `copy`, `cell`, `zoom-in`, `zoom-out`, and every `*-resize`).** Same in JS: `el.style.cursor = 'var(--cursor-pointer)'`, not `'pointer'`. Light/dark theme variants swap automatically through the variables. The root cursor + UA-default overrides (links, buttons, form fields, disabled state) are set globally in `css/cursors.css`, so apps don't need to redeclare cursors for standard controls — only for app-specific affordances (drag handles, resize edges, paint tools, etc.). Re-run `img/cursors/pixelarticons/build-cursor-svgs.py` after touching the vendored cursor SVGs (it caps width/height at 24px so the cursor draws at the right size — there is no CSS-side override for `cursor: url(...)` sizing).
- Per-app CSS files wrap rules in `@scope (cb-window[app="<id>"])` to prevent cross-app leakage. The `app` attribute is set by `mountWindow({ app: '<id>', ... })` and is stable (titles can vary — Notes uses file paths, Filer uses folder names).
- **List/row/tile selection uses the `.is-selected` class** — never `.selected` (collides with semantically-different uses like game-piece selection in Hearts/Solitaire) or `[data-selected="1"]` (verbose, no benefit). The shared `js/icon-tile.js` helper, cb-table's `rowClass`, and every list/tile/folder selection across Mail/Filer/Wire/Internals/Buddies/Glyphs all converge on `.is-selected`. Hover state uses `:hover`, focus uses `:focus-visible` — modifier prefix `is-` matches `.is-unread`, `.is-active`, `.is-resizing`, etc. New code follows this convention; legacy `.selected` usages for non-list "active piece" semantics (game cards, doc floatables, sheet images) stay as-is since they're a different concept.
- Global-by-design rules within an otherwise-scoped file (e.g. tamagotchi's `cb-dock-icon[attention]`, paint's `.paint-share-dialog` appended to body) live outside the `@scope` block with a comment explaining why.
- `@keyframes` must live at the top level — names are looked up globally, not within `@scope`.
- Document-level keyboard/pointer handlers must respect window focus priority (e.g. Escape closes a context menu without also cancelling the active game).

## Layout
- `layoutWindows()` in `js/windows.js` positions known windows via `querySelector` by title. Its `set(title, opts, group?)` helper takes a `group` arg when titles collide (e.g. dock Timeline vs player's Timeline).
- **Desktop is a 10px cell grid.** Snap window positions and wallpaper/game entities to cell centers, not arbitrary pixels.
- **Window-obstacle selector** (reuse this in any wallpaper/game that avoids UI): `cb-window:not(.minimized), cb-dock, cb-dock-icon:not([empty]), #content > h1`.
- Full-window game/effect canvases overlay at `z-index: 10000` with `pointer-events: none` so windows stay draggable.
- Canvas effects pull colors from a `theme` object (`theme.fill`, `theme.crosshair`, etc.) so they flip with light/dark mode.

## Dev loop
- `python3 dev-server.py <port>` then point Playwright at it. Sends `Cache-Control: no-store` on every response so a normal browser reload picks up edited ES modules — do **not** use stock `python3 -m http.server`, which lets the browser cache modules indefinitely.
- Third-party JS goes in as a `<script>` global in `index.html` (e.g. Matter.js via unpkg) — **not** `esm.run` dynamic import. The latter has bitten the project before.
- **Use `bunx`, not `npx`.** `npx` hits an `EPERM` on the user's root-owned npm cache. For typechecking: `bunx tsc -p jsconfig.json`. The project is checked-JS via `jsconfig.json` (`allowJs` + `checkJs`); there is no TS compile step.

## Vendored third-party code
- `vendor/<name>/` holds checked-in third-party artifacts (currently `doom/`, `clipart/`, `trystero/`). Each has a `SOURCE.md` documenting provenance and a `build.sh` (or `build.py`) that reproduces it. **Don't hand-edit files under `vendor/<name>/` — re-run the build script.** Hand-edits are silently clobbered on the next re-vendor.
- Trystero (`@trystero-p2p/torrent` + `@trystero-p2p/core`) is vendored at `vendor/trystero/` and imported **statically** by `js/network/index.js`. Do not reintroduce CDN imports (`esm.sh`, `jsdelivr`) for it — that path was deliberately removed. Tracker URLs known to fail are filtered in `vendor/trystero/build.sh` via the `DENIED_TRACKER_HOSTS` array; add/remove entries there and re-run, not by patching the bundle.
- TURN servers for WebRTC fallback are configured in `js/network/index.js` (`TURN_SERVERS` const) and injected into every `joinRoom` call via the network module's joinRoom proxy. Apps that pass their own `turnConfig` to `joinRoom` win; otherwise the public free Metered openrelay is used. Don't add TURN config in individual apps — let the central proxy handle it.
- App entry point for networking: `await ensureOnline()` from `js/network/index.js`, then `getTrystero().joinRoom(...)`. The dial-up modal opens automatically when offline. Apps must not roll their own probe / retry / TURN logic.

## Naming
- Network-visible identifiers (chat topics, peer IDs, p2p room names) use **"cb"**, not "codebutler".
