# pc-ui v2 — Phase 1: Foundation (primitives + Window) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Plan 2 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 1; Widget catalog → primitives + foundation; Window chrome).
>
> **Assumes Phase 0 is landed and green:** SW transpiles `.ts`/`.tsx`; SES `lockdown()` + `Compartment` work; the Solid universal renderer mounts widget trees into a per-window Shadow root with a per-window emotion `css`; `pc-ui` module specifier resolves via the SES module map; DOM-ban lint passes. **The Phase-0 stub `Box`/`Text`/`Window`/`Label` are replaced wholesale in this phase.** The spike decisions from Phase 0 Task 1 (host-realm Solid/emotion; `style:{}` resolved host-side) are the ground truth — if a primitive below assumes a style flow the spike contradicted, follow the spike.

**Goal:** Ship the full 10-primitive port surface + the `styled()` factory, the foundation widgets (VStack/HStack/Grid, Label, Button, Icon, Tooltip), and the real `Window` widget with its complete chrome prop surface and behavioral parity — then prove it all by porting the existing static spec page into a real windowed app.

**Architecture:** Primitives are thin host-realm Solid components over native elements (`<div>`, `<span>`, `<img>`, `<canvas>`, `<input>`, `<textarea>`, `<select>`); they accept the standard event-prop surface and a `controllerRef` for the few imperative ops. Widgets compose primitives and emit `style:{}` objects that emotion hashes per-window. `Window` is a full rewrite of v1's cb-window + app-mount + window-actions chrome (drag/resize/modal/sheet/cluster/dock/sticky/utility/document-mode/noTitlebar/dragAnywhere), wiring the carried-from-v1 `window-clusters.js` algorithm to reactive props. The window manager (focus stack, z-order, modal host) lives in `js/system/window-manager/`.

**Tech Stack:** Solid (host-realm), emotion (per-window), the carried `js/window-clusters.js`, `css/tokens.css` + `css/cursors.css` + `css/reset.css` (the three global sheets). bun test for pure widget-spec logic; Playwright for everything DOM/visual.

---

## Testing model for widgets (applies to every task)

Per spec §"Test strategy → Per-widget tests", every widget ships **two** test surfaces:
1. **bun unit test** — asserts the *widget-spec output* (the inert tree a widget returns: tag, className-or-style, variant→style mapping, children, event-prop pass-through) **without a DOM**. Because primitives return plain data (Phase 0 model), variant logic is pure and bun-testable. Reactive prop updates that require the renderer are verified in Playwright.
2. **Spec-page entry** — the widget rendered across every variant × size × state, in the Widget Spec app (built in Task 9 of this plan). Doubles as the visual-diff baseline.

A widget task is **not done** until both exist. Where a behavior is only observable in a real browser (focus, drag, scroll, native input IME), the assertion is a Playwright check, explicitly noted in the task.

---

## File structure

| File | Responsibility |
|---|---|
| `js/lib/pc-ui/primitives.ts` | (rewrite) the 10 primitives: Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range, NativeSelect, FileInput |
| `js/lib/pc-ui/styled.ts` | `styled(Base, styleObjOrFn)` one-off variant factory |
| `js/lib/pc-ui/types.ts` | shared widget types: `WidgetTree`, `StyleObject`, `BoxController`, event-prop types, `DragPayload` |
| `js/lib/pc-ui-dom/primitives-impl.ts` | host-realm Solid components for each primitive (the `<div ref=...>` etc. + controller wiring) |
| `js/lib/pc-ui/widgets/stack.ts` | `VStack`, `HStack`, `Grid` |
| `js/lib/pc-ui/widgets/label.ts` | `Label` (8 variants × 3 sizes) |
| `js/lib/pc-ui/widgets/button.ts` | `Button` (9 variants × 3 sizes) |
| `js/lib/pc-ui/widgets/icon.ts` | `Icon` (name/size/color; maps to `css/icons.css` `px-*` masks) |
| `js/lib/pc-ui/widgets/tooltip.ts` | `Tooltip` declarative wrapper |
| `js/lib/pc-ui-dom/widgets/window.ts` | the real `Window` widget impl (chrome + lifecycle + cluster wiring) |
| `js/lib/pc-ui/widgets/app-root.ts` | `AppRoot` (theme override + app-level Solid context) |
| `js/system/window-manager/index.ts` | focus stack, z-order, activate/deactivate, modal/sheet host |
| `js/system/window-manager/clusters.ts` | thin adapter binding carried `js/window-clusters.js` to Window props |
| `js/window-clusters.js` | (carry from v1 unchanged) cluster algorithm |
| `js/apps/widget-spec/{manifest.ts,index.tsx,entries/*.tsx}` | the Widget Spec app — one entry module per widget |
| `js/apps/specpage/{manifest.ts,index.tsx}` | the project's existing spec/docs page, ported to a real Window |

