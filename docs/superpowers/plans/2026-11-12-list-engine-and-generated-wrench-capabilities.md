# One list engine, and no widget special cases in the Wren runtime — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ListView becomes a Repeater with a default row. Both reach Wrench only through generated code, with rows kept by item identity. The Wren/Wrench runtime then loses every widget-specific branch.

**Architecture:** Repeater is the one list engine (windowing, measured rows, keyed rows, selection, keys, activate). ListView extends it with the `ListViewItem` row and the options face. The generator already gives any class with a fluent `children(list)` a VM-side `each`. In the same way, by API shape and never by name, it gives any class with the on-request rows API a VM-side `items(source) {|item, index| … }` and a two-way `selectedItem`. The logic `WrenchRepeat_` hand-codes moves into `std/signal`. Each Wrench designer capability a widget needs (row templates, radio groups, paint surfaces, table columns, …) becomes a declaration the generator reads off the TypeScript widget. The runtime handles declarations, so a subclass inherits them.

**Tech Stack:** TypeScript toolkit (`sdk/gui`), the bindings generator (`sdk/wren/gen`, `scripts/build-wren-bindings.mjs`), Wren (`sdk/std/signal.wren`, the Wrench prelude), bun test, agent-browser.

**Spec:** this document. The decisions below came from Eric on 2026-11-12:
- ListView = Repeater + the default row. In Wrench it binds Items and Selected and may take a row template, but needs none.
- Rows are keyed by item identity.
- The runtime must have **no** special handling for any specific widget.

Background: PR #2415 (Telnet favorites), and the two audits summarized in § Inventory.

## Global Constraints

- No widget or control **name** appears in a runtime branch, table or bridge under `sdk/wren/runtime/**`, `sdk/wren/gen/**`, `sdk/wren/bindings/**` or `apps/wrench/**`. A capability is a `@wren-*` declaration on the TS widget. Naming a widget in a *comment* for provenance is fine.
- Every new tag goes in `sdk/wren/gen/tags.ts`, the complete vocabulary (an unknown tag fails generation). Document it in `.claude/rules/wren.md`'s tag table.
- Generated output (`sdk/wren/generated/**`, `docs/wren/SIGNATURES.md`, `docs/wren/declarations/**`) is regenerated with `bun run build:wren-bindings` and committed with the change. `bun run typecheck` fails when it is stale.
- No back-compat in Wrench (memory: no-backcompat): change the samples and `.wap`/`.wrench` files directly, with no format migration or alias.
- Every shipped `.wap` stays Strict-clean, and its own `tests:` pass (`bun test ./apps/wap-apps.test.ts`).
- The ~25 TypeScript ListView call sites keep compiling unchanged unless a task names the change.
- Gates before every push: `bun run lint && bun run format:check && bun run typecheck`, plus the targeted tests each task lists. A full local `bun test` is not run (the host is shared with CI).
- Visual and behaviour checks in a real browser with agent-browser, on both `?renderer=skia` and DOM, against a reference render from `origin/main`.

## Review Focus

