# DocumentLayout Phase 2 — Single-Window Grid — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `DocumentLayout`: a public toolkit widget whose document tabs can be split vertically and horizontally into tab groups inside one window, by dragging or from a tab menu, and move Wrench onto it.

**Architecture:** A pure grid model (`document-layout-model.ts`) on Phase 1's `split-tree.ts` (all weight splits) owns arrangement, focus, region hit-testing and drop previews. An internal `DocumentGroupFrame` renders one group's strip and pane area; the strip's row recipe is shared with the existing public `DocumentTabs` through `document-tab-row.ts`, so Terminal (still on `DocumentTabs` until Phase 3) keeps its exact look. `DocumentLayout` renders the grid through `split-shell.ts`, keeps every pane in a permanent host keyed by tab id, and runs one pointer-capture drag with a region overlay.

**Tech Stack:** TypeScript strict, `sdk/gui` retained toolkit, `bun test` + `RecordingRenderer`, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-01-document-layout-design.md` (Phase 2 of "Phasing"; "The grid value", "Region hit-test", "The widget", "The drag", Wrench under "App changes").

**Plan-writing ruling:** the planner and the executor are the same session, so this plan gives every test in full (the behavioural contract) and every public signature, but not the implementation bodies; those are written under TDD against these tests. Phase 1's plan shows the house style for the bodies.

## Global Constraints

- `document-layout-model.ts` imports only `split-tree.ts`; it loads headless under `bun test`.
- New modules live under `sdk/gui/internal/`; only `DocumentLayout`, its option/handler types and `DocumentTab` are exported from `sdk/gui/toolkit.ts`.
- No DOM, CSS strings, selectors or native types in any of it (`bun run typecheck` runs the no-DOM gates).
- The unsplit look of a document well must not change: Wrench's single-group `DocumentLayout` and Terminal's `DocumentTabs` render pixel-identical to `main`.
- Colours from token helpers only; icons are `px-` names.
- Gates: `bun run lint`, `bun run format:check`, `bun run typecheck`, targeted `bun test`. No full local `bun test`.
- Stage files by path; commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `DocumentLayout` is added to `sdk/wren/gen/g1-deferred.ts` (not exposed to Wren).
- Debug flag: `localStorage["yore.docLayout.dragDebug"]="1"` → `[doc-layout-drag]` lines.

## Review Focus

1. Closing the active tab of a split group must activate a neighbour **in that group**, not jump focus to another group (Wrench's store used to pick a flat-list neighbour). Pinned in Task 4 (Wrench store) and Task 3 (layout writes back its own choice).
2. A pane must be the same widget instance before and after it moves between groups (split, join, drag) — never rebuilt — and must be disposed exactly once when its tab leaves the list. Pinned in Task 3.
3. The last tab leaving a group removes the group and gives its space to its neighbour; the last tab of the whole layout leaves one empty group showing the empty state. Pinned in Task 1 and Task 3.
4. A drag that never passes the 4px threshold is a click (activates, no move); Escape mid-drag changes nothing. Pinned in Task 3 (threshold) and the browser pass in Task 5 (Escape).
5. A tab id the app adds while a split exists lands in the **focused** group and becomes active there. Pinned in Task 1.

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `sdk/gui/internal/document-layout-model.ts` | Create | Grid value, operations, neighbours, region hit-test, preview rects, invariants. |
| `sdk/gui/internal/document-layout-model.test.ts` | Create | Headless tests. |
| `sdk/gui/internal/widgets/document-tab-row.ts` | Create | The shared tab-row recipe (title, icon, dirty dot, close button, middle-click close). |
| `sdk/gui/internal/widgets/document-tabs.ts` | Modify | Build rows through `document-tab-row.ts` (no visual change). |
| `sdk/gui/internal/widgets/document-group-frame.ts` | Create | One group: strip (rows + overflow + trailing slot) and pane area; reports grip samples. |
| `sdk/gui/internal/widgets/document-layout.ts` | Create | The public widget. |
| `sdk/gui/internal/widgets/document-layout.test.ts` | Create | Recording-renderer tests. |
| `sdk/gui/toolkit.ts` | Modify | Export `DocumentLayout` and its types. |
| `sdk/wren/gen/g1-deferred.ts` | Modify | Defer `DocumentLayout`. |
| `apps/wrench/view.ts` | Modify | `DocumentTabs` → `DocumentLayout`; drop `onReorder`. |
| `apps/wrench/project-store.ts` (+ test) | Modify | `closeTab` no longer picks a flat neighbour; `reorderTabs` removed. |
| `apps/wrench/store.ts` (+ test) | Modify | `split-right` key command (`mod+\`). |
| `blog/…` | Modify | Extend this session's post (one post per session). |

---

### Task 1: The grid model

**Files:** Create `sdk/gui/internal/document-layout-model.ts`, `sdk/gui/internal/document-layout-model.test.ts`.

**Interfaces — Produces:**

```ts
export interface DocGroup { readonly kind: "group"; readonly id: string; readonly tabs: readonly string[]; readonly active: string | null }
export type DocTree = SplitTree<DocGroup>;
export type DocSplit = SplitNode<DocGroup>;
export interface DocumentLayoutValue { readonly version: 1; readonly root: DocTree; readonly focusedGroup: string }
export type DocSide = SplitSide;
export type DocDirection = "left" | "right" | "up" | "down";
export type DocDropTarget =
  | { readonly kind: "strip"; readonly group: string; readonly index: number }
  | { readonly kind: "join"; readonly group: string }
  | { readonly kind: "split"; readonly group: string; readonly side: DocSide };
