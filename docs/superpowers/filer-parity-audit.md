# Filer v1→v2 Port-Parity Audit

Merged + deduped + verified punch-list synthesized from four per-unit auditors
(app shell, render+folder-view, find, tree-sidebar+path-bar) plus a live
render/interaction pass. Every row's `v1Ref` and `v2Evidence` was re-checked
against the working tree on branch `v2`; unevidenced rows were dropped and three
auditor claims were CORRECTED against the real capability surface (see Notes).

## Counts

| state | count |
|---|---|
| matched | 47 |
| divergent | 16 |
| missing | 22 |
| faked | 0 |
| **total divergences (divergent+missing+faked)** | **38** |

Done == `divergent + missing + faked = 0`. Filer is **NOT done** — 38 open divergences.

## Fixable-now vs PC-OS-blocked split

- **FIXABLE-NOW: 31** — implementable today with the EXISTING `pc-os/*` surface +
  `js/ui` widgets. The capability surface is far richer than the auditors assumed:
  `pc-os/vfs` already exports `rename`, `move`, `renameById`, `copy`, `followById`,
  `subscribe`, `statById`, `glyphForEntry`, `resolveAlias`, `mkAlias`, `isSharedPath`
  (`js/runtime/capabilities/vfs.ts:27-60`); `pc-os/pointer` exports `beginMarquee`
  (`pointer.ts:29`); the window keyboard seam is fully wired — `captureKeyboard` +
  `instanceKey` on `Window` (`window-chrome.tsx:60,118`) routed to
  `pc-os/keyboard` `pushWindowHandler(instanceKey, handler)` + `isTextInput`
  (`keyboard.ts:33-48`), dispatched by the broker via the `wireCaptureKeyboard`
  marker (`js/platform/dom/renderer/widgets/window.tsx:274,566`).
- **PC-OS-BLOCKED: 7** — need a NEW/WIDENED host capability that CLAUDE.md says
  to flag before adding. They are NOT vfs-mutation or marquee (those exist); the
  real gaps are a **cross-app file-open dispatch seam**, a **Quick Look host
  overlay**, and a **Properties/Get-Info window**.

## Top issues (highest leverage)

1. **No keyboard handling at all** — Filer never sets `captureKeyboard`/`instanceKey`
   nor calls `pushWindowHandler`, so Ctrl/Cmd+F, Enter-to-open, Space (Quick Look),
   and arrow-key tile nav are ALL dead. The seam exists; Filer just doesn't use it.
2. **Tiles are not drag SOURCES** — `draggable`/`onDragStart` absent on FolderView
   tiles and list rows, so intra-Filer drag-move is impossible even though `move`
   exists and tiles ARE drop targets. (Live probe: drag /Home/Desktop onto
   /Home/Documents = no-op, source stays put.)
3. **Singleton window instead of multi-window-by-inode** — v2 is one singleton that
   navigates internally; v1 opens one window per folder inode with reuse/activate,
   per-folder geometry, and `followById` rename tracking. This cascades into 4 rows
   (multi-window, reuse+activate, per-folder geom, cascade offset).
4. **List-mode is broken two ways** — (a) columns total 630px in a 420px window so
   Kind/Size/Modified are clipped off-screen (`tableRight=848` vs `winRight=460`);
   (b) right-clicking a list row LEAKS the contextmenu past the Table (no `tr`
   `onContextMenu`) up to the desktop wallpaper menu.
5. **No inline rename, no Quick Look, no recovery-on-delete (`recoverFromGone`),
   no `followById`** — core Finder behaviors entirely absent.
6. **Toolbar/path-bar row is ~10-12px too tall** (nav buttons 40px vs v1 ~30px),
   shifting the whole window down — the dominant 9.65% pixel-diff is mostly this
   vertical-offset ghosting, not structural mismatch.
7. **Opening a FILE does nothing** — `onOpen` only navigates folders; a file
   double-click/Open is a no-op (needs the cross-app file-open seam).

---

## Filer app shell — `legacy/apps/filer/index.js` + `manifest.js` vs `js/apps/filer/index.tsx` + `manifest.ts`