1. **A list whose items are replaced by changed copies** (Tasks' `keepPick_` case). With identity keys, a copy is a new item: its row rebuilds and the pick drops. That is expected, but the pick must not jump to a neighbour. *Pinned in Task 2.*
2. **Two equal-but-distinct items** (two `"Ada"` strings, or two Records with the same fields). Strings are values in Wren: two equal strings are the *same* key. Rows must still be two rows, so the duplicate key is disambiguated by occurrence. *Pinned in Task 1 (TS keys) and Task 2 (Wren strings).*
3. **Selection while the picked row is out of the window** (windowed list, item picked at 4,000, list scrolled to the top, item moved): the pick follows the key without the row being realized. *Pinned in Task 1.*
4. **Double-click and Enter on a ListView** after the move. Press targets the list, as in #2415, and Enter must now activate a ListView, which has no Enter today. *Pinned in Task 3.*
5. **Console's measured, tail-following transcript** (`virtual({ measureRows })`, `restoreTop`, `onContentHeightChange`). This is the most demanding ListView consumer and must not lose its scroll anchoring. *Pinned in Task 3 by the existing `console.test.ts` plus an agent-browser check.*

---

## Inventory (what the runtime special-cases today)

From the two audits. Each line is either fixed by this plan's tasks or by the follow-up tasks in Part B.

| Widget | Where | Replaced by |
|---|---|---|
| Repeater | `repeater-model.ts` (`REPEATER_TYPE`), `metadata.ts:136-171,211,299`, `control-source.ts:321,432-575`, `prelude.ts` `WrenchRepeat_` 1271-1419 + 111/116/430/616/622/836, `form-members.ts:17`, `libraries.ts:221`, `catalog.ts:103`, `program-host.ts:806`, `apps/wrench` cords/language-provider/view | Tasks 2, 4 |
| ListView | `program-host.ts:1963-1969`, `form-driver.ts:199` (sample events) | Task 2 (generic sample), Task 3 |
| DataTable | `metadata.ts:176-212`, `form-read.ts`, `form-model.ts`, `datatable-model.ts`, `WrenchTable_`, `apps/wrench` data-table-editor/view/store/language-provider/formula-units/refactor | Part B, Task 7 |
| Radio | `control-source.ts:308-311`, `widget-control.ts:247-252` | Part B, Task 5 |
| Button/Checkbox/Radio/Text/Select/Input/TextArea placed calls; Box/Image outline | `widget-control.ts:117-125,142-143` | Part B, Task 5 |
| Canvas / Drawn | `control-preview.ts`, `program-host.ts:1569-1676,2084`, `apps/wrench/view.ts:2150` | Part B, Task 6 |
| Select | `program-host.ts:1961` | Task 2 (generic event samples) |
| Box (default container) | `control-source.ts:45,63`, `prelude.ts:192-198,233`, `registry.ts:95`, `user-control.ts:138`, `program-host.ts:55,741`, `apps/wrench/wrap.ts:75` | Part B, Task 5 |
| Timer and tray kinds' unload | `prelude.ts:1060-1067,1663-1665,2132-2141`, `libraries.ts:223` | Part B, Task 8 |
| Toolbox order | `catalog.ts:9-38` (`TOOLBOX_ORDER`) | Part B, Task 5 |
| Error text naming widgets | `prelude.ts:989`, `surface-model.ts:72` | Part B, Task 5 |
| Generator exception list | `sdk/wren/gen/not-generated.ts:35-125` | Part B, Task 8 |

Tray kinds are in scope too (Eric, 2026-11-12: annotation-driven where possible). Signal, Computed, Store and Share are hand-authored in `tray-model.ts`, and Store/Share are special-cased across the prelude and `apps/wrench` (audit list in Task 10). They are hand-written Wren library classes (`sdk/std/signal.wren`, `sdk/lib/store.wren`, `sdk/lib/share.wren`), not generated from TypeScript, so their declarations are **Wren attributes** read through `sdk/wren/outline.ts` (which already parses attributes), mirroring `@wren-tray` on TypeScript classes such as Timer.

---

## Part A — the list engine

### Task 1: Repeater keeps on-request rows by key

**Files:**
- Modify: `sdk/gui/internal/widgets/repeater.ts` (`#renderWindow` :~280-335, `#pick`, `rowCount`, lazy selection `#selectedLazyIndex`, Fenwick measurements `#measured`/`#storeMeasurement`)
- Test: `sdk/gui/internal/widgets/repeater.test.ts`

**Interfaces:**
- Produces, on `Repeater`:
  - `rowKeys(keys: readonly (string | number)[]): this`. Sets the row count to `keys.length` and gives each place its key. A realized row whose key is still present is MOVED to its new place, never rebuilt. A key that left releases its row (`onRowReleased`).
  - `getRowKeys(): readonly (string | number)[]`.
  - `RepeaterRowRequest` gains `readonly key: string | number` (equal to the index when no keys are set).
  - `selectedKey(key: string | number | null): this`, `getSelectedKey(): string | number | null`. The pick follows its key through `rowKeys` changes and is dropped (with `onSelectionChange(null)`) when the key leaves.
  - `selectedIndex`/`getSelectedIndex` keep working and are derived from the key.
  - Measured row sizes are kept per key, so a moved row keeps its height.
- `rowCount(n)` stays as the unkeyed form. It means keys `0…n-1`, so place and key coincide.

- [ ] **Step 1: Write the failing tests**, in `repeater.test.ts`:
  - `"rowKeys moves a realized row to its new place instead of rebuilding it"`: 5 keys `a…e`, all realized; then `rowKeys(["x","a","b","c","d","e"])`. Assert `onRowNeeded` fired once more (for `x`) and `onRowReleased` never fired. The row object for `a` is the same instance and is now at index 1.
  - `"the pick follows its key and drops when the key leaves"`: pick key `c` at index 2; `rowKeys(["c","a"])` gives `getSelectedIndex() === 0`; then `rowKeys(["a"])` gives `getSelectedKey() === null` and one `onSelectionChange(null)`.
  - `"a pick outside the window follows its key"`: 5,000 keys, `h(200)`, pick key `k4000`, scroll to top, then reverse the keys. Assert `getSelectedIndex() === 999` with no row realized for it.
  - `"rowCount without keys keeps today's positional behaviour"`: the existing virtual tests stay green unmodified.
- [ ] **Step 2: Run them to make sure they fail.** `bun test ./sdk/gui/internal/widgets/repeater.test.ts`; expect FAIL (`rowKeys is not a function`).
- [ ] **Step 3: Implement the methods** above in `repeater.ts`. Keep frames in a `Map<key, RepeaterFrame>`; `#offset` stays index-based over a Fenwick tree rebuilt from per-key sizes when keys change.
- [ ] **Step 4: Run them to make sure they pass**, together with `./sdk/gui/internal/widgets/widget-huge-input.test.ts` and `./sdk/gui/internal/widgets/list-scheduling.test.ts`. Expect all PASS.
- [ ] **Step 5: Commit**: `feat(gui): Repeater keeps on-request rows and the pick by key`.

### Task 2: The generator gives on-request lists `items` and `selectedItem`; Wrench row templates become a declaration

**Files:**
- Modify: `sdk/wren/gen/program.ts` (next to the `each` rule, :~1650), `sdk/wren/gen/ir.ts` (new `vm` kinds), `sdk/wren/gen/emit-ts.ts:247`, `sdk/wren/gen/tags.ts`
- Modify: `sdk/std/signal.wren`. Add `Signal.rows_` and `Signal.pick_`, moved from `WrenchRepeat_.rows_`/`selected_`/`list_`/`indexOf_`, keyed through `Object.hash` like `MapArray_`.
- Modify: `sdk/gui/internal/widgets/repeater.ts` (doc tags: `@wren-template` on `onRowNeeded`)
- Delete: `sdk/wren/runtime/repeater-model.ts`'s name test (`templateMap` asks the control's designer metadata `repeats`), the `REPEATER` rows and `design.widget === REPEATER_TYPE` lines in `controls/metadata.ts`, and `WrenchRepeat_` in `prelude.ts` (plus its exports in `form-members.ts`/`libraries.ts`)
- Modify: `sdk/wren/runtime/control-source.ts:532-575`. The per-row builder is emitted for any control whose metadata `repeats`. It is handed to the generated `items` member instead of `WrenchRepeat_.rows_`.
- Modify: `sdk/wren/runtime/testing/program-host.ts:806,1961-1969`, `form-driver.ts:199`. Event samples come from the generated event descriptors, with no per-widget branch.
- Regenerate: `sdk/wren/generated/**`, `docs/wren/SIGNATURES.md`, `docs/wren/declarations/gui/lists.wren`
- Test: `sdk/wren/gen/gen.test.ts`, `sdk/wren/runtime/repeater.test.ts` (rename to `templates.test.ts` if it no longer names Repeater), `sdk/wren/signal-vm.test.ts`

