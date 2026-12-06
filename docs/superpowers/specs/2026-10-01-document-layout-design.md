# DocumentLayout — split and multi-window document tabs

**Issue:** #2699
Status: design, awaiting review. Supersedes the single-strip `DocumentTabs`
as the public tab well.

## Goal

Document tabs can be dragged to form split layouts inside a window, to other
windows, and out to new windows:

- Vertical and horizontal splits, nested, with any number of tabs in each
  group.
- Any number of windows: dropping a tab outside every eligible layout opens a
  new window holding it.
- Dragging a tab between windows moves it, live.
- Inside a window, document tabs stay inside their layout. They never join
  side panels, and side panels never join them.

Consumers: Terminal and Wrench move to the new widget; Surf gains tabs on it
(it has none today — one window per page).

## Decisions (settled in brainstorming)

| Question | Decision |
|---|---|
| Public API | Only `DocumentLayout` is public. `DocumentTabs` moves under `internal/` as the per-group frame. |
| Torn-off window | App-supplied window host. Terminal opens a full Terminal window; Wrench opens a bare editor window (grid only) owned by the main window. A default editor-window host lives in `toolkit-app.ts`. |
| Drop targets | VS Code-style regions: a group's left/right/top/bottom split it, the middle joins it, the strip inserts at a position. No compass. |
| Arrangement owner | The layout owns the grid as a pure value. The app owns tab records and close policy. |
| Persistence | Optional `persistKey`, local storage. Wrench persists per project (its file inode); Terminal does not persist. |
| Cross-window scope | Layouts sharing a `key` accept each other's tabs. Terminal: one key. Wrench: one key per project. |
| Emptying | An emptied group collapses into its neighbour. An emptied torn-off window closes. The main window follows the app (Terminal closes, Wrench shows its empty state). |
| Titlebar merge | Not in this version. |
| Dock isolation | Fully separate: neither drag shows the other's targets. |
| Same document twice | No. A tab id lives in exactly one group, in one window. |
| Non-drag paths | Tab context menu (Split Right, Split Down, Move to New Window, Move to Group ▸) plus layout commands apps bind to keys. |
| Surf: external opens | A link from another app, a file, or a `yore://` URL opens as a new tab in the most recently used Surf window. A Start-menu launch still opens a new window. Ctrl+T new tab, Ctrl+N new window. |
| Surf: new-window links | `target=_blank`, the engine's new-window request, middle-click and Ctrl/⌘-click open a background tab right after the current one, in the same group. |
| Surf: address bar | One per window (toolbar, Back/Forward/Reload, throbber), following the focused group's active tab. |
| Surf: session | Not restored. A reload starts with no Surf windows; a launch opens one window with one tab. |
| Surf: Gecko engine | One engine per tab, booted on first need; tabs not on screen are parked (`EngineSurface.park`), so only visible pages run and every tab keeps its live page and history. |
| Code sharing | The split-tree model operations and the split view (slots and dividers) become shared modules; DockLayout switches onto them. |

## Architecture

```text
apps (Terminal, Wrench)
  tab records, close policy, pane factory, window host
            │ requests ↑   values ↓
sdk/gui DocumentLayout (public)
  grid value, focus, drag state machine, region overlay,
  pane hosts (keyed by tab id), persistence
     ├── DocumentTabs (internal): one group's strip + pane area
     ├── split shell (shared with DockLayout)
     └── document-drag coordinator: registry of layouts by key
sdk/gui split-tree core (pure, shared with dock-layout-model)
UiEnvironmentServices.windows.frontmostAt (new seam, below the toolkit)
```

### Modules