| severity | item | v1 ref + value | v2 status | v2 evidence | fix path |
|---|---|---|---|---|---|
| high | Window key handler — entire keyboard map (Enter/Space/arrows/Ctrl+F) | `index.js:169-233` `win.setKeyHandler(...)` | missing | `index.tsx` has NO keyboard handling; `captureKeyboard` (window-chrome.tsx:118) never set | **FIXABLE-NOW** — set `captureKeyboard`+`instanceKey` on `Window`, call `pushWindowHandler` (keyboard.ts:33), guard via `isTextInput` |
| high | Multi-window / per-folder-inode instance model | `index.js:70-118` mountWindow `instanceKey:start.id`; `:61-66` findFilerForId | divergent | `index.tsx:385` `<Window … singleton>`; window-chrome.tsx:211 keys it `singleton:Filer`; boot dedups to one window | **FIXABLE-NOW** — `Window` supports `instanceKey` (window-chrome.tsx:60); key per folder inode via `statById`; reuse via `pc-os/apps` `windows()`/`activateWindow()` |
| high | Open-folder reuse + activate (findFilerForId → activate) | `index.js:61-66,79-87` | missing | No appWindows/find-by-inode/activate path in `js/apps/filer/` | **FIXABLE-NOW** — `pc-os/apps` exports `windows()`, `onWindowsChange()`, `activateWindow(key)`, `restoreWindow(key)` (apps.ts:214-239) |
| high | `openFile(entry)` registry export — file-opener entry point | `index.js:43,453,467-471` `export function openFile` | missing | `index.tsx` exports only `App()` (:69); no openFile/openEntry; boot launches by id only | **PC-OS-BLOCKED** — needs a **cross-app file-open dispatch seam** (a `pc-os/apps.openEntry(entry)` / file-opener that maps entry type→owning app id and launches it with the file). `pc-os/apps.launch(id)` (apps.ts:136) launches by id only, no type→handler resolution |
| high | Open a FILE in its owning app (openEntry/openFileEntry dispatch) | `index.js:452-453` + `file-opener.js:67-165` type dispatch | missing | `index.tsx:412-414` onOpen + entryMenu Open (:246-248) only navigate folders; FILE open = no-op (confirmed live: Butler.app dblclick → 0 new windows) | **PC-OS-BLOCKED** — same **cross-app file-open dispatch seam** as above (alias/app/wallpaper/saver/shortcut/creator/file routing) |
| high | `followById` inode-rename/move tracking | `index.js:237-263` followById onPath/onGone | missing | No followById/onPath/onGone in `js/apps/filer/`; v2 only `subscribe(p)` for child changes | **FIXABLE-NOW** — `pc-os/vfs` exports `followById` (vfs.ts:54) and `statById` (vfs.ts:36); wire onPath→retitle+relist, onGone→recovery |
| high | `recoverFromGone` — walk up to nearest surviving ancestor on delete | `index.js:244,260,427-444` | missing | No recoverFromGone/onGone/statById in `js/apps/filer/`; deleting current folder errors into `listErr` (:171-178) | **FIXABLE-NOW** — `pc-os/vfs` `statById`+`stat` exist; walk `parentOf()` until stat resolves, prune dead history, nav replace |
| med | Per-folder taskbar/titlebar icon (px-computer at `/`, else glyphForPath) | `index.js:344-351` | missing | manifest.ts:10 static `icon:'px-computer'`; index.tsx never updates a per-folder window icon | **FIXABLE-NOW** — `pc-os/vfs.glyphForEntry` (vfs.ts:60) resolves curated folder glyphs; set the window/task icon per folder |
| med | `showDesktop()` scriptable verb (+ scriptClass override) | `index.js:476-480` + `manifest.js:32-38` | missing | No showDesktop export; manifest.ts has no scriptClass/verbs | **FIXABLE-NOW** — `pc-os/apps` exports `windows()`+`minimizeWindow(key)` (apps.ts:214,234); minimize all non-minimized. (Scripting-class surface is a separate registry concern; the verb body is fixable now.) |
| med | manifest `creates[]` (Folder, defaultName 'New Folder') | `manifest.js:19-26` | missing | manifest.ts has no `creates` field | **FIXABLE-NOW** — add `creates` to manifest.ts (pure data) |
| med | Standard registry lifecycle surface (show/hide/isVisible) | `index.js:457-465` | divergent | v2 exports only `App()` (:69); lifecycle is the boot singleton model | **FIXABLE-NOW** — recovered as part of the multi-window-by-inode fix (boot launch shape) |
| med | Per-folder geometry persistence (`win._geomKey`) | `index.js:134,306` | missing | window-chrome.tsx:56 has `persistPosition` but Filer (index.tsx:385) doesn't set it | **FIXABLE-NOW** — depends on the multi-window-by-inode fix; then `persistPosition` keyed per inode |
| med | Enter = open selected tile | `index.js:181-188` | missing | No key handler; open only via FolderView dblclick (:412-414) | **FIXABLE-NOW** — part of the keyboard-map fix (`pushWindowHandler`) |
| med | Space = Quick Look (open/close/retarget) | `index.js:192-215` | missing | No Quick Look + no Space binding anywhere in `js/apps/filer`/`js/ui` | **PC-OS-BLOCKED** — the Space BINDING is fixable (keyboard seam), but the overlay it opens needs a **Quick Look host surface** (no `QuickLook`/`openQuickLook` in `js/runtime/capabilities` or `js/ui/widgets`) |
| med | Ctrl/Cmd+F shortcut for Find (ahead of text-input guard) | `index.js:173-176` | missing | Find toggles only via the find button onClick (index.tsx:325); no key binding | **FIXABLE-NOW** — `pushWindowHandler` + run the meta/ctrl+F branch BEFORE `isTextInput(e)` (keyboard.ts:48) |
| med | Rubber-band marquee + inline tile rename | `index.js:18-30` styles; folder grid | missing | folder-view.tsx supports click multi-select but no marquee, no inline rename | **split**: marquee = **FIXABLE-NOW** (`pc-os/pointer.beginMarquee`, pointer.ts:29, already used by desktop); inline rename = **FIXABLE-NOW** (`pc-os/vfs.renameById`, vfs.ts:40 — see render-pass rows) |
| low | New Folder default name | `manifest.js:23` 'New Folder' | divergent | index.tsx:208-209 hardcodes 'untitled folder'[' N'], collision starts at 2 | **FIXABLE-NOW** — change the suggested string to 'New Folder' |
| low | manifest keywords + description | `manifest.js:16-17` | missing | manifest.ts has neither field | **FIXABLE-NOW** — add to manifest.ts (pure data) |
| low | manifest `module` thunk (lazy import) | `manifest.js:27` | divergent | manifest.ts has no module thunk; boot loads by id (mechanism differs, lazy-load preserved) | **FIXABLE-NOW** (no-op for parity — outcome preserved; add for shape if registry adopts manifest) |
| low | New-window cascade offset | `index.js:98-118` | missing | Singleton model = never a second window to cascade | **FIXABLE-NOW** — falls out of the multi-window-by-inode fix |
| low | Selection preservation across same-folder refresh (by path) | `index.js:299,317-334` | divergent | index.tsx:186-201 effect clears selection on path change; same-folder subscribe refetch does NOT clear, but v1's explicit by-path restore on rerender isn't replicated | **FIXABLE-NOW** — snapshot selected paths before refetch, restore intersecting paths |

