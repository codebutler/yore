# Folder view extraction — design

**Date:** 2026-05-24
**Topic:** Extract Filer's directory-listing body into a reusable component so the file picker (and any future surface) can host the same UI without duplicating code.

## Problem

The file picker (`js/file-picker.js`) and Filer (`js/apps/filer/render.js`) both render a directory listing with two view modes (icon grid, list table). Today only the low-level primitives are shared — `js/icon-tile.js` exports `wireTileBehaviors`, `wireMarquee`, `wireGridDeselect`, `arrowKeyTileNav`, `startInlineRename`. The *composition* that wires entries + tiles + columns + selection + drag/drop + context menus + inline rename together lives entirely inside Filer.

As a result, the picker reimplements the listing from scratch with a far cruder feature set: no marquee, no sort columns (single-column "name" list), no drag-out, no drop-into, no right-click menu, no inline rename, no multi-select. Improvements to one surface don't propagate to the other.

## Goals

- Picker reaches behavioral parity with Filer's listing — marquee, sort, drag, drop, context menu, inline rename, multi-select (opt-in).
- Single source of truth for tile DOM, list columns, selection model.
- Filer's window-specific chrome (toolbar, address bar, statusbar, navigation history) stays in Filer. Picker's modal-specific chrome (sidebar, crumb bar, OK button) stays in the picker.
- No cross-app imports — shared code lives at the top level per CLAUDE.md.

## Non-goals

- Desktop icons. The desktop uses absolutely-positioned tiles with drag-to-place, not a flowed grid. Sharing with the desktop is out of scope.
- New look-and-feel. This is a structural refactor, not a redesign. Filer must be byte-for-byte equivalent after the move.

## Architecture

A new top-level module **`js/folder-view.js`** exports a single factory:

```js
const view = createFolderView({
  path: '/Home',
  viewMode: 'icons',        // 'icons' | 'list'
  multi: false,             // true → range/Cmd selection
  selection: new Set(),     // initial selection (paths)
  selectableTypes: null,    // null = all selectable; or ['image'] for filtered pickers
  readOnly: false,          // disables rename + drop-into regardless of vfs writability

  onOpen: (entry) => {...},          // dblclick / Enter — folder navigates, file opens
  onSelectionChange: (paths) => {},  // Set<path>
});

container.appendChild(view.el);
view.setViewMode('list');
view.refresh();              // re-fetch + re-render at the same path
view.navigate('/Home/Docs'); // re-fetch + re-render at a different path
view.getSelection();         // Set<path>
view.setSelection(set);      // programmatically replace selection
view.destroy();              // detach listeners
```

The factory returns:
- `el` — a `<div class="cb-folder-view" data-view-mode="icons|list">` ready to mount
- `refresh()` — re-lists the current path
- `navigate(path)` — point at a new path
- `setViewMode(mode)` — swap icon/list without re-fetching
- `getSelection() / setSelection(set)` — selection state access
- `destroy()` — remove document-level listeners (marquee, etc.)

The module never reads or writes `localStorage` itself. View-mode persistence is the caller's job.

## What the module owns

- Fetching `vfsList(path)` and sorting (folders first, then alphabetical)
- Switching between icon grid and list table based on `data-view-mode`
- All tile / row construction via `createGlyph` + `glyphForEntry`
- Selection model — a `Set<path>` with single-pick semantics by default, range (Shift) and toggle (Meta/Ctrl) when `multi: true`
- Marquee selection (via `wireMarquee`)
- Empty-area click deselect (via `wireGridDeselect`)
- Arrow-key tile nav (via `arrowKeyTileNav`)
- `wireTileBehaviors` for click/dblclick/contextmenu
- Drag-out (`makeDraggable`) — every tile is a drag source
- Drop-into-folder (`makeFolderDropTarget`) — folder tiles and the empty grid area accept drops; gated by `isWritablePath` / `isUserReadOnly` / `readOnly`
- External-file drop (`extractDropFiles` + `importDropFilesInto`)
- Right-click context menu (`openIconMenu` for tiles, `openFolderMenu` for empty area)
- Inline rename (via `startInlineRename`)
- The cb-table column definitions (Name / Kind / Size / Modified), with their accessor + cell renderers and Filer's existing widths/alignment
- `selectableTypes` filter — non-matching rows render with `data-selectable="false"`

