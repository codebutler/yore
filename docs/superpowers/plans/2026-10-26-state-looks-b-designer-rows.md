# Slice B — designer rows for existing toolkit properties: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wrench's Properties window can set every static look Calc sets in code: corner radius, horizontal/vertical padding, line height, no-wrap, accessible name, grid column span and grid row sizes — each also overridable on mobile.

**Architecture:** Designer rows are generated from `@wren-design` / `@wren-control rows=` tags on toolkit setters that have readers (`sdk/wren/gen/designer.ts`). This slice adds the missing readers (reporting the widget's *effective* value, recipe defaults included), tags the setters, and plumbs the two layout rows that the designer's flow layer must honour (column span on the wrapper; row sizes on the flow). Mobile overrides come for free through `canOverrideOnMobile`.

**Tech Stack:** TypeScript, the Wren bindings generator (`bun run build:wren-bindings`), bun:test, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-wrench-state-styles-design.md` (slice B).

## Global Constraints

- Every row comes from tags in the TypeScript, then `bun run build:wren-bindings`; commit `sdk/wren/generated/`, `docs/wren/SIGNATURES.md` and `docs/wren/declarations/` with the change (`bun run typecheck` runs `--check`). Never hand-edit generated files.
- Every new row needs a fluent setter (returns `this`) with a reader named `x()`, `isX()` or `getX()`.
- A reader reports the widget's **effective** value, its recipe's default included, so a Button reads padding 12/3 and a user can set an explicit 0 (Calc's keys need `padX 0`). Recipe defaults come from `recipeDefaults(recipe)` (`sdk/platform/renderer/widget-defaults.ts:962`; `sdk/gui` may import platform).
- Rows land on Box, Button and Text unless stated; a Widget-level `@wren-design` puts a row on every control, so only Accessible Name is tagged on Widget. The others are added per class via `rows=` on `@wren-control`.
- Box keeps its single all-sides **Padding** row (the flow layer, `layout.ts`/`flow-host.ts`/`design-surface.ts`/`wrap.ts`, carries one padding value). Horizontal/Vertical Padding rows go on Button and Text only. *(Plan's call; supersedes the spec's "replacing Box's single Padding row" — Calc's Box needs only all-sides padding, and replacing it means re-plumbing every flow consumer.)*
- Line height and no-wrap rows go on Text only (Button's recipe line height is in px, not a multiple). *(Plan's call; narrows the spec.)*
- The `gui/toolkit` Wren module must stay under the 6000-line budget (`sdk/wren/bindings/bindings.test.ts:126`; ~5720 today). Measure after regenerating.
- No `.wap` format change and no version bump in this slice. Wrench keeps no backwards compatibility.
- Gates: `bun run lint && bun run format:check && bun run typecheck` plus each task's named tests; never the full suite.

## Review Focus

1. A Button's Horizontal Padding row reads 12 on a fresh button; setting 0 sticks (not skipped as "unchanged") and survives save → reload.
2. Text's Line Height accepts 1.05 (not rounded to 1) and its default reads 1.2, matching what `placed()` gives every Text.
3. Column Span shows only for a child of a grid Box; switching the parent's flow to/from grid rebuilds the Properties sections; the span is visible in the designer canvas, not only at run time.
4. Grid row sizes "1 1 1 1 1" make five equal rows in the designer and the run window, and a mobile override of the row sizes shows in the mobile preview.
5. Replaying every row's default leaves `state.layout` unchanged (`widget-control.test.ts:306-317`) — no reader/setter pair writes something on replay.

---

### Task 1: Effective-value readers + Corner Radius and Padding rows

**Files:**
- Modify: `sdk/gui/internal/widgets/widget.ts` (`rounded` ~1449, `padX`/`padY` ~1194-1199)
- Modify: `sdk/gui/internal/widgets/button.ts:109`, `sdk/gui/internal/widgets/text.ts:81`, `sdk/gui/internal/widgets/box.ts:30` (`rows=`)
- Regenerate: `sdk/wren/generated/**`, `docs/wren/SIGNATURES.md`, `docs/wren/declarations/**`
- Test: `sdk/wren/runtime/controls/widget-control.test.ts`, `sdk/gui/internal/widgets/widget.test.ts` (or the file that already tests padding/radius setters)

**Interfaces:**
- Produces: `Widget.getRounded(): number`, `Widget.getPadX(): number`, `Widget.getPadY(): number` — each the authored value, else the recipe's (`recipeDefaults(this.state.paint.recipe)?.paint.radius` / `.layout.padding.left` / `.top`), else 0. `getPadX` reads the left side, `getPadY` the top.
- Row keys: `rounded` (label "Corner Radius", min 0), `padX` ("Horizontal Padding", min 0), `padY` ("Vertical Padding", min 0). Box gets `rounded`; Button and Text get all three.

- [ ] **Step 1: Write the failing tests**
  - `widget.test.ts` (or nearest): `new Button("x").getPadX()` → 12, `.getPadY()` → 3, `.getRounded()` → 0; `new Button("x").padX(0).getPadX()` → 0; `new Text("x").getPadX()` → 0.
  - `widget-control.test.ts`: a Button control built with stored `padX: 0` resolves its layout padding left/right to 0 (the row was applied, not skipped as unchanged).

- [ ] **Step 2: Run** `bun test sdk/gui/internal/widgets/widget.test.ts sdk/wren/runtime/controls/widget-control.test.ts` — Expected: FAIL (`getPadX` is not a function).

- [ ] **Step 3: Implement** the three readers and add `rounded:Corner_Radius`, `padX:Horizontal_Padding`, `padY:Vertical_Padding` to Button's and Text's `rows=` and `rounded:Corner_Radius` to Box's. If the setters need tag text for `min=0` defaults, add `@wren-design min=0` on the setter only if that does not put the row on every control — otherwise use `rows=` labels and accept no min. Run `bun run build:wren-bindings`.

- [ ] **Step 4: Run** the Step 2 tests plus `bun test sdk/wren/gen/designer.test.ts sdk/wren/bindings/bindings.test.ts` and `bun run typecheck` — Expected: PASS; note the `gui/toolkit` line count in the report.

- [ ] **Step 5: Commit** — `feat(wrench): corner radius and padding rows read the recipe's values` (stage the source files and the regenerated tree by path).

### Task 2: Accessible Name row on every control

**Files:**
- Modify: `sdk/gui/internal/widgets/widget.ts` (`ariaLabel` ~751)
- Regenerate as Task 1
- Test: `sdk/wren/runtime/controls/widget-control.test.ts`

**Interfaces:**
- Produces: `Widget.getAriaLabel(): string` (the semantics label, `""` when none); row key `ariaLabel`, label "Accessible Name", default `""`, tagged `@wren-design label=Accessible_Name` on the Widget setter.

- [ ] **Step 1: Write the failing test**: every placeable control type (the file already iterates them) has an `ariaLabel` row; a Button control with stored `ariaLabel: "Divide"` has `semantics.label === "Divide"`.
- [ ] **Step 2: Run** `bun test sdk/wren/runtime/controls/widget-control.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the reader and tag; ensure setting `""` clears the label (no empty `aria-label`). Regenerate.
- [ ] **Step 4: Run** the test file plus `sdk/wren/gen/designer.test.ts`, `sdk/wren/bindings/bindings.test.ts`, `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): an Accessible Name row on every control`.

### Task 3: Text's Line Height and No Wrap rows; fractional number rows

**Files:**
- Modify: `sdk/gui/internal/widgets/widget.ts` (`lineHeight` ~2123, `nowrap` ~2133), `sdk/gui/internal/widgets/text.ts` (`rows=`; an `override lineHeight` carrying `@wren-default 1.2` if a per-class default is needed)
- Modify: `apps/wrench/props.ts` (`coerce` ~866: round to the row's `step` when it has one, integers otherwise)
- Regenerate as Task 1
- Test: `apps/wrench/props.test.ts`, `sdk/wren/runtime/controls/widget-control.test.ts`

**Interfaces:**
- Produces: `Widget.getLineHeight(): number` (a multiple; `0` for "normal" or a non-multiple value), `Widget.nowrap(value = true): this` and `Widget.isNowrap(): boolean`. Row keys on Text: `lineHeight` ("Line Height", step 0.05, min 0, default 1.2 — what `placed()` in `sdk/wren/runtime/controls/widget-control.ts:355` gives every Text), `nowrap` ("No Wrap", default false).
- `nowrap(false)` restores what `placed()` gives a Text (`preWrap`), not `normalWhitespace`.

- [ ] **Step 1: Write the failing tests**
  - `props.test.ts`: committing `"1.05"` to a Text's Line Height row stores `1.05`; committing `"7.4"` to an integer row (e.g. Corner Radius) stores `7`.
  - `widget-control.test.ts`: a Text control's default `lineHeight` row value is 1.2; a Text built with stored `nowrap: true` reads `isNowrap()` true; replaying defaults leaves `state.layout` unchanged (the existing check at ~306 must still pass).
- [ ] **Step 2: Run** `bun test apps/wrench/props.test.ts sdk/wren/runtime/controls/widget-control.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Check how `step=` reaches `PropSpec` and use it in `coerce`. Regenerate bindings.
- [ ] **Step 4: Run** Step 2 tests plus `sdk/wren/gen/designer.test.ts sdk/wren/bindings/bindings.test.ts sdk/wren/widgets-vm.test.ts` and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): line height and no-wrap rows on Text`.

### Task 4: Column Span for a child of a grid

**Files:**
- Modify: `sdk/gui/internal/widgets/widget.ts` (`colSpan` ~1365: add `getColSpan(): number`, 1 when unset)
- Modify: `apps/wrench/props.ts` (`placementSpecs` ~356: add the row only when every selected control's parent flow is `grid`; `sectionsSignature` ~573: include each control's parent flow direction)
- Modify: `sdk/gui/design-surface-geom.ts` (`DesignItem`: `span?: number`), `sdk/gui/internal/widgets/design-surface.ts` (`#flowItem` ~983: apply the span to the wrapper), `apps/wrench/store.ts` (~961-990: fill `span` from the control's `colSpan` prop when its parent is a grid)
- Modify: `sdk/wren/runtime/controls/widget-control.ts` (`PLACEMENT` or a Wrench row `colSpan`, label "Column Span", min 1, default 1 — Wrench-owned so it is not a toolkit row on every control)
- Test: `apps/wrench/props.test.ts`, `sdk/gui/design-surface-geom.test.ts` or `design-surface` test, `sdk/wren/runtime/run-view.test.ts`

**Interfaces:**
- Produces: stored prop `colSpan: number` on a control; `DesignItem.span?: number`.

- [ ] **Step 1: Write the failing tests**
  - `props.test.ts`: a Button inside a `flow: grid` Box has a "Column Span" row; inside a `flow: column` Box it does not; changing the parent's flow changes `sectionsSignature`.
  - designer: a flow-grid surface with an item `span: 2` gives that item's wrapper `columnSpan: 2` in its layout state.
  - `run-view.test.ts`: a run form with a grid Box child stored `colSpan: 2` gives that widget `layout.columnSpan === 2`.
- [ ] **Step 2: Run** those files — Expected: FAIL.
- [ ] **Step 3: Implement.** Values below 1 or non-integers are refused by the row (min 1, integer `coerce`), since Yoga throws on them (`yoga-layout.ts:239`).
- [ ] **Step 4: Run** the three test files plus `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): a Column Span row for a grid's children`.

### Task 5: Row Sizes on a grid Box

**Files:**
- Modify: `sdk/gui/internal/widgets/box.ts` (new `gridRowSizes(value: string): this` + `getGridRowSizes(): string`, tagged `@wren-design label=Row_Sizes`, `@wren-default ""`; applied only while the flow is grid — empty means automatic rows; each whitespace-separated positive number is a `fr` track; anything else is refused with an error naming the bad token)
- Modify: `sdk/wren/runtime/layout.ts` (`FlowProps` + `flowOf`: `rowSizes`), `sdk/wren/runtime/flow-host.ts` (`applyFlow`), `sdk/gui/design-surface-geom.ts` (`DesignFlow.rowSizes`), `sdk/gui/internal/widgets/design-surface.ts` (~617-626 flow layer), `sdk/wren/runtime/run-view.ts` (`setFlow` ~581, `liveFlowProps` ~171), `apps/wrench/store.ts` (flow → `DesignFlow`), `apps/wrench/view.ts` (mobile preview ~1822: recompute `item.flow` from the mobile document too)
- Test: `sdk/wren/runtime/layout.test.ts`, `sdk/gui/design-surface-geom.test.ts`, `sdk/wren/runtime/run-view.test.ts`, `sdk/wren/runtime/controls/widget-control.test.ts` (add `gridRowSizes` to `BOX_ROWS` ~285)

**Interfaces:**
- Produces: Box row key `gridRowSizes` ("Row Sizes"); `FlowProps.rowSizes?: string`, `DesignFlow.rowSizes?: string`.

- [ ] **Step 1: Write the failing tests**
  - `layout.test.ts`: `flowOf` of a grid Box with `gridRowSizes: "1 1 2"` carries `rowSizes: "1 1 2"`; a column Box ignores it.
  - Box: `new Box().flow("grid").gridRowSizes("1 2").state.layout.gridRows` equals `[{unit:"fr",value:1},{unit:"fr",value:2}]`; `gridRowSizes("1 x")` throws naming `x`; `gridRowSizes("")` clears the tracks.
  - run view: a stored grid Box with `gridRowSizes: "1 1"` lays out two rows.
  - designer flow layer: a grid flow with `rowSizes: "1 1"` sets the flow layer's grid rows.
  - mobile preview: a form whose mobile override sets `gridRowSizes` shows those rows in the preview's `item.flow`.
- [ ] **Step 2: Run** those files — Expected: FAIL.
- [ ] **Step 3: Implement**, then `bun run build:wren-bindings`.
- [ ] **Step 4: Run** the Step 1 files plus `sdk/wren/gen/designer.test.ts sdk/wren/bindings/bindings.test.ts apps/wrench/props.test.ts` and `bun run typecheck` — Expected: PASS; report the `gui/toolkit` line count.
- [ ] **Step 5: Commit** — `feat(wrench): Row Sizes for a grid Box`.

### Task 6: Verify in Wrench

- [ ] **Step 1:** Gates: `bun run lint && bun run format:check && bun run typecheck` — exit 0.
- [ ] **Step 2:** In a browser (agent-browser, `?user=Eric&saver=0&welcome=0`), open a new Wrench project, add a grid Box with five Buttons and a Text, and set through Properties: a Button's Horizontal Padding 0 and Corner Radius 4, its Accessible Name, Column Span 2 on one Button, Row Sizes "1 1 1" on the Box, the Text's Line Height 1.05 and No Wrap, and a mobile override of Vertical Padding. Screenshot Properties and the canvas; Run and screenshot the run window; toggle Layout: Mobile and screenshot. Save, reload, reopen, and confirm every value persisted.
- [ ] **Step 3:** Read every PNG and check each item off.