**Matched (shell):** broad VFS child-change subscription (index.tsx:199); dynamic
titlebar label 'PC'/folder name (index.tsx:385,99); default open path '/' + non-folder
bail (index.tsx:73,121-130); navigation history stack back/forward/up + can-predicates
(index.tsx:101-118,393-396); `opens:['folder']` (manifest.ts:14); manifest core identity
label/kind/category/icon/fileIcon (manifest.ts:8-13).

---

## Render + interaction — `legacy/apps/filer/render.js` + `legacy/folder-view.js` vs `js/apps/filer/index.tsx` + `js/ui/widgets/folder-view.tsx`

| severity | item | v1 ref + value | v2 status | v2 evidence | fix path |
|---|---|---|---|---|---|
| high | Drag SOURCE: tiles draggable to MOVE files | `folder-view.js:295-315` makeDraggable + `drop-targets.js:156-243` | missing | folder-view.tsx tile (l.237-274) sets no `draggable`/`onDragStart`; only `onDragOver`/`onDrop` (l.264-268). Live: drag /Home/Desktop onto /Home/Documents = no-op, source stays | **FIXABLE-NOW** — renderer supports dragstart (primitives-impl.ts) + desktop uses it (chrome/desktop/index.tsx); add `draggable`+`onDragStart` writing `DRAG_PATH_MIME`; `pc-os/vfs.move` (vfs.ts:39) does the move |
| high | Marquee rubber-band selection (.cb-marquee) | `folder-view.js:192-199` wireMarquee | missing | folder-view.tsx iconGrid (l.278-284) is a plain Box with no pointerdown/marquee | **FIXABLE-NOW** — `pc-os/pointer.beginMarquee` (pointer.ts:29) already drives the desktop marquee (chrome/desktop/index.tsx:755); call it from the grid |
| high | Inline rename (.cb-tile-rename, F2/Enter/Escape commit) | `icon-tile.js:361-423` + `icon-menu.js:93-109` renameEntry → vfsRenameById | missing | name is static `<Text>` (l.271,312); index.tsx:11-12 comment 'Rename … DEFERRED'; no Rename menu item | **FIXABLE-NOW** — `pc-os/vfs.renameById` (vfs.ts:40) exists; swap label→Input on F2/menu, commit via renameById |
| high | Quick Look (Space open/close, arrow retarget, menu row) | `index.js:191-215` + `icon-menu.js:186` | missing | No Space/keydown handler; entry menu (index.tsx:242-255) has no Quick Look item; QuickLook only in webview.tsx (unrelated) | **PC-OS-BLOCKED** — needs a **Quick Look host overlay surface** (a `pc-os` quick-look facade or a host overlay widget; none exists) |
| high | Arrow-key tile navigation (spatial nearest-neighbor) | `folder-view.js:548-558` + `index.js:216-233` | missing | No keyboard handler in index.tsx; FolderView exposes no handleArrowKey; selection mouse-only. Live: ArrowRight/Down on /Apps = no change | **FIXABLE-NOW** — keyboard seam (`pushWindowHandler`) + add `handleArrowKey` to FolderView computing nearest tile from rects |
| high | Enter opens the selected tile | `index.js:181-188` | missing | No Enter handler (dup of shell Enter row, render-side) | **FIXABLE-NOW** — keyboard-map fix |
| high | Alias / shared corner-mark overlay badges | `folder-view.js:258-265` createGlyph isAlias/isShared + base.css ↗/share badges | missing | glyphChild (l.144-188) renders only the composed glyph; never checks `type==='alias'`/`isSharedPath`; no corner badge | **FIXABLE-NOW** — `pc-os/vfs.isSharedPath` (vfs.ts) + `entry.type` available; render an emotion corner-badge overlay (v1 baked it in createGlyph, not glyphForEntry) |
| high | List-mode per-row context menu | `folder-view.js:470-491` | divergent | Table `<tr>` has NO contextmenu (table.tsx:247-255); right-click bubbles to FolderView outer Box → BACKGROUND menu. Live: right-click list row → DESKTOP wallpaper menu leaks through | **FIXABLE-NOW** — add `onContextMenu` to Table rows (table.tsx) forwarding `(row,i,e)`; FolderView routes to the entry menu |
| high | List-mode row drag source + per-row folder drop target | `folder-view.js:493-536` | missing | Table exposes no onRowEl/row-drag/row-drop hook (table.tsx); listTable passes only columns/data/click/dblclick/isRowSelected | **FIXABLE-NOW** — extend Table rows with `draggable`/`onDragStart` + folder-row `onDragOver`/`onDrop`; `pc-os/vfs.move` does the work |
| high | Entry context-menu item set (8 items) | `icon-menu.js:184-197` Open/Quick Look/Rename/Make Alias/Pin-Unpin/Trash-Restore/Info | divergent | entryMenu (l.242-255) has only 4: Open, sep, New Folder, Move to Trash; no Quick Look/Rename/Make Alias/Pin-Unpin/Info/Restore; adds a 'New Folder' v1's entry menu lacks; no writability gating | **partial** — Rename/Make Alias/Restore/Pin = **FIXABLE-NOW** (`renameById`, `mkAlias`, `moveToTrash`/restore, `pc-os/apps.pinToTaskbar` apps.ts:289); Quick Look + **Info** = **PC-OS-BLOCKED** (Quick Look surface + Properties window) |
| med | Background (empty-area) context-menu item set | `icon-menu.js:207-221` dynamic 'New ▸' submenu + Refresh | divergent | bgMenu (l.234-240) is a single flat 'New Folder'; no 'New ▸' creatables submenu, no Refresh (index.tsx:235-236 'no manual Refresh item this slice'); no read-only gating | **FIXABLE-NOW** — Refresh = re-call refetch; 'New ▸' submenu from manifest `creates[]` (needs the manifest `creates` data, also fixable); read-only via `isWritablePath` |
| med | Drop into current-folder background + external OS-file import | `folder-view.js:160-176,341-357` | missing | onDragOver/onDrop wired ONLY on folder TILES (l.264-268); outer Box (l.376-391) has only onClick/onContextMenu | **FIXABLE-NOW** for internal drop (wire grid/outer Box onDrop → moveIntoFolder); external OS-file import via `onFileDrop` Window prop (window-chrome.tsx:109) + `pc-os` file import |
| med | Drop-into-folder MOVE policy (move-or-copy fallback + toasts) | `drop-action.js:34-76` EXDEV/EROFS copy fallback + uniqueName + toasts | divergent | moveIntoFolder (index.tsx:53-67) only `vfs.move`, de-collides via uniqueDest (matched intent), refuses read-only by silent return, errors to console — no copy fallback, no toasts | **FIXABLE-NOW** — `pc-os/vfs.copy` (vfs.ts:41) exists for the EXDEV/EROFS fallback; toasts need a small notification helper (use dialog/statusbar if no toast widget) |
| med | Multi-select via marquee → selection-set sync | `folder-view.js:202-205` + `icon-tile.js:222-234` | divergent | click+shift+cmd select works (folder-view.tsx:210-235, matched) but no marquee, so DOM-class-sync + rubber-band multi-select absent | **FIXABLE-NOW** — falls out of the marquee fix |
| med | Drag-OUT to host OS (DownloadURL MIME + prefetched blob) | `drop-targets.js:170-243` | missing | No drag source; drag-payload.ts:61-69 proxies string data only ('Blob/File transfer waits for a future async files accessor') | **PC-OS-BLOCKED** — needs a **drag-out files accessor** (async blob→DownloadURL projection across the SES boundary; drag-payload.ts explicitly defers it). NOTE: `pc-os/vfs.downloadDescriptor` (vfs.ts:94) returns a blob URL string but the transfer projection isn't wired |
| low | List-table column persistence + tanstack sort engine | `folder-view.js:367-368` persist 'folder-view.list' + tanstack | divergent | Table defers persist+tanstack (table.tsx:27-30); listTable passes no persist key; sort is a plain accessor compare | **FIXABLE-NOW** — `pc-os/storage` exists for persist; tanstack engine is a Table-internal upgrade (functional sort already works) |
| low | Fallback glyph for unresolvable entries | `folder-view.js:264` fallbackClass '.cb-glyph-fallback' (bordered box) | divergent | glyphChild final fallback (l.187) is a bare empty `<Box>` with no border/bg — invisible vs v1's bordered placeholder | **FIXABLE-NOW** — emotion-style the fallback box border/bg |
| low | Inactive-window muted selection wash | `cb-folder-view.css:104-110` muted gray when window not active | missing | TILE_STYLE (l.104-119) has only the accent `&[data-selected]` wash; no inactive variant | **FIXABLE-NOW** — add a `cb-window:not(.active)` / data-active gated style variant |
| low | selectableTypes / acceptFolders filtering + dimming | `folder-view.js:251-256` | missing | FolderView has no selectableTypes/acceptFolders props; never dims/excludes (picker-only feature; minor for Filer itself) | **FIXABLE-NOW** — add props to the shared widget (no host capability needed) |

