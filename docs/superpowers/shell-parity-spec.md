# Shell Parity Spec — Desktop + Start Menu (v1 → v2)

Phase-1 SPEC-FROM-V1 contract for the worst-parity shell surface. Every v1
desktop/Start-menu behavior is enumerated from the v1 source, line-by-line,
and partitioned into **WILL-IMPLEMENT** (this rebuild) vs **DEFERRED** (named
reason + unblock). Silent omission is forbidden — anything not listed is a
spec hole.

## v1 source map (what was read)

| File | Lines | Role |
| --- | --- | --- |
| `js/components/cb-desktop.js` | 8 | `<cb-desktop>` / `<cb-desktop-icon>` element shells (no logic) |
| `js/desktop/index.js` | 673 | Desktop icon renderer + ALL desktop interaction wiring |
| `js/desktop/context-menu.js` | 92 | Desktop empty-area right-click menu (Toys ▸ / New ▸) |
| `js/desktop/icon-drag.js` | 130 | Icon drag-to-reposition + multi-drag |
| `js/desktop/section-layout.js` | 153 | Pure section geometry (main + trash band, saved-pos resolver) |
| `js/desktop/wallpaper.js` | 84 | Wallpaper persistence + active-watch |
| `js/icon-tile.js` | 427 | Shared tile behaviors: select / dblclick / contextmenu / marquee / arrow-nav / inline-rename |
| `js/icon-menu.js` | 221 | Per-icon right-click menu (Open/Quick Look/Rename/Make Alias/Pin/Trash/Info) |
| `js/components/cb-start-menu.js` | 6 | `<cb-start-menu>` element shell (no logic) |
| `js/taskbar/start-menu.js` | 587 | Start menu: build from `/Apps`, submenus, shell items, keyboard, pin |

## v2 current source

| File | Lines | Conformance |
| --- | --- | --- |
| `js/system/desktop.ts` | 560 | **NON-CONFORMANT** `.ts` building UI via `Box({…})` (11 fn-comp calls). Must be `.tsx`. |
| `js/system/desktop-shell.ts` | 496 | **NON-CONFORMANT** `.ts` building UI via `Box({…})`/`Text({…})` (19 fn-comp calls). Must be `.tsx`. |
| `js/system/taskbar/start-button.tsx` | 70 | Conformant `.tsx`. Only renders the button + open-state setter. |
| `js/system/taskbar/taskbar.tsx` | — | Owns Start toggle, Meta-tap, Ctrl+Esc. |
| `js/system/app-registry.ts` | 31 | 7 apps: calc, clock, filer, text, mines, widget-gallery, starfield. |

---

## FOUNDATION-AUDIT verdict → REBUILD (both files)

Both target files **fail** the Phase-0 conformance check and the task is
therefore a **REBUILD**, not a patch:

1. **Extension vs JSX content.** Both are `.ts` yet author UI. The directive:
   "A JSX-bearing file MUST be `.tsx`"; "pc-ui AND apps author UI in JSX —
   never `.ts` function-composition (`Box({ children: [...] })`)." The single
   `<Box` grep hit in `desktop.ts` is inside a comment, not real JSX — the
   actual rendering is all `Box({…})`/`Text({…})`/`Icon({…})` function calls.
   - `desktop.ts`: 11 `Box(/Text(/Icon(` function-composition calls.
   - `desktop-shell.ts`: 19 `Box(/Text(/Icon(` function-composition calls.
   - **Action:** rebuild as `desktop.tsx` + `desktop-shell.tsx` (or split, see
     below), authoring every spec in JSX intrinsics.
