# DockLayout — Visual Studio–style dockable panels for the toolkit

**Issue:** #2698
**Status:** draft, awaiting review
**Date:** 2026-09-19
**Origin:** Wrench planning ([2026-09-19-wrench-visual-basic-app.md](./2026-09-19-wrench-visual-basic-app.md)); survey of 23 apps' panel layouts
**Sequencing:** [wrench-roadmap.md](./2026-09-19-wrench-roadmap.md) — D0 = roadmap I6, T0 = I5, D1/D2 = I11.
**Consumers (decision, Eric, 2026-09-19):** Burst and Wrench only. The other panel apps are intentionally simpler and stay on `SplitView`; nothing else migrates.
**Blocks:** Wrench F1 (decision, Eric, 2026-09-19: DockLayout lands first)

## Outcome

A tool app declares its panels once:

```ts
const dock = new DockLayout({ persistKey: "burst.dock", defaultLayout })
  .panel({ id: "props",  title: "Properties", icon: "px-sliders", content: () => props })
  .panel({ id: "layers", title: "Layers",     icon: "px-layers",  content: () => layers })
  .center(workArea);   // Burst: fixed tool strip + canvas — the strip is not a panel
```

and the user gets what Visual Studio (not VS Code) gives: drag a panel by its
header, a guide compass appears, drop on an edge to split or on the center to
tab it with another panel; close a panel and reopen it from View; the
arrangement survives reload; Reset Layout restores the default. v2 adds
auto-hide (pin/unpin to an edge strip) and floating tool windows.

## What the survey found (why this is a toolkit concern)

34 `SplitView` call sites across ~25 apps, all composing panels by hand:

| Hand-rolled recipe | Copies |
|---|---|
| Collapsible rail = `bindShowA/B` + toggle + ad-hoc storage key; width persists, **visibility persists in only 2 of 7** | spin, surf, filer, viewer, text, scribe, machines |
| Titled panel header band | 4 spellings: burst `sectionHead()`, buzz "In Room", scribe `SectionHeader().divider()`, machines `Panel.headerBand()` |
| `TabbedPane` as a rail header with panes re-parented by hand (`.pane()` only wires `bindVisible`) | viewer, spin, help, settings-yorenet |
| Fixed-width slot minus 1px as a SplitView pane, comment re-derived each time | help, viewer, beacon, omnia, glyphs, surf |
| `.grow().minW(0)/.minH(0)` after every SplitView | all 34 |
| `ListDetail` overridden to `px` + `fixedPane:"b"` + `detailBg:"none"`; its own default used by nobody | internals ×4, machines |

Panels-as-separate-windows exists once (Amp, via `dockTo`/`dockSide` and
`js/window-manager/cluster.ts`). It is window-to-window edge snapping, not
in-window docking, and the window-mechanics spec already calls it "464 lines
of untested geometry whose only visible consumer is Amp". **DockLayout does not
build on it and does not touch it.**

## Locked decisions

- **The layout is a value.** A pure tree + pure operations, bun-tested, with no
  widget in sight. The widget renders the value and emits intents; it never
  owns arrangement state the app can't read, serialize, or replace.
- **One center, never dockable.** The document/content area is fixed (VS's
  document well). Panels dock around it. What goes *in* the center is the
  app's business — typically a `DocumentTabs` (below).
- **Document tabs are a sibling widget, not part of the layout value.** Which
  tabs are open is app/document state; where panels sit is a user preference.
  They persist differently, so they don't share a blob.
- **Panels are declared, not discovered.** A registry of `{ id, title, icon,
  content }`; the tree refers to ids only. Unknown ids in a persisted layout
  are dropped; registered panels missing from it are placed per
  `defaultLayout` (so adding a panel in a later release doesn't require a
  layout reset).
- **Content is built once and re-parented, not rebuilt**, when a panel moves —
  a CodeEditor or canvas must survive a re-dock with its state. `content()` is
  called lazily on first show; hidden panels stay parked (the park pattern).
