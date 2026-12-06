# DocumentLayout Phase 3a — Across Windows (Terminal) — Implementation Plan

**Issue:** #2699

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tabs move between DocumentLayouts in different windows by dragging, and tear off into new windows; Terminal moves onto DocumentLayout and the old public `DocumentTabs` is deleted.

**Architecture:** A late-bound platform slot answers "which window frame is frontmost at this point" (installed by the shell over the window system's stacking). A per-environment coordinator registers mounted layouts by key, picks the drop target across windows, and hands a live pane from one layout to another when the app moves its tab record. Tear-off asks an app-supplied window host to open a window and move the tab in.

**Tech Stack:** TypeScript strict, `sdk/gui` retained toolkit, `bun test` + `RecordingRenderer`, agent-browser + raw CDP.

**Spec:** `docs/superpowers/specs/2026-10-01-document-layout-design.md` — Phase 3 ("The coordinator", "New seam", "Cross-layout move", "Tear-off", Terminal under "App changes").

**Plan rulings (made while planning, against the spec):**
- Phase 3 ships as **3a** (this plan: seam, coordinator, cross-window moves, tear-off, Terminal, `DocumentTabs` deleted) and **3b** (`editorWindowHost`, Wrench editor windows). Both are sizeable; 3b needs Wrench's store to grow per-window tab lists. Cost if wrong: one more stacked PR.
- The seam is a late-bound slot in `sdk/platform/window-stack.ts` (`frontmostWindowAt`, `installWindowStack`) rather than a new `UiEnvironmentServices.windows` member. The environment is constructed before the window system exists (`shell/bootstrap-ui.ts` → `shell/desktop-runtime.ts`), and the slot covers the DOM, canvas and native Metal hosts without editing their service literals — the `shellViewport.install` precedent. The contract is the spec's: a point in, a frame id or null out. Cost if wrong: a later move into the services object.
- `DocumentTabs` is deleted rather than moved under `internal/`: Phase 2's `DocumentGroupFrame` is the per-group frame, so nothing would use it. `DocumentTab` moves to `document-tab-row.ts` and stays exported.
- Known gap: the Skia renderer has no cross-tree subtree preservation, so a pane moved between windows keeps its live state only under the DOM renderer.

## Global Constraints
- No DOM/native types in `sdk/gui`; the coordinator and model stay headless-testable.
- `frontmostWindowAt` returns `Window.frameId()` strings only.
- Terminal behaviour preserved: live shell sessions move between windows; emptying a window closes it; tab numbers stay unique per window.
- `docs/terminal.md` updated in the same change (rule `.claude/rules/terminal.md`).
- Gates: lint, format:check, typecheck, targeted tests; stage by path; commit trailer.

## Review Focus
1. The pane that arrives in another window is the same live widget (a terminal keeps its session and scrollback), whichever order the app applies the record move (remove-then-add or add-then-remove). Pinned in Task 2/3 tests.
2. A refused move (the app's `onAdopt` does nothing) leaves the tab and its live pane where they were. Pinned in Task 3.
3. A drop over the source window but outside its layout (e.g. over Wrench's dock panels) is no target — never a tear-off. Pinned in Task 3.
4. Closing a window whose layout holds a parked pane does not leak or double-dispose it. Pinned in Task 2 (parked panes dispose after one microtask).
5. A drag over a modal dialog or another app's window with no same-key layout tears off only when a window host exists; otherwise nothing happens. Pinned in Task 3.

---

### Task 1: The window-stack slot and its desktop implementation

**Files:** Create `sdk/platform/window-stack.ts`, `sdk/system/windows/internal/window-stack-query.ts`, `sdk/system/windows/internal/window-stack-query.test.ts`; modify `shell/desktop-runtime.ts`.

**Produces:**
```ts
// sdk/platform/window-stack.ts
export type FrontmostWindowAt = (x: number, y: number) => string | null;
export function installWindowStack(source: FrontmostWindowAt): () => void;
export function frontmostWindowAt(x: number, y: number): string | null; // null when nothing installed
// sdk/system/windows/internal/window-stack-query.ts
export interface StackedWindow { frameId(): string; shown(): boolean; frame(): { left: number; top: number; width: number; height: number }; z(): number }
export function frontmostAt(windows: readonly StackedWindow[], x: number, y: number): string | null;
export function stackedWindow(win: Window): StackedWindow;  // shown = _presentationAlive() && !suspended.get()
```
`frontmostAt`: among shown windows whose frame contains the point, the highest `z`; ties go to the later one. The shell installs `frontmostAt(desktopWindows.windows().map(stackedWindow), x, y)` right after `bindDesktopWindowSystem`.

- [ ] Test (`window-stack-query.test.ts`): hidden windows ignored; containment edges (left/top inclusive, right/bottom exclusive); highest z wins; tie → later; empty → null. Plus `window-stack.ts`: nothing installed → null; install/uninstall restores the previous source.
- [ ] RED, implement, GREEN, gates, commit `feat(windows): frontmost-window query for cross-window drags`.

### Task 2: The cross-layout coordinator

**Files:** Create `sdk/gui/internal/document-drag.ts`, `sdk/gui/internal/document-drag.test.ts`.

**Produces:**
```ts
export interface PaneHandoff { readonly host: Widget; readonly content: Widget | null; readonly dispose: (() => void) | null }
export interface LayoutPeer {
  readonly key: string;
  frameId(): string | null;                 // its window's frame, or null when not in one
  measure(): DocGroupRects[];
  bounds(): DocRect;                        // the layout's own rect
  holds(tab: string): boolean;
  release(tab: string): PaneHandoff | null; // give up a live pane without disposing it
  adopt(tab: string, from: LayoutPeer): void; // ask the app to move the record here
}
export interface DocumentDragCoordinator {
  register(peer: LayoutPeer): () => void;
  peers(key: string): readonly LayoutPeer[];
  /** A pane whose tab just left `peer`: held one microtask for another layout to claim, then disposed. */
  park(key: string, tab: string, pane: PaneHandoff): void;
  /** A live pane for `tab` arriving at `claimant`: a parked one, else released from the peer still holding it. */
  claim(key: string, tab: string, claimant: LayoutPeer): PaneHandoff | null;
  expectArrival(key: string, tab: string, at: LayoutPeer, target: DocDropTarget): void;
  takeArrival(key: string, tab: string, at: LayoutPeer): DocDropTarget | null;
  /** The peer under (x, y) for a drag from `source`: same key, frontmost window, inside its bounds. */
  peerAt(key: string, x: number, y: number): LayoutPeer | null;
}
export function documentDrag(owner: object | null): DocumentDragCoordinator; // one per UiEnvironment (WeakMap); a shared default for null
```
- [ ] Tests: register/unregister; `peerAt` picks the peer whose `frameId` is `frontmostWindowAt` and whose bounds contain the point (install a fake stack); a point over the frontmost window outside every peer → null; `park` then `claim` within the microtask returns the pane and it is not disposed; unclaimed parked pane is disposed after a microtask (`await Promise.resolve()`); `claim` with nothing parked asks the holding peer to `release`; `expectArrival`/`takeArrival` is one-shot and scoped to the peer.
- [ ] RED, implement, GREEN, gates, commit `feat(gui): document drag coordinator`.

### Task 3: DocumentLayout across windows

**Files:** Modify `sdk/gui/internal/widgets/document-layout.ts`, `document-layout.test.ts`, `sdk/gui/toolkit.ts`.

**Produces:**
```ts
export interface DocumentAdoptRequest { readonly tab: string; readonly from: Window | null }
export interface DocumentWindowRequest { readonly owner: Window; readonly tab: string; readonly rect: { x: number; y: number; width: number; height: number } }
export interface DocumentWindowHost { open(request: DocumentWindowRequest): Promise<void> }
class DocumentLayout {
  onAdopt(handler: (request: DocumentAdoptRequest) => void): this;
  windowHost(host: DocumentWindowHost | null): this;
  moveTabToNewWindow(id: string): this;
  /** The focused group's tabs, in strip order (for cycling keys). */
  focusedTabs(): readonly string[];
}
```
Behaviour:
- A layout with a `key` registers a `LayoutPeer` while mounted (`afterMount` → register; dispose → unregister). Its `frameId()` is its ancestor `Window`'s.
- `#syncTabs`: a tab that leaves is `park`ed (not disposed) when the layout has a key; a new tab first tries `claim` and `takeArrival` (placed with `insertTab` at that target), else it is reconciled as before. A released tab is skipped by render until the list drops it.
- The drag: at lift, rects are measured for every peer with the key. On move: `peerAt` → that peer's `regionAt` (own peer: through `effectiveTarget`); no peer and `frontmostWindowAt` ≠ own frame → tear-off (only with a window host; the ghost becomes a window outline at the dragged group's size); otherwise none. Drop on another peer: `expectArrival` then `peer.adopt(tab, self)`; drop as tear-off: `windowHost.open({ owner, tab, rect })`.
- `adopt` calls the app's `onAdopt({ tab, from })` and activates its own window; when nothing moved, the expectation is cleared.
- Tab menu gains "Move to New Window" with a window host.
- [ ] Tests: two layouts with one key in two `Window`s (`new Window({ frame: { name } })` mounted on one `recordingEnvironment`), a fake window stack: (a) remove-then-add record move hands the same pane widget over; (b) add-then-remove does too; (c) an adopt handler that refuses leaves the tab and pane in place; (d) a drag lifted in layout A, moved over B's pane band and dropped calls B's `onAdopt` with `from` = A's window and lands the tab at the split target; (e) a drop over A's own window outside its layout does nothing; (f) a drop over bare desktop with a host calls `open` with the owner and tab; without a host, nothing.
- [ ] RED, implement, GREEN, gates, commit `feat(gui): DocumentLayout moves tabs between windows and tears them off`.

### Task 4: Terminal on DocumentLayout; DocumentTabs removed

**Files:** Modify `apps/terminal/view.ts`, `terminal-window.ts`, `store.ts`, `store.test.ts`, `index.ts`, `docs/terminal.md`, `sdk/gui/toolkit.ts`, `sdk/wren/gen/g1-deferred.ts`, `sdk/gui/internal/widgets/document-tab-row.ts`, `document-group-frame.ts`, `document-layout.ts`; delete `sdk/gui/internal/widgets/document-tabs.ts`, `document-tabs.test.ts`.

- [ ] Store: `insertTab(tab, target, after)` → `adoptTab(tab)` (append; the layout places it); `reorderTab` removed (the layout owns order); tests updated (the insertTab test becomes "adopted tabs append").
- [ ] View: `DocumentLayout<TerminalTab>({ key: "terminal" })`, `onAdopt` → `opts.onAdoptTab(request)`, `windowHost` from opts, trailing "+".
- [ ] Driver: drop `releaseContent`; `adoptTab(detached)` adds the record; `cycle` walks `tabs.focusedTabs()`; after a removal the driver re-activates whatever the layout chose (`store.activeId`).
- [ ] index.ts: a window→driver map; `onAdoptTab({ tab, from })` finds the source driver by window, `detachTab` there, `adoptTab` here; a window host that opens a Terminal window with no first tab at `rect` and adopts the tab from its owner's driver.
- [ ] Delete `DocumentTabs` (+ test); move `DocumentTab` into `document-tab-row.ts`; toolkit exports `DocumentTab` from there; drop `"DocumentTabs"` from `g1-deferred.ts`; the row's `.noDrag()` stays harmless (no HTML5 drag remains on document tabs) — remove it.
- [ ] `docs/terminal.md` §(tab chrome): DocumentLayout, splits, the coordinator handoff, tear-off.
- [ ] Tests: `bun test apps/terminal sdk/gui/internal`; gates; commit `feat(terminal): tabs split and move between windows on DocumentLayout`.

### Task 5: Browser verification
- [ ] Two Terminal windows on the branch: drag a tab from one to the other (session alive: type `echo hi` before, scrollback present after); split inside a window; tear a tab off onto the desktop (new window, live session); drag it back; emptying a window closes it. Escape mid-drag. Error log empty. Screenshots.
- [ ] Wrench single-window regression: split + close still fine (it shares the code).

### Task 6: Blog, push, PR (stacked on #1448)