**Interfaces:**
- Shape rule (the generator, never a name): a handle class with fluent `rowKeys(list)`, `onRowNeeded`, `onRowReleased`, `selectedKey` and `onSelectionChange` gets these VM members:
  - `items(of T)(source as List(of T) or Signal or Computed or Fn, render as Fn(T, Num) as Widget)`, fluent, `vm: { kind: "items" }`. It calls `Signal.rows_(this, source, render)`.
  - `selectedItem` as a link-able property, `vm: { kind: "selectedItem" }`. `linkSelectedItem(cell)` / `bindSelectedItem(source)` go through `Signal.pick_`.
- `@wren-template` (new tag) on the member that asks for rows (`onRowNeeded`) declares *"a designer row template fills these rows"*. The generator records it in `generated/designer/<Widget>.ts` as `template: { items: "items", selected: "selectedItem" }`. `metadata.ts` derives the Items and Selected formula rows **and** `repeats: true` from that field alone. Subclasses inherit it, ListView included.
- `Signal.rows_(widget, source, render)` gives one row per item. Keys are `Object.hash` plus an occurrence counter for equal values. It calls `widget.rowKeys(keys)` on every change and builds rows in `onRowNeeded`. A row's scope is disposed on release.

- [ ] **Step 1: Write the failing tests.**
  - `gen.test.ts` `"a class with the on-request rows API gets items and selectedItem by shape"`: assert both members exist with the `vm` kinds above on `Repeater` *and* on a test fixture class with another name.
  - `"@wren-template records the template in designer metadata"`: `generated/designer/Repeater.ts` has the `template` field.
  - `signal-vm.test.ts`:
    - `"rows_ keeps a row per item by identity"`: insert above gives one build and zero rebuilds.
    - `"two equal strings are two rows"`
    - `"a pick follows its item and leaves with it"`
    - `"a changed copy drops the pick, never moves it to a neighbour"` (Review Focus 1)
  - `sdk/wren/runtime/repeater.test.ts`: the existing 12 tests stay. Add `"a row template on a control that declares @wren-template but is not named Repeater"`, using a toolkit test subclass.