Carried global sheets (verify present from v1, copy if absent): `css/tokens.css`, `css/cursors.css`, `css/reset.css`. These are the only CSS files (spec §"CSS model").

---

## Task 1: Shared types + `styled()` factory

**Files:** Create `js/lib/pc-ui/types.ts`, `js/lib/pc-ui/styled.ts`; Test `js/lib/pc-ui/styled.test.ts`.

- [ ] **Step 1: Define the shared types** in `types.ts` — lift verbatim from spec §"Standard event props on primitives": `StyleObject` (emotion style object incl. `&:hover`, nested selectors, reactive `() => value` props), `WidgetTree`, the full event-prop interface (`onClick`/`onPointerDown`/.../`onDragStart`/`onKeyDown`/`onFocus`/`controllerRef`), `BoxController` (`setPointerCapture`/`releasePointerCapture`/`focus`/`blur`/`scrollIntoView`/`getBoundingClientRect`), and `DragPayload` (`setData`/`getData`/`hasType`/`types`/`effectAllowed`/`dropEffect`/`consumed`).

- [ ] **Step 2: Write the failing test for `styled`.**

```ts
import { test, expect } from "bun:test";
import { styled } from "./styled.ts";
import { Box } from "./primitives.ts";

test("styled merges a static style object into the base widget", () => {
  const Panel = styled(Box, { padding: "8px", background: "red" });
  const tree: any = Panel({}, "hi");
  expect(tree.props.style).toMatchObject({ padding: "8px", background: "red" });
});

test("styled accepts a function of props", () => {
  const Btn = styled(Box, (p: { active?: boolean }) => ({ opacity: p.active ? 1 : 0.5 }));
  expect((Btn({ active: true }) as any).props.style).toMatchObject({ opacity: 1 });
});

test("call-site style wins over styled defaults", () => {
  const Panel = styled(Box, { padding: "8px" });
  expect((Panel({ style: { padding: "2px" } }) as any).props.style.padding).toBe("2px");
});
```

