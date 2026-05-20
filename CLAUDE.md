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
- Every app is a cb-window mounted via `mountApp()` in `js/app-mount.js` and registered in `js/app-registry.js`.
- App lives under `js/apps/<name>/` with its own `index.js`, `template.html`, and `style.css`. System chrome CSS (cb-window, cb-menu, cb-dialog, etc.) lives in `css/`.
- Windows are identified by their `title` attribute (unique per app). Multi-window apps share a `group` attribute (e.g. Amp cluster: `group="amp"`).
- **Apps are *running* or not.** Tray icons, services, and audio are owned by the running app — not by the system. When the last window of an app closes, `maybeQuit(id)` drops the record unless something is still tracked (tray icon, service). Audio/timers must stop on `quit()`, not on `hide()`.
- Standard module surface is documented at the top of `app-registry.js` — `show/hide/isVisible` (windowed) or `start/stop/isActive` (visual), plus optional `mount`, `openFile`, `quit`.

## UI primitives — never use browser-native
When a custom helper exists, use it. Browser-native chrome breaks the desktop illusion.

### Helpers (use these instead of browser primitives)
- Dialogs: `alertDialog`/`confirmDialog`/`customDialog` from `js/dialog.js`. Never `window.alert/confirm/prompt`.
- Tooltips: `installTooltipManager()` (`data-tooltip` attr) from `js/tooltip.js`. Never native `title=""`.
- Menus: `openMenu({x,y,items})` from `js/menu.js` (`openContextMenu(x,y,items)` is a shim). Never the browser context menu default.
- File pickers: `pickPath()` from `js/file-picker.js`. Run dialog: `js/run-dialog.js`.
- Icons: `paintGlyph(container, spec)` from `js/icon-glyph.js`; classes in `css/icons.css`. Never emoji.
- Tray: `add`/`update`/`remove` from `js/taskbar/tray.js`.
- Progress bars: native `<progress>` (styled globally in `css/base.css`) is fine.

### Custom elements (use the helper, not the tag directly)
- Windows: `cb-window`/`cb-titlebar`/`cb-body`/`cb-statusbar`/`cb-resize` — always mount via `mountApp({...})` from `js/app-mount.js`, never construct `<cb-window>` directly.
- Toolbars + menus: `cb-toolbar`/`cb-tool-button`/`cb-menu-button`/`cb-menu-item`/`cb-menu-separator` (`js/components/cb-toolbar.js`).
- Taskbar: `cb-taskbar`/`cb-tray`/`cb-tray-icon`/`cb-task-button`/`cb-start-button`/`cb-show-desktop`/`cb-quick-launch-icon`/`cb-clock` (`js/components/cb-taskbar.js`).
- Desktop: `cb-desktop`/`cb-desktop-icon` (`js/components/cb-desktop.js`).
- Start menu: `cb-start-menu` (`js/components/cb-start-menu.js`; populated by `js/taskbar/start-menu.js`).
- Seek bar: `createSeekBar(...)` from `js/components/seek-bar.js`.

### Known gaps — no custom helper yet
When you hit one, build the helper rather than papering over with native:
- `<select>` — used in write/swap/buddies. Build `cb-select` (button + `openMenu`).
- `<input type="checkbox">`, `<input type="radio">`, `<input type="color">`, `<input type="range">`, `<input type="date">`, `<details>` — tolerable today; flag when you hit a styling/UX need.