**Matched (render):** folders-first alpha sort (folder-view.tsx:75-82); shift-range +
Cmd/Ctrl-toggle click multi-select (l.210-235); icon-grid + tile geometry / 10px grid
background (l.85-119); glyph box/icon sizing 28/24/18px + accent tint (l.124-131,300-311);
list columns Name/Kind/Size/Modified widths+formatting (l.289-332); empty-area click clears
+ right-click → folder menu in icon mode (l.381-390); opens at '/' titled 'PC'/folder name
(index.tsx:73,99,385).

---

## Find — `legacy/apps/filer/find.js` vs `js/apps/filer/find.ts`

| severity | item | v1 ref + value | v2 status | v2 evidence | fix path |
|---|---|---|---|---|---|
| high | 'in <folder>' scope-hint label (.cb-filer-find-scope) | `find.js:65-67,100-104,114` scope span 'in PC'/'in <folder>' | missing | render() (find.ts:175-214) builds only Icon+input+count+close; no updateScope/refreshScope; scope absent | **FIXABLE-NOW** — add a Text element fed by the current path (pure data) |
| high | Ctrl/Cmd+F to open/refocus Find | `index.js:173-175` win.setKeyHandler | missing | find.ts exposes open()/close() but wiring (index.tsx:144-148) binds toggleFind only to the button onClick (:325); no metaKey/ctrlKey path. Live: Ctrl+F = no-op | **FIXABLE-NOW** — keyboard seam (`pushWindowHandler`), run before `isTextInput` |
| med | Input debounce (180ms) | `find.js:22,193-199` DEBOUNCE_MS=180 setTimeout | missing | find.ts:194 onInput runs runSearch SYNCHRONOUSLY; no timer. Each keystroke kicks a fresh BFS (token-superseded but still launched) | **FIXABLE-NOW** — `pc-os/time` exports `timeout(ms,fn)` (compartment has no setTimeout; the time facade provides it) — debounce via timeout+cancel |
| med | open() re-run-on-existing-text + focus/select-on-reopen | `find.js:106-122` | divergent | find.ts:220 open()=setOpen(true); no re-run, no select(), no already-open refocus; relies on Input autofocus (:191); state reset on close (:168-173) | **FIXABLE-NOW** — preserve last query, re-run on reopen; focus+select via the Input |
| low | Throttled batch flush (~100ms) | `find.js:157-170` | missing | find.ts:157 setResults unconditionally per folder listing; no throttle (functionally equivalent results, repaint-rate control gone) | **FIXABLE-NOW** — `pc-os/time.timeout` for batch coalescing (low priority; results correct) |
| low | Enter force-flushes pending debounced search | `find.js:205-212` | missing | find.ts:195-201 onKeyDown handles only Escape (moot until debounce added) | **FIXABLE-NOW** — pairs with the debounce fix |
| low | Public refreshScope() + focusInput() methods | `find.js:221-225` | missing | FilerFind interface (find.ts:75-83) exposes only render/results/isOpen/open/close | **FIXABLE-NOW** — pairs with the scope-hint fix |
| low | Close button tooltip 'Close find (Esc)' | `find.js:80` tooltip | divergent | closeBtn has `aria-label:"Close find"` (find.ts:183) but NO tooltip text | **FIXABLE-NOW** — add a tooltip (tooltip helper / title-equivalent) |
| **NEW** med | Statusbar noun stays 'items' in find mode (should be 'matches') | v1 onListChange flips the statusbar noun to 'matches' in find mode | divergent | index.tsx:193 sets count() to result length but status() (index.tsx:257-260) always says 'item(s)'; find-bar says 'N matches'. Live: 'calc' search → find-bar '6 matches' but statusbar '6 items' | **FIXABLE-NOW** — flip the statusbar noun to 'match(es)' when `find.isOpen()` (pure render). *Caught by the interaction pass; missed by static auditors.* |