- **Persistence through the existing seam**
  (`sdk/platform/renderer/persistent-storage.ts`, the one SplitView and
  DataTable use), JSON, versioned, key `yore-dock.<persistKey>`. Visibility is
  part of the layout, so the "width persists, visibility doesn't" bug class
  ends for every consumer.
- **Floating crosses the layering boundary.** `sdk/gui` cannot mount a window.
  DockLayout emits `onFloatRequest`; a helper in `js/gui-app.ts`
  (`floatDockPanel`) mounts a `utility` tool window via `mountToolkitWindow`
  and hosts the same content widget. v2 only.
- **SplitView stays the default for every ordinary app** — sidebars, rails,
  master/detail, an editor with a console or preview. DockLayout is reserved
  for IDE-class tool apps where rearranging panels is part of the work: today
  that is **Burst and Wrench, and nothing else**. gui-apps.md gets that
  sentence in the D0 PR so nobody reaches for DockLayout to build a sidebar.
  The survey's duplicated recipes are fixed for the simple apps by the
  SplitView housekeeping (roadmap I12), not by migrating them.

## No non-goals — later phases instead

Decision (Eric, 2026-09-19): nothing is out of scope; these are scheduled
after D2.

- **D4 — split document groups.** Drag a `DocumentTabs` tab to the well's edge
  for side-by-side groups, reusing the compass + `hitTest`.
- **D5 — named layouts.** Save / switch / delete (Window ▸ Layouts); per-mode
  layouts (D1) are the mechanism, this is the UI.
- **D6 — cross-window panel dragging** between windows of the same app, by
  extending float (D2) with adoption (the `reorderable` shared-mime pattern).

Dropped (decided 2026-09-19): multi-file tabbed windows. A Wrench project is
one `.wrench` file, so nothing needs them, and Text/Scribe stay
one-file-per-window.

## Layout model — `sdk/gui/dock-layout-model.ts` (pure, bun-tested)

```ts
type DockNode =
  | { kind: "split"; axis: "x" | "y"; children: DockNode[]; sizes: number[] }  // sizes: px for edge groups, fr for the branch holding center
  | { kind: "tabs"; panels: string[]; active: string }
  | { kind: "center" };

interface DockLayoutValue {
  version: 1;
  root: DockNode;                                      // contains exactly one "center"
  hidden: string[];                                    // closed panels (reopen restores last position)
  lastPosition: Record<string, DockAnchor>;            // where a hidden panel returns to
  autoHide: Record<"left" | "right" | "top" | "bottom", string[]>;  // v2
  floating: { panel: string; x: number; y: number; width: number; height: number }[];  // v2
}

type DropTarget =
  | { kind: "edge"; side: Side }                       // outer edge of the whole layout
  | { kind: "group"; groupPath: number[]; zone: Side | "center" }  // relative to a tab group
  | { kind: "centerEdge"; side: Side };                // adjacent to the center well
```

Operations (all `(value, …) => value`, identity-preserving for untouched
subtrees so retained widgets survive):

- `dockPanel(v, panelId, target)`, `closePanel`, `showPanel` (uses
  `lastPosition`, falls back to `defaultLayout`), `activatePanel`,
  `resizeSplit(path, sizes)`, `reorderTab(groupPath, panelId, index)`.
- `normalize(v)` — collapse single-child splits, merge same-axis nested
  splits, drop empty tab groups, clamp sizes to min, guarantee exactly one
  center. Every other op ends with it.
- `reconcile(v, registeredIds, defaultLayout)` — drop unknown, place missing.
- `serialize` / `parse` (version-checked; a bad blob → `defaultLayout`, never a
  throw at mount).
- `hitTest(rects, x, y)` → `DropTarget | null` — guide-compass geometry over
  measured group rects, pure.
- v2: `pinPanel`/`unpinPanel` (auto-hide), `floatPanel`/`dockFloating`.

## Widget — `sdk/gui/widgets/dock-layout.ts`