| Module | Tier | Purpose |
|---|---|---|
| `sdk/gui/internal/split-tree.ts` | gui, pure | Path-copying tree edits generic over the leaf: `nodeAt`, `replaceAt`, `insertBeside`, `findPath`, same-axis merge, weight normalization, `resize`. A `SizePolicy` hook lets a caller mark children as fixed-pixel (DockLayout's center rule); with no policy every split is a weight split. Loads headless. |
| `sdk/gui/internal/split-shell.ts` | gui | The retained split shell: slots + `createSplitDivider` dividers, live drag sizing, commit on release, shape-based shell reuse. Extracted from `DockLayout`'s `#buildSplit`/`#applySizes`/`#buildDivider`/`#build` reuse rules. Takes the same `SizePolicy`. |
| `sdk/gui/internal/dock-layout-model.ts` | gui, pure | Unchanged API. Reimplemented on `split-tree.ts`, with `hasCenter` supplied as its size policy. |
| `sdk/gui/internal/widgets/dock-layout.ts` | gui | Unchanged behaviour. Renders splits through `split-shell.ts`. |
| `sdk/gui/internal/document-layout-model.ts` | gui, pure | The grid value, its operations, region hit-testing, drop-preview rects, serialize/parse, invariants. |
| `sdk/gui/internal/document-drag.ts` | gui | The cross-layout drag coordinator (one per `UiEnvironment`). |
| `sdk/gui/internal/widgets/document-tabs.ts` | gui | Becomes the per-group frame (moved from public export). |
| `sdk/gui/internal/widgets/document-layout.ts` | gui | The public widget; exported from `sdk/gui/toolkit.ts`. |
| `sdk/platform/ui-environment.ts` | platform | Adds the `windows.frontmostAt` service. |
| `sdk/system/windows/toolkit-app.ts` | system | `editorWindowHost(...)`: the default bare editor window host. |

`DocumentTabs` stays in `sdk/wren/gen/g1-deferred.ts` under its new internal
path; `DocumentLayout` is added there. Neither is exposed to Wren yet.

## The grid value

```ts
type DocAxis = "x" | "y";
interface DocGroup { kind: "group"; id: string; tabs: readonly string[]; active: string | null }
interface DocSplit { kind: "split"; axis: DocAxis; children: readonly DocTree[]; sizes: readonly number[] }
type DocTree = DocGroup | DocSplit;

interface DocumentLayoutValue {
  version: 1;
  root: DocTree;
  focusedGroup: string;   // a DocGroup id
}
```

- Sizes are always weights (no fixed children).
- Group ids are stable strings minted by the model (`g1`, `g2`, …), so focus,
  persistence and commands can name a group across edits. The DOM never sees
  them as selectors.
- Invariants (`violations()`): every tab id appears at most once; no empty
  group except a lone root group (the empty layout); no single-child or
  same-axis nested split; `active` is in `tabs` (or null when empty);
  `focusedGroup` names a group in the tree.
- `normalize` collapses an emptied group into its neighbour (its weight goes to
  the adjacent sibling), merges same-axis splits, and moves focus to the
  neighbour when the focused group went away. It returns the same object when
  nothing changed, and keeps the identity of every untouched subtree, so the
  view reuses its shells (DockLayout's rule).

Operations, all `(value, …) => value`:

| Operation | Meaning |
|---|---|
| `reconcile(value, tabIds)` | Drop ids the app no longer lists; append new ids to the focused group, activating the last one added. |
| `moveTab(value, tab, target)` | Remove from its group, insert at `target` (below). |
| `activateTab(value, tab)` | Make it its group's active tab and focus its group. |
| `focusGroup(value, groupId)` | |
| `removeTab(value, tab)` | The tab leaves this layout (closed or moved to another window). |
| `insertTab(value, tab, target)` | A tab arriving from another layout. |
| `resize(value, path, sizes)` | |

```ts
type DocDropTarget =
  | { kind: "strip"; group: string; index: number }          // insert into the strip
  | { kind: "join"; group: string }                           // middle of a group: append
  | { kind: "split"; group: string; side: "left" | "right" | "top" | "bottom" };
```

Dropping a tab onto the split region of its own lone group is a no-op;
dropping a group's only tab onto that same group's strip reorders nothing.

### Region hit-test

`regionAt(rects, x, y)` over measured rects (`{ group, frame, strip, tabs[] }`):

- Over a strip: `strip` at the insertion index (half of the hovered tab, as
  `drag-reorder.ts` does today; past the last tab = end).
- Over a group's pane area: the outer 30% band on a side (whichever side's band
  the point is deepest in) is `split` on that side; the rest is `join`.
- `previewRect(rects, target)` is the tinted area: the half of the group a
  split would take, the whole pane area for a join, a 2px insertion bar for a
  strip.

Pure and bun-tested.

## The widget

```ts
new DocumentLayout<T extends DocumentTab>({
  key?: string,              // shared drag key; omit = this layout only
  persistKey?: string,       // local storage; omit = not persisted
})
  .bindTabs(signal<readonly T[]>)       // the app's tab records, any order
  .bindActive(signal<string | null>)    // active tab of the focused group
  .pane((tab) => Widget)                // built once per tab id
  .emptyState(widget)
  .trailing(widget)                     // pinned at the end of the focused group's strip
  .onClose((id) => …)                   // request
  .onEmpty(() => …)                     // last tab left this layout
  .windowHost(host)                     // enables tear-off and Move to New Window
  .onAdopt((request) => …)              // a tab from another layout of the same key
```

- `DocumentTab` keeps its current shape (`id`, `title`, `icon`, `dirty`,
  `closable`, `tooltip`).
- `bindTabs` is the set of tabs in THIS layout; their placement comes from the
  grid value (reconciled on every change). App order no longer decides strip
  order once the user has arranged tabs.
- `bindActive` reads and writes the focused group's active tab. Writing an id
  activates that tab wherever it sits and focuses its group, so Wrench's
  `project.activeTab.set(id)` call sites keep working.
- `trailing` is placed at the end of the focused group's strip only (Terminal's
  "+" belongs to one place).