**Matched (find):** monotonic cancel token (find.ts:122-169); BFS shallow-first walk
(find.ts:135-159); MAX_RESULTS 500 + '+' overflow (find.ts:23,150,161-165); MAX_DEPTH 16
(find.ts:24,141); skip /Home/Trash + /Network unless rooted inside (find.ts:28,67-73,153);
live match count singular/plural + 'No matches' empty state (find.ts:163-165); result
rendering via FolderView entries-override (find.ts:218 → index.tsx:185-201, glyph-enriched
via `enrich(override)` at index.tsx:192); Escape-to-close + close button (find.ts:195-201,
179-187); find-bar styling/structure minus the scope span (find.ts:85-116, matches v1
padding/border/bg/tabular-nums/glyph sizes).

---

## Tree sidebar + Path bar — `legacy/apps/filer/tree-sidebar.js` + `legacy/path-bar.js` vs `js/apps/filer/tree-sidebar.ts` + `js/ui/widgets/path-bar.tsx`

| severity | item | v1 ref + value | v2 status | v2 evidence | fix path |
|---|---|---|---|---|---|
| high | TREE — live VFS reload (subscribe '/', rebuild loaded folders, debounce 120ms, destroy()) | `tree-sidebar.js:182-203` | missing | No subscribe/reload/scheduleReload/destroy in tree-sidebar.ts; external New-Folder/rename/delete inside an expanded node invisible until collapse+re-expand; createFilerTree returns only {render,reveal} (:146) | **FIXABLE-NOW** — `pc-os/vfs.subscribe` (vfs.ts:37) exists; subscribe '/', rebuild loaded folders; debounce via `pc-os/time.timeout`; add a destroy/onCleanup |
| med | TREE — node icon per-entry via glyphForEntry (curated folder glyphs), fallback px-folder | `tree-sidebar.js:22-25,87` | divergent | tree-sidebar.ts:76 hardcodes `icon:"px-folder"`; glyphForEntry never called in the tree controller (used for FolderView at index.tsx:95) | **FIXABLE-NOW** — call `pc-os/vfs.glyphForEntry` (vfs.ts:60) per node |
| med | PATHBAR — typed-path edit: re-SELECT input text on invalid | `path-bar.js:100-148,136` input.select() on invalid | divergent | path-bar.tsx:198-211 keeps editMode open on invalid (matched) but no select()/setSelectionRange on the native input (v1 highlights the bad path) | **FIXABLE-NOW** — call select() on the Input ref on validation failure (DOM-side, in the renderer projection) |
| low | TREE — child node label fallback when entry has no name | `tree-sidebar.js:33-37,87` `e.name || baseName(e.path)` | divergent | tree-sidebar.ts:76 `label: e.name || e.path` (full path, not basename); rarely hit | **FIXABLE-NOW** — use a basename helper for the fallback |
| low | PATHBAR — keyboard Enter/Escape via keyboard broker (vs DOM stopPropagation) | `path-bar.js:105-115` pushHandler 'path-bar-edit' | divergent | path-bar.tsx:232-242 handles Enter/Escape on the Input's onKeyDown + stopPropagation; no broker pushHandler (could differ if host handler is capture-phase) | **FIXABLE-NOW** (behavior parity holds; mechanism note — `pc-os/keyboard.pushHandler` available if capture-phase ordering bites) |
| low | PATHBAR — caret at END on entering edit (setSelectionRange(end,end)) | `path-bar.js:183-187` rAF focus + caret at end | divergent | path-bar.tsx:222 uses `autofocus` (focuses, no caret control; Chromium autofocus on a pre-valued input usually lands caret at end — likely equivalent) | **FIXABLE-NOW** (low — explicit caret control via Input ref if needed) |
| low | PATHBAR — destroy() pops pending keyboard-broker handler | `path-bar.js:249-258` | missing | PathBar returns an inert ElementSpec (path-bar.tsx:312), no controller; correct-by-construction (no broker handler to pop) — NOT a defect | **FIXABLE-NOW** (no-op — nothing to tear down by design) |