- [ ] **Step 2: Run them to make sure they fail.** `bun test ./sdk/wren/gen/gen.test.ts ./sdk/wren/signal-vm.test.ts ./sdk/wren/runtime/repeater.test.ts`.
- [ ] **Step 3: Implement** the shape rule, the tag, `Signal.rows_`/`pick_`, the metadata derivation and the control-source emission. Delete `WrenchRepeat_` and the name checks listed under Files. Then `bun run build:wren-bindings`.
- [ ] **Step 4: Verify the name is gone:** `grep -rn 'REPEATER_TYPE\|WrenchRepeat_\|"Repeater"' sdk/wren apps/wrench | grep -v generated/ | grep -v test` prints nothing outside comments.
- [ ] **Step 5: Run** the Step 1 tests plus `./apps/wap-apps.test.ts`, `./sdk/wren/runtime/control-source.test.ts`, `./sdk/wren/runtime/design-preview.test.ts`, `./sdk/wren/runtime/user-control-rows.test.ts`, `./sdk/wren/gen/not-generated.test.ts`. Expect PASS.
- [ ] **Step 6: Commit**: `refactor(wren): on-request lists get items/selectedItem by shape; row templates are @wren-template`.

### Task 3: ListView extends Repeater

**Files:**
- Modify: `sdk/gui/internal/widgets/list-view.ts`. It becomes `class ListView<K> extends Repeater`, deleting its own `KeyedChildren` reconciliation, windowing, measurement, navigation and pick code. It keeps `ItemRow`, the item signature, the options face, `picking`, `selectOnPress`, `bordered`, `noBorder`.
- Move into Repeater (engine): `scrollToIndex`, `restoreTop`, `onContentHeightChange`, `visibleRange`, and `virtual(opts)` as the `estimatedRowSize` + measured-rows switch, so Console keeps them.
- Modify: `sdk/gui/internal/widgets/list-view.ts:314` (`@wren-control`): drop rows the engine now provides; keep `options,sorted,empty,bordered`.
- Regenerate bindings.
- Test: `sdk/gui/internal/widgets/list-view.test.ts`, plus the consumers' tests listed in Step 4.

**Interfaces:**
- Consumes: Task 1's `rowKeys`/`selectedKey`/`RepeaterRowRequest.key`, and Task 2's generated `items`/`selectedItem` (ListView inherits them).
- Produces, on `ListView<K>`. Unchanged TS API: `rows`, `bindRows`, `keys`, `getRows`, `onRowNeeded` (its request still carries `key` and the `ListViewItem`), `value`/`bindValue`/`getValue`, `onChange`, `onItemDoubleClick`, the options face, `virtual`, `scrollToIndex`, `restoreTop`, `onContentHeightChange`, `visibleRange`. Implemented as:
  - `rows(items)` = `rowKeys(items.map(keyOf))` + the default `ItemRow` builder. A row rebuilds only when its item signature changes; that is ListView's current rule, kept.
  - `value(k)` = `selectedKey(k)`.
  - `onItemDoubleClick` = `onItemActivate` mapped to the key. Enter now activates too.
  - Wren: ListView's generated `items(source)` without a block renders `ListViewItem { label: item.toString }`. This is declared on the TS side as `@wren-template default=defaultRow`, naming a public `defaultRow(label: string): Widget`, so the generator emits the default block and the runtime never knows ListView.

- [ ] **Step 1: Write the failing tests** in `list-view.test.ts`:
  - `"Enter on the picked row reports onItemDoubleClick"` (Review Focus 4)
  - `"a double-click reports the pressed row though the press names the list"`, in the #2415 shape: pointer down on the row, press on `list.id`, `clickCount: 2`
  - `"ListView is a Repeater"`: `expect(new ListView() instanceof Repeater).toBe(true)`
- [ ] **Step 2: Run them to make sure they fail.** `bun test ./sdk/gui/internal/widgets/list-view.test.ts`.
- [ ] **Step 3: Implement** the subclass; delete the duplicated engine code from `list-view.ts`.
- [ ] **Step 4: Run** `list-view`, `repeater`, `console`, `column-browser`, `property-grid`, `sidebar`, `command-palette`, `history-panel`, `empty-note`, `list-scheduling`, `widget-properties`, `skia-local-keys`, `widget-huge-input` (all `./sdk/gui/**`, `./sdk/platform/renderer/**`), plus `./sdk/wren/gen/designer.test.ts`, `./sdk/wren/runtime/drag-drop.test.ts`, `./sdk/wren/widgets-vm.test.ts`. Expect PASS.
- [ ] **Step 5: Browser check** (agent-browser, Skia and DOM, against an `origin/main` reference render): the Command Palette (type, arrow, Enter), Filer list view, Help's index, Console in Scribe (long output stays pinned to the tail), Cards' lobby, Wrench Watches. Check each list item by item against the reference PNG.
- [ ] **Step 6: Commit**: `refactor(gui): ListView is a Repeater with the ListViewItem row`.

