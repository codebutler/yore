# Slice C — state looks in the designer: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Wrench author gives a control a Hover / Pressed / Selected / Focused look in the designer — added from the right-click menu, edited as a collapsible section in Properties, previewed on the canvas with a **State: Normal ▾** picker — and it applies at run time.

**Architecture:** The `.wap` gains a sparse per-control `states` map (version 13). The runtime turns each state's fields into a `PaintRefinementState` and lays it over the widget's own state styles after props are applied. A new paint flag, `previewState`, forces a widget to paint as if in a state; `widgetPaintContext` (the one place both renderers derive interaction state) honours it. Wrench shows each state look as a labelled `PropertySection` with `state:<name>:<field>` keys, mirroring the `mobile:` key prefix.

**Tech Stack:** TypeScript, bun:test, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-wrench-state-styles-design.md` (slice C).

## Global Constraints

- States: `hover`, `pressed`, `selected`, `focus` (UI labels Hover, Pressed, Selected, Focused). No Disabled, no `parentHover`/`focusWithin`.
- Fields (row keys / labels / kinds): `background` Background color; `foreground` Foreground color; `border` Border color (lowers to a 1px solid `BorderState`); `opacity` Opacity number 0–1, step 0.05; `weight` Weight enum `normal|medium|bold`; `underline` Underline boolean; `shadow` Shadow color (lowers to `Style.shadow(color)`'s defaults: offsetX 0, offsetY 2, blur 8, spread 0); `cursor` Cursor enum of the string cursor names in `PaintState["cursor"]`.
- Colours are stored and resolved as `Color` text through `colorYaml`/`colorFromYaml` — never frozen to hex.
- An authored state background is final (slice A's rule: it clears any overlay); fields a state look doesn't set fall through to the widget's own state styles (e.g. an icon face's hover wash).
- States don't vary by layout: no mobile overrides of state fields, and `withMobileOverrides` passes `states` through untouched.
- `PROJECT_VERSION` 12 → 13; files with another version are refused (no migration). Every `.wap`/`.wrench` in the repo is re-saved at 13 (`git grep -l '^version: 12$' -- '*.wrench' '*.wap'`, 59 files).
- `previewState` is internal: not a public Widget method, not generated for Wren. It affects paint only, never semantics, input or focus.
- Nothing in the toolkit, runtime or designer may branch on a specific app or control name.
- Each user action is one named undo step: "Add Hover Look", "Remove Hover Look", "Hover Background → accent@0.16".
- Debug: `localStorage["yore.wrench.stateDebug"]="1"` → `[wrench-state]` lines for picker changes, state edits, and what each control was built with.
- Gates: `bun run lint && bun run format:check && bun run typecheck` plus each task's named tests; never the full suite. Regenerate Wren bindings if any public toolkit signature changes (none is expected).

## Review Focus

1. Forcing Hover on a tinted Button in the designer shows tint + wash (slice A), and forcing Selected shows the designed Selected look — in both DOM and Skia.
2. A Selected look applies at run time whenever code marks the control selected (`bindSelected`), and code's own later `.selectedStyle(...)` still merges over it.
3. An icon-look Button with a designed Hover that sets only Foreground keeps its face's hover wash.
4. Multi-selection: the four operator keys with a Selected look each show one Selected section; editing Background sets all four in one undo step; a key without the look hides the section for the selection.
5. A project saved with states reloads identically; a project at version 12 is refused with the existing wrong-version message.

---

### Task 1: `previewState` — forcing a widget to paint as if in a state

**Files:**
- Modify: `sdk/platform/renderer/types.ts` (`PaintState`: `previewState?: "hover" | "pressed" | "selected" | "focus"`)
- Modify: `sdk/platform/renderer/widget-defaults.ts` (`widgetPaintContext` ~999-1028: applied last, after the `interaction` spread)
- Create: `sdk/gui/internal/preview-state.ts` — `setPreviewState(widget: Widget, state: PreviewState | null): void` (writes the paint flag through `widgetKernel(widget).paint`)
- Test: `sdk/platform/renderer/widget-defaults.test.ts`, `sdk/platform/renderer/skia-button-recipes.test.ts` (or the Skia file that resolves a Button's paint through scene-layout)

**Interfaces:**
- Produces: `type PreviewState = "hover" | "pressed" | "selected" | "focus"`; `setPreviewState(widget, state | null)`. Forced hover → `hovered: true`; pressed → `hovered: true, pressed: true`; selected → `selected: true, semanticSelected: true`; focus → `focused: true, focusVisible: true`. Real interaction still applies on top for the other flags.

- [ ] **Step 1: Write the failing tests** (resolver): a tinted Button (`background: accent 0.07`) with `previewState: "hover"` and no real interaction resolves to background 0.07 + overlay accent 0.1; with `"pressed"` overlay accent 0.18; a Button with `states.selected.background = accent 0.28` and `previewState: "selected"` resolves background 0.28, no overlay; `previewState: "focus"` applies `states.focus`. A Skia-path test: the same tinted Button with `previewState: "hover"` resolves the overlay through scene-layout (so the flag reaches Skia via node state).
- [ ] **Step 2: Run** `bun test sdk/platform/renderer/widget-defaults.test.ts` (+ the Skia file) — Expected: FAIL.
- [ ] **Step 3: Implement.** Confirm a paint patch restyles in the DOM renderer (`dom-renderer.ts` ~5067) so toggling the flag repaints. `setPreviewState` lives under `internal/`, so the Wren generator never sees it.
- [ ] **Step 4: Run** the tests + `bun run typecheck` — Expected: PASS, no generated-binding changes.
- [ ] **Step 5: Commit** — `feat(renderer): a preview state forces a widget's look`.