- [ ] **Step 3: Run, expect fail.** Run: `bun test js/lib/pc-ui/styled.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement `styled`** — returns a new widget builder that resolves the style (object or `props => object`), shallow-merges under the call-site `style` (call-site wins), and forwards all other props + children to `Base`.

- [ ] **Step 5: Run, expect pass.** Run: `bun test js/lib/pc-ui/styled.test.ts`. Expected: PASS.

- [ ] **Step 6: tsc + commit.** Run `bunx tsc --noEmit`. Commit:

```bash
git add js/lib/pc-ui/types.ts js/lib/pc-ui/styled.ts js/lib/pc-ui/styled.test.ts
git commit -m "feat(phase-1): pc-ui shared types + styled() factory"
```

---

## Task 2: The 10 primitives (spec output) + host-realm impls

**Files:** Rewrite `js/lib/pc-ui/primitives.ts`; Create `js/lib/pc-ui-dom/primitives-impl.ts`; Test `js/lib/pc-ui/primitives.test.ts` + Playwright `primitives.spec.mjs`.

Build them in this order (each its own commit): **Box → Text → Image → Canvas → Input → TextArea → Checkbox → Radio → Range → NativeSelect → FileInput**. For each primitive, repeat the cycle:

- [ ] **(a) Failing bun test** — asserts the spec output: correct `tag`, that the documented props (per spec table, e.g. `Input`: `value`/`onChange`/`placeholder`/`autofocus`/`readOnly`/`disabled`/`inputMode`/`autocomplete`/`name`) pass through to the spec object, and that `style:{}` resolves to a className/style per the Phase-0 model.
- [ ] **(b) Run, expect fail.**
- [ ] **(c) Implement the spec-output builder** in `primitives.ts` (inert, compartment-safe — no DOM) **and** the host-realm Solid component in `primitives-impl.ts` (the `<input ref={el => ...}>` that the renderer instantiates, wiring native events → the projected event objects from spec §"Standard event props", and exposing `BoxController` via `controllerRef`).
- [ ] **(d) Run, expect pass.**
- [ ] **(e) Commit** `feat(phase-1): <Primitive> primitive`.

Key per-primitive notes (from spec §primitives table):
  - **Box** — the workhorse. All standard event props + `controllerRef`. `scrollbar?: "slim"|"default"|"none"` resolving to `::-webkit-scrollbar`/`scrollbar-width` styles (spec §Scrolling). This is where the event-projection layer (synthesizing typed events without live `target` refs) and the `DragPayload` projection over native `DataTransfer` live. `onDragStart` is **synchronous-only** — the lint rule (Phase 0 Task 12) already rejects `async`; the impl must set `effectAllowed`/`dropEffect` write-through synchronously.
  - **Text** — `<span>`, inline/block.
  - **Image** — `<img>`, mask-able (icon glyphs); also the surface a `Canvas` Skia result blits into (canvas backend concern — DOM backend just renders `<canvas>`).
  - **Canvas** — `<canvas>`; `draw(skCanvas)` callback. Phase 1 wires the `<canvas>` element + a 2D-context fallback draw path; the Skia binding is deferred to the canvas spec. Provide the prop surface (`draw`, `width`, `height`, `onPointer*`) so Viewer (Phase 7) can use it; document that Skia paint arrives with the canvas backend.
  - **Input/TextArea/Checkbox/Radio/Range/NativeSelect/FileInput** — native elements; the browser owns IME/mobile-keyboard/a11y/validation. `NativeSelect` takes `options: {value,label,disabled?}[]`. `FileInput` is hidden + programmatically triggered, `onPick(files: File[])`.

- [ ] **Playwright pass for native behavior.** After all 10 land, one Playwright spec mounts each primitive and verifies the DOM-only behaviors bun can't: Input focus + typing fires `onChange`, Checkbox toggle, Range drag, Box pointer-capture via `controllerRef`, Box scrollbar variant applies. Screenshot the lot.

- [ ] **Update `js/lib/pc-ui/index.ts`** to export all 10 primitives + `styled` (replacing the Phase-0 two-primitive surface).

---

## Task 3: Layout widgets — VStack / HStack / Grid

**Files:** Create `js/lib/pc-ui/widgets/stack.ts`; Test `stack.test.ts`.

- [ ] **Step 1: Failing test** — `VStack` returns a Box with `display:flex; flex-direction:column`; `HStack` row; `Grid` `display:grid`; all pass `gap`, `align`, `justify` through to style and forward children + standard event props.

```ts
test("VStack is a column flex Box", () => {
  const t: any = VStack({ gap: 8 }, "a", "b");
  expect(t.props.style).toMatchObject({ display: "flex", flexDirection: "column", gap: "8px" });
  expect(t.children).toEqual(["a", "b"]);
});
```

- [ ] **Step 2: Run fail → implement → run pass.** Thin Box variants (spec §Layout). Numeric `gap` → `px`.
- [ ] **Step 3: Spec-page entries** for VStack/HStack/Grid (added to the Widget Spec app in Task 9; if Task 9 not yet built, stub the entry file and wire in Task 9).
- [ ] **Step 4: Commit** `feat(phase-1): VStack/HStack/Grid layout widgets`.

---

## Task 4: Label widget (8 variants × 3 sizes)

**Files:** Create `js/lib/pc-ui/widgets/label.ts`; Test `label.test.ts`.

- [ ] **Step 1: Failing test** — `Label({ variant: "heading", size: "lg" }, "Title")` maps to the spec'd style for each of `default/muted/caption/heading/code/link/value/error` × `sm/md/lg`. Assert a representative matrix (e.g. heading→bold+larger; muted→dim fg via `rgb(var(--c-fg)/0.6)`; code→monospace; link→accent+underline-on-hover; error→error token).

- [ ] **Step 2: fail → implement → pass.** A variant→style map + size→style map merged onto a `Text`. Colors strictly from tokens (spec §CSS conventions — no hardcoded palette).

- [ ] **Step 3: Spec-page entry** rendering all 24 combinations.
- [ ] **Step 4: Commit** `feat(phase-1): Label widget`.

---

## Task 5: Button widget (9 variants × 3 sizes)

**Files:** Create `js/lib/pc-ui/widgets/button.ts`; Test `button.test.ts`; Playwright for hover/active/disabled.

> Per spec §"Lessons from v1" #1: variants are non-optional. Ship all 9 (`default/primary/subtle/ghost/link/toolbar/mini/iconOnly/help`) now; `help` is the round "?" classic-dialog button. Phase 3 (Calc) is the definitive variants×sizes consumer — this task must make Calc's grid expressible without `styled()`.

- [ ] **Step 1: Failing test** — variant×size→style matrix; `onClick` passthrough; `disabled` sets the disabled style + suppresses `onClick`; `icon` prop (name) renders an `Icon` child; `iconOnly` collapses padding to square.
- [ ] **Step 2: fail → implement → pass.** Reuse `cb-toolbar`/button styling tokens from v1 base.css as the style source (hover/border/`[data-active]`), expressed as emotion `&:hover` / `&[data-active]` nested selectors. All colors via tokens.
- [ ] **Step 3: Playwright** — hover/active/focus-visible/disabled visuals for `default` + `primary`. Screenshot.
- [ ] **Step 4: Spec-page entry** — 27 combos + disabled + with-icon states.
- [ ] **Step 5: Commit** `feat(phase-1): Button widget (all 9 variants)`.

---

## Task 6: Icon widget

**Files:** Create `js/lib/pc-ui/widgets/icon.ts`; Test `icon.test.ts`.

- [ ] **Step 1: Failing test** — `Icon({ name: "trash", size: 16 })` → a masked `Image`/`Box` with the `px-trash` class (spec §Icons: SVG masks only, never text/emoji), size applied, `color` → `background-color` of the mask.
- [ ] **Step 2: fail → implement → pass.** Map `name` → `px-<name>` class from `css/icons.css`; resolve `color` to a token by default (`rgb(var(--c-fg))`). Document: adding a new glyph still goes through `img/icons/` + `scripts/build-icon-manifest.py` (unchanged from v1).
- [ ] **Step 3: Spec-page entry** — a grid of representative icons at 3 sizes.
- [ ] **Step 4: Commit** `feat(phase-1): Icon widget`.

---

## Task 7: Tooltip widget

**Files:** Create `js/lib/pc-ui/widgets/tooltip.ts`; Test + Playwright.

- [ ] **Step 1: Failing test** — `Tooltip({ text: "Save" }, Button(...))` wraps the child and carries the tooltip text in spec output; no native `title=""` (spec §UI primitives — never browser-native).
- [ ] **Step 2: fail → implement → pass.** Declarative wrapper over the system tooltip manager (a body-mounted floater shown on hover/focus of the wrapped child). The manager lives system-side; the widget registers the child + text via the renderer's host-realm hook. Verify the floater appears on hover in Playwright (shadow-pierced).
- [ ] **Step 3: Spec-page entry + commit** `feat(phase-1): Tooltip widget`.

---

## Task 8: `Window` widget + window manager + cluster wiring

**This is the phase's biggest task.** Split into sub-commits. Files: `js/lib/pc-ui-dom/widgets/window.ts`, `js/lib/pc-ui/widgets/app-root.ts`, `js/system/window-manager/index.ts`, `js/system/window-manager/clusters.ts`; carry `js/window-clusters.js`. Tests: bun for the parts that are pure (chrome-flag → style/attr resolution, persistence-key derivation), Playwright for all interaction.

> Full prop surface is spec §"Window chrome" (identity, geometry, caching, chrome opts, cluster+dock, lifecycle, keyboard). Behavioral parity is the bar. Reuse v1's `window-clusters.js` (~321 LOC) **unchanged** for the cluster math.

- [ ] **Step 1: Carry the cluster algorithm.** Copy `js/window-clusters.js` from v1 (`git show <v1-ref>:js/window-clusters.js`) into place unchanged. Add a bun test asserting a couple of its pure functions (`isDescendantOf`, `findDockTarget` geometry) still behave (it's framework-agnostic math). Commit `feat(phase-1): carry window-clusters.js cluster algorithm`.

- [ ] **Step 2: Window-manager core.** `js/system/window-manager/index.ts` — focus stack + z-order + `activate(instanceKey)` (fires `onActivate`/`onDeactivate`), modal/sheet host, the global `composedPath()` drag handlers (spec §Shadow DOM: ~30 LOC host-side). bun-test the focus-stack ordering logic (pure). Commit.

- [ ] **Step 3: Window chrome — render + geometry.** Implement `Window` rendering the titlebar (label/close/minimize/maximize/collapse/resize) + body Shadow host, reading chrome from the `--cb-*` custom properties (spec §AppRoot chrome props), applying `width`/`height`/`minWidth`/`minHeight`/`center`/`persistPosition`. **Pass `width`+`height` always** (spec UI-primitives rule; warn+fallback 600×420 if missing). bun-test the flag→attribute/style resolution (e.g. `utility:true` → compact titlebar height var; `noTitlebar` → omit titlebar; `noResize` → omit resize handle). Commit.

- [ ] **Step 4: Window interaction.** Drag (titlebar / `dragAnywhere`), resize (+`resizeY`-only), minimize/maximize/close, `noClose`/`noMinimize`/`noMaximize`/`noActivate`/`noTaskButton`, `sticky`, `alwaysOnTop`, `modal` (+`sheet` attach to a `WindowRef`). Playwright-verify each: drag moves, resize resizes, close fires `onClose`, modal blocks the parent. Commit.

- [ ] **Step 5: Lifecycle hooks.** `onClose`, `onBeforeClose` (return `false` aborts — Playwright: a window with `onBeforeClose: () => false` won't close), `onFileDrop` (system parses the drop, hands `{path,name,blob}[]`), `onActivate`/`onDeactivate`. `captureKeyboard` (capture-phase shortcut priority — verified more fully in Phase 4/7, but wire the flag now). Commit.

- [ ] **Step 6: Cluster + dock props.** Wire `group`/`groupLead`/`dockTo`/`dockSide`/`dockAlign`/`userClosed` to `clusters.ts` (the adapter binding `window-clusters.js` to reactive props): drag-together, edge-snap, reflow, bring-to-front co-activation, `cb-docks:<group>`/`cb-open:<group>` persistence, close cascade. **Amp is the only v1 cluster consumer (spec §cluster) — defer full multi-window cluster validation to when Amp ports (Phase 8); Phase 1 wires the props + a 2-window smoke test.** Commit.

- [ ] **Step 7: `AppRoot`.** Implement `AppRoot({ id, theme })` — applies `theme` CSS-var overrides to the app's window roots, provides app-level Solid context (`id`, `theme`). The system wraps a bare `App()` return in an implicit `AppRoot({ id: manifestId })` (spec §AppRoot). bun-test that `theme` vars land on the root; Playwright-verify Stickies-style chrome override (`--cb-titlebar-bg`). Commit.

- [ ] **Step 8: Replace the Phase-0 stub.** Delete `js/lib/pc-ui/phase0-stubs.ts`; export the real `Window` + `AppRoot` from `js/lib/pc-ui/index.ts`. Re-run the hello-world app (Phase 0 Task 13) against the real Window — it must still render. Screenshot before/after. Commit `feat(phase-1): real Window widget replaces Phase 0 stub`.

---

## Task 9: Widget Spec app

**Files:** `js/apps/widget-spec/{manifest.ts,index.tsx}` + `entries/<widget>.tsx` per widget.

> Spec §"Test strategy" makes this the living documentation + visual-diff baseline. Spec §"Open questions" flags spec-page authoring effort (~700 entries eventually) and suggests auto-generation from per-widget metadata — **for Phase 1, hand-author the ~7 foundation entries**; introduce a metadata-driven generator only if it earns its keep later (YAGNI now).

- [ ] **Step 1: App skeleton** — a `Window` with a `Sidebar`-less simple list (Sidebar is Phase 2) routing to one entry per widget. Each entry renders the widget across variants × sizes × states in labelled rows.
- [ ] **Step 2: Backfill the entries** deferred from Tasks 3–8 (VStack/HStack/Grid, Label, Button, Icon, Tooltip, Window/AppRoot). Each entry file `export default function Entry()`.
- [ ] **Step 3: Register** in the app registry; launch via registry; Playwright smoke (no console errors) + full-page screenshot per entry → the visual baseline.
- [ ] **Step 4: Commit** `feat(phase-1): Widget Spec app with foundation entries`.

---

## Task 10: Port the existing spec/docs page to a real Window app

> Spec §"Phase 1" deliverable: "Spec page app skeleton." This is the project's existing static spec page rendered as a real windowed app — the first non-hello app, proving the foundation carries real content.

- [ ] **Step 1: Manifest + app.** `js/apps/specpage/` — `App()` returns a `Window` (singleton) whose body is the spec content composed from `VStack`/`Label`/`Box`. Pull copy from the existing page if one exists; otherwise a short "pc-ui v2" about-page is fine.
- [ ] **Step 2: Verify** — launch, screenshot, no console errors, tsc + lint + bun test green.
- [ ] **Step 3: Commit** `feat(phase-1): spec page app on the real Window`.

---

## Self-review (against spec §"Rollout → Phase 1")

- **Primitives: Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range, NativeSelect, FileInput + styled()** → Tasks 1, 2. ✓ (Canvas: prop surface now; Skia paint deferred to canvas spec, noted.)
- **Foundation widgets: VStack/HStack/Grid, Label, Button, Icon, Tooltip** → Tasks 3–7. ✓
- **Window widget with full chrome opt prop surface** → Task 8 (all of spec §"Window chrome" + cluster/dock parity). ✓
- **Spec page app skeleton** → Task 10; plus Widget Spec app (Task 9) for the test-strategy baseline. ✓
- **Variants non-optional (Lessons #1)** → Button ships all 9 variants (Task 5), Label all 8 (Task 4). ✓
- **No inline `style:{}` bloat / tokens-only colors / cursor vars** → enforced per-widget; flagged in Tasks 4–6.

**Carry-over correction:** the spec lists `styled.js`, the renderer, and emotion as "carried from the current branch as-is" — but Phase 0 established those fresh (the discarded branch's versions were non-working). This phase builds `styled.ts` fresh too (Task 1).

**Hand-off to Phase 2:** Filer needs Sidebar/Toolbar/Statusbar/Tree/ListTile/ListView/ContextMenu/Dialog/FormField + `pc-os/vfs`/`dialog`/`files`. None exist yet — that's Phase 2's scope.