### Task 4: Wrench uses ListView like any list; rules and samples follow

**Files:**
- Modify: `apps/tasks/tasks.wap` (delete `keepPick_` and `isPicked_`; `doneChanged`/`edit_` set the Store's selection to the copy), `.claude/rules/wrench-apps.md` (the "list of rows" table row becomes: use a **ListView** bound to Items/Selected, with a row template when the row is more than text; Repeater for non-list stacks of controls; delete the "kept by place" known gap), `CLAUDE.md` (the "lists from Repeater templates" line), `docs/on-request-collections.md:25`, `.claude/rules/gui-apps.md` (ListView entry: "a Repeater with the ListViewItem row")
- Modify: `apps/telnet/telnet.wap`: Favorites becomes a `ListView` with `items: favorites`, `selected: favorites.selection` and its one-Text row template (`text: item.name`). This makes it the reference `.wap` for a list. With no template, a ListView's default row shows `item.toString`, so a list of Records wants a template (or a `toString`).
- Test: `apps/wap-apps.test.ts` (Telnet's and Tasks' own `tests:`), plus a new Telnet test: a test in `tests:` that double-clicks a favorite through the form driver and asserts a tab opened.

**Interfaces:**
- Consumes: Task 2's template rows, Task 3's ListView. Without a template, the generated `items` on ListView renders the default `ListViewItem` row labelled `item.toString`; Task 3 gives ListView a VM default render, with no runtime branch.

- [ ] **Step 1: Write the failing Telnet test** in `telnet.wap` `tests:`: `"double-clicking a favorite opens its session"`. Pick row 1, then `TestRun.doubleClick("favoriteList")` (it exists: `sdk/system/testing.ts:300`), then expect one tab in `sessions`. If the driver's double-click names the list rather than a row, extend it generically (a row index argument) in `sdk/system/testing.ts` + `form-driver.ts`, then regenerate.
- [ ] **Step 2: Run** `bun test ./apps/wap-apps.test.ts`; expect FAIL.
- [ ] **Step 3: Convert** Telnet's Favorites to ListView, delete Tasks' `keepPick_`, and update the rules and docs listed above.
- [ ] **Step 4: Run** `bun test ./apps/wap-apps.test.ts`; expect PASS. Then open Telnet and Tasks in agent-browser (Skia): favorites double-click, resize, and Tasks' pick surviving a Done toggle.
- [ ] **Step 5: No-code acceptance.** Add `test-fixtures/wrench/no-code-lists.wrench`, a project whose form class has **no members**. It has a tray Store of `Contact` records, a ListView (default row) and a Repeater (template: a Checkbox linked to `item.done` and a Text bound to `item.name`), both bound to the Store with Selected linked to `store.selection`, and a detail Input linked two ways to `store.selection.value.name`. A new `sdk/wren/runtime/no-code-lists.test.ts` loads it and runs its own `tests:` through the program host (as `repeater.test.ts` loads `todo-form.wrench`); they assert: both lists show every record; picking in one list picks in the other; typing in the detail field updates both rows without rebuilding them; ticking a row's Checkbox writes the Record. Then build the same form in the real Wrench designer with agent-browser (drop each control from the Toolbox, set Items/Selected in Properties, drop the template controls into the Repeater, Start) and screenshot the running form. Run: `bun test ./sdk/wren/runtime/no-code-lists.test.ts` and expect PASS.
- [ ] **Step 6: Commit**: `refactor(wrench): ListView is the list; Telnet and Tasks use it`.

### Task 4b: ListView loses its options face — Items is the one way to fill a list

Eric, 2026-11-12: delete Options; Items only. No TypeScript uses the options face; its users are Wren samples and `tasks.wap`.

**Files:**
- Modify: `sdk/gui/internal/widgets/list-view.ts`. Delete `options`, `getOptions`, `getOptionCount`, `getOption`, `indexOfOption`, `addOption`, `insertOption`, `setOption`, `removeOptionAt`, `clearOptions`, `sorted`/`isSorted`, `selectedOption`/`getSelectedOption`, and the string-item path that keys option rows by index. The `@wren-control` rows lose `options,sorted`, keeping `empty,bordered`. `selectedIndex`/`getSelectedIndex` stay: they are Repeater's engine API, not the options face.
- Modify: `apps/tasks/tasks.wap`: its task list becomes a ListView with its row template. Under the new rule a list of rows is a ListView, and Task 4 left Tasks on Repeater.
- Modify: `apps/wrench/help.md`: the ListView Options wording Task 4 added.
- Modify: every `.wrench`/`.wap` using the face (`grep -rlE "\.options *=|options\(|addOption|insertOption|setOption|removeOptionAt|clearOptions|selectedOption|sorted" test-fixtures/wrench apps/*/*.wap`). A static list becomes an Items formula holding a list literal. Code that rebuilt `options` from data becomes an Items formula over the tray Signal or Store, deleting the code. `selectedOption`/`selectedIndex` reads become `selectedItem` or a linked Selected cell. Each project's own `tests:` keep passing, rewritten where they asserted on options.
- Modify: Help pages and docs that teach the options face (`grep -rn "addOption\|options(" docs/wren apps/help`), and the ListView doc example in `list-view.ts`.
- Regenerate bindings.
- Test: `list-view.test.ts`. Delete the options-face tests, and add `"a ListView filled from a list literal of strings shows each, picks by value, and keeps two equal strings as two rows"` (Wren, through `items`). Also run `./apps/wap-apps.test.ts` and every fixture's own tests (`./sdk/wren/runtime/repeater.test.ts`, `./sdk/wren/runtime/design-preview.test.ts`, and the sample runner the fixtures use).

**Interfaces:**
- Consumes: Task 2's `items`/`selectedItem`, and Task 3's default row (`item.toString`).
- Produces: a ListView with one way to fill it. In Wren that is `items(source)`, with or without a block. In TypeScript it is `rows`/`bindRows`/`keys`.

- [ ] **Step 1:** Write the new test; run it; expect PASS if Tasks 2–3 hold. It pins the replacement before the deletion.
- [ ] **Step 2:** Delete the face and its tests. Run `bun run typecheck` and `bun run build:wren-bindings`. Expect failures only in the samples that use it.
- [ ] **Step 3:** Rewrite each sample. Run `bun test ./apps/wap-apps.test.ts` and the fixture tests; expect PASS.
- [ ] **Step 4:** In agent-browser (Skia), open two rewritten samples in Wrench and Start them. Their lists must show and pick as before.
- [ ] **Step 5:** Commit: `refactor(gui): ListView has one way to fill it — Items`.

### Task 4c: Select matches — Items, Selected, no options face

Eric, 2026-11-12: Select (the dropdown) must match ListView.

**Files:**
- Modify: `sdk/gui/internal/widgets/select.ts` (find it by `grep -rn "class Select\b" sdk/gui`). Select gets the same keyed items API as the list engine, so the Task 2 shape rule gives it `items(source)`/`selectedItem` by shape:
  - `rowKeys`, `selectedKey`, and the RowNeeded/RowReleased/SelectionChange events.
  - Its popup rows are the default `ListViewItem` look, or a `@wren-template` template if one is given.
  - Its closed face shows the selected item's label (`toString`, or the template's first Text).

  Delete Select's options face (`options`, `addOption`, `sorted`, `selectedOption`, the index-valued `entries` used as options), keeping `entries` with values only if a TypeScript caller needs it. Check `grep -rn "new Select\|Select()" apps shell sdk` and migrate those callers to `rows`/`items`.
