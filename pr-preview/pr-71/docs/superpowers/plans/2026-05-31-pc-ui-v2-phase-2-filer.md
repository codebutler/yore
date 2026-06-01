# pc-ui v2 — Phase 2: Filer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 3 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 2; Widget catalog; §"Standard event props"/MIME/drop/trash; §"pc-os/vfs"; §"Popup lifecycle"; §"Slot kinds"; §"App instance model" — the canonical Filer multi-window example).
>
> **Assumes Phases 0–1 landed:** SES sandbox + SW transpile + Solid renderer + per-window emotion + DOM-ban lint (P0); the 10 primitives, `styled()`, foundation widgets, and the real `Window` + `AppRoot` + window-manager (P1).

**Goal:** Ship Filer — a multi-window file manager — fully working with **zero DOM access from app code** and inline `style:{}` limited to ~3 incidental cases (spec §Phase 2 end-state). Along the way, build the navigation/data widgets Filer needs (Sidebar, Toolbar, Statusbar, Tree, ListTile, ListView, ContextMenu, Dialog, FormField), the `pc-os-widgets/files` lib (PathBar, ViewToggle, FolderView), and the `pc-os/vfs` / `pc-os/dialog` / `pc-os/files` service facades over the carried-from-v1 implementations.

**Architecture:** `pc-os/*` facades are thin curated wrappers over `js/system/services/*` — the implementations are v1's working code moved under `js/system/services/` (spec §"What carries over"). Filer's `App()` runs once and owns a reactive open-folders `Map` (spec §"App instance model"), rendering one `Window` per folder via `For`. Drag/drop uses the canonical MIME set (`application/x-grid-path` etc.) and the system `Folder` drop target / `pc-os/intent.dropOnFolder` for move/copy policy — apps never reimplement it. The virtualized `ListView` (list + grid modes) is the spec's answer to v1's imperative `document.createElement` loops (Lessons #3).

**Tech Stack:** carried `js/vfs/` → `js/system/services/vfs/`; `js/dialog.js`/`js/file-picker.js`/`js/quick-look.js`/`js/properties-window.js` → `js/system/services/`; the `@tanstack/table-core` vendor is NOT needed yet (Table is Phase 5). bun for pure logic, Playwright for everything visual/interactive.

---

## Service-facade pattern (applies to Tasks 1–3)

A `pc-os/X` module is a **facade**: it re-exports a curated, typed surface and delegates to the carried implementation under `js/system/services/`. The facade is what the SES module map exposes; the implementation keeps v1's internals. Two rules:
1. **Move, don't rewrite** the v1 implementation (`git mv` / copy the v1 files under `js/system/services/`). Adjust only its imports (it no longer imports v1 UI modules; UI is rebuilt).
2. The facade exports **exactly** the surface in the spec's service table — no more (don't leak internals), no less (faithful exposure). Add the facade to `js/system/module-map.ts` so compartments can import it.

Each facade ships a bun test asserting its exported shape (function names present, types align) and — where the impl is browser-free leaf logic — a behavioral test. Browser-dependent paths (IDB-backed VFS reads) verify in Playwright.

---

## File structure

| File | Responsibility |
|---|---|
| `js/system/services/vfs/**` | carried v1 `js/vfs/` (mount table, file types, drafts, recents, events, followById) |
| `js/lib/pc-os/vfs.ts` | facade: `stat/list/readBlob/readURL/write/mkdir/moveToTrash/pathFor/statById/subscribe/followById` |
| `js/system/services/dialog.ts` | carried v1 `js/dialog.js` |
| `js/lib/pc-os/dialog.ts` | facade: `alertDialog/confirmDialog/promptDialog/customDialog/aboutDialog` |
| `js/system/services/file-picker.ts`, `quick-look.ts`, `properties-window.ts` | carried v1 helpers |
| `js/lib/pc-os/files.ts` | facade: `pickPath/showProperties/openQuickLook` |
| `js/lib/pc-os/intent.ts` | facade incl. `readDragPaths`, `dropOnFolder`, `dataTransferHasFiles`, `onReceive`, `open` (full module is Phase 4+; Phase 2 builds the drag/drop + folder-open slice) |
| `js/lib/pc-ui/widgets/sidebar.ts` | `Sidebar`, `SidebarSection`, `SidebarItem` |
| `js/lib/pc-ui/widgets/toolbar.ts` | `Toolbar`, `ToolButton`, `MenuButton` |
| `js/lib/pc-ui/widgets/statusbar.ts` | `Statusbar` |
| `js/lib/pc-ui/widgets/tree.ts` | `Tree` |
| `js/lib/pc-ui/widgets/list-tile.ts` | `ListTile` |
| `js/lib/pc-ui/widgets/list-view.ts` | `ListView` (+ `VirtualGrid` alias) — virtualized |
| `js/lib/pc-ui/widgets/menu.ts`, `context-menu.ts`, `popover.ts` | `Menu`, `ContextMenu`, `Popover` |
| `js/lib/pc-ui/widgets/dialog.ts` | `Dialog` base |
| `js/lib/pc-ui/widgets/form-field.ts` | `FormField` |
| `js/system/popup-registry.ts` | owner tracking + cascade-close (spec §"Popup lifecycle"); system-internal |
| `js/lib/pc-os-widgets/files.ts` | `PathBar`, `ViewToggle`, `FolderView` (+ the system `Folder`/`Trash` drop targets) |
| `js/apps/filer/{manifest.ts,index.tsx}` | the app |
| `js/apps/widget-spec/entries/*.tsx` | spec-page entries for every widget built here |

