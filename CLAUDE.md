# grid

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
- **Never put app code in `index.html`.** Apps live in `js/apps/<name>/`, templates in `templates/<name>.html` (fetched at runtime). Dock/menu/taskbar UI iterates the registry — never hard-code app lists.
- Every app is a cb-window mounted via `mountApp()` in `js/app-mount.js` and registered in `js/app-registry.js`.
- App lives under `js/apps/<name>/`, template in `templates/<name>.html`, styles in `css/cb-<name>.css`.
- Windows are identified by their `title` attribute (unique per app). Multi-window apps share a `group` attribute (e.g. Player cluster: `group="player"`).
- **Apps are *running* or not.** Tray icons, services, and audio are owned by the running app — not by the system. When the last window of an app closes, `maybeQuit(id)` drops the record unless something is still tracked (tray icon, service). Audio/timers must stop on `quit()`, not on `hide()`.
- Standard module surface is documented at the top of `app-registry.js` — `show/hide/isVisible` (windowed) or `start/stop/isActive` (visual), plus optional `mount`, `openFile`, `quit`.

## UI primitives — never use browser-native
- Dialogs: `alertDialog`, `confirmDialog`, `customDialog` from `js/dialog.js`. Never `window.alert/confirm/prompt`.
- Tooltips: `installTooltipManager()` from `js/tooltip.js` (delegated by `data-tooltip` attr). Never the native `title=""` attribute.
- Context menus: `openMenu({x,y,items})` from `js/menu.js`. Never the browser default.
- File pickers: `js/file-picker.js`. Run dialog: `js/run-dialog.js`.

## Icons
- Primary set: `img/icons/pixelarticons/` (retro pixel style — matches the OS aesthetic).
- Secondary: `img/icons/hackernoon/`, `img/icons/noun-project/` (kept in separate folders so attribution stays clean).
- **Never use emoji characters in UI** — always SVG. New tray/menu/dialog glyphs come from the icon set, not unicode.
- Registry entries set `icon: 'px-foo'` (pixelarticon class hint, see `app-registry.js` header comment).

## VFS
- Mount table in `js/vfs/index.js`. Only `/User` (and one-segment-deep files inside a peer's shared folder under `/Network/<peer>/<shared>/…`, default share is `/Shared`) is writable — every other path throws EROFS on mutation. Write user data under `/User/...`, not into system mounts.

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
