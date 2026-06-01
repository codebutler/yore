# Filer — v1 → v2 functional mapping

Per-surface line-by-line port audit (rigorous-rebuild workflow). Every v1 behavior
is **DONE** (in v2), **FIXED** (this pass), **GAP** (missing — must build), or
**DEFER** (out of scope, with reason + Eric sign-off needed).

- **v1:** `js/apps/filer/{index.js (482), render.js (243), find.js (287), tree-sidebar.js (212), style.css}`
- **v2:** `js/apps/filer/{index.tsx, find.ts, tree-sidebar.ts}` + pc-ui widgets (PathBar/FolderView/Statusbar/Tree)

## index.js — app lifecycle + window

| # | v1 behavior (line) | v2 status | notes |
|---|---|---|---|
| 1 | `show()` → `openFiler("/")` — opens at ROOT (mounts: Apps/Home/Network/System) | **FIXED** | v2 was `hist=["/Home"]`; now `["/"]`. |
| 2 | Title = `pathLabel(path)`: "/"→"PC", else folder basename; updated each refresh via `win.setTitle` | **FIXED** | v2 was static "Filer"; now `label={() => pathLabel(path())}` (reactive title chip added to Window). |
| 3 | Window dims 420×320, minWidth 200, minHeight 180 | **FIXED** (dims) | v2 was 580×400; now 420×320. minWidth/minHeight not yet set → **GAP** (add minWidth/minHeight). |
| 4 | Registry label "PC", icon px-computer, category "shell" | **FIXED** | manifest had label "PC"; Start menu now uses `label ?? title`. |
| 5 | Taskbar icon = px-computer at "/", else `glyphForPath(path)` (synthetic-folder glyphs) | **GAP** | v2 task button shows title text only; no per-folder icon. (Taskbar-icon plumbing is a shell gap too.) |
| 6 | **Multi-window**: `openFiler(path)` reuses a window showing that inode (restore/activate), else mounts a NEW window; per-folder geom persistence (`_geomKey=filer:<id>`) | **GAP/DEFER** | v2 is `singleton` — one window, navigates in place. Multi-window-per-folder needs the For-over-instances pattern + per-inode instanceKey. Big; defer w/ sign-off. |
| 7 | Window identity = folder **inode** (`instanceKey:start.id`); survives rename/move | **GAP** | v2 singleton keyed by title. Tied to #6. |
| 8 | Nav history tracked by **inode id** (back/forward/up); `pathFor(id)` to resolve | **PARTIAL** | v2 tracks history by PATH string, not inode. Works for browse; diverges if a folder is renamed mid-session (v1 follows the inode). Note as fidelity gap. |
| 9 | Back / Forward / Up + can* predicates | **DONE** | PathBar wired (goBack/goForward/goUp + canGo*). |
| 10 | `followById(currentId)` → onPath: retitle+refresh; onGone: `recoverFromGone` (walk up to surviving ancestor, prune dead history ids) | **GAP** | v2 has no followById on the current folder; deleting the viewed folder elsewhere won't auto-recover. Needs pc-os/vfs.followById wired. |
| 11 | `vfsSubscribe("/")` → refresh on in-folder child add/remove/modify | **DONE** | FolderView subscribes to VFS changes (re-lists). |
| 12 | Keyboard: **Ctrl/Cmd+F** opens/refocuses Find | **GAP** | v2 Find toggles via the toolbar button only; no Ctrl+F. Needs Window captureKeyboard + a key handler. |
| 13 | Keyboard: **Enter** opens selected tile | **GAP** | not wired in v2. |
| 14 | Keyboard: **Space** = Quick Look selected (toggle); arrows re-target preview | **GAP** | no Quick Look in v2 at all (needs a quick-look surface). |
| 15 | Keyboard: **arrows** move grid selection | **GAP?** | FolderView may handle internally — verify; not wired at app level. |
| 16 | Find bar (recursive name search, scoped to current folder, results override listing, closes on navigate) | **DONE** | `find.ts` + FolderView entries-override; closes on navigate (createEffect). |
| 17 | Tree sidebar (lazy VFS folders, persists across refresh, reveal+highlight current) | **DONE** | `tree-sidebar.ts`; reveal() on path change; sidebar toggle persists. |
| 18 | `openEntry`/`openFile(entry)` → open a FILE in its owning app / a folder in Filer | **GAP** | v2 opens folders (goTo) but cannot open a FILE in its app (needs the cross-app launch seam). |
| 19 | `showDesktop()` verb — minimise every window | **DEFER** | cross-app scripting verb; no v2 scripting surface yet. |
| 20 | New Folder (unique "untitled folder[ N]" name) | **DONE** | newFolder() via promptDialog + mkdir. |
| 21 | Move to Trash (confirm) | **DONE** | trashEntry() via confirmDialog + moveToTrash. |
| 22 | **Rename** (inline) | **GAP** | not in v2 (needs vfs rename, internal to a facade per the documents-facade pattern). |
| 23 | **Drag/drop move** | **GAP** | not in v2. |
| 24 | icons / list view toggle (persists) | **DONE** | viewToggle + pc-os/storage. |
| 25 | Selection + count, "N items[, N selected]" statusbar | **DONE** | Statusbar + selCount. |
| 26 | Sidebar toggle in statusbar (persists) | **DONE** | sidebarToggle + storage. |

## render.js / style.css (body layout + chrome) — NEXT sub-pass
Toolbar layout, folder-view tile sizing/spacing, sidebar widths, statusbar — audit
against the matched-dim diff after the start-path/title fixes land (the "/" listing
must match first). Tracked in task #20.

## Summary
This pass FIXED the default-view correctness bugs (#1–4): Filer opens at "/" titled
"PC" showing the mount tree, matching v1's reference capture. Remaining GAPs (worst
first): multi-window-per-inode (#6/7), followById recovery (#10), keyboard nav +
Quick Look (#12–15), open-file-in-owning-app (#18), rename/drag (#22/23), taskbar
per-folder icon (#5). Each is a tracked follow-up unit; none silently dropped.