```ts
interface DockPanelSpec {
  id: string; title: string; icon?: string;
  content: () => Widget;
  closable?: boolean;          // default true
  minWidth?: number; minHeight?: number;
  headerTools?: () => Widget[]; // trailing header buttons (burst's layer tools)
}

new DockLayout({ persistKey?, defaultLayout: DockLayoutValue })
  .panel(spec) .center(widget)
  .bindLayout(sig?)                 // optional: app owns the value (per-mode layouts)
  .onLayoutChange(fn)
  .onFloatRequest(fn)               // v2
// commands
  .show(id) .close(id) .toggle(id) .activate(id) .reset()
  .isVisible(id): ReadSignal<boolean>   // drives View-menu checkmarks / StatusToggle
  .viewMenuItems(): MenuItem[]          // ready-made "View ▸ panels + Reset Layout"
```

- Rendering: recursive — `split` → the existing `SplitView` divider mechanics
  generalized to N children (extract the drag/keyboard/ARIA separator from
  `split-view.ts` into a shared internal, don't fork it; convert to
  `sdk/gui/drag-math.ts` while there); `tabs` → a **`DockPanelFrame`**. **Tabs sit on
  top** (decided 2026-09-19): a lone panel shows a header band (icon, title,
  `headerTools`, close — one band, replacing the four spellings); with >1
  panel the band becomes a top tab strip built on `reorderable`/`reorderItem`,
  the active tab carrying the `headerTools` + close. Dock tabs use the
  `subtle` face so they don't read as the center's document tabs.
- Drag: header/tab `onPointerStream({ capture: true })`; past a 4px threshold
  the panel lifts (ghost outline), the compass appears over the hovered group
  plus four outer-edge guides, the candidate drop rect is tinted
  (`accentColor`), `Escape` cancels. One `dockPanel` at release.
- **Guide overlay needs a z-band.** `Surface` takes no band today and its
  placement is renderer-decided. Add a `dockGuide` band between `alwaysOnTop`
  (700) and `modal` (800) in `sdk/gui/floating-layer.ts` and the renderer —
  and collapse the three duplicate band tables (`floating-layer.ts`,
  `js/window-manager/index.ts`, `window-frame-renderer.ts`) into the one source
  while touching it. In v1 the overlay can stay *inside* the window (an
  `absolute().inset(0).noPointer()` layer over the DockLayout), which needs no
  band at all; the band is required only once floating lands. **v1 takes the
  in-window route.**
- Keyboard/a11y: dividers keep `role="separator"` + arrow keys; tab strips are
  `tablist`s; header close is a button; `mod+F6`-style pane cycling is left to
  the app's keymap via `.activate(id)`.
- Public signatures are DOM-free values (`check-public-toolkit-api`);
  `DockLayout` and `DockPanelFrame` are named in `.claude/rules/gui-apps.md`
  in the same change (`check-widget-docs`).

## `DocumentTabs` — `sdk/gui/widgets/document-tabs.ts`

A dynamic tab well for the center: strip + hosted panes (unlike `TabbedPane`,
which is a fixed option strip that does not host its panes).

```ts
interface DocumentTab { id: string; title: string; icon?: string;
                        dirty?: boolean; closable?: boolean; tooltip?: string }

new DocumentTabs<T extends DocumentTab>()
  .bindTabs(sig /* T[] — app-owned, identity-retained */) .bindActive(sig /* id | null */)
  .content((tab: T) => Widget)          // built once per tab id, parked when inactive
  .onClose(fn /* id → app decides (may prompt) */) .onReorder(fn) .onAdopt(fn?, mime?)
  .onContextMenu(fn) .trailing(widget?) // e.g. Terminal's "+" button
  .emptyState(widget)
```

- Strip is built on the existing `reorderable`/`reorderItem`/`applyReorder`
  primitives (so cross-window adoption via a shared mime keeps working);
  middle-click closes; overflow collapses into a chevron `openMenu` list;
  `tablist`/`tab`/`tabpanel` roles; `mod+w` / `ctrl+tab` are the app's keymap
  calling its own store, not baked in.
- The widget never removes a tab itself: `onClose` is a request (the
  `CardTable` contract again), so dirty-close prompts stay app policy.