2. **One unit per file.** `desktop-shell.ts` carries TWO responsibilities: the
   shell mount AND the entire Start-menu implementation (build/submenu/keyboard/
   positioning — ~460 lines). The directive ("one widget/unit per file; split by
   responsibility") and the file's own comment ("not yet its own unit") both
   call for extracting the Start menu into `js/system/taskbar/start-menu.tsx`.
3. **Same-realm import audit.** The consuming `boot.ts` imports both as `.ts`;
   it must update to the rebuilt module specifiers.

Because both files are imported by `boot.ts` (the boot path) but are themselves
the rebuild targets, the rebuild is in-scope — no third file is silently
patched onto a bad foundation.

---

# PART A — DESKTOP

## A1. Desktop surface / layers

| v1 behavior (source) | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| `<cb-desktop>` full-viewport icon layer below windows / above background (`index.js:1`) | Present — `DESKTOP_LAYER_STYLE`, `Z.desktop` | WILL-IMPLEMENT (keep) |
| Background blueprint grid wallpaper at z=0, click-through, theme-aware, redraw on resize + scheme change (`canvas-grid.js` port) | Present — `mountGridCanvas()` | WILL-IMPLEMENT (keep). NOTE: this is the v1 *default* wallpaper; v1 also supports swapping it (see A8). |
| Net-fs / net-web bootstrap kicked at init (`index.js:477-484`) | Missing | DEFERRED — networking subsystem not ported to v2 (no `net-fs`/`net-web` in v2). Backlog: shell-net-bootstrap. |

## A2. Desktop icon render

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Render `/Home/Desktop` VFS entries as icons (`index.js:vfsEntryToSpec`) | Present — `vfsEntrySpec` | WILL-IMPLEMENT |
| Three built-ins: **PC**, **Network**, **Trash** (DOM-only, not in VFS) | Present — `pcSpec`/`networkSpec`/`trashSpec` | WILL-IMPLEMENT |
| Trash content-aware glyph (`px-trash` empty / `px-trash-filled` full), re-render on `/Home/Trash` change | Present | WILL-IMPLEMENT (verify glyph names: v2 uses `"trash"`/`"trash-filled"` — confirm against `px-trash`/`px-trash-filled`) |
| Alias glyph chasing — resolve alias chain so tile shows TARGET glyph (`vfsEntryToSpec:107`) | Missing — v2 uses `entry.icon \|\| "px-file"`, no `resolveAlias` | WILL-IMPLEMENT (vfs.resolveAlias is in the VFS surface) |
| Alias arrow-overlay badge (`isAlias`) + shared-folder badge (`isShared`) | Missing | WILL-IMPLEMENT (Icon widget badge support; matches Filer) |
| Mini-window fallback glyph when no px-glyph (`fallbackClass: cb-desktop-mini-window`) | Missing | WILL-IMPLEMENT |
| Icon box: 88px col, glyph-over-label, label centered/wrapping/max-88px (`cb-desktop-icon.css`) | Present — `ICON_STYLE`/`NAME_STYLE` | WILL-IMPLEMENT (pixel-verify) |
| Stable auto-flow order: PC, Network, then by `ordinal` then name (`index.js:427`) | Present — `rerenderIcons` sort | WILL-IMPLEMENT |
| Concurrency generation-guard on rerender (Desktop + Trash subs race) | Present — `renderGen` | WILL-IMPLEMENT |

## A3. Section layout / positioning

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Top-right anchor coordinate model (x=from right, y=from top) | Present | WILL-IMPLEMENT |
| Trash reserved bottom band; main section owns the rest (`section-layout.js`) | Present — `trashPosition`/`mainRows` | WILL-IMPLEMENT |
| **Saved-position resolver** `resolvePositions` (3-tier: keep valid saved → nudge out-of-bounds → flow rest, never mutate saved) | **Missing** — v2 has only `autoFlow` (simple column flow, ignores saved x/y) | WILL-IMPLEMENT — port `resolvePositions`. Required for drag-to-reposition to persist. |
| `clampToMain` keeps free/dragged positions out of trash band + on-screen | Partial — geometry present but unused (no drag) | WILL-IMPLEMENT (with drag) |
| Re-flow on viewport shrink (column wrap as band moves up) | Present (via autoFlow) — but loses saved positions | WILL-IMPLEMENT (via resolvePositions) |
| `MARGIN 40 / COL_W 96 / ROW_H 80 / ICON_W 88 / ICON_H 80` | Present (ICON_H missing — not used yet) | WILL-IMPLEMENT (add ICON_H for clamping) |

## A4. Selection model

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Single-click selects (clears siblings) (`icon-tile.js:wireTileBehaviors`) | Present — `selectIcon` | WILL-IMPLEMENT |
| `.is-selected` class → accent dashed outline + faint fill | Present — `data-selected` attr + style | WILL-IMPLEMENT (note: v2 uses `data-selected`; v1 uses `.is-selected` class. Functionally equivalent; v2 data-attr is the documented query surface) |
| Empty-area click deselects (document-level pointerdown) (`index.js:489`) | Present — layer pointerdown clears | WILL-IMPLEMENT |
| Right-click SELECTS then opens menu (matches Filer) | Present | WILL-IMPLEMENT |
| Selection preserved across rerender (by id) (`index.js:417`) | Present — `selectedIds` | WILL-IMPLEMENT |
| **Marquee / rubber-band drag-select** (`wireMarquee`, `index.js:511`) — fixed-position rect, 10px snap, threshold 3px, intersection toggle, swallow synthetic click | **Missing** | WILL-IMPLEMENT — port `wireMarquee` to the host realm (desktop layer trigger). |
| Mobile single-tap-opens variant | Missing | DEFERRED — v2 has no mobile path yet. Backlog: shell-mobile. |

## A5. Open / double-click

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Double-click opens via `file-opener.openEntry` (alias→launch types→shortcut→creator→opens lookup) (`index.js:329`) | Partial — v2 hardcodes per-type open in `vfsEntrySpec` | WILL-IMPLEMENT the cases v2 can serve; see below |
| PC → open Filer at `/` | **DIVERGENT** — opens Filer (which always opens at `/`); exact for PC | WILL-IMPLEMENT (PC is exact) |
| Network → open `/Network` (lazy net-fs ensure) | DIVERGENT — opens Filer at `/`, logs deferral; no net ensure | DEFERRED — needs host→app launch-intent channel (open Filer at a subpath) + net-fs. Backlog: filer-launch-path, shell-net-bootstrap. |
| Home alias → open `/Home` | DIVERGENT — opens Filer at `/` | DEFERRED — same launch-path channel. Backlog: filer-launch-path. |
| Trash → open `/Home/Trash` | DIVERGENT — opens Filer at `/` | DEFERRED — same launch-path channel. |
| Link shortcuts (codebutler.com / GitHub) → `window.open` | Present — works | WILL-IMPLEMENT (keep) |
| Broken-alias toast w/ "Remove" button (`EBROKENALIAS`) (`index.js:381`) | Missing | WILL-IMPLEMENT (toast helper; openEntry surfaces broken alias) |
| App aliases (Amp/Buzz/Butler) | Not seeded (apps unbuilt) | DEFERRED — apps not built. Backlog: per-app phases. (RE-ADD SEAM documented in desktop.ts.) |

## A6. Per-icon right-click context menu (`icon-menu.js:openIconMenu`)

| v1 menu item | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| **Open** | Present (PC/Network/Trash/VFS each have an Open row) | WILL-IMPLEMENT |
| **Quick Look** | **Missing** | DEFERRED — no v2 Quick Look facade. Backlog: shell-quicklook. |
| **Rename** (inline, by inode id; disabled when not writable / in trash) | **Missing** | DEFERRED — needs `vfs.renameById` (NOT in documented v2 surface; was flagged for Filer too). Backlog: vfs-rename. |
| **Make Alias** (disabled for alias/shortcut/trash) | **Missing** | DEFERRED — needs `vfs.mkAlias` from host menu + dirname/uniqueName helpers. Backlog: shell-make-alias. |
| **Pin to Taskbar / Unpin** (PINNABLE_TYPES gate) | **Missing** | DEFERRED — no v2 quick-launch pin store. Backlog: shell-quicklaunch-pin. |
| **Move to Trash** (disabled when not writable) / **Restore** (in trash) | **Missing** on icons (only Trash built-in has Empty Trash) | WILL-IMPLEMENT Move-to-Trash (vfs.moveToTrash is available); Restore DEFERRED (needs vfs.restoreFromTrash — confirm surface). |
| **Info** (Properties window) | **Missing** | DEFERRED — no v2 Properties window. Backlog: shell-properties. |
| PC built-in menu: Open / About PC | Present — matches v1 | WILL-IMPLEMENT |
| Network built-in menu: Open | Present | WILL-IMPLEMENT |
| Trash built-in menu: Open / Empty Trash (disabled when empty) | Present — matches v1 | WILL-IMPLEMENT |

## A7. Icon drag / arrange

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| **Drag icon to reposition** (HTML5 DnD, snap to 40px grid, persist `{x,y}`) (`icon-drag.js`) | **Missing** entirely | WILL-IMPLEMENT — port `wireDesktopIconDrag` single-icon reposition + persist (`vfs.patch` for VFS, localStorage for built-ins via `saveBuiltinPosition`). |
| **Multi-drag** — drag a multi-selection, apply one delta to all, dim all in-flight | Missing | WILL-IMPLEMENT (rides on the drag + selection ports) |
| Clamp dragged position into main section (out of trash band / on-screen) | Geometry present, unused | WILL-IMPLEMENT (with drag) |
| Built-in positions persisted to `localStorage["cb.desktop-builtin-positions"]` (`index.js:57`) | **Missing** | WILL-IMPLEMENT |
| Esc/cancel drag (dragend 0,0) is a no-op | n/a (no drag yet) | WILL-IMPLEMENT (with drag) |
| **Drop ON a folder icon** moves file into it (`makeFolderDropTarget`) | Missing | DEFERRED — needs vfs move + drop-target machinery. Backlog: shell-folder-drop. |
| **Drop ON Trash icon** → moveToTrash, EROFS toast (`onAcceptDrop`) | Missing | WILL-IMPLEMENT Trash-drop (vfs.moveToTrash available) + EROFS toast; folder-drop deferred above. |
| **Drop on bare desktop** moves file into `/Home/Desktop` at drop spot, multi-stack vertically (`index.js:579-657`) | Missing | DEFERRED — needs vfs move + cross-surface drag payload (Filer↔Desktop). Backlog: shell-desktop-drop. |
| **External OS file drop** → import as blobs into `/Home/Desktop` (`importDropFilesInto`) | Missing | DEFERRED — no v2 external-drop importer. Backlog: shell-external-drop. |

## A8. Wallpaper interaction

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Wallpaper persistence in `localStorage["cb.wallpaper"]` (`wallpaper.js`) | Missing | DEFERRED — see Toys menu below; needs the desktop context menu first. Backlog: shell-wallpaper-persist. |
| `restoreWallpaper()` at boot | Missing (v2 never auto-starts a visual) | DEFERRED — paired with persistence. Backlog: shell-wallpaper-persist. |
| Active-watch poller (clears storage if wallpaper goes inactive) | Missing | DEFERRED — paired. |
| Switch wallpaper auto-stops previous (mutual exclusion) | v2 `launchVisual`/`stopVisual` seam EXISTS (boot.ts) but no UI wires it | WILL-IMPLEMENT the **Toys ▸** menu (A9) that calls `launchVisual`; full persistence/restore DEFERRED. |

## A9. Desktop empty-area right-click context menu (`desktop/context-menu.js`)

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| **Right-click bare desktop opens a menu** (guard: not on window/taskbar/icon/menu/form) | **Missing entirely** — v2 has NO desktop context menu | WILL-IMPLEMENT — the desktop must show a context menu on empty-area right-click. |
| **Toys ▸** submenu — `None` + every `category:'wallpaper'` app, current-marked, click = `setWallpaper(id)` | Missing | WILL-IMPLEMENT the row + None + `launchVisual('starfield','wallpaper')`/`stopVisual()`. (v2 has `starfield` registered.) Persistence DEFERRED (A8). |
| **New ▸** submenu — every registry `creates:` entry, click creates file at cursor (snapped to 40px grid, clamped to main) (`newItems`, `cursorToAnchor`) | Missing | DEFERRED — v2 registry has no `creates:` field and no `createFile`/`file-creator`. Backlog: shell-new-menu. |

## A10. Keyboard navigation (desktop icons)

| v1 behavior (`index.js:526-569`) | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| **Arrow keys** move selection between icons (spatial nearest-neighbor, 3× perpendicular weight) (`arrowKeyTileNav`) | **Missing** | WILL-IMPLEMENT — port `arrowKeyTileNav` against the desktop icon set. |
| Guarded: only when no active window, no game active, no text input | Missing | WILL-IMPLEMENT (guard: no focused window / not text input) |
| **Enter** opens selected icon (same as dblclick) | Missing | WILL-IMPLEMENT |
| **Space** Quick Look selected icon (toggle) | Missing | DEFERRED — no Quick Look (A6). Backlog: shell-quicklook. |
| Arrow nav updates open Quick Look | Missing | DEFERRED — same. |

---

# PART B — START MENU

## B1. Open / close / toggle

| v1 behavior (`start-menu.js`) | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Toggle via `cb-start:toggle` event (click start button) | Present — taskbar toggle | WILL-IMPLEMENT |
| Open animation (slide up, `.open` next frame; bottom-anchored to start button top) | Present — `data-state="open"`, anchors to `startButtonEl.top` | WILL-IMPLEMENT (pixel-verify; v2 has a known 1px sensitivity noted in code) |
| Close animation (`.closing`, 200ms then remove) | Present — `CLOSE_MS 190` | WILL-IMPLEMENT |
| Click-outside dismiss (exempts start button + cb-context-menu overlay) | Present — popup-registry `closeOnClickOutside`, button registered as child | WILL-IMPLEMENT |
| Start button `.open` class while menu open | Present — `setStartButtonOpen` / data-state | WILL-IMPLEMENT |
| **Meta tap** (Cmd/Win) opens (`TOPIC_META_TAP`) | Present — taskbar Meta-tap detection | WILL-IMPLEMENT |
| **Ctrl+Esc** opens (Win95 shortcut), skips text inputs | Present — taskbar `desktop:ctrl+esc` | WILL-IMPLEMENT |

## B2. Menu structure / sidebar

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Win2k vertical sidebar, hostname read bottom-to-top (`start-menu.js:91`, hostname from `getIdentity().hostname`) | Present — `SIDEBAR_STYLE` + rotated text | WILL-IMPLEMENT visual; hostname source **DIVERGENT** |
| Hostname = net-fs identity (random per profile) | **DIVERGENT** — v2 hardcodes `"THE-DEN-LAPTOP"` (`desktop-shell.ts:494`) | DEFERRED — v2 has no net-fs identity; hardcoded placeholder. Backlog: shell-identity-hostname. (Flag: not a real value.) |
| Items column scrolls; sidebar fixed strip | Present | WILL-IMPLEMENT |
| Mobile: Quick Launch strip hosted at top of menu | Missing | DEFERRED — no mobile path. Backlog: shell-mobile. |

## B3. App list source (THE core divergence)

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| **App list built from `vfs.list('/Apps')`** — folders become nested submenus, recursively (`buildItems`) | **DIVERGENT** — v2 builds from the static `APPS` array filtered by `category` field, NOT from the VFS `/Apps` tree | DIVERGENT-ACCEPTED for this rebuild: v2 has no `/Apps` VFS mount populated from the registry. The category-folder approach is the documented v2 substitute and yields the same *visible* structure (category flyouts). **Confirm with Eric** whether `/Apps` VFS population is in scope; otherwise this stays the v2 model. Backlog: shell-apps-vfs. |
| Category folders: **Desk / Games / Internet / Media / Studio / Tools** (v1 `/Apps` subfolders, paths in `app-registry.CATEGORY_PATHS`) | Present — `CATEGORIES` array (desk/game/internet/media/studio/tool) | WILL-IMPLEMENT (labels match v1: Desk/Games/Internet/Media/Studio/Tools) |
| Sort: folders first, then files; alpha within group | Present (per category) | WILL-IMPLEMENT |
| Empty category → disabled folder row (v1 would just show empty submenu) | v2 shows disabled row when no apps; `(empty)` submenu when opened | DIVERGENT-MINOR — v1 shows the folder + empty submenu; v2 disables the folder. Acceptable parity (v1 `/Apps` folders always have content). Keep v2 behavior. |
| File leaf → `openEntry` via file-opener (type-aware: saver takeover, wallpaper swap) | DIVERGENT — v2 leaf calls `launch(appId)` directly | DEFERRED — type-aware open (savers/wallpapers) needs the visual-launch dispatch. Windowed apps are exact. Backlog: shell-typeaware-launch. |
| App `subItems()` dynamic submenu (e.g. recents) | Missing | DEFERRED — no v2 `subItems` registry field. Backlog: shell-app-subitems. |

## B4. Static shell items (bottom of menu)

| v1 item (`start-menu.js:134-152`) | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| separator | Present | WILL-IMPLEMENT |
| **PC** (folder shortcut to `/`, opens Filer; hover = submenu of `/` contents) | Present as leaf "PC" → launch filer | DIVERGENT — v2 PC is a plain leaf (no hover submenu of `/`). Submenu DEFERRED (needs `/` VFS walk). PC-launches-Filer is exact. Backlog: shell-pc-submenu. |
| **Settings** (folder shortcut to `/System/Settings`) | Present as leaf, but `onSelect: close` (inert) | DEFERRED — no v2 Settings app / `/System/Settings`. Row present + inert for parity. Backlog: shell-settings. |
| **Run…** (`openRunDialog()`) | Present as leaf, inert (`close`) | DEFERRED — no v2 run-dialog facade. Backlog: shell-run-dialog. |
| separator | Present | WILL-IMPLEMENT |
| **Lock** (`lockScreen()`) | Present as leaf, inert (`close`) | DEFERRED — no v2 screensaver/lock orchestrator. Backlog: shell-lock. |
| **Log Off…** (`showLogin({required:false})`) | Present as leaf, inert (`close`) | DEFERRED — no v2 session/login. Backlog: shell-logoff. |

NOTE: Settings / Run… / Lock / Log Off… render as live rows but do nothing
except close the menu. This is a **FAKE-RISK** — a row that looks functional
but is inert. For parity-honesty they should either (a) be wired, or (b) be
visibly disabled. **WILL-IMPLEMENT: mark inert rows disabled** (or wire if a
facade exists) rather than silently no-op. Decision needed from Eric on
whether to keep them visible-disabled or hide until built.

## B5. Submenu / flyout mechanics

| v1 behavior | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Hover folder row opens flyout (pointerenter) | Present — `folderRow` onPointerEnter | WILL-IMPLEMENT |
| Click folder row opens flyout | Present | WILL-IMPLEMENT |
| Flyout positioned to the right of parent; flip left if overflow; clamp top to working area (`showSubmenu`) | Present — `openSub` left/top flip + clamp | WILL-IMPLEMENT |
| Nested submenu stack (deeper levels keep parent visible; close from depth) | Partial — v2 supports ONE submenu level (category → apps); no deeper nesting | DIVERGENT-ACCEPTED — v1 `/Apps` is 1-deep in practice (categories → apps); v2's single level matches. Deeper nesting DEFERRED with the `/Apps` VFS model. Backlog: shell-apps-vfs. |
| **Triangle-trick safe zone** (`menu-triangle.js`: diagonal cursor toward open flyout doesn't yank it away) | **Missing** — no v2 menu-triangle | DEFERRED — no v2 safe-zone helper. v2 closes a submenu on pointerover of a non-folder row, which is the cruder v1-without-safe-zone behavior. Backlog: shell-menu-triangle. (Visible UX regression — flag.) |
| Hover leaf closes submenus at this depth+ (safe-zone gated) | Present (cruder) — `pointerover` closeSub | WILL-IMPLEMENT (cruder, pending safe-zone) |
| Slide-in animation per flyout (`.open` next frame) | Present — `data-state="open"` | WILL-IMPLEMENT |
| Submenu z-index below the bar (`var(--z-modal)`) | Present | WILL-IMPLEMENT |

## B6. Start menu keyboard navigation

| v1 behavior (`context-menu-keyboard.js` via `wireContextMenuKeyboard`) | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Arrow Up/Down move highlight | Present — `wireMenuKeyboardNav` | WILL-IMPLEMENT |
| Enter activates highlighted row | Present | WILL-IMPLEMENT |
| Esc closes menu (+ deepest submenu first) | Present — `onClose` / `closeOnEsc` | WILL-IMPLEMENT |
| **ArrowRight** on folder opens submenu (parent stays) | Present — `expand` | WILL-IMPLEMENT |
| **ArrowLeft** closes current submenu level (`onLeft`) | Present — `onLeft: closeSub` | WILL-IMPLEMENT |
| **Type-to-jump** (printable char → first row starting with buffer) | Present — `jumpToBuffer` typeahead | WILL-IMPLEMENT |
| Highlight visual (accent bg + outline) | Present — `startMenuHighlight` | WILL-IMPLEMENT |

## B7. Per-row right-click pin (Start menu)

| v1 behavior (`start-menu.js:367-392`) | v2 status | WILL-IMPLEMENT / DEFERRED |
| --- | --- | --- |
| Right-click a VFS-backed row → tiny Pin/Unpin context menu overlaid on Start menu (PINNABLE_TYPES) | **Missing** | DEFERRED — no v2 quick-launch pin store; depends on quick-launch.tsx pin model. Backlog: shell-quicklaunch-pin. |

---

## Summary

**Desktop:** v2 `desktop.ts` ships the icon LAYER (render + built-ins + open +
per-built-in context menu + concurrency guard + grid wallpaper) but is missing
**7 desktop systems** the audit flagged — enumerated:

1. **Marquee / rubber-band drag-select** (A4) — WILL-IMPLEMENT.
2. **Icon drag-to-reposition + multi-drag + position persistence** (A7) — WILL-IMPLEMENT.
3. **Saved-position layout resolver** `resolvePositions` (A3) — WILL-IMPLEMENT.
4. **Keyboard navigation** (arrow nearest-neighbor + Enter-open) (A10) — WILL-IMPLEMENT.
5. **Desktop empty-area right-click context menu** (Toys ▸ / New ▸) (A9) — WILL-IMPLEMENT (Toys; New deferred).
6. **Per-icon right-click menu** (Rename/Make Alias/Pin/Move-to-Trash/Quick Look/Info) (A6) — partial WILL-IMPLEMENT (Open/Move-to-Trash); rest deferred.
7. **Drop handling** (onto folder, onto Trash, bare desktop, external OS files) (A7) — partial WILL-IMPLEMENT (Trash-drop); rest deferred.

**Start menu:** v2 `desktop-shell.ts` is NOT "gutted" structurally — it ports
the sidebar, category flyouts, single-level submenu, keyboard nav (incl.
typeahead), positioning, and open/close animation. But it is **functionally
gutted**: the entire bottom action block (Settings / Run… / Lock / Log Off…)
is **inert** (rows that close the menu and do nothing), the app list source
**diverges** from v1's `/Apps` VFS tree to a static registry-category filter,
the hostname is a **hardcoded placeholder**, and the **triangle-trick safe
zone**, **per-row pin**, **PC submenu**, and **type-aware launch** are missing.

**Foundation:** BOTH `desktop.ts` and `desktop-shell.ts` are non-conformant
`.ts` files authoring UI via `Box({…})` function-composition — they MUST be
rebuilt as `.tsx` (with the Start menu extracted to its own
`taskbar/start-menu.tsx` unit per one-unit-per-file).

---

## WILL-IMPLEMENT (this rebuild)

**Foundation (REBUILD):**
- Rebuild `desktop.ts` → `desktop.tsx` (JSX intrinsics, no `Box({…})`).
- Rebuild `desktop-shell.ts` → `desktop-shell.tsx`; extract Start menu to `js/system/taskbar/start-menu.tsx` (one unit per file).
- Update `boot.ts` import specifiers.

**Desktop:**
- Keep: icon layer, grid wallpaper, three built-ins, Trash content-aware glyph, auto-flow order, concurrency guard, PC/Network/Trash built-in context menus (Open / About PC / Empty-Trash), link-shortcut `window.open`, single-click select, empty-area deselect, right-click-selects, selection-preserve-on-rerender.
- Add: **alias glyph chasing** (resolveAlias) + alias/shared badges + mini-window fallback glyph.
- Add: **`resolvePositions`** saved-position resolver + `clampToMain` use + `ICON_H`.
- Add: **marquee rubber-band drag-select** (host-realm port).
- Add: **icon drag-to-reposition** (single + multi) with persistence (`vfs.patch` + `localStorage` built-in positions).
- Add: **Trash drop target** (moveToTrash + EROFS toast).
- Add: **arrow-key nearest-neighbor nav** + **Enter-to-open** (guarded: no focused window, not text input).
- Add: **desktop empty-area right-click context menu** with **Toys ▸** (None + wallpaper-category visuals via `launchVisual`/`stopVisual`; starfield is registered).
- Add: per-icon context-menu **Open** (all icons) + **Move to Trash** (writable VFS icons).
- Add: **broken-alias toast** with Remove.

**Start menu:**
- Keep: sidebar, category flyouts (Desk/Games/Internet/Media/Studio/Tools), 1-level submenu, positioning/flip/clamp, open/close animation, click-outside, Meta-tap, Ctrl+Esc, full keyboard nav (arrows/Enter/Esc/ArrowRight-expand/ArrowLeft-close/typeahead), highlight, PC-launches-Filer.
- Fix: **mark inert rows (Settings/Run…/Lock/Log Off…) visibly disabled** (parity-honesty) rather than live-but-no-op — pending Eric's call on disable-vs-hide.

## DEFERRED (named reason + backlog id)

| Item | Reason | Backlog id |
| --- | --- | --- |
| Open Filer at a SUBPATH (Network/Home/Trash) | No host→app launch-intent channel in documented module-map surface | filer-launch-path |
| Net-fs / net-web bootstrap + Network lazy-ensure | Networking subsystem not ported to v2 | shell-net-bootstrap |
| **Toys ▸ / New ▸ nested flyout** (desktop empty-area context menu) | pc-os/menu has no nested flyout support yet (menu-host.ts has no submenu wire path); Toys items are flattened under a section header for parity-honesty | desktop-submenu |
| **Muted selection ring** when a window is active (gray bg/outline vs accent) | Needs a window-focus reactive signal the desktop compartment has no access to yet | shell-window-focus-mute |
| Per-icon **Quick Look** + Space-to-QuickLook | No v2 Quick Look facade | shell-quicklook |
| Per-icon **Rename** (inline) | Needs `vfs.renameById` (not in documented v2 surface) | vfs-rename |
| Per-icon **Make Alias** | Needs `vfs.mkAlias` from host menu + helpers | shell-make-alias |
| Per-icon / Start-row **Pin to Taskbar** | No v2 quick-launch pin store | shell-quicklaunch-pin |
| Per-icon **Restore** (from trash) | Confirm `vfs.restoreFromTrash` surface | vfs-restore |
| Per-icon **Info** (Properties) | No v2 Properties window | shell-properties |
| **Drop onto folder icon** | Needs vfs move + drop-target machinery | shell-folder-drop |
| **Drop on bare desktop** (move into /Home/Desktop) | Needs vfs move + cross-surface drag payload | shell-desktop-drop |
| **External OS file drop** | No v2 external-drop importer | shell-external-drop |
| Wallpaper **persistence** + restore + active-watch | Depends on context menu first; no persist layer | shell-wallpaper-persist |
| Desktop **New ▸** menu (create file at cursor) | No v2 registry `creates:` field / `createFile` | shell-new-menu |
| Start app list from **`/Apps` VFS tree** (recursive) | v2 uses static registry-category filter (confirm scope w/ Eric) | shell-apps-vfs |
| Start **type-aware leaf launch** (saver/wallpaper) | Needs visual-launch dispatch | shell-typeaware-launch |
| Start app **`subItems()`** dynamic submenu | No v2 `subItems` registry field | shell-app-subitems |
| Start **PC submenu** (hover = `/` contents) | Needs `/` VFS walk + launch-path | shell-pc-submenu |
| Start **Settings / Run… / Lock / Log Off…** wiring | No v2 facades for settings/run/lock/session | shell-settings, shell-run-dialog, shell-lock, shell-logoff |
| Start **triangle-trick safe zone** | No v2 menu-triangle helper (visible UX regression) | shell-menu-triangle |
| Start **per-row right-click Pin** | Depends on quick-launch pin model | shell-quicklaunch-pin |
| Real **hostname** (net-fs identity) for sidebar | Hardcoded placeholder; no v2 identity | shell-identity-hostname |
| **Mobile** (tap-to-open, QL strip in menu) | No v2 mobile path | shell-mobile |