- Panes live in permanent hosts keyed by tab id (DockLayout's `PanelEntry.host`
  pattern) and are re-parented, never rebuilt, when a tab moves between groups.
  Inactive panes stay laid out but invisible. A pane is disposed when its id
  leaves `bindTabs` — unless it is being handed to another layout (below).
- Rendering uses the two-phase build from DockLayout's `#render`: build new
  shells empty, flush, then move retained panes in, so scroll, caret, focus and
  canvases survive.
- Commands for keymaps and menus: `splitTab(id, side)`, `moveTabToGroup(id,
  groupId)`, `moveTabToNewWindow(id)`, `focusGroup(direction)`,
  `moveTabToNeighbour(id, direction)`, `groups()` (a signal, for Move to Group
  ▸ labels "Group 1", "Group 2", …).
- Tab context menu (right-click a tab): Close, Close Others, then Split Right,
  Split Down, Move to Group ▸, Move to New Window (with a window host). The app
  may append rows with `tabMenuItems((id) => MenuItem[])`.
- Accessibility: each strip stays a `tablist`; each group's frame is a labelled
  region ("Group 2"); keyboard tab activation is unchanged.

### DocumentTabs (internal group frame)

Built by the layout per group, like `DockPanelFrame`. It renders the strip
(identity-retained rows, overflow chevron, dirty dot, close button, middle-click
close) and a pane area the layout fills. It reports:

