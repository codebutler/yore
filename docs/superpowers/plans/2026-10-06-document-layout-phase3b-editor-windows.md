# DocumentLayout Phase 3b — Editor Windows (Wrench) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Wrench tab can be dragged out of the IDE into a bare editor window (just the document grid) owned by the main window, moved between the project's windows, and closed back; the generic host for such windows lives in `sdk/system/windows/toolkit-app.ts`.

**Architecture:** `editorWindowHost(spec)` is a `DocumentWindowHost` that mounts an owned document window (normal titlebar, task button), lets the app fill it with a `DocumentLayout` sharing the source's key, then asks the app to move the dragged tab in. Wrench's project store grows per-window tab placement: each window's layout binds its own tab list and active tab, and `activeTab` (what the panels follow) is the front window's active tab.

**Spec:** `docs/superpowers/specs/2026-10-01-document-layout-design.md` — "Tear-off" (`editorWindowHost`), Wrench under "App changes".

**Plan rulings:**
- `editorWindowHost` has no unit test: no harness mounts toolkit windows (`floatDockPanel` has none either). Its owner-follow logic reuses the tested `floatOwnerFollow`; the rest is mount glue, verified in the browser. Cost if wrong: a host regression shows only in the browser.
- Closing an editor window moves its tabs back to the main window rather than closing them (no unsaved state is lost; the documents are the project's). Cost if wrong: a user expecting them closed sees them reappear in the main window.
- Front-window tracking uses a press anywhere on a Wrench window (`onFramePointerEvent`) plus the layout's `onActivate`: `Window` has no activation event. Cost if wrong: keyboard-only window switching (taskbar, Alt+Tab) does not move "the tab in front" until the next press.

## Global Constraints
- No DOM in apps or `sdk/gui`; stores headless-testable.
- Wrench's drag key is per project: `wrench:<instance id>`.
- Gates; stage by path; commit trailer.

## Review Focus
1. The panels (Properties, Outline, Toolbox) follow the tab in front of whichever Wrench window the user last pressed — not only the main window's. Pinned in Task 2 (store tests).
2. Closing an editor window never loses a tab: its tabs reappear in the main window. Pinned in Task 2.
3. A tab opened from the Project Explorer while an editor window is in front opens there... no: it opens in the MAIN window (the explorer lives there) — pinned in Task 2.
4. Wrench keys (F5, Ctrl+S, F7, Ctrl+\) work in an editor window. Browser, Task 4.
5. Closing the main window closes its editor windows (owned windows close with their owner). Browser, Task 4.

---

### Task 1: `editorWindowHost`
**Files:** Modify `sdk/system/windows/toolkit-app.ts`.
```ts
export interface EditorWindowSpec<T extends DocumentTab> {
  /** The window's visible title. */
  readonly label?: string;
  /** Fill the new window; return its DocumentLayout (same key as the source). */
  build(window: Window, request: DocumentWindowRequest): DocumentLayout<T>;
  /** Move the dragged tab's record into the new window. */
  adopt(window: Window, request: DocumentWindowRequest): void;
  /** The window is closing; its tabs are the app's to rehome. */
  closed?(window: Window): void;
}
export function editorWindowHost<T extends DocumentTab>(spec: EditorWindowSpec<T>): DocumentWindowHost;
```
Mount with `mountToolkitWindow({ app: owner.app() ?? "editor", title: unique, label, minimized: true, width, height, minWidth: 320, minHeight: 200 })`; `setOwner(win, owner)`; `setGeometry(rect)`; follow `owner.suspended` with `floatOwnerFollow` (hide/show, focus the new window on first show); close with the owner (`TOPIC_BEFORE_CLOSE`); `layout.onEmpty` → close; `onWindowClose` → `spec.closed`; show, then `spec.adopt`.
- [ ] Implement; gates; commit `feat(windows): editorWindowHost — owned document windows for torn-off tabs`.

### Task 2: Wrench store — tabs per window
**Files:** Modify `apps/wrench/project-store.ts`, `project-store.test.ts`.
```ts
export const MAIN_WINDOW = "main";
interface ProjectStore {
  tabsIn(window: string): ReadSignal<readonly ProjectTab[]>;
  activeIn(window: string): Signal<string | null>;
  readonly frontWindow: ReadSignal<string>;
  focusWindow(window: string): void;
  moveTabToWindow(tabId: string, window: string): void;
  windowClosed(window: string): void;
}
```
`activeTab` reads the front window's active tab; writing an id activates it in its window and brings that window to the front. `open*` adds new tabs to the main window.
- [ ] Tests: tabs default to main; `moveTabToWindow` moves the record between `tabsIn` lists and makes it that window's active tab and the front; `activeTab` follows `focusWindow`; `windowClosed` returns its tabs to main and the front to main; `closeTab` forgets placement; opening a new tab while an editor window is in front puts it in main and brings main to the front.
- [ ] RED, implement, GREEN; commit `feat(wrench): tabs belong to a window`.

### Task 3: Wrench view — keyed layouts and editor windows
**Files:** Modify `apps/wrench/view.ts`, `apps/wrench/index.ts`.
- The tab-record cache serves any window: `tabListFor(window)`.
- The main layout: `DocumentLayout({ key })` bound to `tabsIn(MAIN_WINDOW)` / `activeIn(MAIN_WINDOW)`, `onAdopt` → `moveTabToWindow(tab, MAIN_WINDOW)`, `windowHost` from opts, `onActivate` → `focusWindow(MAIN_WINDOW)`; a press on the main window focuses it.
- `view.buildEditorLayout(window, key)`: the same panes, closes and records for an editor window, `onAdopt` → `moveTabToWindow(tab, key)`, its window's presses focus it, and its key strokes go through the main window's key handler (extracted as a named function).
- index.ts: `editorWindowHost({ label, build, adopt: moveTabToWindow, closed: windowClosed })` with keys minted `editor<n>`, passed to the view.
- [ ] Wrench tests (`bun test apps/wrench`); gates; commit `feat(wrench): drag a tab out into an editor window`.

### Task 4: Browser verification
Wrench: open Form1's code; drag the Code tab onto the desktop → an editor window with the live editor (caret, text); type into it; Properties follows when the editor window is pressed; drag it back into the main window; tear off again and close the editor window → the tab returns to the main window; close the main window → its editor window closes. Error log empty. Screenshots.

### Task 5: Blog, PR (stacked on #1452)