### Task 2: The `states` map in the project format (version 13)

**Files:**
- Modify: `sdk/wren/runtime/form-model.ts` (`ControlSpec` ~192-231; `parseControl` ~1758; `controlRecord` ~1592; helpers beside `setMobileOverride`/`removeMobileOverride` ~1091-1109), `sdk/wren/runtime/project-model.ts` (`PROJECT_VERSION` → 13 at :95, header comment :6), `sdk/wren/runtime/project-model.test.ts:686`
- Create: `sdk/wren/runtime/state-looks.ts` — the state/field vocabulary (pure, headless): `STATE_NAMES`, `STATE_LABELS`, `STATE_FIELDS` (key, label, kind, options/min/max/step per Global Constraints), `type StateName`, `type StateLooks = Partial<Record<StateName, Readonly<Record<string, PropValue>>>>`
- Modify: every `.wap`/`.wrench` file listed by `git grep -l '^version: 12$' -- '*.wrench' '*.wap'` (`version: 12` → `version: 13`)
- Modify: `apps/wrench/collab-model.ts` (`flatten`/`unflatten` ~241-268 only if needed so `states` syncs)
- Test: `sdk/wren/runtime/form-model.test.ts`, `sdk/wren/runtime/project-model.test.ts`, `apps/wrench/collab-model.test.ts`

**Interfaces:**
- Produces: `ControlSpec.states?: StateLooks`; form-model `setStateLook(doc, id, state, on: boolean): FormDoc` (adds `{}` / removes the state), `setStateValue(doc, id, state, field, value: PropValue | undefined): FormDoc` (undefined removes the field), `stateLooksOf(control): StateLooks`.
- File shape: `states:` after `mobile:` in a control record; states in `STATE_NAMES` order, fields sorted; empty states are not written; colour fields through `colorYaml`/`colorFromYaml`.

- [ ] **Step 1: Write the failing tests:** parse → serialize round-trip of `states: { selected: { background: accent@0.28 }, hover: { foreground: accent, underline: true } }`; an adaptive colour `{light, dark}` round-trips; an unknown state name or field, or a wrong-typed value (e.g. `opacity: "x"`, `weight: heavy`), is a `FormParseError` naming it; an empty `hover: {}` is dropped on save; `withMobileOverrides` keeps `states` identical; a version-12 project throws `WRONG_VERSION`; `PROJECT_VERSION` is 13; `setStateLook`/`setStateValue` add, edit, remove; a collab round-trip of a control with states syncs to a peer.
- [ ] **Step 2: Run** `bun test sdk/wren/runtime/form-model.test.ts sdk/wren/runtime/project-model.test.ts apps/wrench/collab-model.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**, then bump every listed file to `version: 13` (a `sed` over exactly the grep's list). Collab: per-state blobs (`states:hover`) are acceptable — say which you chose in the commit message.
- [ ] **Step 4: Run** the Step 2 files plus every test that loads shipped samples or fixtures (`git grep -l "samples\|test-fixtures/wrench" -- '*.test.ts'`) and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): state looks in the project format (version 13)` (stage the source files and the bumped project files by path).