## What the module does NOT own

- Toolbar (Back/Forward/Up, view-mode toggle button, address bar)
- Status footer
- Navigation history / Back/Forward stack
- View-mode persistence (`localStorage`)
- OK/Cancel buttons (picker-only)
- Sidebar shortcuts (picker-only)
- Crumb bar (picker-only) or editable address input (Filer-only)
- Window chrome (`cb-window`, title, etc.)

Consumers compose around the view. Each consumer's surface decorates above and below the listing as needed.

## How Filer composes

`renderFiler(path, navigate, opts)` shrinks to ~70 lines:

```js
const view = createFolderView({
  path,
  viewMode: getViewMode(),
  multi: true,
  selection: opts.selectedPaths,
  onOpen: async (entry) => {
    if (entry.type === 'folder') return navigate(entry.path);
    const { openEntry } = await import('./index.js');
    openEntry(entry);
  },
  onSelectionChange: (paths) => { win._filerSelectedPaths = paths; },
});
root.append(toolbar, view.el, statusbar);
```

The view-toggle button in the toolbar calls `view.setViewMode(...)` instead of triggering a full re-render via `navigate(path, {replace: true})` — view-mode changes no longer round-trip through history.

Filer's `tile-drag.js` is absorbed into `folder-view.js` (it's only called from the moved `buildTile`). The file is deleted.

## How the picker composes

`pickPath` keeps its existing shape (sidebar + topbar + view-toggle + OK/Cancel + status row) but replaces the bespoke `renderList` painting with a `createFolderView`. The topbar gains Back / Forward / Up buttons to the left of the crumb bar — matching Filer's toolbar — but the history they navigate is the picker's own. The shared module knows nothing about history; the picker tracks the sequence of paths it has called `view.navigate(path)` with and renders the buttons enabled/disabled accordingly.

Topbar layout (left → right): `[Back] [Forward] [Up] [crumbs ......] [List] [Icons]`. The buttons use the same `px-arrow-left` / `px-arrow-right` / `px-arrow-up` glyphs Filer's toolbar uses, in a `cb-toolbar`-style row so the chrome reads as one piece.

```js
const view = createFolderView({
  path: currentPath,
  viewMode,
  multi: !!multi,
  selectableTypes: accept,
  onOpen: (entry) => {
    if (entry.type === 'folder') { view.navigate(entry.path); return; }
    resolveWith([entry.path]);             // dblclick file = confirm
  },
  onSelectionChange: (paths) => {
    selectedPaths = paths;
    updatePrimary(); updateStatus();
  },
});
pane.append(topbar, view.el);
```

Clicking a sidebar shortcut, crumb segment, Back, Forward, or Up calls `view.navigate(path)` and updates the picker's internal history cursor. The view-mode toggle in the picker's topbar calls `view.setViewMode(...)`. The OK button resolves the dialog with the current selection.

History semantics match Filer's: new `navigate(path)` calls truncate the forward stack; Up navigates to the parent (no-op at `/`); Back/Forward move the cursor without truncating; the buttons disable when at the ends of the stack.

New `pickPath` option: `multi: true` returns `string[] | null` instead of `string | null`. Existing single-pick callers get the same `string | null` contract.

The OK button stays disabled while the selection is empty (same Enter-guard behavior as today). For `multi: true`, "OK" with N ≥ 1 selected resolves to the array; cancel resolves to `null`; an empty array is never returned.

`selectableTypes` filters interactively: marquee, range-select, and toggle-select all skip rows where the type isn't in the filter — they never enter the selection set. `readOnly: true` disables rename, drop-into-folder, and external-file drop; drag-out remains enabled (dragging *from* a read-only location to elsewhere is a legitimate operation).

## CSS

A new stylesheet **`css/cb-folder-view.css`** holds the styles currently scattered under `.cb-filer-grid`, `.cb-filer-tile`, `.cb-filer-list-wrap`, `.cb-filer-list-name`, `.cb-filer-list-glyph`, `.cb-filer-name`, `.cb-filer-glyph`, `.cb-filer-error`. Selectors are renamed to `.cb-folder-view-*`. Linked from `index.html` next to `cb-file-picker.css`.