- tab press / activation / close / context-menu requests;
- grip samples `{ phase, tab, pointerId, x, y }` via pointer capture on each tab
  row (DockPanelFrame's `#wireGrip` pattern; close button opts out).

It no longer uses `Widget.reorderable` — reordering in its own strip is one of
the drag's outcomes, decided by the layout. Today's look and metrics are kept
exactly (verified by a before/after render).

## The drag

One pointer-capture state machine in the layout that owns the pressed tab:

1. **Armed** on press. Moving 4px (`DRAG_THRESHOLD`) starts the drag; release
   before that is a click.
2. **Dragging.** The layout asks the coordinator for the target under the
   pointer on every move:
   - over a registered layout (this one or another with the same `key`) in the
     frontmost window there → that layout's `regionAt`;
   - otherwise → **new window** (if this layout has a `windowHost`), else none.
   One body-level `Surface` in the `dockGuide` z-band (shared with the dock
   overlay code where it fits) paints the preview tint and a ghost tab label
   that follows the pointer; for a new window the ghost is a window outline at
   the dragged group's size.
3. **Release** applies the target:
   - same layout: `moveTab`;
   - other layout: the cross-layout move (below);
   - new window: the tear-off (below).
4. **Escape** (keyboard broker, transient tier) or pointer cancel ends with no
   change.

Dragging the only tab of the only group within its own layout shows no split
regions (there is nothing to split from); a strip drop still reorders.

### The coordinator (`document-drag.ts`)

A registry of mounted layouts, one per `UiEnvironment` (a `WeakMap` keyed by
the environment — a cross-instance service registry, not app state). Each
layout registers `{ key, frameId, measure(): rects }` while mounted.

`targetAt(key, x, y)`:

1. `frontmostAt(x, y)` from the environment names the window frame under the
   pointer, ignoring the drag overlay, menus and tooltips.
2. Among layouts with `key` whose `frameId` matches, pick the one whose rect
   contains the point (layouts do not nest within one window).
3. Return that layout and its `regionAt` result, or null.

### New seam: `UiEnvironmentServices.windows`

```ts
readonly windows: {
  /** The frame id of the frontmost visible window containing the point,
   *  in client pixels, or null over the bare desktop. */
  frontmostAt(x: number, y: number): string | null;
};
```

A closed value query: it returns `Window.frameId()` tokens, never a window or
element. The DOM implementation reads the window system's stacking order and
frame geometry; the recording renderer returns null. Minimized windows, windows
on another virtual desktop, and transient surfaces are not candidates. This is
the only new seam below the toolkit.

### Cross-layout move

Two layouts never share tab records — each binds its own list, and the app
moves the record:

1. The target layout calls `onAdopt({ tab, from, target })` (`from` is the
   source layout's semantic `Window`, so the app knows which window's list to
   take the record from; `target` is the drop target). The app moves the
   record from the source window's list to the target window's list in one
   turn. Terminal's existing `detachTab`/`adoptTab` and Wrench's per-window tab
   lists implement this.
2. **Pane handoff is automatic:** when an id leaves layout A's `bindTabs` and
   appears in layout B's with the same `key` within the same microtask, B adopts
   A's live pane host instead of calling `pane()`. (A holds the pane for one
   microtask before disposing it; B claims it from the coordinator.) This
   replaces `releaseContent`/`paneFor`, and apps never touch a pane widget.
3. B applies `insertTab` at the drop target, activates the tab and focuses its
   window.
4. If A is now empty it fires `onEmpty`.

If the app does not add the record (it refuses the move), nothing happens: A
still lists the tab and keeps its pane.

### Tear-off

```ts
interface DocumentWindowHost {
  /** Open a new window whose DocumentLayout shares this layout's key, and move
   *  `tab` into it. Resolves when the tab has arrived. */
  open(request: {
    owner: Window;            // the source layout's window
    tab: string;
    rect: { x: number; y: number; width: number; height: number };
  }): Promise<void>;
}
```