- Modify: every `.wrench`/`.wap`, Help page and doc using Select's options face, rewritten the same way as Task 4b.
- Regenerate bindings. Nothing in `sdk/wren/runtime|gen|bindings` or `apps/wrench` may name Select. Delete the Select sample branch in `program-host.ts` if Task 2 left one.
- Test: `select.test.ts`:
  - `"a Select filled by items shows the picked item's label and picks by item"`
  - `"two equal strings are two entries"`
  - `"Selected links two ways to a Store's selection"` (Wren)

  Also run the `skia` and `dom` renderer tests that cover Select's popup, and `./apps/wap-apps.test.ts`.

- [ ] **Step 1:** Write the three tests; run them; expect FAIL.
- [ ] **Step 2:** Implement the keyed items API on Select, then regenerate. The three tests pass.
- [ ] **Step 3:** Delete the options face, migrate the callers and samples, and run the covering tests.
- [ ] **Step 4:** In agent-browser on Skia and DOM, against the `origin/main` reference: Settings panels that use Select, a Wrench form with a Select bound to a Store, and the popup open, picked and closed. Read each PNG.
- [ ] **Step 5:** Commit: `refactor(gui): Select fills from Items like ListView`.

### Task 4d: Bind Items and Selected visually, without typing a formula

Eric, 2026-11-12: there must be a way to set a binding visually, with no formula knowledge. The binding editor's Source mode (`apps/wrench/binding-editor.ts`, sources from `apps/wrench/binding-selector.ts` `bindingSources`) already does Object → Property → Link. For lists it has two gaps, to be confirmed by Task 4's designer report:
- **Sources are not filtered by the row's type.** Items lists every property of every object. Rows that bind need an expected type: Items wants a list-like value (a List, a Signal/Computed of a List, or a Store/Query), and Selected wants a writable cell of the item type. The picker shows the matching sources first and greys out the rest. The types come from the declared member types (the generated `items` parameter type and the `selectedItem` type) and the language service's completion scope. Nothing is keyed on a widget name.
- **An object itself is never a source.** A tray Store, Query or Signal must be offered as the source itself (`favorites`), not only through its members (`favorites.items`). The samples bind the Store itself.
- **More gaps reported by Task 4's designer run:**
  - The picker defaults to `items` even for Selected and Bool rows; the default must be the first source that matches the row's type.
  - It goes only one level deep. `contacts.selection.value.name` (a detail field bound to the picked record's field) had to be typed. The picker needs a path drill-down through cells, records and fields, with a `.value` step inserted where a cell is crossed.
  - Two-way is an unlabelled ↔ button. Give it a label (the toolkit's `.tooltip` is not enough on its own).

  Add tests for all three.

**Files:** `apps/wrench/binding-selector.ts` (`bindingSources(doc, scope, expected?)`), `apps/wrench/binding-editor.ts` (pass the row's expected type; order and grey the sources), `apps/wrench/props.ts:671` (formula rows carry their expected type from the designer metadata), tests `apps/wrench/binding-selector.test.ts`.

- [ ] **Step 1: Write failing tests:**
  - `"Items offers a tray Store itself, first"`
  - `"Items lists list-typed sources before others and greys non-list properties"`
  - `"Selected offers only writable cells, with Link available"`
  - `"a binding picked for Items round-trips through selectedBinding"`
- [ ] **Step 2:** Implement, then run `bun test ./apps/wrench/binding-selector.test.ts ./apps/wrench/binding-editor.test.ts` (if the second exists); expect PASS.
- [ ] **Step 3:** In agent-browser, in the real designer, bind a ListView's Items to a Store and its Selected to the Store's selection by clicking only. Start the form and confirm the list shows and the pick follows. Screenshot the picker and the running form.
- [ ] **Step 4:** Commit: `feat(wrench): bind Items and Selected by picking, typed to the row`.

### Task 4e: A visible way to bind any property

Bind to… (Task 4d) is reachable only from a Properties row's right-click menu, and a user who does not know formulas will not look there. Ruling (2026-11-13, from the owner's goal that bindings are set visually): every bindable PropertyGrid row shows a visible bind affordance.

**Files:** `sdk/gui/internal/widgets/property-grid.ts` adds a generic per-row trailing action: a row spec may declare `bind?: { bound: boolean, onBind(key) }`, which draws a small link glyph button on the selected or hovered row, filled when bound. `apps/wrench/props.ts` and `view.ts` supply it for every widget row and formula row. Unbound opens Bind to… in Source mode; bound opens the editor on the current binding, whose own mode rule applies. Test in `property-grid.test.ts`; a Wrench test that the affordance opens Source mode; tooltip "Bind to…" or "Edit binding"; one icon only (`link`, or a `img/icons/yore/` glyph if `link` is taken in that grid).

- [ ] **Step 1:** Write the failing tests: the grid renders the affordance and reports `onBind`, and Wrench opens Source mode for an unbound row.
- [ ] **Step 2:** Implement, then run `bun test ./sdk/gui/internal/widgets/property-grid.test.ts ./apps/wrench/binding-editor.test.ts ./apps/wrench/props.test.ts`; expect PASS.
- [ ] **Step 3:** In agent-browser on Skia and DOM, check that the affordance is visible on a selected row and that one click opens the picker. Compare the grid against `origin/main` with nothing selected: no change at rest beyond the affordance.
- [ ] **Step 4:** Commit: `feat(gui): a property row shows how to bind it`.

---

## Part B — the remaining runtime special cases

Each task: a tag on the widget, the runtime reading the tag, the name deleted, a grep proving it gone, the affected tests, and a browser check of the designer.

### Task 5: Small capabilities become tags

- `@wren-exclusive-group <setter>` on Radio (the runtime scopes the group per form and parent). Deletes `control-source.ts:308-311` and `widget-control.ts:247-252`.
- `@wren-placed <fluent calls>` on Button, Checkbox, Radio, Text, Select, Input and TextArea; `@wren-design-outline <reader>` on Box (`isBordered`) and Image (`getFile`). Deletes `widget-control.ts:117-125,142-143`.
- `@wren-role container` on Box, read wherever the runtime needs "the plain container" (`control-source.ts:45,63`, `prelude.ts:192-198,233`, `registry.ts:95`, `user-control.ts:138`, `program-host.ts:55,741`, `wrap.ts:75`).
- `@wren-control order=<n>` replaces `TOOLBOX_ORDER` (`catalog.ts:9-38`).
- The error text that lists containers (`prelude.ts:989`, `surface-model.ts:72`) is built from the controls marked `@wren-container`.
- Test: a fixture widget class that declares each tag under another name behaves the same. `grep` shows none of these names in runtime code.

### Task 6: Paint surfaces

- `@wren-paint-surface event=Paint picture=<reader>` on Canvas (and the `Drawn` base), read by `control-preview.ts`, `program-host.ts` snapshot/picture paths and Wrench's live preview. The hard-coded `"gui/pictures.Canvas.onPaint"` wire name is replaced by the generated event descriptor.

### Task 7: DataTable

- Items and Selected come from the Task 2 shape rule if DataTable adopts the on-request rows API with `rowKeys`/`selectedKey`. That decision is made in this task, after reading `WrenchTable_`. If it cannot adopt it, use a `@wren-rows` declaration sharing `Signal.rows_`.
- Columns: `@wren-spec columns <schema>` declares a structured design property held in a generic `ControlSpec.specs[key]`. This replaces the per-type `table` field in `form-read.ts`/`form-model.ts`/`datatable-model.ts`.
- The Wrench editor opens via `@wren-editor <id>`, a registry of designer editors keyed by editor id, not widget name. This replaces the `instanceof DataTable` and type checks in `apps/wrench`.
- Delete `WrenchTable_`.

### Task 8: Tray disposal and the generator's exception list

- `@wren-tray-dispose <member>` on tray classes (Timer: `cancel`). Delete the per-kind unload lists in `prelude.ts:1060-1067,2132-2141` and the `std/timers` import special case; the import comes from generated `design.module`.
- `@wren-ts-only <reason>` and `@wren-after-release <reason>` member tags replace `sdk/wren/gen/not-generated.ts`'s name-keyed list. `not-generated.test.ts` reads the tags.

### Task 10: Tray kinds are declared, not hand-authored

- Wren attributes on the library classes declare what `TRAY_KINDS` hand-writes today: `#tray(label = "Signal", icon = "cellular-signal-3", description = "…")` on the class; `#trayRow(key = "type", kind = "text", label = "Type", description = "…")` for each intrinsic row (Type, Value, Formula, Of, Persist, Initial…); `#trayDispose = "dispose"` (or `"leave"`, `"cancel"`) for unload. TypeScript tray classes keep `@wren-tray` and gain `@wren-tray-dispose`; both feed one `TrayKindSpec` list.
- `sdk/wren/runtime/tray-model.ts` derives `TRAY_KINDS` from the outlines of the library modules plus the generated `@wren-tray` designer entries. The hand-written array is deleted.
- Delete the kind-name branches the audit found: `prelude.ts:1060-1067,1670-1699,2125-2141,2279-2288`, `runtime.ts:559`, and in `apps/wrench` `view.ts:1493-1565,2886-2899,3298-3362`, `language-provider.ts:656-663`, `props.ts:502,525`, `store.ts:1456`, `project-store.ts:703,743`, `store-editor.ts:206`, `formula-units.ts:78,86,161`, `cords.ts:130`, `bindings-view.ts:30`. Where Wrench needs a kind-specific editor (the Store editor), it opens by a declared `#trayEditor = "store"` from the same editor registry as Task 7's `@wren-editor`.
- Where a capability needs no declaration (a Store's `selection` is just a member), the runtime reads the member through the language service's class model rather than a kind name.
- Test: `tray-model.test.ts` asserts the derived list equals today's (labels, icons, rows, events) before the hand-written array is deleted; a fixture library class with `#tray(...)` appears in the tray without any runtime change.

### Task 9: Final sweep

- A gate: `scripts/check-wren-runtime-widget-names.mjs`, run by `bun run typecheck`, fails when a name of any `DESIGNER_CONTROLS` widget or tray kind appears as a string literal, an `instanceof`, or an identifier `Wrench<Name>_` in `sdk/wren/runtime/**`, `sdk/wren/gen/**`, `sdk/wren/bindings/**` or `apps/wrench/**` (comments and `*.test.ts` excluded). It has no ledger: it lands after Tasks 2–8 and 10 have removed every hit (Task 9 runs last).
- Add the rule to `.claude/rules/wren.md` and `.claude/rules/wrench-apps.md`.