### Cross-module DOM rule
Apps must not `document.querySelector` into system-owned DOM (`cb-tray-icon`, `cb-task-button`, other apps' `cb-window`s, `cb-dock`, `cb-desktop-icon`). The owning module exposes a query/mutation helper — if it doesn't, add one there rather than reading the DOM from app code. The taskbar's selector shape is not API.

## Icons
- Primary set: `img/icons/pixelarticons/` (retro pixel style — matches the OS aesthetic; Pixelarticons v2.1.0). `img/icons/pixelarticons/v1/` holds four upstream icons (pause/prev/next/volume-x) backported from v1.8.2 — same author, dropped from v2.
- Secondary: `img/icons/hackernoon/`, `img/icons/noun-project/`, `img/icons/dotto/` (kept in separate folders so attribution stays clean — `noun-project/` requires per-icon attribution in `README.md`; `dotto/` is CC BY-SA 4.0 and viral, so anything that uses it must keep the attribution + license intact).
- `img/icons/pc/` is for sprites we draw ourselves (favicons, app sprites, gaps in upstream). **New custom icons go here, never inside a vendored set folder.**
- **Never use emoji characters in UI** — always SVG. New tray/menu/dialog glyphs come from the icon set, not unicode.
- Registry entries set `icon: 'px-foo'` (px-class hint, see `app-registry.js` header comment). All px- classes are defined once in `css/icons.css`.

## VFS
- Mount table in `js/vfs/index.js`. Only `/Home` (and one-segment-deep files inside a peer's shared folder under `/Network/<peer>/<shared>/…`, default share is `/Shared`) is writable — every other path throws EROFS on mutation. Write user data under `/Home/...`, not into system mounts.
- **Storage abstraction**: apps don't reach into record fields directly. To read a record's bytes, call `vfs.readBlob(path)` (returns a `Blob` whatever the backing — static `file:`, IDB `blob:`, or inline `body:`). For a URL usable as `<img/audio/video>` `src=`, call `vfs.readURL(path)` — the VFS owns the object-URL lifecycle (timed revoke). The full list of writable record types — `folder`, `alias`, `note`, `image`, `music`, `movie`, `file` — and how each one stores its bytes is documented at the top of `js/vfs/user-fs.js`.

## CSS conventions
- **Use the shared theme tokens (`css/tokens.css`) for colors — never hand-roll an app palette or a per-app `@media (prefers-color-scheme: dark)` override block.** Pull from `--bg-window`, `--bg-button`, `--bg-input`, `rgb(var(--c-fg) / α)`, `rgb(var(--c-accent) / α)`. Dark mode flips automatically through the tokens; an app-local dark override is always wrong (and usually drifts into a different visual language). See `js/apps/sheet/style.css` for the canonical pattern. The only legitimate hardcoded-color exception is a print stylesheet (`@media print`) which always uses black-on-white.
- Per-app CSS files wrap rules in `@scope (cb-window[app="<id>"])` to prevent cross-app leakage. The `app` attribute is set by `mountApp({ app: '<id>', ... })` and is stable (titles can vary — Notes uses file paths, Filer uses folder names).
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

## Vendored third-party code
- `vendor/<name>/` holds checked-in third-party artifacts (currently `doom/`, `clipart/`, `trystero/`). Each has a `SOURCE.md` documenting provenance and a `build.sh` (or `build.py`) that reproduces it. **Don't hand-edit files under `vendor/<name>/` — re-run the build script.** Hand-edits are silently clobbered on the next re-vendor.
- Trystero (`@trystero-p2p/torrent` + `@trystero-p2p/core`) is vendored at `vendor/trystero/` and imported **statically** by `js/network/index.js`. Do not reintroduce CDN imports (`esm.sh`, `jsdelivr`) for it — that path was deliberately removed. Tracker URLs known to fail are filtered in `vendor/trystero/build.sh` via the `DENIED_TRACKER_HOSTS` array; add/remove entries there and re-run, not by patching the bundle.
- TURN servers for WebRTC fallback are configured in `js/network/index.js` (`TURN_SERVERS` const) and injected into every `joinRoom` call via the network module's joinRoom proxy. Apps that pass their own `turnConfig` to `joinRoom` win; otherwise the public free Metered openrelay is used. Don't add TURN config in individual apps — let the central proxy handle it.
- App entry point for networking: `await ensureOnline()` from `js/network/index.js`, then `getTrystero().joinRoom(...)`. The dial-up modal opens automatically when offline. Apps must not roll their own probe / retry / TURN logic.

## Naming
- Network-visible identifiers (chat topics, peer IDs, p2p room names) use **"cb"**, not "codebutler".
