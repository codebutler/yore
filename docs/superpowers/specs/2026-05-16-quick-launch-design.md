# Quick Launch — pinned app strip on the taskbar

A Win98-style **Quick Launch** strip between the Start button and the
task buttons. Single-click launchers for pinned apps, persisted as
aliases in a VFS folder. Pinned state is independent of running state —
no fusion with task buttons.

## Goals

- Pin any launchable thing (app, game, wallpaper, folder, shortcut) to
  a fixed strip on the taskbar.
- One click → launch.
- Pinned set survives reloads and is editable from Filer (it's a real
  folder).
- Visual: 18×18 Pixelarticon glyph only, no label, tooltip on hover.

## Non-goals

- Win7-style fusion (pin doubles as task button). Pins and task buttons
  stay distinct strips — clicking a pin always routes through
  `launchApp(id)`, even if the app already has a window.
- Jump lists / recent-files context menus.
- Drag from the desktop directly onto the strip (v1: right-click "Pin to
  Taskbar" only; drag-reorder works *within* the strip).
- Pinning arbitrary documents. v1 pins are launchers (apps + folders +
  aliases to launchables). Pinning a `.doc` is out of scope.

---

## Storage

A new VFS folder **`/Home/Quick Launch`** holds the pinned set. Each
pin is an `alias` entry (existing `mkAlias` + `resolveAlias` plumbing)
with an `ordinal` field for stable ordering.

- Folder created idempotently in `init()` alongside `/Home/Desktop`.
- Seeded on first boot via the same `SEED_VERSION` mechanism the
  desktop uses, so future default changes can republish.
- Initial seed: **PC**, **Notes**, **Browser** (three obvious daily
  launchers). Seed only runs if the folder is empty AND the seed
  version has bumped (matches `seedDefaultDesktop` behavior).
- Subscribe via `vfsSubscribe('/Home/Quick Launch', rerender)` — the
  strip re-renders on any pin/unpin/reorder.

Why VFS and not localStorage:

- Reuses the existing alias/shortcut/icon-resolution plumbing —
  `resolveAlias`, `iconForType`, `iconFor`, broken-alias handling, etc.
- The folder is browsable in Filer (PC → Home → Quick Launch). Users
  can rearrange, rename, or unpin from there too.
- Mirrors the `/Home/Desktop` model exactly — one fewer concept.

Field on each alias entry:

- `ordinal: number` — sort key for left-to-right order. Reorder rewrites
  ordinals on adjacent siblings (gap = 100 to leave room for inserts).

---

## DOM layout

`<cb-taskbar>` already stamps children in `js/taskbar/index.js`. Insert
the new strip between the start button and the task-buttons div:

```
<cb-taskbar>
  <cb-start-button/>
  <div class="cb-quick-launch">       ← new
    <cb-quick-launch-icon data-app-id="filer" .../>
    <cb-quick-launch-icon data-app-id="notes" .../>
    ...
  </div>
  <div class="cb-tasks">...</div>
  <cb-tray>...</cb-tray>
  <cb-clock/>
  <cb-show-desktop/>
</cb-taskbar>
```

- New custom element `cb-quick-launch-icon` registered in
  `js/components/cb-taskbar.js` alongside the rest of the taskbar
  customs.
- Pinned strip is hidden (collapsed border, padding 0, opacity 0) when
  empty — same `.is-empty` / `.bootstrapping` pattern as `<cb-tray>`.

---

## Modules

### `js/taskbar/quick-launch.js` (new)

Owns the strip. Wired from `js/taskbar/index.js` after
`initTaskButtons()`. Public exports:

- `initQuickLaunch()` — looks up the strip container, subscribes to
  `/Home/Quick Launch`, renders the initial set.
- `pinToQuickLaunch(entry)` — async helper; resolves entry to a
  launchable target and calls `mkAlias('/Home/Quick Launch/<name>',
  target, { ordinal, icon })`. Used by the context-menu actions.
- `unpinFromQuickLaunch(path)` — `vfsRemove(path)`. Path is the
  alias's own path in `/Home/Quick Launch`.
- `isPinned(target)` — checks if any entry in the folder resolves to
  the given target path. Used to gate the menu item label between "Pin
  to Taskbar" and "Unpin from Taskbar".

Internal:

- `rerender()` — lists `/Home/Quick Launch`, sorts by `ordinal`,
  diffs against the current DOM. Stamping uses the same glyph
  resolution as the desktop renderer (`paintGlyph`,
  `iconFor`/`iconForType` fallback).
- Each icon click → `launchApp(appId)` if the resolved target is an
  app, otherwise `openEntry(resolvedTarget)`.
- Each icon's `[data-app-id]` mirrors the resolved app id for the
  pressed-state CSS hook.
- Right-click on an icon → context menu: **Open**, **Unpin from
  Taskbar**. Built with the same `wireContextMenuKeyboard` helper as
  `task-buttons.js`.

### `js/components/cb-taskbar.js` (modify)

Add `cb-quick-launch-icon`. Connected callback stamps an inner
`<span class="cb-ql-glyph">`. Tooltip handled via the existing tray
tooltip (extracted into a shared module if needed — see "Refactor
note" below).

### `js/taskbar/index.js` (modify)

- Stamp `<div class="cb-quick-launch">` between `<cb-start-button>` and
  `<div class="cb-tasks">`.
- Call `initQuickLaunch()` after `initTaskButtons()`.

### `js/icon-menu.js` (modify)

Add a **Pin to Taskbar** / **Unpin from Taskbar** item to the desktop +
Filer icon menu. Resolves the entry's effective target (follow aliases
once), checks `isPinned(target)`, calls `pinToQuickLaunch(entry)` or
`unpinFromQuickLaunch(...)` accordingly. Hidden for entries that aren't
launchable (e.g. plain `doc` files in v1).

### `js/taskbar/start-menu.js` (modify)

Same item appended to each leaf row's right-click menu in the Start
menu. (Currently the menu has no right-click — adding a lightweight
`contextmenu` handler to each row that opens a 1-item flyout.)

### `js/taskbar/task-buttons.js` (modify)

Add "Pin to Taskbar" / "Unpin from Taskbar" to the existing task-button
context menu. Resolves the window's owning app id via the `app`
attribute, then pins an alias to `/Apps/<...>/<App>.app` (whichever
path matches via the existing VFS app-listing mount).

### `js/vfs/index.js` (modify)

- `ensureFolder('/Home/Quick Launch')` in `init()`.
- New `seedDefaultQuickLaunch()` mirroring `seedDefaultDesktop()` —
  separate version key (`cb.quicklaunch-seed-version`), separate seed
  list. Seeds PC, Notes, Browser with ordinals 100/200/300.

### `css/cb-quick-launch.css` (new)

Wrapped in `@scope (cb-taskbar)`. Strip layout (flex, 4px gap, 1px
right-border separator in `--c-accent` to mirror the start button's
right border). Icon = 18×18 hit area, 16×16 glyph, hover/pressed states
match start button. `.is-empty` collapses to zero width with smooth
transition (same pattern as `<cb-tray>`).

Included from `index.html` alongside other per-app stylesheets.

---

## Interaction details

**Click:** `launchApp(appId)` for app pins, `openEntry(target)` for
folder/alias pins. App pins toggle (show↔hide) for windowed apps —
same semantics as desktop double-click + start-menu click.

**Pressed state:** when the pinned app is loaded AND its window is
visible+active, the pin gets `.pressed` (CSS — `rgb(var(--c-accent) /
0.18)` background). Wired by subscribing to `onWindowsChange` in
`quick-launch.js` and computing per-pin state from `app` attributes.

**Tooltip:** reuses `.cb-tray-tooltip`. Text = alias label / app label.

**Right-click on pin:** context menu — Open, Unpin from Taskbar.

**Right-click "Pin to Taskbar" elsewhere:** desktop icon, Filer entry,
start-menu item, task button. Idempotent — if already pinned, label
flips to "Unpin from Taskbar" and the action removes the pin.

**Drag-reorder within the strip:** dragstart sets a custom mime type
`application/x-cb-ql-reorder` with the source path. Drop on another
pin → swap or insert. Persists by patching `ordinal` on the moved
entry (and renumbering neighbors if collisions).

**Drag pin off the strip:** drop onto desktop = move (existing alias
move semantics already wired via the document-level drop handler in
`js/desktop/index.js`). Drop onto Filer folder = move. Drop onto Trash
= unpin. All of this is free because pins are aliases — `dropOnFolder`
already handles it.

**Mobile:** the existing `@media (max-width: 640px)` rules in
`cb-taskbar.css` shrink task buttons. Add a rule that collapses the
quick-launch strip to a max of 3 visible icons with `overflow: hidden`
(rest are still openable from Filer).

---

## Edge cases

- **Broken alias** (target was deleted): pin renders with a generic
  mini-window glyph and a `.is-broken` modifier. Click → show the same
  toast `js/desktop/index.js` uses for broken aliases (`showBrokenAliasToast`).
  Right-click "Remove broken pin" replaces "Unpin from Taskbar".
- **Pin to a wallpaper/saver entry**: click → `launchApp` already
  handles visual kinds (start/stop with mutual exclusion). Pressed state
  uses `isAppActive(id)` for visual kinds.
- **Pin to a folder**: click → opens Filer (via `openEntry`).
- **Seed bump**: same `SEED_VERSION` pattern as desktop. When seed
  version changes, the existing pinned set is wiped + re-seeded so users
  pick up new defaults. Within a version, user customizations survive.

## Testing (visual)

- Pin / unpin via every right-click surface (desktop icon, Filer tile,
  start menu, task button).
- Strip collapses to zero width when empty (last pin removed).
- Strip expands on first pin without layout jank in adjacent strips.
- Reorder by dragging.
- Move pin to desktop by dragging off strip — pin disappears, desktop
  alias appears.
- Pressed state tracks window focus.
- Broken alias renders fallback glyph + toast on click.
- Seed bump re-seeds (wipe localStorage key, reload).
- Mobile (≤640px) collapses gracefully.

## Files touched

```
NEW:
  js/taskbar/quick-launch.js
  css/cb-quick-launch.css
  docs/superpowers/specs/2026-05-16-quick-launch-design.md

MODIFY:
  js/components/cb-taskbar.js      (+ cb-quick-launch-icon element)
  js/taskbar/index.js              (stamp strip, call initQuickLaunch)
  js/icon-menu.js                  (+ Pin/Unpin item)
  js/taskbar/start-menu.js         (+ right-click on rows)
  js/taskbar/task-buttons.js       (+ Pin/Unpin item)
  js/vfs/index.js                  (ensureFolder + seedDefaultQuickLaunch)
  index.html                       (include cb-quick-launch.css)
```