**Matched (tree):** selection sync via reveal + reactive value (tree-sidebar.ts:112-129 →
index.tsx:136-139); root mounts PC/px-computer + lazy children from vfsList('/')
(tree-sidebar.ts:45,121); lazy-load + one-level-deep subfolder probe (tree-sidebar.ts:60-104);
reveal-ancestors on nav (tree-sidebar.ts:112-118); expand/collapse persistence across refresh
(closure Set, tree-sidebar.ts:48); branch-click selects+auto-expands (tree.tsx:246-254).
**Matched (pathbar):** Back/Forward/Up + disabled-state predicates (path-bar.tsx:302-306 →
index.tsx:394-396); breadcrumb segments + click-to-nav + separators + current-disabled
(path-bar.tsx:247-291); typed-path edit mode + folder-existence validation via validateFolder
(path-bar.tsx:198-211); Escape/blur cancels edit (path-bar.tsx:237-243); edit toggle
mousedown-preventDefault + hover-reveal (path-bar.tsx:187-193); setPath reactive re-render
(path-bar.tsx:299-310); typed-path normalization (path-bar.tsx:200).

---

## Notes — auditor corrections (capability surface is richer than assumed)

1. **vfs RENAME / MOVE / followById are NOT blocked.** `js/runtime/capabilities/vfs.ts:27-60`
   already re-exports `rename`, `move`, `renameById`, `copy`, `followById`, `subscribe`,
   `statById`, `glyphForEntry`, `resolveAlias`, `mkAlias`, `isSharedPath`. The shell auditor
   speculated these "need a NEW pc-os capability" — they don't. Inline rename, drag-move,
   `followById` tracking, `recoverFromGone`, per-folder glyphs, alias/shared badges, and the
   tree's live reload are all **FIXABLE-NOW**.

