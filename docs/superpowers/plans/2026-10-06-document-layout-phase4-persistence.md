# DocumentLayout Phase 4 — Persistence — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A DocumentLayout with `persistKey` stores its arrangement and its editor windows' (geometry + arrangement) in local storage and restores them; Wrench reopens a project with the tabs, splits and editor windows it had.

**Architecture:** The persisting layout (Wrench's main window) writes `yore-doc-layout.<persistKey>`: its own value plus every other registered peer of its drag key that holds tabs (those are its editor windows), with the peer window's frame rect. Peers announce changes through the drag coordinator. On load the layout exposes `restoredTabs()`; the app opens what still exists and calls `restore()`, which applies the stored main arrangement and, once mounted, reopens each stored window through the window host with a `restore` payload. `editorWindowHost` adopts every listed tab and then arranges the new layout with the stored value.

**Spec:** `docs/superpowers/specs/2026-10-01-document-layout-design.md` — "Persistence", Wrench under "App changes".

**Plan rulings (made while planning, against the spec):**
- `restore()` is an explicit call after the app reopens tabs; the spec only says the layout "then places them as stored". An explicit call makes the order unambiguous (tabs first, then arrangement). Cost if wrong: one extra call per consumer.
- On OWNER close the host still calls `closed(editor, { ownerClosed: true })`, and Wrench then does not rehome the tabs: rehoming would move every editor tab into the main window and the next write would forget the editor windows. Wrench's store dies with the main window (`cached` comes only from live windows, index.ts), so nothing reads the stale placement. Cost if wrong: none for Wrench; another app must check the flag itself.
- Writes skip windows with no tabs and are suspended while a restore is reopening windows, so a reload mid-restore cannot drop the stored windows. A peer that unregisters does not trigger a write (closing an editor window by the user already changes the main layout, which writes).
- Wrench persists every window with a file inode, drafts included (a draft is restored by `restoreDrafts` on reload, and its layout should come back with it). The spec says "an unsaved project is not persisted"; a peer window (no file) is the unsaved case. Cost if wrong: a draft's layout key lingers in local storage after the draft is deleted.

## Global Constraints
- No DOM in `sdk/gui`; the model stays pure and bun-tested.
- Parse never throws; unreadable state falls back to "nothing stored".
- Gates; stage by path; commit trailer.

## Interfaces

```ts
// document-layout-model.ts
export interface StoredDocumentWindow { readonly rect: { x: number; y: number; width: number; height: number }; readonly value: DocumentLayoutValue }
export interface StoredDocumentLayout { readonly version: 1; readonly main: DocumentLayoutValue; readonly windows: readonly StoredDocumentWindow[] }
export function serializeStoredLayout(stored: StoredDocumentLayout): string;
export function parseStoredLayout(text: string | null | undefined): StoredDocumentLayout | null;
export function storedTabs(stored: StoredDocumentLayout): string[];   // main first, then windows, each id once

// document-drag.ts
interface LayoutPeer { arrangement(): DocumentLayoutValue }           // added
interface DocumentDragCoordinator {
  changed(key: string): void;                                         // a peer's arrangement or window geometry changed
  onChange(key: string, fn: () => void): () => void;
}

// document-layout.ts
interface DocumentLayoutOptions { readonly persistKey?: string }
interface DocumentWindowRequest { readonly restore?: { readonly value: DocumentLayoutValue; readonly tabs: readonly string[] } }
class DocumentLayout { restoredTabs(): readonly string[]; restore(): Promise<void>; arrange(value: DocumentLayoutValue): this }
// toolkit-app.ts
interface EditorWindowSpec<T> { closed?(editor: Window, info: { readonly ownerClosed: boolean }): void }
```

## Review Focus
1. A reload with editor windows open brings them back with their tabs, split and position (browser, Task 5).
2. Closing the main window, then reopening the project, restores the editor windows too (the owner-close ruling). Browser, Task 5.
3. Unreadable or hand-edited storage never throws and never loses a tab the app opened (Task 1 tests, Task 3 test).
4. Tabs the project no longer has (a deleted form) are dropped silently (Task 3 test, Task 4 store test).

---

### Task 1: Stored value — parse/serialize (pure)
**Files:** `sdk/gui/internal/document-layout-model.ts`, `document-layout-model.test.ts`.
- [ ] Tests (RED first): round trip of a split main + one window; `null`/`""`/`"{"`/`"[]"`/`{version:2}` → null; a bad tree (unknown kind, mismatched sizes, non-positive size) → null; a window with a non-finite rect or an invalid tree is dropped and the rest kept; a tab present in main and a window is kept only in main (first wins), a window left empty is dropped; `storedTabs` order and dedupe; parse output passes `violations()`.
- [ ] Implement: `parseTree` on the split-tree shape (groups `{kind:"group", id, tabs, active}`), `normalize`, `violations` must be empty or the value is rejected. Commit `feat(gui): document layouts serialize their arrangement and editor windows`.

### Task 2: Coordinator change notifications
**Files:** `sdk/gui/internal/document-drag.ts`, `document-drag.test.ts`.
- [ ] Tests: `onChange(key)` fires for `changed(key)` and not for another key; the returned function unsubscribes.
- [ ] Implement; `LayoutPeer.arrangement()` added (the layout returns its value). Commit `feat(gui): document drag peers announce arrangement changes`.

### Task 3: DocumentLayout persistence
**Files:** `sdk/gui/internal/widgets/document-layout.ts`, `document-layout.test.ts`.
- Read `yore-doc-layout.<persistKey>` at construction (`readPersistentValue`).
- `restoredTabs()` = `storedTabs(stored)` or `[]`.
- `restore()`: `#value` = `reconcile(stored.main, present ids − every stored window's tabs)` when a window host is set (else all present ids), so the stored active tab survives; render, write active; after mount, for each stored window, `tabs` = its tabs that this layout holds; skip when empty; `host.open({ owner, tab: tabs[0], rect: fitWindowRect(rect, viewport()), restore: { value, tabs } })`. Returns a promise that resolves once every open settles; writes are suspended until then, then one plain tab sync (a rejected open's tabs land here) and one write.
- `arrange(value)`: `#apply(() => reconcile(normalize(value), present ids))`.
- Every value change (`#apply`, `#syncTabs`) calls `coordinator.changed(key)` when keyed; after mount a keyed layout subscribes to its window's `onGeometryChange` and calls `changed(key)`.
- The persisting layout subscribes to `onChange(key)` and to its own value; a write is coalesced to one microtask, runs only when mounted and not restoring, and stores `{ main: value, windows: other peers with tabs → { rect: peer.window().frame(), value: peer.arrangement() } }`; a peer whose frame cannot be read (not mounted, or the read throws) is skipped.
- [ ] Tests (RED first, in-memory `setPersistentValueStore`): a user split is written; a fresh layout with the same key reports `restoredTabs` and `restore()` reproduces the split and the focused group's active tab; restore with a tab the app did not reopen drops it; restore calls the host once per stored window with its rect and present tabs, none for a window whose tabs are all gone; a second keyed layout in another window is written as a window with its frame rect; an empty peer is not written; garbage in storage → `restoredTabs()` is `[]` and nothing throws.
- [ ] Commit `feat(gui): DocumentLayout persists and restores its arrangement`.

### Task 4: editorWindowHost restore + Wrench
**Files:** `sdk/system/windows/toolkit-app.ts`, `apps/wrench/project-store.ts` (+ test), `apps/wrench/view.ts`, `apps/wrench/index.ts`.
- Host: with `request.restore`, after build call `spec.adopt` for each tab, then `layout.arrange(restore.value)`; a restored window does not take focus on first show (`floatOwnerFollow(first, away, !request.restore)`). On owner close call `spec.closed(editor, { ownerClosed: true })`, on its own close `{ ownerClosed: false }`; Wrench rehomes only when `!ownerClosed`.
- Store: `restoreTabs(ids)` opens the ids that still exist (design/code for existing forms/modules; decl ids skipped — declarations are generated), closes the tabs not listed, keeps the main window in front; returns the ids opened. Tests: unknown/deleted ids skipped; initial designer closed when not listed; an empty list leaves the initial tab.
- View: `WrenchViewOpts.layoutKey?: string` → main `DocumentLayout({ key, persistKey })`; after building it, `project.restoreTabs(tabs.restoredTabs())` and, when anything opened, `tabs.restore().then(() => project.focusWindow(MAIN_WINDOW))`.
- Known, ledgered, not fixed: an HMR view rebuild keeps the store's tabs and the old editor windows, so a rebuilt view's `restore()` would open second copies (dev-only, same class as Phase 3b's deferred #12).
- index.ts: main window passes `layoutKey: "wrench.layout." + id`; peers pass none.
- [ ] `bun test apps/wrench`; gates; commit `feat(wrench): reopen a project with its tabs, splits and editor windows`.

### Task 5: Browser verification
Wrench, on a SAVED project (closing a draft's window deletes the draft): open Form1 + a module's code, split, tear Form2 off into an editor window and move it; reload → main split, tabs and the editor window (position, tabs) come back; close the main window, reopen the project (Recent) → the editor window comes back; delete a form, reload → its tab is gone, no error. Error log empty. Screenshots.

### Task 6: Blog section, PR (stacked on #1454)