`js/apps/filer/style.css` keeps only what's truly Filer-specific: `.cb-filer-toolbar`, `.cb-filer-path`, `.cb-filer-status`.

`css/cb-file-picker.css` adds a small block to size the embedded `.cb-folder-view` inside the dialog pane (`flex: 1 1 auto; min-height: 0`).

## File changes summary

| File | Change |
|---|---|
| `js/folder-view.js` | NEW — the factory described above |
| `css/cb-folder-view.css` | NEW — styles moved from Filer |
| `js/apps/filer/render.js` | Shrinks to ~70 lines; imports `createFolderView` |
| `js/apps/filer/style.css` | Trimmed to toolbar/path/status only |
| `js/apps/filer/tile-drag.js` | DELETED — absorbed into `folder-view.js` |
| `js/file-picker.js` | Drops bespoke `renderList`, uses `createFolderView`; adds `multi` option |
| `css/cb-file-picker.css` | Small additions to constrain embedded view |
| `index.html` | Add `<link>` for `css/cb-folder-view.css` |

## Migration sequence

1. **Create the new module by moving Filer code as-is.** `js/folder-view.js` + `css/cb-folder-view.css`. Rename `cb-filer-*` selectors to `cb-folder-view-*`. No new behavior yet; the module is just Filer's listing extracted.
2. **Rewire Filer to use it.** Replace `buildIconBody` / `buildListBody` / `buildTile` calls with `createFolderView`. Verify Filer is byte-for-byte equivalent visually + behaviorally — marquee, sort, drag-out, drop-into, external-file drop, right-click menu, inline rename, multi-select via Shift/Cmd, selection survives view-mode toggle and refresh.
3. **Rewire the picker to use it.** Replace the bespoke `renderList` with `createFolderView`. Sidebar/crumb-bar/view-toggle/OK button stay. Add `multi: true` plumbing to `pickPath`. Existing callers unchanged.
4. **Delete `js/apps/filer/tile-drag.js`** (its contents already moved in step 1).

Steps 1+2 can ship in one commit; step 3 in a second; step 4 folded into step 1 cleanup. Or all in one PR — caller's call.

## Verification

- **Filer parity (manual via Playwright reload):** Open Filer, navigate around. Marquee selects multiple tiles. Shift-click extends. Cmd-click toggles. Drag a tile out to the desktop. Drop a file from desktop into a Filer folder. Drag an external OS file into Filer. Right-click a tile → context menu opens. Slow-click a name → inline rename. Switch icon ↔ list view; selection survives. Sort by Kind/Size/Modified in list view — order updates, sort indicator flips. Resize a column — width persists across re-renders.
- **Picker parity:** Same matrix run from inside the picker dialog. `multi: true` returns the full selection; single-pick (default) returns the focused entry.
- **Picker history:** Click into a folder; Back returns to the prior path. Forward re-enters. Up navigates to the parent. Navigating somewhere new after Back truncates the forward stack. Buttons disable at the ends.
- **Type check:** `bunx tsc -p jsconfig.json` clean for the new module + touched files (existing project-wide errors unchanged).
- **No regressions in non-Filer/picker code.** Properties window, Start menu, Quick Look, etc. don't touch `buildTile` directly — only `createGlyph` and `glyphForEntry`, which are untouched.

## Risks

- **Filer behavior subtly drifts.** The translated `buildTile` / `buildIconBody` / `buildListBody` logic is fiddly (selection-survives-refresh, marquee scroll, multi-drag dragging-class application). The mitigation is a strict "byte-for-byte equivalent" gate at the end of step 2 before the picker rewrite begins.
- **Module surface grows past what fits in one file.** `folder-view.js` will probably land around 400 lines (the sum of `buildTile` + `buildIconBody` + `buildListBody` + the cb-table column defs + the new `setViewMode`/`navigate` orchestration). That's borderline but still focused. If it tips past ~500 we'd split tiles vs. table into sibling files (`folder-view/icon-body.js`, `folder-view/list-body.js`) and have `folder-view.js` re-export.
- **Persistence drift.** The module deliberately doesn't persist; each caller does. If a third surface shows up later and forgets to persist view mode, it'll feel inconsistent. Acceptable — better than baking caller-specific localStorage keys into the shared module.
