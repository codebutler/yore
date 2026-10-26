# Slice A — toolkit defaults that force style code: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A button the author tints keeps its hover/pressed feedback (a wash over the tint); a standard Button marked selected/pressed has a latched look by default; a Fill-sized axis has a zero minimum in every container.

**Architecture:** A new paint field, `overlay` (a colour painted over the fill, after any gradient), carries washes. The shared resolver (`resolveWidgetStyle`) turns a recipe state's background into an `overlay` when the author set a static background — only for recipes that opt in (the three button recipes), so untinted widgets keep today's pixels and tinted ones gain the wash. Both renderers realize `overlay`; Button's own icon faces express their hover as an overlay.

**Tech Stack:** TypeScript, bun:test, CanvasKit (Skia tests), agent-browser for visual checks.

**Spec:** `docs/superpowers/specs/2026-10-25-wrench-state-styles-design.md` (slice A).

## Global Constraints

- Gates before push: `bun run lint && bun run format:check && bun run typecheck` plus the targeted test files named in each task (no full local `bun test`).
- Never freeze a theme colour: `overlay` is a `ThemeColor` (token + opacity), resolved by each renderer like `background`.
- An untinted widget's pixels must not change. Only widgets with an authored static `background` gain a wash, and only on recipes that opt in: `button`, `tool-button`, `tint-button`. Every other recipe (rows, tabs, menu items…) resolves exactly as today. *(Plan's call: matches the spec's A1 scope.)*
- Authored *state* looks keep winning: an authored `.hover/.active/.selectedStyle` that sets `background` is the final colour (it clears any overlay).
- No public API change: the faces use the internal `styleOf(refinement)` (`sdk/gui/internal/style.ts:143`), so Wren bindings do not regenerate.
- Dialog button faces (`button.ts` `dialog()`) are left as they are: their hover replaces an opaque face-set background, and converting it would change every dialog's hover. *(Plan's call; deviation from the spec's A1 list.)*
- Spec A3's other checks are already true and need no code: a Button's text is its accessible name (the DOM's native button; Skia has no accessibility tree), and a run form already paints the window colour (`formPaint`, `sdk/wren/runtime/run-view.ts:175`). Calc's redundant calls go in slice D.
- Calc's `formLoad` is not touched in this slice (slice D).

## Review Focus

1. A tinted button that is hovered AND pressed: one wash (pressed's), not two stacked — expect the pressed recipe value only.
2. An authored hover that sets only `border` (no background) on a tinted button: the recipe hover wash still shows.
3. A tool-look icon button (authored transparent background via `#toolIconFace`): hover pixels identical to before.
4. A widget with `backgroundInset` and a wash: the overlay paints in the inset box, not the full box (DOM peer and Skia `fillRect`).
5. A button with a `linearGradient` and a wash: both layers draw, overlay on top, in both renderers.

---

### Task 1: `overlay` paint field and the resolver rule

**Files:**
- Modify: `sdk/platform/renderer/types.ts` (`PaintRefinementState` ~693, `PaintState` ~808)
- Modify: `sdk/platform/renderer/widget-defaults.ts` (`resolveWidgetStyle` ~1024)
- Test: `sdk/platform/renderer/widget-defaults.test.ts`

**Interfaces:**
- Produces: `PaintRefinementState.overlay?: ThemeColor` and `PaintState.overlay?: ThemeColor` — "A colour painted over the fill (after any gradient), in the fill's box." Later tasks read `resolved.paint.overlay`.
- Produces: `WidgetRecipeDefaults.washStates?: true` — "Its state backgrounds wash over an authored background instead of losing to it." Set on `BUTTON_DEFAULTS`, `TOOL_BUTTON_DEFAULTS`, `TINT_BUTTON_DEFAULTS`.

- [ ] **Step 1: Write the failing tests** (new `describe("overlay washes", …)`)

```ts
const accent = (opacity: number) => ({ token: "accent", opacity }) as const;

test("an untinted button's hover is unchanged", () => {
  const r = resolveWidgetStyle({}, { recipe: "button" }, { kind: "button", hovered: true });
  expect(r.paint.background).toEqual(accent(0.1));
  expect(r.paint.overlay).toBeUndefined();
});
test("a tinted button keeps its tint and gains the hover wash", () => {
  const r = resolveWidgetStyle({}, { recipe: "button", background: accent(0.07) }, { kind: "button", hovered: true });
  expect(r.paint.background).toEqual(accent(0.07));
  expect(r.paint.overlay).toEqual(accent(0.1));
});
test("pressed replaces the hover wash", () => {
  const r = resolveWidgetStyle({}, { recipe: "button", background: accent(0.07) }, { kind: "button", hovered: true, pressed: true });
  expect(r.paint.overlay).toEqual(accent(0.18));
});
test("a tinted button at rest has no overlay", () => {
  const r = resolveWidgetStyle({}, { recipe: "button", background: accent(0.07) }, { kind: "button" });
  expect(r.paint.overlay).toBeUndefined();
});
test("an authored hover background is final", () => {
  const r = resolveWidgetStyle({}, { recipe: "button", background: accent(0.07), states: { hover: { background: accent(0.16) } } }, { kind: "button", hovered: true });
  expect(r.paint.background).toEqual(accent(0.16));
  expect(r.paint.overlay).toBeUndefined();
});
test("an authored hover that sets only a border keeps the wash", () => {
  const r = resolveWidgetStyle({}, { recipe: "button", background: accent(0.07), states: { hover: { border: { width: 1, pattern: "solid", color: accent(1) } } } }, { kind: "button", hovered: true });
  expect(r.paint.overlay).toEqual(accent(0.1));
});
test("a recipe that does not opt in is unchanged", () => {
  // any non-button recipe whose states.hover sets a background (pick one from widget-defaults.ts)
  const r = resolveWidgetStyle({}, { recipe: NON_BUTTON_RECIPE, background: accent(0.07) }, { kind: NON_BUTTON_KIND, hovered: true });
  expect(r.paint.background).toEqual(accent(0.07));
  expect(r.paint.overlay).toBeUndefined();
});
test("a disabled tinted button gets no wash", () => {
  const r = resolveWidgetStyle({}, { recipe: "button", background: accent(0.07) }, { kind: "button", hovered: true, enabled: false });
  expect(r.paint.overlay).toBeUndefined();
});
```

- [ ] **Step 2: Run** `bun test sdk/platform/renderer/widget-defaults.test.ts` — Expected: the new tests FAIL (`overlay` undefined / type error).

- [ ] **Step 3: Implement.** Add the `overlay` field to both interfaces and `washStates` to `WidgetRecipeDefaults` (set on the three button recipes). In `resolveWidgetStyle`, only when `defaults?.washStates`: remember the recipe paint's own `background` before the recipe-state block; after the recipe states (hover, pressed, semanticPressed, semanticSelected, disabledHover, fileDropActive, focus…) and before the authored-static merge, if the recipe states changed `background` AND `paint.background !== undefined`, set `overlay` to the recipe-state background (the authored-static merge then restores the author's background). In `apply`, a refinement that sets `background` without `overlay` clears `overlay`.

- [ ] **Step 4: Run** `bun test sdk/platform/renderer/widget-defaults.test.ts sdk/platform/renderer/recipe-defaults.test.ts` — Expected: PASS (existing tests unchanged). Then `bun run typecheck` — Expected: exit 0 (proves the new field needs no Wren regeneration; if `build-wren-bindings --check` fails, run `bun run build:wren-bindings` and commit the output with this task).

- [ ] **Step 5: Commit** — `git add sdk/platform/renderer/types.ts sdk/platform/renderer/widget-defaults.ts sdk/platform/renderer/widget-defaults.test.ts && git commit -m "feat(renderer): recipe washes layer over an authored background"`

### Task 2: DOM realizes `overlay`

**Files:**
- Modify: `sdk/platform/renderer/dom/style-declarations.ts` (`paintDeclarations` ~255)
- Modify: `sdk/platform/renderer/dom/dom-renderer.ts` (`PAINT_GROUPS` ~1277; `insetFill` hands `overlay` to the peer with `background`)
- Test: `sdk/platform/renderer/dom/style-declarations.test.ts`

**Interfaces:**
- Consumes: `PaintState.overlay` (Task 1).

- [ ] **Step 1: Write the failing tests**

```ts
test("an overlay is the top background image", () => {
  const out = new Map(paintDeclarations({ background: accent(0.07), overlay: accent(0.1) }));
  expect(out.get("background-image")).toBe(
    `linear-gradient(${color(accent(0.1))}, ${color(accent(0.1))})`,
  );
});
test("an overlay stacks over a gradient", () => {
  const out = new Map(paintDeclarations({ overlay: accent(0.1), linearGradient: GRADIENT }));
  expect(out.get("background-image")).toBe(`linear-gradient(${color(accent(0.1))}, ${color(accent(0.1))}), ${linearGradient(GRADIENT)}`);
});
test("clearing the overlay clears the image it added", () => {
  const out = new Map(paintDeclarations({ overlay: undefined }));
  expect(out.has("background-image")).toBe(true);
  expect(out.get("background-image")).toBeUndefined();
});
```

(`color`, `linearGradient` are the file's own helpers; `GRADIENT` is any two-stop `LinearGradientState`. Use the existing test file's import style.)

- [ ] **Step 2: Run** `bun test sdk/platform/renderer/dom/style-declarations.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement.** Add `"overlay"` to the first `PAINT_GROUPS` group so the whole group reaches `paintDeclarations` together. In `paintDeclarations`, build `background-image` once as a comma list: overlay layer first (`linear-gradient(c, c)`), then whichever image key is present (gridLines / linearGradient / repeating / radial — today's precedence). Emit it when any of those keys is in `changes`; `background-size` for gridLines must get a matching leading `auto` when an overlay is present. In `insetFill`, move `overlay` to the inset peer along with `background`.

- [ ] **Step 4: Run** `bun test sdk/platform/renderer/dom/style-declarations.test.ts` — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(dom): paint the overlay wash over the fill"` (stage the three files by path).

### Task 3: Skia realizes `overlay`

**Files:**
- Modify: `sdk/platform/renderer/skia-painter.ts` (~1024, after the gradient block)
- Test: `sdk/platform/renderer/skia-paint-recipes.test.ts` (or `skia-painter.test.ts`, whichever already renders a styled Box to pixels)

**Interfaces:**
- Consumes: `PaintState.overlay` (Task 1).

- [ ] **Step 1: Write the failing test** `"an overlay composites over the background"`: render a Box with `background` = opaque white and `overlay` = `{ rgb: [0,0,0], opacity: 0.5 }`; assert the centre pixel is mid-grey (each channel 127±2). A second case: no `background`, overlay only — the pixel equals the overlay over the clear canvas.

- [ ] **Step 2: Run** `bun test sdk/platform/renderer/skia-paint-recipes.test.ts` — Expected: FAIL (pixel is white).

- [ ] **Step 3: Implement.** After the background and gradient fills, if `style.overlay`, fill the same `fillRect` with `#fillBox` (same radius and anti-alias rule as the background).

- [ ] **Step 4: Run** the test — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(skia): paint the overlay wash over the fill"`.

### Task 4: Button faces and the latched look

**Files:**
- Modify: `sdk/gui/internal/widgets/button.ts` (`#face` icon/iconLabel ~244-275, `#toolIconFace` ~283)
- Modify: `sdk/platform/renderer/widget-defaults.ts` (`BUTTON_DEFAULTS`: add `semanticPressed` and `semanticSelected`)
- Test: `sdk/gui/internal/widgets/button.test.ts`, `sdk/platform/renderer/skia-button-recipes.test.ts`

**Interfaces:**
- Consumes: `overlay` (Task 1), `styleOf(refinement: PaintRefinementState): Style` (`sdk/gui/internal/style.ts`).

- [ ] **Step 1: Write the failing tests**
  - `button.test.ts` "an icon button's hover wash survives an authored background": `new Button().look("icon").icon("x").background(accent(0.07))`, resolve its paint hovered (use the file's existing resolve helper) → `background` is `accent(0.07)` and `overlay` is `foreground(0.08)`. Same for `look("tool").icon(...)` → overlay `accent(0.12)`, and `iconLabel`.
  - `widget-defaults.test.ts` "a selected standard button is latched": `resolveWidgetStyle({}, { recipe: "button" }, { kind: "button", semanticSelected: true })` → background `accent(0.22)`, border colour `accent(0.7)`. With an authored `background: accent(0.07)` → background stays 0.07, overlay `accent(0.22)`. Same for `semanticPressed`.

- [ ] **Step 2: Run** `bun test sdk/gui/internal/widgets/button.test.ts sdk/platform/renderer/widget-defaults.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement.** In the icon, iconLabel and tool-icon faces, write the hover/active *background* as `overlay` via `styleOf({ ...refinement, overlay: c })` (keep their border/foreground parts). Add to `BUTTON_DEFAULTS`: `semanticPressed` and `semanticSelected` = `{ background: accent 0.22, border: 1px solid accent 0.7 }` (the tool button's values). Before committing, grep standard `Button`s that call `.selected(`/`.pressed(`/`bindSelected`/`bindPressed` without a `selectedStyle`, and list them in the commit message — they gain the latched look.

- [ ] **Step 4: Run** `bun test sdk/gui/internal/widgets/button.test.ts sdk/platform/renderer/widget-defaults.test.ts sdk/platform/renderer/skia-button-recipes.test.ts sdk/platform/renderer/recipe-defaults.test.ts` — Expected: PASS. Then `bun run typecheck` — Expected: exit 0.

- [ ] **Step 5: Commit** — `git commit -m "feat(gui): button washes compose over a tint; latched selected look"`.

### Task 5: Fill implies a zero minimum outside flow layouts

**Files:**
- Modify: `sdk/gui/sizing.ts` (`resolveSizing`, the non-flow branch ~139)
- Test: `sdk/gui/sizing.test.ts`

- [ ] **Step 1: Write the failing test** "a Fill axis in a grid has a zero minimum": `resolveSizing({ width: Sizing.fill() }, { container: "grid" })` → `minWidth` equals `{ unit: "px", value: 0 }`; with `Sizing.fill({ min: 40 })` → 40; `Sizing.hug()` in a grid → still `AUTO`. (Pure assertions only: the file's real-geometry section is Yoga, which has no grid; the grid overflow check is a DOM measurement in Task 6.)

- [ ] **Step 2: Run** `bun test sdk/gui/sizing.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement.** In the non-flow branch, `out[min] = value.min !== undefined ? px(value.min) : mode === "fill" ? px(0) : AUTO` (matching the cross-axis flow rule).

- [ ] **Step 4: Run** `bun test sdk/gui/sizing.test.ts` — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "fix(gui): a Fill axis has a zero minimum in grids and blocks"`.

### Task 6: Verify in the browser, then open the PR

- [ ] **Step 1:** Run the gates: `bun run lint && bun run format:check && bun run typecheck` — Expected: all exit 0.
- [ ] **Step 2:** Serve this branch (`python3 dev-server.py <port>`) and a `main` reference worktree (`git worktree add /tmp/pc-ref origin/main`, second port). With agent-browser (`?user=Eric&saver=0&welcome=0`), screenshot on both revs, DOM and `?renderer=skia`: Calc (hover an operator key, press one, pending operator), a toolbar of tool-icon buttons hovered, a dialog (`alertDialog`) hovered. Also measure Calc's keypad in the DOM: each key's `offsetWidth` ≤ its grid track. Grep `flow: grid` / `gridColumns` consumers (Wrench forms, toolkit Table lowering) and screenshot one, since Task 5 lowers every Fill minimum outside flow layouts. Expected: untinted controls pixel-identical; Calc's operator hover shows tint + wash (currently Calc's own `.hover` still wins — so also check a scratch tinted Button with no authored hover, via a Wrench form or `eval`).
- [ ] **Step 3:** Read every PNG; list what each should show and check it off.
- [ ] **Step 4:** Write the session's blog post with the `session-blog-post` skill (the spec, the mockups, the wash rule) and commit it on this branch.
- [ ] **Step 5:** Push the branch and open the PR with before/after screenshots via `gh pr create --attach`, linking the spec.