The layout supplies `rect` from the release point and the dragged group's size
(DockLayout's float-rect rule). The host mounts the window and performs the move
through the same app path as a cross-layout drop; pane handoff then works
unchanged, because the new layout is registered under the same key.

- **Terminal** supplies a host over `makeTerminalWindow` that starts with no
  tab and adopts the dragged one.
- **`editorWindowHost(options)`** in `toolkit-app.ts` is the default bare
  editor window: a `mountToolkitWindow` window owned by `owner` (stacks above
  it, hides with it, closes with it — the float tool-window behaviour, but a
  normal-titlebar document window with a task button), containing a fresh
  `DocumentLayout` the app configures through a callback. Wrench uses it.
- An emptied torn-off window closes (`onEmpty` → close).

## Persistence

With `persistKey`, the layout stores under `yore-doc-layout.<persistKey>`:

```ts
{ version: 1, main: DocumentLayoutValue,
  windows: { rect: Rect, value: DocumentLayoutValue }[] }   // torn-off editor windows
```

- Only the layout that set `persistKey` (the main window's) writes; editor
  windows it opened through its host report their geometry and arrangement to
  it (the DockLayout floating pattern).
- On load, the layout exposes `restoredTabs(): readonly string[]` (every tab id
  in the stored value, all windows). The app reopens the ids that still exist —
  Wrench parses its `design:`/`code:` ids and opens what the project still has
  — and the layout then places them as stored and reopens the editor windows
  through the host. Ids the app does not reopen are dropped by `reconcile`.
- Parse never throws; unreadable state falls back to a single group.
- Wrench's key is `wrench.layout.<project inode>`. An unsaved project is not
  persisted. Terminal sets no `persistKey`.

This adds open-tab restore to Wrench, which today reopens only the startup
form's designer.

## App changes

**Terminal** (`apps/terminal/`)
- `view.ts`: `DocumentTabs` → `DocumentLayout({ key: "terminal" })`; drop
  `TAB_DRAG_MIME` and the HTML5 adopt path.
- `terminal-window.ts`: `detachTab`/`adoptTab` stay as the app's record move;
  `releaseContent` calls go away (handoff is automatic).
- `index.ts`: supply a window host that opens a Terminal window without a first
  tab; `onEmpty` closes the window, as today.

**Wrench** (`apps/wrench/`)
- `project-store.ts`: tab records become per-window lists (`tabsFor(windowId)`),
  with `moveTab(id, fromWindow, toWindow)`. `activeTab` is the active tab of the
  most recently focused Wrench window of the project, so Properties, Outline,
  Toolbox and the History host keep following "the tab in front".
- `view.ts`: the DockLayout center becomes `DocumentLayout({ key:
  "wrench:<project>", persistKey })`; the tab menu, `windowHost(editorWindowHost
  (...))`, and key bindings for the layout commands.
- Editor windows build their panes through the same factory as the main window
  (designer, code, declaration), so a tab is the same pane wherever it lives.
- Dock isolation needs no special code: DockLayout's drag only knows dock
  panels, and the document drag only knows registered document layouts.

**Surf** (`apps/surf/`)
- Split `view.ts`'s `surfView` in two. A new `tab-view.ts` is ONE page: its
  `createHistory()`, `WebView` frame and lazily created `EngineSurface`, the
  load/render paths (`load`, `renderMarkdown`, `show*` message pages,
  `submitPost`, link/form handling, the pending-reload retry), and signals for
  `title`, `loading`, `canBack`, `canForward`, `current`. It returns the pane
  widget plus `navigate`/`goBack`/`goForward`/`reload`/`currentUrl` and those
  signals. `view.ts` keeps the window chrome: the sidebar (it navigates the
  focused tab), the toolbar/address bar bound to the focused tab's signals
  (re-binding when focus moves), the status bar, and a `DocumentLayout({ key:
  "surf" })` holding the tab panes.
- A tab's title is the page title (falling back to the host name, then "New
  Tab"); its icon is `globe` while idle and the loading throbber glyph while it
  loads. The window title is the focused tab's title.
- `store.ts` gains a per-window tab list (`SurfTab { id, title, dirty: false }`
  records, ids minted per window) with `openTab(url?, { after?, background? })`,
  `closeTab(id)`, `moveTab(id, toWindow)`. Each tab's page state stays in its
  `tab-view` instance, never in the store.
- `index.ts`: Start-menu `show()` opens a new window with one blank tab;
  `openUrl`/`openFile` open a tab in `app.active()` (a new window when none);
  the scripting verbs act on the focused tab of the frontmost window (`open`
  navigates it, as today). The window host for tear-off opens a full Surf
  window with no first tab and adopts the dragged one (Terminal's pattern).
  Closing the last tab closes the window.
- Keymap: Ctrl/⌘+T new tab, Ctrl/⌘+W close tab, Ctrl/⌘+N new window,
  Ctrl+Tab / Ctrl+Shift+Tab next/previous tab, plus the layout's group
  commands. A "+" trailing button opens a new tab.
- Gecko: each tab owns its `EngineSurface`, created the first time that tab
  needs the engine. The tab parks it whenever its pane is hidden (not the
  active tab of its group, or its window minimized) and unparks it when shown,
  so two visible split pages both run. Closing a tab calls `disposeEngine()`.
- **WebView link intent (toolkit change).** Today `WebView.onLink(href)` cannot
  tell a plain click from a middle-click, a Ctrl/⌘-click or a `target=_blank`
  link. Add `onLinkOpen(({ href, disposition }) => …)` with `disposition:
  "current" | "new-tab"`, a closed value the renderer derives from the button,
  modifiers and the link's target; `onLink` stays as the `"current"` case.
  `EngineSurface.onNewWindow` maps to `"new-tab"` in Surf.

## Phasing (one PR each, each shippable)

1. **Extract the split core.** `split-tree.ts` + `split-shell.ts`; DockLayout and
   its model move onto them. No behaviour change: dock model/widget tests stay
   green, and a DockLayout render matches `main` (Burst, Wrench).
2. **DocumentLayout, single window.** Grid model, the group frame, regions,
   in-window splits, tab menu, commands. Wrench migrates. Terminal stays on the
   public `DocumentTabs` for this PR, so its cross-window drag keeps working.
3. **Across windows.** `frontmostAt` seam, coordinator, automatic pane handoff,
   window hosts (Terminal's + `editorWindowHost`), tear-off. Terminal migrates,
   and `DocumentTabs` moves under `internal/` and leaves the public exports in
   the same PR, with `releaseContent`/`paneFor` and its HTML5 adopt path.
4. **Persistence.** Stored value, editor-window restore, Wrench open-tab
   restore.
5. **Surf tabs.** `tab-view.ts` split, per-window tab list, `DocumentLayout`
   with tear-off and cross-window moves, the `WebView.onLinkOpen` intent,
   Gecko engine-per-tab parking, the new open-routing and keymap. Needs
   Phase 3 only (Surf does not persist), so it can land before or after
   Phase 4.

## Testing

- `bun test`: `split-tree.ts` (edits, merge, weight/pixel policies),
  `document-layout-model.ts` (every operation, normalize, invariants, region
  hit-test, preview rects, parse/serialize round trip and garbage input),
  coordinator selection with a fake `frontmostAt`, DockLayout's existing suites
  unchanged.
- Recording-renderer tests for `DocumentLayout`: pane retention across group
  moves (same widget instance), dispose on removal, handoff within a microtask,
  refusal keeps the pane.
- agent-browser (with `?user=…&saver=0&welcome=0`), Terminal and Wrench:
  reorder, split right/down, nested split, join, drag to another window, tear
  off, drag back, close the last tab of a group and of a torn-off window,
  Escape mid-drag, the tab menu and key commands, reload restore (Wrench).
  Confirm a live terminal session and a code editor's caret and scroll survive
  every move.
- agent-browser, Surf (with `&mocknet=1` so YoreNet pages load): new tab (key
  and "+"), a link from Filer opening a tab in the front window, middle-click
  and `target=_blank` opening a background tab after the current one, two pages
  split side by side with the address bar following focus, Back/Forward per
  tab, a tab torn off into a new Surf window and dragged back with its history
  intact, closing the last tab closing the window. With `yore.surf.gecko` on:
  two engine pages visible in a split both run; a background tab's engine is
  parked and resumes with its page.
- Visual parity: an unsplit layout against `main`'s `DocumentTabs` in Terminal
  and Wrench (before/after screenshots); DockLayout renders against `main`
  after phase 1. Surf is new UI (a tab strip above the page): after-only
  screenshots, plus a check that a single-tab window's toolbar, sidebar and
  status bar match `main`.

## Debugging

`localStorage["yore.docLayout.dragDebug"]="1"` traces `[doc-layout-drag]`:
arm/lift/cancel, every target change (layout, region), handoff claims and
timeouts, and the final operation.

## Out of scope

- Dragging a window's titlebar to merge it into another layout.
- The same document open in two groups.
- Moving dock panels into the grid or document tabs into the dock.
- Exposing `DocumentLayout` to Wren.
- Restoring Surf sessions across reloads.
- Tabs in the file-backed document editors (Text, Page, Sheet, Brush, Burst)
  and Scribe.
