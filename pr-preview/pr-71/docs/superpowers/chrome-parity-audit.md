# Chrome v1-Parity Audit — Window Lifecycle, Taskbar, Desktop DnD, Menus

Synthesized from four per-cluster port-parity audits driven from v1 source
(`legacy/**`, `css/**`) against the v2 chrome (`js/runtime/chrome-host/**`,
`js/chrome/**`, `js/runtime/renderer/**`, consuming apps). Verdict per the
Port-Completeness gate: **done == divergent + missing + faked = 0**.

## Summary

| Cluster | Matched / Total | divergent | missing | faked | Surviving |
|---|---|---|---|---|---|
| window-lifecycle | 17 / 31 | 8 | 5 | 1 | 14 |
| taskbar | 41 / 52 | 6 | 4 | 3 | 13 |
| desktop-dnd | 19 / 38 | 9 | 7 | 0 | 16 |
| menus-chrome | 14 / 25 | 4 | 9 | 0 | 13 |
| **OVERALL** | **91 / 146** (≈ 62%) | **27** | **25** | **4** | **56** |

**Overall matched/total: 91 / 146 ≈ 62%.** All four clusters are NOT done
(surviving divergences > 0 in every cluster). 4 FAKED features (zero-runtime dead
paths) are the highest-priority defects — they look complete in source but cannot
fire at runtime.

### Rejected (reported but NOT real divergences)

1. **window-lifecycle — minimize/restore SCALE without fade.** v2 scales window
   contents down to the task button without a fade; this is a deliberate
   Eric-requested change, not a parity defect. The auditor already excluded it;
   noted here for completeness.
2. **desktop-dnd — Trash drop accept filter.** Self-labeled "MATCHED for Trash;
   listed for completeness." v2 (`js/chrome/desktop/index.tsx:526-531`) has no
   `accept` predicate, exactly matching v1 (`legacy/desktop/index.js:317-325`).
   Token/behavior-equivalent → not a divergence.