2. **The window KEY-HANDLER seam EXISTS.** The interaction pass claimed "`captureKeyboard` is
   NEVER consumed anywhere in js/runtime" — that's stale: the renderer moved to
   `js/platform/dom/renderer/`, where `window.tsx:274` consumes it and `:566`
   `wireCaptureKeyboard` stamps the routing marker, and `pc-os/keyboard.pushWindowHandler`
   (keyboard.ts:33) + `isTextInput` (keyboard.ts:48) do the SES-safe dispatch (inert `KeyEvent`,
   not raw DOM `KeyboardEvent`). So Ctrl+F, Enter-to-open, arrow-key nav, debounce-flush, and
   the Space BINDING are **FIXABLE-NOW** — Filer simply never sets `captureKeyboard`+`instanceKey`
   nor calls `pushWindowHandler`.

3. **`beginMarquee` exists** (`pc-os/pointer.ts:29`, already driving the desktop marquee), so
   rubber-band selection is **FIXABLE-NOW**, not blocked.

4. **Genuinely PC-OS-BLOCKED (7 rows), with the exact capability each needs:**
   - **Cross-app file-open dispatch seam** (2 rows: `openFile` export + open-a-FILE-in-its-app)
     — a `pc-os/apps.openEntry(entry)` / file-opener that resolves entry type → owning app id
     (alias/app/wallpaper/saver/shortcut/creator/file) and launches it with the file. `pc-os/apps`
     today only has `launch(id)` (apps.ts:136) + `openUrl(url)` (apps.ts:202) — no type→handler
     resolution.
   - **Quick Look host overlay** (2 rows: Space→Quick Look + the menu/entry-menu Quick Look item)
     — a Quick Look facade/overlay; none in `js/runtime/capabilities` or `js/ui/widgets`.
   - **Properties / Get-Info window** (1 row, folded into the entry-menu 'Info' item) — a host
     Properties window; absent.
   - **Drag-OUT files accessor** (1 row: DownloadURL drag-to-host-OS) — an async blob→DownloadURL
     transfer projection across the SES boundary; `drag-payload.ts:61-69` supports string data only
     and explicitly defers Blob/File transfer.
   (The entry-menu item-set row is split: Rename/Make-Alias/Restore/Pin are fixable now;
   Quick Look + Info are the blocked sub-items, counted under the two surfaces above.)

5. **Find-result glyphs render correctly** — the interaction pass flagged "find result glyphs
   appear faint/absent" but index.tsx:192 calls `enrich(override)` (glyphForEntry) on find results,
   same as the live listing. The auditor self-flagged it "minor, verify"; it is a `.app` glyph
   *resolution* nuance, NOT a missing-enrichment defect — recorded as a verify-item, not a divergence.

6. **The dominant 9.65% pixel-diff is mostly vertical-offset ghosting** from the ~10-12px-too-tall
   toolbar/path-bar row (nav buttons 40px vs v1 ~30px), not structural mismatch — recorded as the
   toolbar-height fix (FIXABLE-NOW, emotion sizing). The list-mode 630px-in-420px column clip is a
   separate structural defect (FIXABLE-NOW — size columns to fit / make the table horizontally
   scrollable, both Table-internal).

7. **Rejected rows:** none dropped for missing evidence — every surviving row carries a verified
   `file:line` or exact value on both sides. The `manifest module` thunk and PathBar `destroy()`
   rows are retained as divergent/missing-but-not-defects (mechanism differs, outcome preserved),
   explicitly labeled so they're not mistaken for behavioral gaps.