---

## Task 1: `pc-os/vfs` facade over carried VFS

**Files:** carry `js/system/services/vfs/**`; create `js/lib/pc-os/vfs.ts`; test `vfs.test.ts`.

- [ ] **Step 1: Carry the impl.** Copy v1's `js/vfs/` to `js/system/services/vfs/`. Fix internal imports (drop any v1-UI imports; keep `js/system/services/identity.ts`/`time.ts`/`bus.ts` deps — carry those leaf modules too if vfs needs them). Run v1's existing `js/vfs/*.test.js` (ported to `.ts`) to confirm the moved impl still passes headless.
- [ ] **Step 2: Failing facade test.** `vfs.test.ts` asserts the facade exports the 11 spec functions and that `Entry`/`WriteBody`/`VfsEvent` types match spec §"pc-os/vfs". A behavioral test: `write` a note then `stat` it (against the impl's test backend).
- [ ] **Step 3: Implement the facade** re-exporting the spec surface from the carried impl. Add `"pc-os/vfs"` to `js/system/module-map.ts`.
- [ ] **Step 4: Run, expect pass.** `bun test js/lib/pc-os/vfs.test.ts`.
- [ ] **Step 5: Commit** `feat(phase-2): pc-os/vfs facade over carried VFS`.

---

## Task 2: `pc-os/dialog` + `pc-os/files` facades

**Files:** carry `js/system/services/{dialog,file-picker,quick-look,properties-window}.ts`; create `js/lib/pc-os/dialog.ts`, `js/lib/pc-os/files.ts`; tests.

> The imperative dialog functions render through the `Dialog` widget (Task 11) + `js/system/dialog-host.ts` modal stack (spec §"Popup lifecycle → Modal stacking"). Build the facades now with the carried impls; they bind to the `Dialog` widget once Task 11 lands. Sequence: do Task 11 (Dialog widget) before wiring the dialog facade's rendering, OR stub the render and complete after Task 11. Note the dependency.

- [ ] **Step 1: Carry + adapt** the four helper modules under `js/system/services/`.
- [ ] **Step 2: Facade tests** — `dialog.ts` exports `alertDialog/confirmDialog/promptDialog/customDialog/aboutDialog` (each returns a Promise resolving to the user's choice / entered text / `null`); `files.ts` exports `pickPath/showProperties/openQuickLook`.
- [ ] **Step 3: Implement** both facades + add to module map.
- [ ] **Step 4: Run, expect pass** (Playwright for the actual modal render, deferred to after Task 11).
- [ ] **Step 5: Commit** `feat(phase-2): pc-os/dialog + pc-os/files facades`.

---

## Task 3: `pc-os/intent` — drag/drop + folder-open slice

**Files:** create `js/lib/pc-os/intent.ts`; carry the relevant bits of v1's `js/file-opener.js`/`js/external-drop.js`; test.

> The full `pc-os/intent` (file-type resolver chain, URL schemes, cross-app `open`) lands across Phases 4–5. Phase 2 needs only: the MIME helpers + folder drop policy + the `onReceive`/`open("filer", {kind:"openFolder"})` slice that drives Filer's multi-window model.

- [ ] **Step 1: Failing test** for the pure helpers (spec §"Canonical MIME conventions"/"Multi-item payload encoding"/"Drop policy"): `readDragPaths(payload)` newline-splits+trims; `dataTransferHasFiles(payload)` detects the `"Files"` MIME; `dropOnFolder(srcPath, destFolder)` returns the right action (`no-op`/`move`/`copy`) per the policy table (same folder→no-op; same backend→move; cross-backend→copy; collision→` (2)` suffix via `uniqueName`).
- [ ] **Step 2: fail → implement → pass.** Implement the MIME constants (`application/x-grid-path`, `application/x-grid-icon`, etc. as exported consts), `readDragPaths`, `dataTransferHasFiles`, `dropOnFolder`. Implement `onReceive(handler)` + `open(appId, slot)` against the registry's per-app intent queue (spec §"App instance model": the initial intent is queued until the handler registers). Add `"pc-os/intent"` to the module map.
- [ ] **Step 3: Commit** `feat(phase-2): pc-os/intent drag/drop + folder-open slice`.

---

## Task 4: Popup registry + Menu / ContextMenu / Popover

**Files:** `js/system/popup-registry.ts`; `js/lib/pc-ui/widgets/{menu,context-menu,popover}.ts`; tests + Playwright.

> Spec §"Popup lifecycle and coordination" is the authority. Owner tracking via the `__WindowContext` Solid context; cascade-close on focus-loss/close/quit/Esc/click-outside. Build the registry first; the three widgets register into it.

- [ ] **Step 1: Popup registry** — `js/system/popup-registry.ts` (system-internal, NOT in module map): tracks `{popup, owner, parent}` chains; `register/unregister`; cascade methods (`closeOwnedBy(window)`, `closeApp(appId)`, `escTopmost()`, `clickOutside(point)`). bun-test the parent-chain + Esc-unwind-one-layer logic (pure).
- [ ] **Step 2: `Popover`** — anchored floater, 12 placements, `open`/`onClose`/`arrow?`/`closeOnFocusLoss?`(default false)/`closeOnClickOutside?`/`closeOnEsc?`. Reads `__WindowContext` for owner on mount, registers. Playwright: opens at anchor, Esc closes, click-outside closes, survives focus-loss by default.
- [ ] **Step 3: `Menu`** — declarative popup of items (label/icon/action/separator/submenu); `closeOnFocusLoss` defaults true. Submenu opens a child Popover (nested chain).
- [ ] **Step 4: `ContextMenu`** — right-click → Menu at pointer. Wire `onContextMenu` on Box to open it; suppress the browser default (already impossible to reach native via SES; the system's document-level suppressor handles stray cases).
- [ ] **Step 5: Spec-page entries + Playwright cascade test** (open menu, defocus window → menu closes; open dialog-less). Commit per widget: `feat(phase-2): Popover/Menu/ContextMenu + popup registry`.

---

## Task 5: Sidebar (+Section/Item)

**Files:** `js/lib/pc-ui/widgets/sidebar.ts`; test + spec-page entry.

- [ ] **Step 1: Failing test** — `Sidebar`/`SidebarSection({header})`/`SidebarItem({value,active,onSelect})` spec output; variants `default`/`compact`, densities `default`/`tight`; selection via `.is-selected` (spec §CSS conventions — never `.selected`); `&:hover` accent tint.
- [ ] **Step 2: fail → implement → pass.** Self-contained scroll (own scrollbar styling, slim inside utility windows). Emit `sidebar-change`-equivalent via `onSelect(value)`.
- [ ] **Step 3: Spec-page entry + commit** `feat(phase-2): Sidebar widget`.

---

## Task 6: Toolbar (+ToolButton/MenuButton) + Statusbar

**Files:** `js/lib/pc-ui/widgets/{toolbar,statusbar}.ts`; tests + entries.

- [ ] **Step 1: Toolbar test** — `Toolbar` (variants `default`/`floating`/`card`, densities `default`/`compact`); `ToolButton` (icon button, `[data-active]`); `MenuButton` (button that anchors a Menu). Plain `Button` children inside Toolbar inherit shared button styling (spec §UI primitives).
- [ ] **Step 2: Statusbar test** — `Statusbar` (densities `default`/`compact`, `selectable` flag), 26px min-height / 4px 10px padding / dim fg / accent-tinted bg / top border (carried from v1 cb-statusbar tokens), `font-variant-numeric: tabular-nums` opt for counts.
- [ ] **Step 3: implement both → pass → spec-page entries → commit** `feat(phase-2): Toolbar + Statusbar widgets`.

---

## Task 7: Tree

**Files:** `js/lib/pc-ui/widgets/tree.ts`; test + entry.

- [ ] **Step 1: Failing test** — data-driven: `nodes=[{id,label,count?,children?}]`, `expanded:Set`, `value`; events `tree-select` (`{id,node,kind:'branch'|'leaf'}`) + `tree-toggle` (`{id,node,expanded}`); branch-twist toggles, branch-label selects+auto-expands, leaf selects (spec §UI custom-elements Tree).
- [ ] **Step 2: fail → implement → pass.** Recursive render; `.is-selected` for the active node.
- [ ] **Step 3: Spec-page entry + commit** `feat(phase-2): Tree widget`.

---

## Task 8: ListTile

**Files:** `js/lib/pc-ui/widgets/list-tile.ts`; test + entry.

- [ ] **Step 1: Failing test** — `ListTile({leading, title, subtitle, trailing, active, onClick, onDoubleClick, onContextMenu})` lays out leading + (title over subtitle) + trailing; `.is-selected` when active.
- [ ] **Step 2: implement → pass → entry → commit** `feat(phase-2): ListTile widget`.

---

## Task 9: ListView (virtualized; list + grid)

**Files:** `js/lib/pc-ui/widgets/list-view.ts` (+ `VirtualGrid` alias); test (pure windowing math) + Playwright (scroll virtualization).

> Spec §Lessons #3: virtualization is a primitive, not an optimization — this is the widget that kills v1's `document.createElement` loops (Glyphs 2000 tiles, process lists). Must handle `layout: "list" | "grid"`, `tail?` (auto-pin to bottom on append), `reorderable?` + `onReorder(from,to)`.

- [ ] **Step 1: Failing bun test for the windowing math** — given item count, item size, viewport size, scroll offset → the visible index range + spacer sizes. Pure function, fully bun-testable. Cover list mode (1D) and grid mode (2D: columns from viewport width / cell width).
- [ ] **Step 2: fail → implement the windowing core → pass.**
- [ ] **Step 3: Widget impl** — renders only the visible window of children into a scrolling Box; `tail` pins to bottom when already at bottom on append; `reorderable` uses pointer-DnD (spec §"Pointer-based DnD"). Playwright: 2000-item grid scrolls smoothly, only a window of nodes is in the DOM, `tail` follows appends.
- [ ] **Step 4: Spec-page entry (list + grid + tail) + commit** `feat(phase-2): ListView virtualized widget`.

---

## Task 10: FormField

**Files:** `js/lib/pc-ui/widgets/form-field.ts`; test + entry.

- [ ] **Step 1: Failing test** — `FormField({label, helper?, error?}, <control>)` wraps a control with a label, optional helper text, and error slot (error replaces helper + adds error styling). Used by the rename/new-folder dialogs.
- [ ] **Step 2: implement → pass → entry → commit** `feat(phase-2): FormField widget`.

---

## Task 11: Dialog base + dialog-host modal stack

**Files:** `js/lib/pc-ui/widgets/dialog.ts`; `js/system/dialog-host.ts`; Playwright.

> Backs the `pc-os/dialog` facade (Task 2). Spec §"Popup lifecycle → Modal stacking": LIFO stack, inert parent, `js/system/dialog-host.js` manages it; modal dialogs reject `"parent-closed"` when their window closes.

- [ ] **Step 1: Dialog widget** — base modal: title + body (`WidgetTree`, NOT an `onMount(root)` seam — spec §"DOM seams") + button row; focus-trapped; Esc closes the top modal.
- [ ] **Step 2: dialog-host** — the body-mounted `<dialog>` stack (system-side; DOM allowed here); push/pop, parent-inerting, parent-closed rejection.
- [ ] **Step 3: Complete the `pc-os/dialog` facade wiring** (from Task 2) against this — `alert/confirm/prompt/custom/aboutDialog` now render real modals. Playwright: prompt returns typed text on OK, `null` on cancel; nested dialogs stack LIFO.
- [ ] **Step 4: Commit** `feat(phase-2): Dialog widget + modal dialog-host stack`.

---

## Task 12: `pc-os-widgets/files` — PathBar, ViewToggle, FolderView (+ Folder/Trash drop targets)

**Files:** `js/lib/pc-os-widgets/files.ts`; tests + Playwright.

> Domain reusables kept OUT of the core catalog (spec §Lessons #4). FolderView is the heart of Filer — a `ListView` of `ListTile`/grid-tiles bound to `vfs.list(path)`, with selection, drag-source (`application/x-grid-path`), drop-target (folder policy), context menu, and rename-in-place. The system `Folder` drop target encapsulates the move/copy policy (Task 3 `dropOnFolder`); `Trash` rejects `application/x-grid-icon` and calls `vfs.moveToTrash`.

- [ ] **Step 1: PathBar** — breadcrumb of the current path; each segment clickable → navigate (emits a path); test the path→segments split.
- [ ] **Step 2: ViewToggle** — icon/list view switch; emits the chosen mode; test output.
- [ ] **Step 3: FolderView** — `FolderView({ path, onOpen, onSelectionChange })`: subscribes to `vfs.subscribe` for live updates, renders entries via `ListView`, wires drag-source + the `Folder` drop target + `ContextMenu` (Open/Rename/Move to Trash/Get Info via `pc-os/files`), double-click → `onOpen(entry)` routed through `pc-os/intent`. Playwright against the VFS test backend: list renders, drag a file onto a subfolder → moved, drag to Trash → trashed, rename-in-place persists.
- [ ] **Step 4: Folder + Trash drop targets** as exported helpers used by FolderView and (later) the Desktop.
- [ ] **Step 5: Commit** `feat(phase-2): pc-os-widgets/files (PathBar/ViewToggle/FolderView + drop targets)`.

---

## Task 13: Filer app

**Files:** `js/apps/filer/{manifest.ts,index.tsx}`; Playwright smoke + visual.

> The canonical multi-window app from spec §"App instance model" — `App()` runs once, owns a reactive `openFolders` Map, renders one `Window` per folder via `For`, responds to `pc-os/intent.onReceive({kind:"openFolder"})` and `onBeforeQuit` to persist last-open folders.

- [ ] **Step 1: Manifest** — `{ id:"filer", title:"Filer", icon:"folder", kind:"app", opens:[{type:"folder"}] }`.
- [ ] **Step 2: App** — port the structure verbatim from spec §"App instance model" (the `js/apps/filer/index.js` example): `Window` per folder with `Toolbar` (back/forward/view toggle via `PathBar`+`ViewToggle`), `Sidebar` (Places), `FolderView`, `Statusbar` (item count + selection size). New-folder + rename use `promptDialog`/`FormField`. **Business logic** (places list, navigation history) carries over conceptually from v1 Filer; UI is rewritten against the catalog.
- [ ] **Step 3: Verify the end-state bar (spec §Phase 2):** grep the app for `document.`/`window.` → none (lint already enforces); count inline `style:{}` → ≤ ~3 incidental cases; everything is widget composition.
- [ ] **Step 4: Playwright** — launch via registry, open a folder, navigate, multi-window (open two folders), drag a file between them, trash a file, no console errors. **Before/after not applicable (new app) — capture after screenshots** of single + multi-window Filer and surface via SendUserFile.
- [ ] **Step 5: Full gate** — `bunx tsc --noEmit && bun test && bun scripts/lint-dom-ban.mjs` green.
- [ ] **Step 6: Commit** `feat(phase-2): Filer app on the pc-ui catalog`.

---

## Self-review (against spec §"Rollout → Phase 2")

- **Drives Sidebar, Toolbar(+ToolButton/MenuButton), Statusbar, Tree, ListTile, ListView, ContextMenu, Dialog, FormField** → Tasks 4–11. ✓
- **`pc-os-widgets/files`: PathBar, ViewToggle, FolderView** → Task 12. ✓
- **`pc-os/vfs`, `pc-os/dialog`, `pc-os/files`** → Tasks 1, 2. ✓ (plus the `pc-os/intent` drag/folder slice, Task 3 — needed for FolderView's open + drop, even though intent's full surface is later.)
- **End: Filer working, no DOM from app, ≤~3 inline styles** → Task 13 Steps 3–5. ✓
- **Virtualization as a primitive (Lessons #3)** → ListView, Task 9. ✓
- **Popup ownership/cascade (spec §Popup lifecycle)** → Task 4 registry. ✓
- **Drop/Trash/MIME policy not reimplemented by apps** → Task 3 + Task 12 Step 4. ✓

**Type-consistency check:** `vfs.Entry` (id/path/name/type/size/mtime/meta) is the single shape FolderView, ListTile, and PathBar all consume — defined once in `pc-os/vfs`, imported everywhere. Selection convention is `.is-selected` across Sidebar/Tree/ListTile/FolderView. `application/x-grid-path` (NOT `x-vfs-path`) is the file-drag MIME everywhere.

**Hand-off to Phase 3:** Calculator needs only Button (done, Phase 1) + a singleton Window (done) — it's the definitive Button-variants×sizes consumer and a 1-day app.