### Task 3: Applying state looks at run time and in design builds

**Files:**
- Modify: `sdk/wren/runtime/controls/types.ts` (the control instance type: `setStates(states: StateLooks): void`), `sdk/wren/runtime/controls/widget-control.ts` (`control()`: capture the widget's own `paint.states` after props are applied as the base; `setStates` writes, per state, `{ ...base[state], ...lowered }` with slice A's rule that a lowered `background` drops any base `overlay`; states absent from the look restore the base)
- Modify: build call sites to call `setStates(stateLooksOf(control))`: `sdk/wren/runtime/run-view.ts` (~415), `sdk/wren/runtime/testing/program-host.ts` (~602), `sdk/wren/runtime/print-view.ts` (~75)
- Modify: `sdk/wren/runtime/state-looks.ts` — `lowerStateLook(fields): PaintRefinementState` (colour text → `Color`/`ThemeColor` the way props are resolved; border/shadow per Global Constraints)
- Test: `sdk/wren/runtime/run-view.test.ts`, `sdk/wren/runtime/controls/widget-control.test.ts`, `sdk/wren/runtime/state-looks.test.ts`

**Interfaces:**
- Consumes: `StateLooks`, `stateLooksOf` (Task 2).
- Produces: `lowerStateLook(fields: Readonly<Record<string, PropValue>>): PaintRefinementState`; `instance.setStates(states)` (idempotent; calling with `{}` restores the widget's own state styles). Map: hover→`hover`, pressed→`pressed`, selected→`selected`, focus→`focus`.

- [ ] **Step 1: Write the failing tests:** `lowerStateLook({ background: "accent@0.28", border: "accent", shadow: "accent@0.5", opacity: 0.5, weight: "bold", underline: true, cursor: "pointer" })` gives the expected refinement (border `{width:1,pattern:"solid",color}`, shadow with 0/2/8/0); a run form whose Button has a Selected look and whose code selects it resolves `states.selected.background` to the designed colour; a later `.selectedStyle(Style().foreground(x))` from code merges over it; an icon-look Button with a Hover look `{ foreground: accent }` keeps its face's hover overlay; `setStates({})` after a look restores the face's own hover exactly.
- [ ] **Step 2: Run** those files — Expected: FAIL.
- [ ] **Step 3: Implement.** Lower with the same colour parsing the row setters use (`live()` in widget-control). Log the built states under `yore.wrench.stateDebug`.
- [ ] **Step 4: Run** the Step 1 files plus `sdk/wren/runtime/print-view.test.ts` (if present) and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): state looks apply at run time`.

### Task 4: State sections in Properties, add/remove, undo, multi-select

**Files:**
- Modify: `apps/wrench/props.ts` (key helpers beside `MOBILE_PROPERTY_PREFIX` ~85: `statePropertyKey(state, field)`, `parseStatePropertyKey(key)`; `sectionsSignature` ~571 includes each control's state names; `sectionsFor` ~649 appends one labelled section `{ id: "state:<name>", label: STATE_LABELS[name] }` per state that EVERY selected control has, in `STATE_NAMES` order, before Events; `valuesFor` ~779 / `defaultsFor` ~830 read state values (default = the control's Normal value for `background`/`foreground` — its prop — and the field's neutral value otherwise: border/shadow `""`, opacity 1, weight per the font, underline false, cursor `"default"`); `applyPropertyEdit` ~950 routes `state:` keys to `setStateValue` for every selected control; clearing a value removes the field)
- Modify: `apps/wrench/store.ts` (`setStateLook(state, on)` for the selection — one undo step named "Add Hover Look"/"Remove Hover Look"; `editProperty` names state edits "Hover Background → …" with the existing `propertyStepName`; `hasStateLook(state)`)
- Modify: `apps/wrench/view.ts` (`designerMenuItems()` ~5108: a `liveMenu("State Looks", …)` of checkable Hover/Pressed/Selected/Focused rows calling `store.setStateLook`, checked when every selected control has it; the Properties `onRowContext` ~1247 adds "Remove <State> Look" on a state row)
- Test: `apps/wrench/props.test.ts`, `apps/wrench/store.test.ts`

**Interfaces:**
- Consumes: `STATE_*`, `setStateLook`/`setStateValue`/`stateLooksOf` (Task 2).
- Produces: store `setStateLook(state: StateName, on: boolean): string | null` (null = done, else a refusal), `hasStateLook(state): boolean`.

- [ ] **Step 1: Write the failing tests:** adding a Selected look to one Button shows a "Selected" section with the eight rows; Background default equals the Button's own background; editing `state:selected:background` stores it and is one undo step named "Selected Background → accent@0.28"; four Buttons all with the look show one section, an edit sets all four in one step, differing values are mixed; with one of the four lacking the look, no Selected section; "Remove Selected Look" removes it in one step; a read-only/running store refuses; `sectionsSignature` changes when a look is added.
- [ ] **Step 2: Run** `bun test apps/wrench/props.test.ts apps/wrench/store.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Sections are rebuilt from the signature, so put no widgets (`tools`/`content`) in a state section — removal is a menu row, not a header button (the grid disposes cached tools).
- [ ] **Step 4: Run** the Step 2 files plus `apps/wrench/view.test.ts` and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): state look sections in Properties`.

### Task 5: The State picker and live state looks on the canvas

**Files:**
- Modify: `apps/wrench/view.ts` (a `stateButton()` beside `layoutButton()`/`schemeButton()` ~3374-3412: "State: Normal ▾" with radio items Normal/Hover/Pressed/Selected/Focused over a `designState` signal; the design push effect ~1966-1999 also calls `instance.setStates(stateLooksOf(control))`; an effect applies `setPreviewState(widget, designState)` to the selected controls' design widgets and `null` to the rest; the same for `placedImage` and Repeater ghost builds if they show controls; editing a `state:<name>:` row sets `designState` to that state)
- Test: `apps/wrench/view.test.ts`

**Interfaces:**
- Consumes: `setPreviewState` (Task 1), `instance.setStates` (Task 3), store state API (Task 4).

- [ ] **Step 1: Write the failing tests** (in the style of `view.test.ts`): the Design toolbar has a "State: Normal" button whose menu lists the five states; choosing Selected sets the selected controls' design widgets' `paint.previewState` to `"selected"` and leaves unselected ones `undefined`; changing the selection moves the flag; a control's stored Selected look reaches its design widget's `paint.states.selected`; editing a `state:hover:` row switches the picker to Hover.
- [ ] **Step 2: Run** `bun test apps/wrench/view.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** The picker resets to Normal when the Design tab's form changes; `[wrench-state]` logs picker changes.
- [ ] **Step 4: Run** `bun test apps/wrench/view.test.ts apps/wrench/store.test.ts` and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): a State picker previews state looks on the canvas`.

### Task 6: Verify in Wrench

- [ ] **Step 1:** Gates: `bun run lint && bun run format:check && bun run typecheck` — exit 0.
- [ ] **Step 2:** agent-browser (`?user=Eric&saver=0&welcome=0`), DOM and `&renderer=skia`: open Calc in Wrench (Save Copy), select the four operator keys, right-click → State Looks ▸ Selected, set Background `accent@0.28` in the Selected section; State: Selected shows all four in the look; State: Hover shows tint + wash; Run, press `7` then `+` → the `+` key shows the Selected look. Save, reopen: the look persisted (and the saved file says `version: 13` and `states:`). Undo removes the edit, then the look.
- [ ] **Step 3:** Read every PNG and check each item off.