- Inactive panes are hidden, not disposed; a tab's content disposes when its
  id leaves the list.
- **First consumer in the same PR: Terminal**, whose tab bar
  (`js/apps/terminal/view.ts:78-127`, `store.ts:72-81`) is a hand-rolled
  instance of exactly this, including cross-window adoption. Pure refactor,
  reference-render parity required.
- Split groups arrive in D4.

## Phases

**T0 — `DocumentTabs` + Terminal.** Independent of D0; can land before, after,
or in parallel. Wrench F1 needs both.


**D0 — DockLayout v1 + Burst.** Model + tests; widget (splits, tab groups,
drag with in-window compass, close/show, persist, reset, `viewMenuItems`);
gui-apps.md entries + the SplitView-is-the-default rule. **First consumer in
the same PR: Burst** — **Properties and Layers** become panels; the 76px tool
strip **stays fixed chrome** beside the canvas inside the center (decided
2026-09-19); `panels.ts`'s `sectionHead()` is deleted in favor of
`DockPanelFrame`; the default layout reproduces today's arrangement so the
before/after screenshot matches at rest. Wrench then builds on it (Toolbox,
Properties, Output, later Project/Immediate as closable panels).

**D1 — auto-hide + per-mode layouts.** Pin/unpin to edge strips with slide-out
on hover/click; `bindLayout` so an app swaps layouts by mode (Wrench: Output
surfaces on Run and the design layout returns on Stop).

**D2 — floating tool windows.** `dockGuide` z-band + band-table unification;
`floatDockPanel` in `js/gui-app.ts`; drag out to float, drag back to dock,
floating geometry in the layout value; floats close with their owner window.

**SplitView housekeeping (roadmap I12 — how the simple apps benefit; not gated on any of this):** SplitView self-grow
default; the "slot −1px" trick baked into SplitView; `TabbedPane` hosting its
panes; SplitView persisting visibility; `ListDetail` defaults matching its
callers.

## Acceptance matrix

| Area | Check | How |
|---|---|---|
| Model | every op + `normalize` invariants (one center, no empty groups, no single-child splits); fuzz: random op sequences never violate invariants | `bun test` |
| Model | `parse` of corrupt/old blobs → default; `reconcile` adds new panels, drops unknown | `bun test` |
| Hit test | compass zones + outer edges over synthetic rects | `bun test` |
| Drag | each of 5 compass zones + 4 outer edges produces the expected tree; Escape cancels; sub-threshold press is a click | agent-browser |
| Retention | a panel's content keeps state across re-dock (scroll position, CodeEditor caret, canvas pixels) | agent-browser |
| Persistence | arrangement + closed panels + sizes survive reload; Reset restores default | agent-browser |
| DocumentTabs | reorder, close request, middle-click, overflow menu, pane state retained across switches; Terminal cross-window tab adoption still works; Terminal reference-render parity | agent-browser |
| Burst parity | default layout vs `origin/main` reference render, light + dark | agent-browser diff, eyeballed |
| Compositor | drag ghost + guides repaint under html-in-canvas hosts (see memory: `--enable-features=CanvasDrawElement`, Vite server) | agent-browser |
| HiDPI | guides and drop rects align at `--force-device-scale-factor=2` | agent-browser |
| Hygiene | zero `pageerror`; no leaked widgets after 50 re-docks | agent-browser `eval` |

## Mechanical verification

```sh
bun run lint && bun run format:check && bun run typecheck && bun test
git worktree add /tmp/pc-ref origin/main && (cd /tmp/pc-ref && python3 dev-server.py 8001) &
python3 dev-server.py 8000
bunx agent-browser --args "--no-sandbox" open "http://localhost:8000/?user=Eric&saver=0&welcome=0"
```

## Definition of done (per phase)

Four gates green; acceptance rows verified in a real browser with screenshots
read, uploaded to R2, linked in the PR; before/after for Burst; gui-apps.md
updated; session blog post in the same PR; gaps stated plainly.