3. **desktop-dnd — ensureExtension MIME-table parity.** Self-labeled "MATCHES in
   content." v2 `descriptorName` (`js/runtime/capabilities/vfs.ts:63-77`) ships the
   identical `MIME_EXT` map + identical `':'→'_'` escape + extension regex as v1
   `ensureExtension` (`legacy/drop-targets.js:48-72`). Identical value → not a
   divergence (the "only serves desktop drag-out" surface gap is already captured
   by the separate "external import only on bare desktop" / "Filer not a drag
   source" rows).
4. **(class) Identical token resolutions.** data-active dimming (opacity 0.92 +
   titlebar bg none + buttons pointer-events:none), active `.pressed`
   accent/0.18-no-border, `.min` opacity 0.7, bar bg/border/scanline, glyph SVG
   resolution, clock format, separator 1px/2px — all verified token-equal and were
   correctly NOT reported.

---

## Cluster: window-lifecycle (17 / 31)

| Behavior | v1 | v2 | kind | sev | Fix |
|---|---|---|---|---|---|
| `requestAttention()` + taskbar attention pulse — fully wired CLEAR/derivation but NO setter; zero-runtime dead path | `legacy/window-actions.js:188-199` sets `attention` attr; `window-manager/index.js:219-221` clears on `bringToFront` | `windows.ts:46-53` only READ+CLEAR; `index.ts:200-202` clears on activate; WindowEntry has no attention field; `boot.ts:379` always reads false | faked | medium | Add `requestAttention(key)` WM export that sets an `attention` flag on WindowEntry + fires `emitChange()`; `bringToFront`/activate clears it (already wired). |
| Maximized windows NOT re-applied on viewport/strut resize; floating windows not clamped on-screen | `legacy/window-manager/index.js:381-397` `reapplyMaximized()`+`clampAllWindows()` on `resize`+`onChrome()` | absent — only `viewport.ts:49` listens to `resize` (icon relayout); no WM subscriber | missing | medium | WM subscribes to viewport resize: re-apply each maximized entry's working-area geometry + clamp floating windows back on-screen. |
| Backdrop/scrim click → dismiss modal | `dialog-host.js:40-43,86` modal/sheet `mousedown → onDismiss` | `window-dom.ts:118-124` `swallow()` = preventDefault+stopPropagation only; `dialog-host.ts:19-20` notes DEFERRED | missing | medium | In `createScrim`, call the modal's `onDismiss`/cancel on `mousedown` instead of only swallowing. |
| Modal z-band sits BELOW the taskbar → scrim doesn't cover/block chrome (taskbar stays clickable) | `dialog-host.js:24-28` `host.showModal()` native top-layer above everything | `index.ts:418` z=`Z.modal+modals.length*2` (800+); `focus-stack.ts:25-26` `Z.modal=800 < Z.taskbar=1000` | divergent | medium | Raise `Z.modal` above `Z.taskbar`, or add a dedicated modal band ≥ 1000 so the scrim covers chrome. |
| Sheet scrim color/region/motion: v1 = `--c-fg/0.18` over parent BODY only, parent slides, 140ms; v2 = `rgba(0,0,0,0.35)` over WHOLE parent rect (titlebar incl.), no slide, 120ms | `css/cb-dialog.css:170-178`; `dialog-host.js:89-152` body-region dim + slide + per-rAF glue | `window-dom.ts:98` bg `rgba(0,0,0,0.35)`; `:100-114` parent full rect; `:99,130` 120ms | divergent | medium | Sheet scrim: `background: rgb(var(--c-fg)/0.18)`, 140ms, size to parent BODY region only (leave titlebar interactive), add parent-slide + rAF glue. |
| Minimize/restore operates per-window, not per-CLUSTER | `legacy/window-actions.js:429-449,465-494` iterate group members | `index.ts:304-315` single instanceKey; `windows.ts:215` single el | missing | low | minimize/restore fan out over `[data-group]` cluster members like v1 `animMembers`. |
| Hide/show per-window not per-CLUSTER, no dirty-confirm | `legacy/window-actions.js:158-181,242-277` cluster + `clusterHasDirty` confirm | `index.ts:325-347` single-key, no cluster, no dirty check | missing | low | hide/show iterate cluster members; prompt "unsaved changes. Close anyway?" when any member is `[data-dirty]`. |
| Automatic discard-changes confirm on close when dirty | `legacy/window-actions.js:216-227,327-332` `clusterHasDirty`/`confirmDiscardChanges` | `window.tsx:946-988` runs `onBeforeClose` only; `:911-924` dirty only toggles tint | missing | low | In `close()`, if any cluster member is `[data-dirty]` (and no `_closePrompt`), confirm before proceeding. |
| Maximize does not raise/activate the window (external WM seam) | `legacy/window-actions.js:528` ends with `bringToFront(win)` | `index.ts:358-374` no `activate()` call | divergent | low | `maximizeWindow` calls `activate(instanceKey)` before `emitChange()`. |
| no-maximize guard not enforced at WM seam | `legacy/window-actions.js:502` early-return on `no-maximize` | `index.ts:358-392` no check; WindowEntry has no `noMaximize` field | divergent | low | Carry `noMaximize` on WindowEntry; `maximizeWindow`/`toggleMaximize` early-return when set. |
| Drag/resize viewport clamping (titlebar sliver always grabbable; pull on-screen on resize) | `legacy/window-manager/index.js:337-379` `clampToViewport`+`clampAllWindows`+`MIN_TITLEBAR_VIS_*` | `windows.ts:163-171` raw left/top, no clamp; no `clampAllWindows` | missing | low | Clamp drag target so a titlebar sliver stays on-screen (`MIN_TITLEBAR_VIS_X/Y`); clamp all on resize. |
| Maximize taskbar reserve is a hardcoded constant, not a dynamic strut | `legacy/window-manager/index.js:100-113` `workingArea()` from struts; uses `wa.left/top/width/height` | `index.ts:350` `TASKBAR_H_FOR_MAX=28`; `:364-369` left:0/top:0/width:innerWidth/height-28 | divergent | low | Compute geometry from a registered-strut working-area helper (edge+size) instead of the 28px magic number. |
| `TOPIC_BEFORE_MINIMIZE` lifecycle hook | `legacy/window-actions.js:39,401,417,422` `busEmit(TOPIC_BEFORE_MINIMIZE)` | absent — no `onBeforeMinimize` prop; `minimizeWindow` emits nothing | missing | low | Add `onBeforeMinimize` to WindowProps and emit before the FLIP. |
| Inactive-dim ungated on fade/visibility → just-launched window paints 0.92 for one microtask | `css/cb-window.css:73-74` gates on `.fade-in.visible:not(.active)` | `window.tsx:388` `&:not([data-active])` ungated; `activate()` runs in `:1025-1033` queueMicrotask | divergent | low | Gate the opacity-0.92 dim on a visible/faded-in attribute so the pre-activate microtask isn't dimmed (apply `data-active` synchronously, or add a `data-visible` gate). |

---

## Cluster: taskbar (41 / 52)

| Behavior | v1 | v2 | kind | sev | Fix |
|---|---|---|---|---|---|
| Tray EQ-bars realtime animation (Amp) — `setStyleVars` writes to a node map that is never populated | `legacy/taskbar/tray.js:152-162` `el.style.setProperty('--eq-N')`; css reads `var(--eq-N)` | `boot.ts:463-470` `trayNodes.get(id)` always undefined (`.set()` never called); `tray.tsx` never reads `spec.styleVars` | faked | high | Populate `trayNodes` via a renderer mount hook on each tray-icon realize (and have `tray.tsx` apply `spec.styleVars`), so `setStyleVars` reaches a live node. |
| Network tray-icon TX/RX activity flash — same dead `trayNodes` map | `legacy/taskbar/tray.js:132-144` re-adds `.is-active` to restart keyframes | `boot.ts:471-484` `trayNodes.get(id)` always undefined → returns immediately | faked | high | Same root fix: populate `trayNodes` on realize so `flashActivity` finds the glyph node. |
| Task-button enter/leave 180ms slide never plays — leaving node torn out same tick | `legacy/taskbar/task-buttons.js:115-120` keeps `.leaving` btn 200ms then removes | `task-strip.tsx:91-105` sets `data-state=leaving` then `setWins(ordered)` excludes it; non-keyed map re-realizes (`renderer.ts:129-135`); same in quick-launch/tray | faked | medium | Keep the leaving controller in the array for ~200ms (transition duration) before removing, or use a keyed reconciler that retains the exiting node. |
| "Surgical per-button update" claim is false — every change re-realizes the whole strip | `legacy/taskbar/task-buttons.js:93-167` diffs via `have` map, reuses nodes | `task-strip.tsx:105` `setWins(newArray)` → non-keyed map re-creates every button; `task-button.tsx` effects read `windows()` (a plain fn, not a signal — `apps.ts:198`) so never self-update | divergent | low | Either make per-button state reactive (signals the effects track) for true surgical updates, or drop the misleading "surgical" comments and accept full re-realization. |
| Task-button `:hover` loses the scanline (background shorthand wipes backgroundImage) | `css/cb-taskbar.css:169-171` `background-color` on hover (scanline survives) | `task-button-recipe.ts:41` `'&:hover': { background: '…' }` shorthand wipes `backgroundImage: SCANLINE(0.04)` from `:22` | divergent | low | Change hover to `backgroundColor: 'rgb(var(--c-accent)/0.08)'` so the scanline backgroundImage survives. |
| Task-button hover tooltip (full un-ellipsized title) | `legacy/taskbar/task-buttons.js:135,153` `data-tooltip` per button | `task-button.tsx:158-242` Box has `data-task-button` but no `data-tooltip` | missing | low | Add `data-tooltip={label}` to the task-button Box (start/show-desktop/tray/QL already do). |
| Bar context-menu "Lock" is functional in v1; v2 ships it permanently disabled | `legacy/taskbar/context-menu.js:48,85` `item('Lock', () => lockScreen())` | `index.tsx:50-55` `{ label:'Lock', disabled:true, onSelect:()=>{} }` (DEFERRED: lockScreen facade) | divergent | medium | Add a `lockScreen` facade to the documented capability surface and wire the Lock item to it (or backlog-gate the deferral with a named id). |
| Attention pulse on task buttons unreachable at runtime — no app setter + no attr-mutation observer fires emitChange | `legacy/taskbar/task-buttons.js:166,523-536` MutationObserver on `attention` → rebuild() | `task-button.tsx:231-237` reads attention from snapshot, but no app-facing window-`attention` setter and no observer firing `emitChange()` | missing | medium | Same fix as the window-lifecycle `requestAttention` setter: a WM setter that flips the flag + `emitChange()` so the pulse path can trigger. |
| Live re-render on `label`/`task-label`/`icon` attr mutation (Filer rename, Amp now-playing) | `legacy/taskbar/task-buttons.js:523-536` MutationObserver(`['label','task-label','icon','data-icon-img','attention']`) → rebuild() | No equivalent — taskbar only re-renders on WM `emitChange()` lifecycle | missing | medium | Have WM `setTitle`/`setIcon`/`setTaskLabel` fire `emitChange()`, or add a MutationObserver on those attrs. |
| Quick-launch click dismisses Start menu on the desktop bar too | `legacy/taskbar/quick-launch.js:122-125` guards on `el.closest('cb-start-menu…').open` | `quick-launch.tsx:266-267` `if (isStartMenuOpen()) toggleStartMenu()` unconditionally | divergent | low | Only close the Start menu when the QL icon is hosted inside an open Start menu (mobile in-menu layout). |
| `user-select:none` added to start-button/show-desktop/clock — v2-only addition, NOT in v1, not logged | `css/cb-taskbar.css:49-100,406-414` — no user-select | `taskbar-recipe.ts:50,69` + `clock-recipe.ts:21` `userSelect:'none'` | divergent | low | Remove the three `userSelect:'none'` declarations for parity (or log to `v2-accidental-improvements.md` and get a deliberate keep decision). |

---

## Cluster: desktop-dnd (19 / 38)

| Behavior | v1 | v2 | kind | sev | Fix |
|---|---|---|---|---|---|
| Desktop FOLDER icons as drop targets (move file in + import OS files in) | `legacy/desktop/index.js:120-134,300-315` `folderDropPath` + `makeFolderDropTarget` | `index.tsx:510` only trashSpec sets `onAcceptDrop`; vfsEntrySpec (`:327-391`) sets none; no `folderDropPath` | missing | high | Compute a `folderDropPath` for writable folder/alias entries and set `onAcceptDrop` (+ external-drop import) on those desktop icon specs. |
| Drag a file OUT of a Filer/FolderView window (tiles + rows as drag SOURCES) | `legacy/folder-view.js:295-315,494-522` `makeDraggable` on tiles/rows | `folder-view.tsx:328-353` tiles have only `onDragOver`/`onDrop` — no `draggable`/`onDragStart` | missing | high | Make FolderView tiles/rows draggable: `draggable` + `onDragStart` writing path MIME + DownloadURL + multi-select drag paths. |
| FolderView/Filer folder-BACKGROUND drop target (drop into current folder + external import) | `legacy/folder-view.js:160-176,341-357` grid/wrap `makeFolderDropTarget` → current folder | `folder-view.tsx:464-487` outer Box `onClick`/`onContextMenu` only; GRID_STYLE Box not a target | missing | high | Wire `onDragOver`/`onDrop`/`importFilesTo` on the FolderView grid/list container → `currentPath`. |
| Drop-target highlight (`.drop-target` add on dragover, remove on dragleave/drop) on tiles/grid/Trash | `legacy/drop-targets.js:281-291` add/remove class; `css/cb-desktop-icon.css:42` | Trash/tile `onDragOver` set `dropEffect` only; no highlight; `onDragLeave` (`types.ts:151`) unused | missing | medium | Add a `data-drop-target` style toggled in `onDragOver`/`onDragLeave`/`onDrop` on every drop target. |
| Desktop VFS-entry glyph: type-based fallback (`iconForType`) dropped → plain folder shows fallback box | `legacy/desktop/index.js:114-118` `glyphForEntry` → `iconForType(type)` (folder→`px-folder`) | `index.tsx:330-335` glyph = `entry.icon` only; line 449 fallback box | divergent | high | Port `glyphForEntry`/`iconForType` so an iconless folder resolves to `px-folder`. |
| Two drag MIME channels (DRAG_TYPE paths + DRAG_TYPE_ICON reposition-only) | `legacy/drop-targets.js:77,81,212,223` two MIMEs | `js/ui/dnd.ts:14` only `DRAG_PATH_MIME`; built-ins carry no MIME (`index.tsx:670`) | divergent | low | Add a reposition-only icon MIME so built-ins (PC/Network) don't trip folder/Trash accept logic via DataTransfer rather than module-level state. |
| Drag-out DownloadURL only on desktop icons (no Filer source) | `legacy/drop-targets.js:170-200,220` generic in `makeDraggable` (desktop + Filer) | `index.tsx:674-676` wired only on desktop icons | divergent | medium | Once Filer tiles are drag sources, attach the same DownloadURL descriptor on their `onDragStart`. |
| Alias glyph chases full chain + content-aware Trash flip | `legacy/desktop/index.js:107-118` `resolveAlias` + `glyphForPath`(recursive) + Trash empty/filled flip | `index.tsx:330-335` reads only resolved target's literal `.icon`; no `glyphForEntry`/`iconForType`, no Trash flip | divergent | medium | Resolve the alias target through `glyphForEntry`/`iconForType` and apply the empty/filled Trash flip by target-folder content. |
| Marquee / desktop-drop guard against chrome (NON_DESKTOP_GUARD) | `legacy/drop-targets.js:108-131`; `legacy/desktop/index.js:599-612` `isOverChrome()` | No explicit guard; relies implicitly on overlay-subtree stacking | divergent | low | Add an explicit over-chrome denylist check before reposition/import to avoid stacking-order reliance. |
| Drop-position math: v1 anchors via current-width `getBoundingClientRect` at dragend + (0,0) OS-cancel guard; v2 captures width at dragstart, no (0,0) guard | `legacy/desktop/icon-drag.js:106-109` | `index.tsx:702-707` uses `st.width` from dragstart; no (0,0) guard | divergent | low | Read icon width at drop time and guard `clientX===0&&clientY===0` (OS-cancelled drag). |
| External-file drop positioning: v1 centers on cursor (−½ icon) + stacks; v2 uses raw drop point with no half-icon centering | `legacy/desktop/index.js:590-598` `dropPosAt` −ICON_W/2,−ICON_H/2 | `index.tsx:738-752` `placeImported` no −ICON_W/2 / −ICON_H/2 | divergent | medium | Subtract half the icon box from x/y so imported icons center on the cursor like v1. |
| Drop an off-desktop file onto bare DESKTOP to MOVE it into /Home/Desktop at the spot | `legacy/desktop/index.js:613-639` internal branch: filter, `dropOnFolder(src,'/Home/Desktop')` + patch pos | `index.tsx:1012-1026` treats every internal bg drop as a reposition; no move-in branch | missing | high | Add a branch: if dropped MIME paths aren't already under /Home/Desktop, move into /Home/Desktop then patch position. |
| Drop-into-folder de-dup naming: v1 `uniqueName` `' (N)'` + toast; v2 `' N'` (no parens), no toast | `legacy/drop-action.js:52-66` `uniqueName` + `showDropToast` | `index.tsx`/`filer/index.tsx:40-52` `stem N.ext`, no toast | divergent | medium | Use the shared `uniqueName` (`' (N)'` parens scheme) and surface a rename/copy toast. |
| Cross-backend / read-only MOVE→COPY fallback in drop-into-folder | `legacy/drop-action.js:57-75` catch EXDEV/EROFS → `vfs.copy` + toast | `filer/index.tsx:61-66` move try/catch → `console.error` only; no copy fallback | missing | medium | On EXDEV/EROFS from move, fall back to `vfs.copy` (keep source) + toast. |
| Read-only destination rejection messaging in drop-into-folder | `legacy/drop-action.js:44-47` toast | `filer/index.tsx:54` silent `return` | divergent | low | Surface a "Can't drop into 'X' — read only." toast instead of silently returning. |
| External-drop import only on bare desktop (v1 also folder icons + Filer grid/tile/list) | `legacy/external-drop.js` called from desktop bg + folder icons + Filer grid/tile (`folder-view.js:172/327/353`) | `primitives-impl.ts:141-146` `importFilesTo` invoked ONLY at `index.tsx:1017` (bare desktop) | divergent | high | Wire `payload.importFilesTo` on FolderView grid/tiles and desktop folder icons (depends on the folder-target + folder-background fixes above). |
| Multi-drag dim-siblings only on desktop (Filer absent since tiles aren't drag sources) | `legacy/desktop/icon-drag.js:89-101`; `folder-view.js:303-314` | `index.tsx:679,687-691` desktop-only opacity 0.4 | divergent | low | When Filer tiles become drag sources, dim selected siblings during multi-drag like desktop. |

---

## Cluster: menus-chrome (14 / 25)

| Behavior | v1 | v2 | kind | sev | Fix |
|---|---|---|---|---|---|
| No host-level document-menu builder — menu shape is per-app and drifts | `legacy/document-window.js:150-202` `openDocumentMenu` system-owned canonical builder | `documents.ts:18-21` data layer only, no `openDocumentMenu`; `text/index.tsx:136-153` hand-rebuilt subset | missing | high | Add a host `openDocumentMenu(win, cfg, anchor)` capability that builds the canonical ordered menu for every document app. |
| Recents as a SUBMENU (parent row + nested flyout, disabled when empty) | `legacy/document-window.js:160-167` Recents submenu | `text/index.tsx:144-148` recents flattened to top-level rows; `menu-host.ts:13` defers nested submenus | missing | high | Render Recents as a single submenu parent (requires submenu support below). |
| Submenu flyouts entirely (hover-open 200ms grace + triangle safe-zone, ArrowRight/Left, `.is-open` tint) | `legacy/menu.js:118-194`; `css/cb-menu.css:119-133` | `menu-host.ts:13` DEFERRED; `menu-keyboard-nav.ts:186-188` expand omitted; `MenuItem.submenu` type exists but host never renders children | missing | high | Implement nested-menu rendering in `menu-host`: hover-open with grace + safe-zone triangle + ArrowRight expand / ArrowLeft collapse. |
| Undo/Redo menu items (when `win._history`) | `legacy/document-window.js:174-180` | `text/index.tsx:140-152` no Undo/Redo; no history hook surfaced | missing | medium | Surface a history hook through the doc-menu builder and inject Undo/Redo (disabled per canUndo/canRedo) + separator. |
| Move… for SAVED (non-draft) documents (Save…↔Move… toggle) | `legacy/document-window.js:181-185` | `text/index.tsx:150-151` only Save…; no Move…; `documents.ts` has no `move()` | missing | high | Add `documents.move()` (directory picker) and show Move… (disabled if !writable) for saved files instead of Save…. |
| Export menu item (PDF + per-app formats) | `legacy/document-window.js:49,188-189` `buildExportMenuItem` | absent | missing | low | Add a `documentCfg.exporter` hook + Export item in the doc-menu builder. |
| `extraMenuItems` per-app extension hook | `legacy/document-window.js:194-200` | absent — `DocumentConfig` (`documents.ts:65-76`) has no field | missing | low | Add an `extraMenuItems(win)` field to DocumentConfig, appended by the builder. |
| Separator-before-recents placement / topology (v1 always one sep; v2 conditional → double-sep possible) | `legacy/document-window.js:158-168` single unconditional sep | `text/index.tsx:140-149` pre-recents sep only if recents, then always another | divergent | medium | Match v1: New/Open/Recents then exactly one separator (resolved by the canonical builder). |
| Disabled menu-item visual: v1 dims TEXT to 35% fg; v2 dims WHOLE row to opacity 0.4 | `css/cb-menu.css:109-113` `color: rgb(var(--c-fg)/0.35)` | `menu-host.ts:97-101` `opacity:0.4` whole row | divergent | low | Change `ITEM_DISABLED` to `color: rgb(var(--c-fg)/0.35)` (drop the row opacity) so icon/bg stay normal. |
| Radio/check indicator menu variants (right-aligned circle / checkbox glyphs) | `css/cb-menu.css:64-103`; `legacy/menu.js:100-102` | `menu-host.ts:13` DEFERRED; renders only icon+label+(current check) | missing | low | Add `indicator: 'radio' \| 'check'` rendering with the masked circle/checkbox glyphs. |
| Header `border-top` between consecutive sections | `css/cb-menu.css:34-36` `.header:not(:first-child){border-top}` | `menu-host.ts:102-108` `HEADER_STYLE` only `borderBottom` | missing | low | Add a top border to non-first headers (e.g. `&:not(:first-child) { borderTop: 1px solid rgb(var(--c-accent)/0.4) }`). |
| Off-screen flip/clamp: v1 chooses side with more room + max-height/overflow-y scroll fallback + 8px edge clamp; v2 generic opposite-flip, no scroll fallback, 4px pad | `legacy/menu.js:254-302` | `menu-host.ts:237-248`; `popover-placement.ts:123-156` flip-opposite, pad 4, no max-height | divergent | medium | Add a max-height + `overflow-y:auto` fallback for over-tall menus and use the 8px `EDGE_MARGIN` final clamp. |
| Safe-zone hover suppression while submenu open (`.safe-zone-active`) | `css/cb-menu.css:48-50`; `legacy/menu-triangle.js` | absent (consequence of missing submenus) | divergent | low | Land with the submenu work: suppress sibling `:hover` while a flyout is open. |

---

## Highest-priority defects (FAKED — zero-runtime dead paths)

1. **taskbar / Tray EQ-bars** (high) — `trayNodes` map never populated; `setStyleVars` is a guaranteed no-op.
2. **taskbar / Network activity flash** (high) — same dead `trayNodes` map; `flashActivity` returns immediately.
3. **taskbar / Task-button enter/leave slide** (medium) — leaving node torn out same tick; 180ms transition never plays.
4. **window-lifecycle + taskbar / window-attention pulse** (medium) — CSS/effect/derivation fully wired but no `requestAttention` setter and no attr-mutation `emitChange`; the whole feature cannot fire.

The two `trayNodes` fakes share ONE root cause (the map is never `.set()`), so one renderer mount-hook fix clears both. The window-attention fake (window-lifecycle) and the taskbar attention-pulse miss are the SAME missing setter, so a single WM `requestAttention(key)` export resolves both.
