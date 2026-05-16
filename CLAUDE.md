# grid

Desktop-metaphor SPA. Vanilla ES modules served as static files — no build, no test framework. Verification is visual via Playwright.

## Workflow
- **Don't start a dev server** — Eric usually has one running. Ask for the URL/port if you need it.
- "commit it" / "commit all" / "commit as you go" = stage + short conventional-style message (`feat(cards):`, `fix(chat):`) + commit. No diff review pause.
- "go" / "keep going" / "finish" = continue without re-asking. Skip the brainstorm dance for small follow-ups.
- Scale planning to scope — Eric pushes back on overplanning ("i thought this would be really simple"). Brief options-discussion only for new apps / new wallpapers / cross-cutting refactors.
- When fixing a list, work through it and commit per logical unit; don't ask about order.

## App model
- **Three runtime kinds**: *windowed apps* (Start menu + dock), *wallpapers* (mutually exclusive, behind windows, registered via `registerLayer` in `canvas-grid.js` at z-index 0), *screensavers* (passive, non-interactive, distinct from wallpapers).
- **Registration is lazy** — `app-registry.js` entries are `() => import(...)` thunks; code fetches on first launch. Don't eagerly import app modules.
- **Never put app code in `index.html`.** Apps live in `js/apps/<name>/`, templates in `templates/<name>.html` (fetched at runtime). Dock/menu/taskbar UI iterates the registry — never hard-code app lists.
- Every app is a cb-window mounted via `mountApp()` in `js/app-mount.js` and registered in `js/app-registry.js`.
- App lives under `js/apps/<name>/`, template in `templates/<name>.html`, styles in `css/cb-<name>.css`.
- Windows are identified by their `title` attribute (unique per app). Multi-window apps share a `group` attribute (e.g. Player cluster: `group="player"`).

## CSS conventions
- Per-app CSS files wrap rules in `@scope (cb-window[app="<id>"])` to prevent cross-app leakage. The `app` attribute is set by `mountApp({ app: '<id>', ... })` and is stable (titles can vary — Notes uses file paths, Filer uses folder names).
- **Exceptions** (kept global on purpose): `cb-chat.css` and `cb-player.css` — Blueprint's component catalog demos `.cb-aim-*` and `.player-*` classes inside the Blueprint window.
- Global-by-design rules within an otherwise-scoped file (e.g. tamagotchi's `cb-dock-icon[attention]`, whiteboard's `.whiteboard-switch-dialog` appended to body) live outside the `@scope` block with a comment explaining why.
- `@keyframes` must live at the top level — names are looked up globally, not within `@scope`.
- Document-level keyboard/pointer handlers must respect window focus priority (e.g. Escape closes a context menu without also cancelling the active game).

## Layout
- `layoutWindows()` in `js/windows.js` positions known windows via `querySelector` by title. Its `set(title, opts, group?)` helper takes a `group` arg when titles collide (e.g. dock Timeline vs player's Timeline).
- **Desktop is a 10px cell grid.** Snap window positions and wallpaper/game entities to cell centers, not arbitrary pixels.
- **Window-obstacle selector** (reuse this in any wallpaper/game that avoids UI): `cb-window:not(.minimized), cb-dock, cb-dock-icon:not([empty]), #content > h1`.
- Full-window game/effect canvases overlay at `z-index: 10000` with `pointer-events: none` so windows stay draggable.
- Canvas effects pull colors from a `theme` object (`theme.fill`, `theme.crosshair`, etc.) so they flip with light/dark mode.

## Dev loop
- `python3 -m http.server <port>` then point Playwright at it.
- ES modules cache hard — `?bust=` on the page URL does **not** bust module imports. Restart the server on a fresh port to force-reload.
- Third-party JS goes in as a `<script>` global in `index.html` (e.g. Matter.js via unpkg) — **not** `esm.run` dynamic import. The latter has bitten the project before.

## Naming
- Network-visible identifiers (chat topics, peer IDs, p2p room names) use **"cb"**, not "codebutler".
