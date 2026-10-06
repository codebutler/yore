# DocumentLayout Phase 5 — Surf Tabs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surf gets tabs: a `DocumentLayout({ key: "surf" })` of pages per window, splits, tear-off into new Surf windows and moves between them, with the address bar following the focused tab and one Gecko engine per tab, parked while not shown.

**Architecture:** `tab-view.ts` is ONE page (its history, message view, `EngineSurface`, load paths, retry subscriptions) behind a small record `SurfTab { id, title, icon, closable, view }`. `view.ts` keeps the window chrome — sidebar, toolbar and address bar, status bar — bound to the focused tab, and a per-window tab list (`store.ts`'s `createSurfTabs`). `index.ts` owns every window's view, moves records between windows (Terminal's `adoptTab` pattern), opens a torn-off tab in a new Surf window, and routes opens: a Start-menu launch is a new window with one tab; a link, a file or a `yore://` URL is a new tab in the frontmost window.

**Spec:** `docs/superpowers/specs/2026-10-01-document-layout-design.md` — Surf rows of the decisions table, **Surf** under "App changes".

**Plan rulings (made while planning, against the spec):**
- The spec's `WebView.onLinkOpen` toolkit change is dropped: Surf no longer uses `WebView`. Every page is a Gecko `EngineSurface`, which owns its links; target=_blank, middle-click and modifier-clicks reach Surf as `EngineSurface.onNewWindow`, which opens a background tab after the current one. Cost if wrong: none today; a future WebView consumer adds the intent with its caller.
- `DocumentTab.icon` becomes `string | ReadSignal<string>` (a tab shows `loader` while loading, `globe` otherwise) and `DocumentLayoutGroup` gains `active` (a tab knows whether it is the shown tab of its group, to park its engine). Both are closed values. Cost if wrong: two small public additions.
- `createGeckoController` takes `() => Window | null`: Gecko's file pickers and prompts sheet on the window the tab is in NOW, not the one it was created in. Cost if wrong: none (one caller).
- A tab's engine load is held until the tab is first shown: `EngineSurface` drops actions while unmounted, and a background tab's pane is not built until it shows. Cost if wrong: a background tab starts loading when first looked at, not when opened.
- Ctrl/⌘+T, W and N, and Ctrl+Tab / Ctrl+Shift+Tab, are browser-reserved in a plain browser tab and reach the page only in an installed app; they are bound anyway, and the "+" button and the tab menu always work. Cost if wrong: those chords do nothing in a browser tab (the same gap Wrench's Ctrl+T has).
- Where a NEW tab lands is the layout's, not the store's: `reconcile` appends new ids to the focused group and activates the last. So the layout gains a one-shot hint, `placeNext(id, { after?, background? })`, consumed in `#syncTabs` the first time `id` appears (strip-insert right after `after` in its group; `background` keeps that group's active tab). The store keeps list order only and never picks an active tab on remove (the layout picks a neighbour in the closed tab's own group, as in Wrench).
- A torn-off tab moves only after its new window has mounted (Terminal's order): the handoff park lasts one microtask, and an unclaimed Gecko pane is disposed with its page. The new window takes its rect inside `build`, before it is shown, so it does not jump.
- Stacked on #1464 for a linear review, though Phase 5 needs Phase 3 only.

## Global Constraints
- No DOM in apps or `sdk/gui`; `store.ts` stays headless-testable.
- No app-specific branches below Surf.
- Gates; stage by path; commit trailer.

## Interfaces

```ts
// sdk/gui: DocumentTab.icon?: string | ReadSignal<string>; DocumentLayoutGroup.active: string | null
// sdk/lib/gecko/controller.ts: createGeckoController(parent: () => Window | null)
// apps/surf/store.ts
export interface SurfTabs<T extends { id: string }> {
  readonly tabs: ReadSignal<readonly T[]>;
  readonly active: Signal<string | null>;
  add(tab: T, options?: { after?: string | null; background?: boolean }): void;
  remove(id: string): T | null;     // close or detach: the record leaves this window
  has(id: string): boolean;
  get(id: string): T | null;
}
export function createSurfTabs<T extends { id: string }>(): SurfTabs<T>;
// apps/surf/tab-view.ts
export interface SurfTabView { pane; title; icon; loading; canBack; canForward; address; host;
  editAddress(): string; navigate(url); goBack(); goForward(); reload(); currentUrl(); setShown(shown); dispose() }
export function createSurfTab(options: { engine: EngineSurfaceController; parent: () => Window | null; openTab: (url: string) => void }): SurfTabView;
// DocumentLayout.placeNext(id, { after?: string | null; background?: boolean }): this
```

## Review Focus
1. A tab keeps its page, history and engine across a move to another window (browser).
2. Only shown tabs run an engine: a background tab's engine stays parked until shown; two split tabs both run (browser + tab-view logic).
3. The address bar, Back/Forward, throbber, sidebar highlight and window title follow the focused tab, and typing in the address bar is not overwritten by a background tab's load.
4. Closing the last tab closes the window; closing a window disposes all of its tabs' engines and subscriptions.

---

### Task 1: Toolkit — reactive tab icons, groups' active tab
**Files:** `sdk/gui/internal/widgets/document-tab-row.ts`, `document-layout.ts`, tests.
- [ ] Tests (RED): a tab whose `icon` signal changes repaints its row's icon; `groups().get()` lists each group's active tab and updates on activation; `placeNext(id, { after })` puts the new tab right after `after` in `after`'s group and activates it; with `background` the group's active tab stays; a hint for an id that never arrives does nothing.
- [ ] Implement (`Icon.bindName`); commit `feat(gui): tab icons follow a signal; groups report their active tab; placeNext`.

### Task 2: Gecko controller follows its tab's window
**Files:** `sdk/lib/gecko/controller.ts`, `apps/surf/view.ts`.
- [ ] `parent: () => Window | null`, read at each picker/prompt; Surf passes `() => cx.window` for now. Typecheck; commit `refactor(gecko): pickers and prompts ask for their window when they open`.

### Task 3: Per-window tab list (pure)
**Files:** `apps/surf/store.ts`, `apps/surf/store.test.ts`.
- [ ] Tests (RED): `add` appends and activates; `add(…, { after: id })` inserts right after `id` in list order; `background` leaves the active tab; `remove` returns the record and leaves `active` to the layout; `has/get`.
- [ ] Implement; commit `feat(surf): a window's tab list`.

### Task 4: `tab-view.ts` + window chrome
**Files:** new `apps/surf/tab-view.ts`; `apps/surf/view.ts`.
- `tab-view.ts`: everything per page from `surfView` — history, message view, engine, `load`/`showMessage`/`showPage`/`recordEngineLocation`/`goBack`/`goForward`/`reload`, `pendingReload` + its `onReady`/`networkState` subscriptions — in its own reactive root. Signals: `title` (page title, else host, else "New Tab"; status chatter as today), `icon` (`loader` while loading, else `globe`), `loading`, `canBack`, `canForward`, `address` (what a blurred bar shows), `host` (sidebar pubkey). `setShown(shown)` parks/unparks; a load issued while not shown waits for the first show. `onNewWindow` → `openTab(url)`. `dispose()` is idempotent and also runs when the pane is disposed.
- `view.ts`: the sidebar (navigates the focused tab; highlight = its `host`), toolbar/URL bar/throbber bound to the focused tab (re-binding when focus moves; a focused bar is never overwritten), the status bar, `DocumentLayout({ key: "surf" })` with `pane(tab => tab.view.pane)`, a "+" trailing button, `onClose` → close tab, `onEmpty` → close the window, `onAdopt`/`windowHost` from opts, window title = focused tab's title. Each tab is shown when it is its group's active tab and the window is not suspended. Keymap: `mod+t`, `mod+w`, `mod+n`, `ctrl+tab`, `ctrl+shift+tab`.
- `createSurfTab` takes the engine controller as an option, so `tab-view.ts` loads headless. Recording-renderer test (RED first): no `engine-surface` load is issued until the pane is mounted AND shown; a load issued while hidden runs on the first show; `setShown(false)` parks.
- A flag-gated trace, `localStorage["yore.surf.tabDebug"]="1"` → `[surf-tabs]` lines for shown / park / load / held.
- If the engine surface misbehaves after a cross-window move, the fix point is the `adoptSubtree` loop in `dom-renderer.ts` (the Phase 3b CodeMirror `rootChanged` pattern), not Surf.
- [ ] `bun test apps/surf`; gates; commit `feat(surf): tabs`.

### Task 5: index.ts — windows, moves, open routing
**Files:** `apps/surf/index.ts`.
- Views registry (Set); `adoptTab(dest, id)` moves a record between windows (detach from the source and adopt in the destination in one turn); the window host mounts a new Surf window with the rect applied in `build`, then — after the mount resolves — adopts the tab; Start-menu `show()` opens a new window with one blank tab; `openUrl`/`openFile` open a tab in the frontmost window (a new window when none); scripting verbs act on the front window's focused tab.
- [ ] Gates; commit `feat(surf): tabs move between windows; links open as tabs`.

### Task 6: Browser verification
`?user=Eric&saver=0&welcome=0&mocknet=1`: new tab ("+"); Ctrl+Tab; split right; a tab torn off into a new Surf window and dragged back with its page; a `yore://` link from another app opening a tab in the front window; closing the last tab closes the window; address bar follows focus. If the Gecko disc is reachable, two tabs on real pages: the hidden one parked, both running when split. Error log empty. Screenshots (after-only: new UI).

### Task 7: Blog section, PR (stacked on #1464)