export interface DocRect { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
export interface DocGroupRects { readonly group: string; readonly strip: DocRect; readonly pane: DocRect; readonly tabs: readonly { readonly id: string; readonly rect: DocRect }[] }
export const DOC_SIZE_POLICY: SplitSizePolicy<DocGroup>; // { flexes: () => false, minPx: 80, minWeight: 0.05 }
export const DOC_SPLIT_BAND = 0.3;
export function documentLayout(tabs?: readonly string[]): DocumentLayoutValue;
export function normalize(value: DocumentLayoutValue): DocumentLayoutValue;
export function groupsIn(root: DocTree): DocGroup[];               // depth-first
export function groupOf(value: DocumentLayoutValue, tab: string): DocGroup | null;
export function findGroup(value: DocumentLayoutValue, id: string): DocGroup | null;
export function focusedGroup(value: DocumentLayoutValue): DocGroup;
export function tabsIn(value: DocumentLayoutValue): string[];       // depth-first
export function reconcile(value: DocumentLayoutValue, tabs: readonly string[]): DocumentLayoutValue;
export function activateTab(value: DocumentLayoutValue, tab: string): DocumentLayoutValue;
export function focusGroup(value: DocumentLayoutValue, group: string): DocumentLayoutValue;
export function removeTab(value: DocumentLayoutValue, tab: string): DocumentLayoutValue;
export function moveTab(value: DocumentLayoutValue, tab: string, target: DocDropTarget): DocumentLayoutValue;
export function insertTab(value: DocumentLayoutValue, tab: string, target: DocDropTarget): DocumentLayoutValue;
export function splitTab(value: DocumentLayoutValue, tab: string, side: DocSide): DocumentLayoutValue;
export function neighbourGroup(value: DocumentLayoutValue, group: string, direction: DocDirection): DocGroup | null;
export function resizeAt(value: DocumentLayoutValue, path: SplitPath, sizes: readonly number[]): DocumentLayoutValue;
export function regionAt(rects: readonly DocGroupRects[], x: number, y: number): DocDropTarget | null;
export function previewRect(rects: readonly DocGroupRects[], target: DocDropTarget): DocRect | null;
export function violations(value: DocumentLayoutValue): string[];
```

Rules the tests pin (write the implementation to them):
- Group ids are `g<n>`; a new group takes `g<max existing n + 1>`.
- `normalize`: tabs de-duplicated tree-wide (first occurrence wins); `active` must be in `tabs` (else the first tab, else null); empty groups are removed except a lone root group; splits go through `normalizeSplit(…, DOC_SIZE_POLICY)`; a missing `focusedGroup` becomes the first group; returns the same object when nothing changed.
- `removeTab`: when the tab was its group's active one, the next tab to its right becomes active (else the one to its left). When the group empties and was focused, focus moves to `neighbourGroup` in the order left, up, right, down — i.e. the nearest earlier sibling's nearest group, else the next sibling's.
- `moveTab` to a `strip` target in the tab's own group is a reorder; `index` counts the strip as displayed (including the moved tab). Every `moveTab` activates the tab and focuses its destination group.
- `split` on the tab's own lone group is a no-op (returns the same value). A split inserts a new group beside the target group with equal weights to the target.
- `insertTab` is `moveTab` for a tab not in the layout (a tab arriving from elsewhere).
- `regionAt`: strip rects win; then pane rects: the side whose normalized distance is smallest and `< DOC_SPLIT_BAND` is a split, else join.

- [ ] **Step 1: Write the failing tests** — create `sdk/gui/internal/document-layout-model.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import {
  DOC_SPLIT_BAND,
  activateTab,
  documentLayout,
  findGroup,
  focusGroup,
  focusedGroup,
  groupOf,
  groupsIn,
  insertTab,
  moveTab,
  neighbourGroup,
  normalize,
  previewRect,
  reconcile,
  regionAt,
  removeTab,
  resizeAt,
  splitTab,
  tabsIn,
  violations,
  type DocGroupRects,
  type DocTree,
  type DocumentLayoutValue,
} from "./document-layout-model.ts";

/** A compact picture of the grid: groups as "id:tab,tab*" (* marks active),
 *  splits as { x: [...] } / { y: [...] }. */
function shape(node: DocTree): unknown {
  if (node.kind === "split") return { [node.axis]: node.children.map(shape) };
  return `${node.id}:${node.tabs.map((t) => (t === node.active ? `${t}*` : t)).join(",")}`;
}

function ok(value: DocumentLayoutValue): DocumentLayoutValue {
  expect(violations(value)).toEqual([]);
  return value;
}

/** a,b in g1 | c in g2 (split right of g1), focus g2. */
function twoGroups(): DocumentLayoutValue {
  return ok(splitTab(documentLayout(["a", "b", "c"]), "c", "right"));
}

describe("construction and invariants", () => {
  test("a new layout is one focused group with the first tab active", () => {
    const v = ok(documentLayout(["a", "b"]));
    expect(shape(v.root)).toBe("g1:a*,b");
    expect(v.focusedGroup).toBe("g1");
  });

  test("an empty layout keeps one empty group", () => {
    const v = ok(documentLayout());
    expect(shape(v.root)).toBe("g1:");
    expect(focusedGroup(v).active).toBeNull();
  });

  test("normalize removes duplicates, empty groups and stale focus; keeps identity when clean", () => {
    const clean = documentLayout(["a"]);
    expect(normalize(clean)).toBe(clean);
    const messy: DocumentLayoutValue = {
      version: 1,
      focusedGroup: "g9",
      root: {
        kind: "split",
        axis: "x",
        sizes: [1, 1, 1],
        children: [
          { kind: "group", id: "g1", tabs: ["a", "b"], active: "z" },
          { kind: "group", id: "g2", tabs: [], active: null },
          { kind: "group", id: "g3", tabs: ["b", "c"], active: "b" },
        ],
      },
    };
    const v = ok(normalize(messy));
    expect(shape(v.root)).toEqual({ x: ["g1:a*,b", "g3:c*"] });
    expect(v.focusedGroup).toBe("g1");
  });

  test("violations reports a duplicate tab and a bad focus", () => {
    const bad: DocumentLayoutValue = {
      version: 1,
      focusedGroup: "nope",
      root: {
        kind: "split",
        axis: "x",
        sizes: [1, 1],
        children: [
          { kind: "group", id: "g1", tabs: ["a"], active: "a" },
          { kind: "group", id: "g2", tabs: ["a"], active: "a" },
        ],
      },
    };
    expect(violations(bad)).toEqual(["tab a appears twice", "focused group nope is not in the tree"]);
  });
});

describe("reconcile", () => {
  test("drops tabs the app no longer lists and appends new ones to the focused group", () => {
    const v = ok(reconcile(twoGroups(), ["a", "c", "d", "e"]));
    expect(shape(v.root)).toEqual({ x: ["g1:a*", "g2:c,d,e*"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("an unchanged tab set returns the same value", () => {
    const v = twoGroups();
    expect(reconcile(v, ["c", "a", "b"])).toBe(v);
  });

  test("removing every tab of a group collapses it", () => {
    const v = ok(reconcile(twoGroups(), ["a", "b"]));
    expect(shape(v.root)).toBe("g1:a,b*");
    expect(v.focusedGroup).toBe("g1");
  });
});

describe("activation and focus", () => {
  test("activateTab activates in place and focuses that tab's group", () => {
    const v = ok(activateTab(twoGroups(), "b"));
    expect(shape(v.root)).toEqual({ x: ["g1:a,b*", "g2:c*"] });
    expect(v.focusedGroup).toBe("g1");
  });

  test("activateTab of an unknown tab, and focusGroup of an unknown group, change nothing", () => {
    const v = twoGroups();
    expect(activateTab(v, "zz")).toBe(v);
    expect(focusGroup(v, "g7")).toBe(v);
  });

  test("lookups", () => {
    const v = twoGroups();
    expect(groupOf(v, "b")?.id).toBe("g1");
    expect(findGroup(v, "g2")?.tabs).toEqual(["c"]);
    expect(tabsIn(v)).toEqual(["a", "b", "c"]);
    expect(groupsIn(v.root).map((g) => g.id)).toEqual(["g1", "g2"]);
  });
});

describe("removeTab", () => {
  test("closing the active tab activates the next one in the same group", () => {
    let v = ok(activateTab(documentLayout(["a", "b", "c"]), "b"));
    v = ok(removeTab(v, "b"));
    expect(shape(v.root)).toBe("g1:a,c*");
    v = ok(removeTab(v, "c"));
    expect(shape(v.root)).toBe("g1:a*");
  });

  test("closing the last tab of the focused group moves focus to its neighbour", () => {
    const v = ok(removeTab(twoGroups(), "c"));
    expect(shape(v.root)).toBe("g1:a*,b");
    expect(v.focusedGroup).toBe("g1");
  });

  test("closing a tab in an unfocused group keeps focus where it is", () => {
    const v = ok(removeTab(twoGroups(), "a"));
    expect(shape(v.root)).toEqual({ x: ["g1:b*", "g2:c*"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("closing the very last tab leaves one empty group", () => {
    const v = ok(removeTab(documentLayout(["a"]), "a"));
    expect(shape(v.root)).toBe("g1:");
  });
});

describe("moveTab", () => {
  test("a strip drop in the same group reorders, counting the strip as displayed", () => {
    const base = documentLayout(["a", "b", "c"]);
    expect(shape(ok(moveTab(base, "a", { kind: "strip", group: "g1", index: 3 })).root)).toBe(
      "g1:b,c,a*",
    );
    expect(shape(ok(moveTab(base, "c", { kind: "strip", group: "g1", index: 0 })).root)).toBe(
      "g1:c*,a,b",
    );
    expect(shape(ok(moveTab(base, "a", { kind: "strip", group: "g1", index: 2 })).root)).toBe(
      "g1:b,a*,c",
    );
  });

  test("a strip drop into another group inserts there, activates and focuses it", () => {
    const v = ok(moveTab(twoGroups(), "a", { kind: "strip", group: "g2", index: 0 }));
    expect(shape(v.root)).toEqual({ x: ["g1:b*", "g2:a*,c"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("a join appends; moving a group's last tab away collapses the group", () => {
    const v = ok(moveTab(twoGroups(), "c", { kind: "join", group: "g1" }));
    expect(shape(v.root)).toBe("g1:a,b,c*");
    expect(v.focusedGroup).toBe("g1");
  });

  test("a split puts the tab in a new group beside the target with equal weight", () => {
    const v = ok(moveTab(twoGroups(), "a", { kind: "split", group: "g2", side: "bottom" }));
    expect(shape(v.root)).toEqual({ x: ["g1:b*", { y: ["g2:c*", "g3:a*"] }] });
    expect(v.focusedGroup).toBe("g3");
    const right = v.root.kind === "split" ? v.root.children[1] : null;
    expect(right?.kind === "split" ? right.sizes : null).toEqual([1, 1]);
  });

  test("a same-axis split merges into the parent split", () => {
    const v = ok(moveTab(twoGroups(), "b", { kind: "split", group: "g2", side: "right" }));
    expect(shape(v.root)).toEqual({ x: ["g1:a*", "g2:c*", "g3:b*"] });
  });

  test("splitting a tab off its own lone group is a no-op", () => {
    const v = twoGroups();
    expect(moveTab(v, "c", { kind: "split", group: "g2", side: "left" })).toBe(v);
  });

  test("insertTab places a tab the layout did not have", () => {
    const v = ok(insertTab(twoGroups(), "z", { kind: "strip", group: "g1", index: 1 }));
    expect(shape(v.root)).toEqual({ x: ["g1:a,z*,b", "g2:c*"] });
    expect(v.focusedGroup).toBe("g1");
  });

  test("moving an unknown tab, or to an unknown group, changes nothing", () => {
    const v = twoGroups();
    expect(moveTab(v, "zz", { kind: "join", group: "g1" })).toBe(v);
    expect(moveTab(v, "a", { kind: "join", group: "g8" })).toBe(v);
  });
});

describe("splitTab and neighbours", () => {
  test("splitTab moves the tab into a new group on that side", () => {
    const v = ok(splitTab(documentLayout(["a", "b"]), "b", "top"));
    expect(shape(v.root)).toEqual({ y: ["g2:b*", "g1:a*"] });
    expect(v.focusedGroup).toBe("g2");
  });

  test("splitTab of a group's only tab is a no-op", () => {
    const v = documentLayout(["a"]);
    expect(splitTab(v, "a", "right")).toBe(v);
  });

  test("neighbourGroup walks the tree by direction", () => {
    // g1 | (g2 over g3)
    const v = ok(moveTab(twoGroups(), "a", { kind: "split", group: "g2", side: "bottom" }));
    expect(neighbourGroup(v, "g1", "right")?.id).toBe("g2");
    expect(neighbourGroup(v, "g3", "left")?.id).toBe("g1");
    expect(neighbourGroup(v, "g3", "up")?.id).toBe("g2");
    expect(neighbourGroup(v, "g2", "down")?.id).toBe("g3");
    expect(neighbourGroup(v, "g1", "left")).toBeNull();
    expect(neighbourGroup(v, "g2", "up")).toBeNull();
  });

  test("resizeAt sets a split's weights and refuses bad input", () => {
    const v = twoGroups();
    const resized = ok(resizeAt(v, [], [3, 1]));
    expect(resized.root.kind === "split" ? resized.root.sizes : null).toEqual([3, 1]);
    expect(resizeAt(v, [], [1])).toBe(v);
  });
});

describe("regions", () => {
  // Two groups side by side, each 400×300 with a 24px strip on top.
  const rects: DocGroupRects[] = [
    {
      group: "g1",
      strip: { left: 0, top: 0, width: 400, height: 24 },
      pane: { left: 0, top: 24, width: 400, height: 276 },
      tabs: [
        { id: "a", rect: { left: 0, top: 0, width: 80, height: 24 } },
        { id: "b", rect: { left: 80, top: 0, width: 80, height: 24 } },
      ],
    },
    {
      group: "g2",
      strip: { left: 400, top: 0, width: 400, height: 24 },
      pane: { left: 400, top: 24, width: 400, height: 276 },
      tabs: [{ id: "c", rect: { left: 400, top: 0, width: 80, height: 24 } }],
    },
  ];

  test("a strip point inserts by tab halves; past the last tab appends", () => {
    expect(regionAt(rects, 30, 10)).toEqual({ kind: "strip", group: "g1", index: 0 });
    expect(regionAt(rects, 50, 10)).toEqual({ kind: "strip", group: "g1", index: 1 });
    expect(regionAt(rects, 150, 10)).toEqual({ kind: "strip", group: "g1", index: 2 });
    expect(regionAt(rects, 300, 10)).toEqual({ kind: "strip", group: "g1", index: 2 });
  });

  test("the outer band of a pane splits toward the nearest side; the middle joins", () => {
    expect(regionAt(rects, 20, 160)).toEqual({ kind: "split", group: "g1", side: "left" });
    expect(regionAt(rects, 790, 160)).toEqual({ kind: "split", group: "g2", side: "right" });
    expect(regionAt(rects, 600, 40)).toEqual({ kind: "split", group: "g2", side: "top" });
    expect(regionAt(rects, 600, 290)).toEqual({ kind: "split", group: "g2", side: "bottom" });
    expect(regionAt(rects, 600, 160)).toEqual({ kind: "join", group: "g2" });
    expect(DOC_SPLIT_BAND).toBe(0.3);
  });

  test("outside every group is no target", () => {
    expect(regionAt(rects, 900, 100)).toBeNull();
  });

  test("preview rects: half for a split, the pane for a join, a bar for a strip", () => {
    expect(previewRect(rects, { kind: "split", group: "g1", side: "left" })).toEqual({
      left: 0,
      top: 24,
      width: 200,
      height: 276,
    });
    expect(previewRect(rects, { kind: "split", group: "g2", side: "bottom" })).toEqual({
      left: 400,
      top: 162,
      width: 400,
      height: 138,
    });
    expect(previewRect(rects, { kind: "join", group: "g2" })).toEqual(rects[1]!.pane);
    expect(previewRect(rects, { kind: "strip", group: "g1", index: 1 })).toEqual({
      left: 79,
      top: 0,
      width: 2,
      height: 24,
    });
    expect(previewRect(rects, { kind: "strip", group: "g1", index: 2 })).toEqual({
      left: 159,
      top: 0,
      width: 2,
      height: 24,
    });
    expect(previewRect(rects, { kind: "join", group: "g9" })).toBeNull();
  });
});
```

- [ ] **Step 2:** `bun test sdk/gui/internal/document-layout-model.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `document-layout-model.ts` to the interface and rules above (header comment in the style of `dock-layout-model.ts`: what the value is, the size rule, headless).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** `bun run lint && bun run format:check && bun run typecheck` → exit 0.
- [ ] **Step 6:** Commit `feat(gui): document layout grid model`.

---

### Task 2: Shared tab row and the group frame

**Files:** Create `sdk/gui/internal/widgets/document-tab-row.ts`, `sdk/gui/internal/widgets/document-group-frame.ts`; modify `sdk/gui/internal/widgets/document-tabs.ts`; test additions in `sdk/gui/internal/widgets/document-layout.test.ts` (frame tests) and the existing `document-tabs.test.ts` must stay green unmodified.

**Interfaces — Produces:**

```ts
// document-tab-row.ts
export interface DocumentTabRowOptions {
  readonly active: ReadSignal<boolean>;
  /** Paint the active tab at full strength (the focused group). Default true. */
  readonly strong?: ReadSignal<boolean>;
  activate(): void;
  close(): void;
  /** Called after each title change (the strip re-measures overflow). */
  titleChanged(): void;
}
export function documentTabRow(tab: DocumentTab, options: DocumentTabRowOptions): Box;
export function readTabTitle(tab: DocumentTab): ReadSignal<string>;

// document-group-frame.ts
export interface DocumentGroupGrip { readonly phase: "down" | "move" | "up" | "cancel"; readonly tab: string; readonly pointerId: number; readonly x: number; readonly y: number }
export class DocumentGroupFrame<T extends DocumentTab = DocumentTab> extends Box {
  readonly body: Box;                        // pane area (relative, grow, input colour)
  constructor(group: string);
  bindTabs(source: ReadSignal<readonly T[]>): this;
  bindActive(source: ReadSignal<string | null>): this;
  bindStrong(source: ReadSignal<boolean>): this;
  trailing(widget: Widget | null): this;     // pinned at the strip's end (moved between frames by the layout)
  onActivate(fn: (id: string) => void): this;
  onClose(fn: (id: string) => void): this;
  onGrip(fn: (sample: DocumentGroupGrip) => void): this;
  onTabMenu(fn: (id: string, x: number, y: number) => void): this;
  onFocusRequest(fn: () => void): this;      // any press inside the frame (strip or body)
  stripRect(): DocRect; paneRect(): DocRect; tabRects(): { id: string; rect: DocRect }[];
}
```

`documentTabRow` is exactly the row `DocumentTabs#renderTab` builds today (same padding, borders, colours, icon/label/dirty dot/close button, middle-click close, Enter/Space activation), minus `reorderItem` — the caller adds it. When `strong` is false the active tab keeps its background (`inputColor()`) but its text drops to `foregroundColor(0.8)`; with a single group it is always strong, so the unsplit look is unchanged.

- [ ] **Step 1: Failing tests** — create `sdk/gui/internal/widgets/document-layout.test.ts` with the frame section (Task 3 appends the layout section):

```ts
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type { Rect, RenderResult, WidgetEvent, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { DocumentGroupFrame, type DocumentGroupGrip } from "./document-group-frame.ts";
import type { DocumentTab } from "./document-tabs.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function rect(left: number, top: number, width: number, height: number): RenderResult {
  const value: Rect = { left, top, width, height, right: left + width, bottom: top + height };
  return { type: "rect", rect: value };
}

function pointer(
  id: WidgetId,
  phase: "down" | "move" | "up" | "cancel",
  x: number,
  y: number,
  button = 0,
): Extract<WidgetEvent, { type: "pointer" }> {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 7,
    pointerType: "mouse",
    primary: true,
    button,
    buttons: phase === "up" ? 0 : button === 1 ? 4 : 1,
    clientX: x,
    clientY: y,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 80, bottom: 24, width: 80, height: 24 },
    modifiers,
  } as Extract<WidgetEvent, { type: "pointer" }>;
}

function findAll(root: WidgetNode, match: (node: WidgetNode) => boolean): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (node: WidgetNode) => {
    if (match(node)) out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

const tabRows = (root: WidgetNode) => findAll(root, (n) => n.state.semantics.role === "tab");

test("a group frame renders a tab row per tab and reports activation and close requests", () => {
  const tabs = signal<readonly DocumentTab[]>([{ id: "a", title: "A" }, { id: "b", title: "B" }]);
  const active = signal<string | null>("a");
  const events: string[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(active)
    .onActivate((id) => events.push(`activate:${id}`))
    .onClose((id) => events.push(`close:${id}`));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  const rows = tabRows(frame);
  expect(rows.length).toBe(2);
  expect(rows[0]!.state.semantics.selected).toBe(true);
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10, 1)); // middle-click closes
  expect(events).toEqual(["close:b"]);
});

test("a frame reports grip samples from a tab and none from its close button", () => {
  const tabs = signal<readonly DocumentTab[]>([{ id: "a", title: "A" }]);
  const grips: DocumentGroupGrip[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(signal("a"))
    .onGrip((sample) => grips.push(sample));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  const row = tabRows(frame)[0]!;
  renderer.emit(pointer(row.id, "down", 10, 10));
  renderer.emit(pointer(row.id, "move", 40, 12));
  renderer.emit(pointer(row.id, "up", 40, 12));
  expect(grips.map((g) => `${g.phase}:${g.tab}:${g.x}`)).toEqual(["down:a:10", "move:a:40", "up:a:40"]);
  const close = findAll(row, (n) => n.state.semantics.label === "Close tab")[0]!;
  grips.length = 0;
  renderer.emit(pointer(close.id, "down", 70, 10));
  expect(grips).toEqual([]);
});

test("a frame measures its strip, pane and tabs", () => {
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(signal<readonly DocumentTab[]>([{ id: "a", title: "A" }]))
    .bindActive(signal("a"));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 24), rect(0, 24, 400, 276), rect(0, 0, 80, 24));
  expect(frame.stripRect()).toEqual({ left: 0, top: 0, width: 400, height: 24 });
  expect(frame.paneRect()).toEqual({ left: 0, top: 24, width: 400, height: 276 });
  expect(frame.tabRects()).toEqual([{ id: "a", rect: { left: 0, top: 0, width: 80, height: 24 } }]);
});

test("the trailing slot sits after the strip and can move to another frame", () => {
  const plus = new Box();
  const one = new DocumentGroupFrame("g1").bindTabs(signal([])).bindActive(signal(null)).trailing(plus);
  expect(one.contains(plus)).toBe(true);
  const two = new DocumentGroupFrame("g2").bindTabs(signal([])).bindActive(signal(null));
  one.trailing(null);
  two.trailing(plus);
  expect(one.contains(plus)).toBe(false);
  expect(two.contains(plus)).toBe(true);
});
```

(If `semantics.selected` is not how the kernel records `.selected(…)`, read the row's state in `document-tabs.test.ts`'s first test and assert the same field it does.)

- [ ] **Step 2:** `bun test sdk/gui/internal/widgets/document-layout.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Extract `documentTabRow` from `DocumentTabs#renderTab`/`#closeButton`; make `DocumentTabs` call it (adding `.reorderItem(tab.id)` itself). Build `DocumentGroupFrame`: the bar (strip + overflow chevron + trailing) copied from `DocumentTabs`'s constructor, rows via `documentTabRow` with pointer-capture grips (`DockPanelFrame#wireGrip` pattern; the close button is excluded because its press consumes), right-click on a row → `onTabMenu`, any pointer down in the frame → `onFocusRequest`.
- [ ] **Step 4:** `bun test sdk/gui/internal/widgets/document-layout.test.ts sdk/gui/internal/widgets/document-tabs.test.ts` → PASS (DocumentTabs's 7 tests unmodified).
- [ ] **Step 5:** gates → exit 0.
- [ ] **Step 6:** Commit `feat(gui): document group frame on a shared tab row`.

---

### Task 3: The DocumentLayout widget

**Files:** Create `sdk/gui/internal/widgets/document-layout.ts`; append to `document-layout.test.ts`; modify `sdk/gui/toolkit.ts`, `sdk/wren/gen/g1-deferred.ts`.

**Interfaces — Consumes:** Task 1's model, Task 2's frame, Phase 1's `createSplitShell`/`adoptSplitShell`/`SplitShellOptions`, `Surface` + `Z_BANDS.dockGuide`, `openContextMenu`.

**Produces:**

```ts
export interface DocumentLayoutOptions {
  /** Shared drag key (Phase 3: layouts with one key accept each other's tabs). */
  readonly key?: string;
}
export class DocumentLayout<T extends DocumentTab = DocumentTab> extends Box {
  constructor(options?: DocumentLayoutOptions);
  bindTabs(source: ReadSignal<readonly T[]>): this;
  bindActive(source: Signal<string | null>): this;
  pane(factory: (tab: T) => Widget): this;
  emptyState(widget: Widget): this;
  trailing(widget?: Widget): this;
  onClose(handler: (id: string) => void): this;
  onEmpty(handler: () => void): this;
  onActivate(handler: (id: string) => void): this;
  tabMenuItems(fn: (id: string) => readonly MenuItem[]): this;
  value(): DocumentLayoutValue;
  groups(): ReadSignal<readonly { id: string; label: string; tabs: readonly string[] }[]>;
  splitTab(id: string, side: DocSide): this;
  moveTabToGroup(id: string, group: string): this;
  moveTabToNeighbour(id: string, direction: DocDirection): this;
  focusGroup(direction: DocDirection): this;
  paneFor(id: string): Widget | null;
}
```

Behaviour:
- The layout reconciles its value against `bindTabs` on every change (`reconcile`), and against its own drag/menu/command operations.
- **Active write-back:** after any change, if the app's active signal does not name the focused group's active tab, the layout writes it. When the app writes an id the layout has, the layout `activateTab`s it (focusing its group). When the app writes null or an unknown id, the layout writes back its own focused active tab (null only when empty).
- Panes: one permanent host per tab id (`absolute().inset(0)`); content built on the tab's first showing (active in its group) under `untrack` + its own `root`, never rebuilt; host moved between frames with the two-phase build (`DockLayout#render`'s pattern: attach new shells empty, `flush()`, then move hosts); inactive panes hidden (`visibility hidden` + `pointerEvents none`, not disposed); disposed (content + root) when the id leaves `bindTabs`. `onActivate` fires after the pane shows.
- Frames are keyed by group id and reused while the group exists; splits by `adoptSplitShell` reuse. `strong` = (group is focused) || (only one group).
- `trailing` lives in the focused group's frame.
- `emptyState` shows in the lone empty group's body; `onEmpty` fires when the tab list transitions from non-empty to empty.
- Tab menu (right-click a tab): Close, Close Others (both requests), separator, Split Right, Split Down, Move to Group ▸ (other groups, "Group N" by depth-first position; plus "New Group" = split right) — then the app's `tabMenuItems(id)` rows after a separator.
- Drag: grip `down` arms; a move ≥ 4px lifts. While dragging: measure every frame (`stripRect`/`paneRect`/`tabRects`), `regionAt`, paint a body-level `Surface` (`Z_BANDS.dockGuide`, `noPointer`) with the `previewRect` tint (`accentColor(0.22)` fill, `accentColor(0.7)` border) and a ghost label (the tab title) offset 12px from the pointer. `up` applies `moveTab`. Escape (keyboard broker, `transient` tier) or `cancel` drops it. A grip `up` before lifting is a click (the row's own `onClick` activates).
- `dragDebug` lines: `arm`, `lift`, `target <json>`, `drop <json>`, `cancel`.

- [ ] **Step 1: Failing tests** — append to `document-layout.test.ts`:

```ts
import { DocumentLayout } from "./document-layout.ts";
import { type DocTree } from "../document-layout-model.ts";

interface Doc extends DocumentTab {
  readonly id: string;
  readonly title: string;
}
const doc = (id: string): Doc => ({ id, title: id.toUpperCase() });

function shapeOf(node: DocTree): unknown {
  if (node.kind === "split") return { [node.axis]: node.children.map(shapeOf) };
  return `${node.id}:${node.tabs.map((t) => (t === node.active ? `${t}*` : t)).join(",")}`;
}

function setup(ids: string[]) {
  const list = signal<readonly Doc[]>(ids.map(doc));
  const active = signal<string | null>(ids[0] ?? null);
  const built: string[] = [];
  const panes = new Map<string, Box>();
  const closes: string[] = [];
  const layout = new DocumentLayout<Doc>()
    .bindTabs(list)
    .bindActive(active)
    .pane((tab) => {
      built.push(tab.id);
      const pane = new Box();
      panes.set(tab.id, pane);
      return pane;
    })
    .onClose((id) => closes.push(id));
  const renderer = new RecordingRenderer();
  layout.mount(renderer, "root");
  return { list, active, built, panes, closes, layout, renderer };
}

test("an unsplit layout shows one frame and builds only the active pane", () => {
  const { layout, built } = setup(["a", "b"]);
  expect(shapeOf(layout.value().root)).toBe("g1:a*,b");
  expect(findAll(layout, (n) => n instanceof DocumentGroupFrame).length).toBe(1);
  expect(built).toEqual(["a"]);
});

test("splitting moves the live pane — the same widget — into the new group", () => {
  const { layout, active, panes, built } = setup(["a", "b"]);
  active.set("b");
  const paneB = panes.get("b")!;
  layout.splitTab("b", "right");
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:b*"] });
  expect(findAll(layout, (n) => n instanceof DocumentGroupFrame).length).toBe(2);
  expect(layout.paneFor("b")!.contains(paneB) || layout.paneFor("b") === paneB).toBe(true);
  expect(paneB.lifecycle).toBe("mounted");
  expect(built).toEqual(["a", "b"]);
  expect(active.get()).toBe("b");
});

test("activating writes the app signal; the app writing an id focuses its group", () => {
  const { layout, active } = setup(["a", "b", "c"]);
  layout.splitTab("c", "right");
  expect(active.get()).toBe("c");
  active.set("a");
  expect(layout.value().focusedGroup).toBe("g1");
  expect(active.get()).toBe("a");
});

test("closing the active tab of a split group activates its group neighbour", () => {
  const { layout, active, list } = setup(["a", "b", "c", "d"]);
  layout.splitTab("c", "right");
  layout.moveTabToGroup("d", "g2");
  // g1: a,b | g2: c,d* (focused)
  active.set(null); // the app forgot which tab it had
  expect(active.get()).toBe("d");
  list.set(list.get().filter((t) => t.id !== "d"));
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*,b", "g2:c*"] });
  expect(active.get()).toBe("c");
});

test("a pane is disposed once, when its tab leaves the list", () => {
  const { list, panes, active } = setup(["a", "b"]);
  active.set("b");
  const paneB = panes.get("b")!;
  list.set([doc("a")]);
  expect(paneB.lifecycle).toBe("disposed");
});

test("the empty state shows when the last tab goes, and onEmpty fires once", () => {
  const empty = new Box();
  let emptied = 0;
  const { layout, list } = setup(["a"]);
  layout.emptyState(empty).onEmpty(() => emptied++);
  list.set([]);
  expect(shapeOf(layout.value().root)).toBe("g1:");
  expect(empty.state.layout?.hidden ?? false).toBe(false);
  expect(emptied).toBe(1);
  list.set([]);
  expect(emptied).toBe(1);
});

test("a new tab lands in the focused group and becomes active", () => {
  const { layout, list, active } = setup(["a", "b"]);
  layout.splitTab("b", "down");
  layout.focusGroup("up");
  list.set([...list.get(), doc("n")]);
  expect(shapeOf(layout.value().root)).toEqual({ y: ["g1:a,n*", "g2:b*"] });
  expect(active.get()).toBe("n");
});

test("a drag under the threshold is a click; past it, a drop on a region moves the tab", () => {
  const { layout, renderer, active } = setup(["a", "b"]);
  const rowB = tabRows(layout).find((n) => n.state.semantics.label === "B" || true)!;
  const rows = tabRows(layout);
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10));
  renderer.emit(pointer(rows[1]!.id, "move", 102, 11));
  renderer.emit(pointer(rows[1]!.id, "up", 102, 11));
  expect(shapeOf(layout.value().root)).toBe("g1:a*,b");
  // Lift and drop on the right band of the only group's pane: split right.
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10));
  renderer.commandResults.push(
    rect(0, 0, 800, 24), // strip
    rect(0, 24, 800, 576), // pane
    rect(0, 0, 80, 24), // tab a
    rect(80, 0, 80, 24), // tab b
  );
  renderer.emit(pointer(rows[1]!.id, "move", 400, 300));
  renderer.emit(pointer(rows[1]!.id, "move", 780, 300));
  renderer.emit(pointer(rows[1]!.id, "up", 780, 300));
  expect(shapeOf(layout.value().root)).toEqual({ x: ["g1:a*", "g2:b*"] });
  expect(active.get()).toBe("b");
  void rowB;
});
```

(The empty-state assertion reads the hidden flag the kernel records; if it lives elsewhere, mirror how `document-tabs.test.ts` checks `emptyState`. If the drag test's measurement order differs from the frame's `stripRect`/`paneRect`/`tabRects` call order, push the results in the order the implementation measures — the point is the drop region, not the order.)

- [ ] **Step 2:** `bun test sdk/gui/internal/widgets/document-layout.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `document-layout.ts`; export `DocumentLayout`, `DocumentLayoutOptions` from `toolkit.ts`; add `"DocumentLayout"` to `g1-deferred.ts` beside `DocumentTabs`.
- [ ] **Step 4:** `bun test sdk/gui/internal/widgets/document-layout.test.ts sdk/gui/internal/widgets/document-tabs.test.ts sdk/gui/internal/document-layout-model.test.ts` → PASS.
- [ ] **Step 5:** gates (incl. `build:wren-bindings --check` inside typecheck) → exit 0. If the bindings check reports the tree stale, run `bun run build:wren-bindings` and commit the result.
- [ ] **Step 6:** Commit `feat(gui): DocumentLayout — split document tabs in one window`.

---

### Task 4: Wrench on DocumentLayout

**Files:** Modify `apps/wrench/view.ts`, `apps/wrench/project-store.ts`, `apps/wrench/project-store.test.ts`, `apps/wrench/store.ts`, `apps/wrench/store.test.ts` (if it enumerates commands).

- [ ] **Step 1: Failing store test** — in `project-store.test.ts`, add:

```ts
test("closing the active tab leaves choosing the next one to the layout", () => {
  const store = createProjectStore(/* use the file's existing fixture constructor */);
  store.openCode(/* a module id from the fixture */);
  const closing = store.activeTab.get()!;
  store.closeTab(closing);
  expect(store.tabs.get().some((t) => t.id === closing)).toBe(false);
  expect(store.activeTab.get()).toBeNull();
});
```

Use the fixture helpers already in that file (read its first tests); replace any existing assertion that `closeTab` activates the flat-list neighbour, since that rule moves into the layout.

- [ ] **Step 2:** `bun test apps/wrench/project-store.test.ts` → the new test FAILS (store still picks a neighbour).
- [ ] **Step 3:** `closeTab`: when the closed tab was active, set `activeTab` to null; delete `reorderTabs` (interface + implementation + callers). In `view.ts`: `DocumentTabs` → `DocumentLayout` (import, the `tabs` field type in the view interface, the construction), remove `.onReorder(...)`. Add a `split-right` Wrench key command (`mod+\`) that calls `view.tabs.splitTab(activeTab, "right")` through the existing key mapper (`WRENCH_SHORTCUTS` + `wrenchKeyCommand` + its dispatch), and a View-menu row if Wrench has one listing panel commands.
- [ ] **Step 4:** `bun test apps/wrench` (targeted: `project-store.test.ts store.test.ts view.test.ts`) → PASS.
- [ ] **Step 5:** gates → exit 0.
- [ ] **Step 6:** Commit `feat(wrench): split document tabs with DocumentLayout`.

---

### Task 5: Browser verification

- [ ] Reference server on the Phase 1 head (`research/document-tabs-shared`) at 8701, branch at 8702 (unsandboxed; check ports first).
- [ ] Wrench, blank project, single group: screenshot both revisions; pixel-diff must be 0 changed (or only the clock).
- [ ] Terminal: screenshot both revisions (it is still `DocumentTabs` on the shared row) → 0 changed.
- [ ] On the branch, Wrench: open Form1's code (View Code), so two tabs exist. Drag the code tab to the right band of the pane → two groups side by side. Screenshot and read: two strips, the designer left, the code editor right, the right group's active tab strong, the left one dimmer. Click into the designer → focus moves (the Properties panel still follows the active form). Right-click the code tab → menu shows Close, Close Others, Split Right, Split Down, Move to Group ▸. Use Move to Group ▸ Group 1 → back to one group. Ctrl+\ splits again. Start a drag and press Escape → nothing moves. Close the code tab → the right group collapses.
- [ ] Screenshots attached to the PR via `gh pr create --attach` (R2 credentials are absent).

### Task 6: Blog, push, PR

- [ ] Extend `blog/2026-10-06-two-layouts-one-split.md` with a short "Phase two" section (the grid, the close-neighbour bug class the review focus names, what the drag looks like) and a screenshot — one post per session.
- [ ] Push `feat/document-layout-grid`; open a PR **based on `research/document-tabs-shared`** (stacked on #1441), noting: retarget to `main` before deleting the base branch.
