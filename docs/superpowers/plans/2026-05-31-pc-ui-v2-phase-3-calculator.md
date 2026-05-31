# pc-ui v2 — Phase 3: Calculator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 4 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 3; §"Module imports inside an app" — the canonical Calc singleton). **~1 day.**
>
> **Assumes Phases 0–2 landed:** sandbox + renderer + emotion (P0); primitives, `styled()`, `Button` (all 9 variants × 3 sizes), `Label`, `VStack`/`HStack`/`Grid`, the real `Window` + `AppRoot` (P1); `pc-os/storage` may be wired in P2's facade pass — if not, this phase adds the trivial `pc-os/storage` facade (Task 1).

**Goal:** Ship Calculator — a tiny singleton app — as the **definitive consumer that pins Button variants × sizes** (spec §Phase 3) and demonstrates a singleton `Window` with simple reactive state. If any Button variant/size needed for a clean calculator keypad is missing or wrong, fix it in the Phase-1 `Button` widget (this is the app that proves the keypad is expressible without `styled()`).

**Architecture:** One `Window({ singleton: true })`. Reactive display state via `createSignal`. A `Grid` of `Button`s for the keypad. Pure arithmetic/parse logic in a co-located `engine.ts`, unit-tested headless under bun (it imports cleanly with no DOM — the project's "leaf logic is bun-tested" rule). Optional: persist the last result / memory register via `pc-os/storage`.

**Tech Stack:** `pc-ui` (`Window`, `Grid`, `Button`, `Label`), `pc-os/storage`, `pc-os/keyboard` (number-key + operator entry). bun for the engine; Playwright for the rendered keypad.

---

## File structure

| File | Responsibility |
|---|---|
| `js/lib/pc-os/storage.ts` | facade over carried localStorage helper (if not already built in P2): `get/set/getJson/setJson/remove/clear/subscribe`, namespaced per app |
| `js/system/services/storage.ts` | carried v1 storage helper (if not already moved) |
| `js/apps/calc/manifest.ts` | `{ id:"calc", title:"Calculator", icon:"calculator", kind:"app", category:"tool" }` |
| `js/apps/calc/engine.ts` | pure calc engine: input state machine + arithmetic (no DOM) |
| `js/apps/calc/engine.test.ts` | bun tests for the engine |
| `js/apps/calc/index.tsx` | `App()` — singleton Window + reactive keypad |
| `js/apps/widget-spec/entries/button.tsx` | (verify) Button entry already covers all variants — augment if Calc surfaces a gap |

---

## Task 1: `pc-os/storage` facade (if not already present)

**Files:** `js/system/services/storage.ts` (carry), `js/lib/pc-os/storage.ts`; test.

- [ ] **Step 1:** If `pc-os/storage` already exists from a Phase-2 facade pass, **skip this task** (verify it exports `get/set/getJson/setJson/remove/clear/subscribe` and is namespaced per app, then move on). Otherwise continue.
- [ ] **Step 2: Carry** v1's localStorage helper to `js/system/services/storage.ts`.
- [ ] **Step 3: Failing test** — facade exports the 7 functions; keys are namespaced per calling app (`cb.<appId>.<key>`); `getJson`/`setJson` round-trip; `subscribe(key, handler)` fires on cross-tab change.
- [ ] **Step 4: implement → pass.** Add `"pc-os/storage"` to `js/system/module-map.ts`.
- [ ] **Step 5: Commit** `feat(phase-3): pc-os/storage facade`.

---

## Task 2: Calculator engine (pure, bun-tested)

**Files:** `js/apps/calc/engine.ts`, `engine.test.ts`.

- [ ] **Step 1: Write the failing test** capturing the input state machine (the behavior every calculator needs — this is where correctness lives, away from the DOM):

```ts
import { test, expect } from "bun:test";
import { createCalc } from "./engine.ts";

test("digit entry builds the display", () => {
  const c = createCalc();
  c.input("1"); c.input("2");
  expect(c.display()).toBe("12");
});

test("basic arithmetic", () => {
  const c = createCalc();
  c.input("7"); c.op("+"); c.input("8"); c.equals();
  expect(c.display()).toBe("15");
});

test("chained operations apply the pending op", () => {
  const c = createCalc();
  c.input("2"); c.op("+"); c.input("3"); c.op("*"); // applies 2+3=5 before *
  expect(c.display()).toBe("5");
  c.input("4"); c.equals();
  expect(c.display()).toBe("20");
});

test("clear resets to 0; decimal point is idempotent", () => {
  const c = createCalc();
  c.input("5"); c.clear();
  expect(c.display()).toBe("0");
  c.input("1"); c.dot(); c.dot(); c.input("5");
  expect(c.display()).toBe("1.5");
});

test("divide by zero shows an error state, recoverable by clear", () => {
  const c = createCalc();
  c.input("5"); c.op("/"); c.input("0"); c.equals();
  expect(c.display()).toBe("Error");
  c.clear();
  expect(c.display()).toBe("0");
});
```

- [ ] **Step 2: Run, expect fail.** `bun test js/apps/calc/engine.test.ts`.
- [ ] **Step 3: Implement `createCalc()`** — a small state machine (`current`, `accumulator`, `pendingOp`, `justEvaluated`, `error`) exposing `input(d)`, `op(o)`, `dot()`, `equals()`, `clear()`, and a `display()` getter. Pure — no imports of DOM/storage.
- [ ] **Step 4: Run, expect pass.** All 5 tests PASS.
- [ ] **Step 5: Commit** `feat(phase-3): calculator engine + tests`.

---

## Task 3: Calculator app (singleton Window + reactive keypad)

**Files:** `js/apps/calc/{manifest.ts,index.tsx}`; Playwright.

- [ ] **Step 1: Manifest** — singleton tool app; `width: 240, height: 320` (spec §"Module imports" Calc example dims).
- [ ] **Step 2: App** — model on spec §"Module imports inside an app":

```tsx
import { Window, Grid, Button, Label } from "pc-ui";
import { createSignal } from "pc-ui";
import { createCalc } from "./engine.ts";

export function App() {
  const calc = createCalc();
  const [display, setDisplay] = createSignal(calc.display());
  const sync = () => setDisplay(calc.display());
  const press = (fn: () => void) => { fn(); sync(); };

  return (
    <Window title="Calculator" width={240} height={320} singleton>
      <Label variant="value" size="lg">{display()}</Label>
      <Grid gap={4} /* 4-column keypad */>
        {/* digit buttons: variant="default"; operators: variant="primary";
            clear: variant="subtle"; equals: variant="primary" spanning a column.
            Each onClick={() => press(() => calc.input("7"))} etc. */}
      </Grid>
    </Window>
  );
}
```

> **The Button-variant proof (spec §Phase 3):** lay the keypad out using only Button `variant`/`size` props — digits `default`, operators `primary`, `C`/`±`/`%` `subtle`, `=` `primary`. **No `styled()` should be needed.** If you reach for `styled()` or inline `style:{}` to make the keypad look right, that's a signal the Phase-1 `Button` variant set is incomplete — go fix `button.ts` (add/adjust the variant) rather than patching it in Calc. Record any such fix as a follow-up commit to the Phase-1 widget.

- [ ] **Step 3: Keyboard entry** — wire `pc-os/keyboard` (or the `KeyboardShortcut` widget) so number keys, `+ - * /`, `Enter`(=), `Esc`(clear), and `.` drive the same engine methods. Window-scoped.
- [ ] **Step 4: Playwright** — launch, click `7 + 8 =` → display `15`; type `2 * 3 Enter` on the keyboard → `6`; screenshot the keypad and surface via SendUserFile.
- [ ] **Step 5: Gate** — `bunx tsc --noEmit && bun test && bun scripts/lint-dom-ban.mjs` green; confirm zero `styled()`/inline-style in `index.tsx`.
- [ ] **Step 6: Commit** `feat(phase-3): Calculator app (singleton, reactive, all-Button keypad)`.

---

## Self-review (against spec §"Rollout → Phase 3")

- **Tiny app, drives Button variants × sizes definitively** → Task 3 Step 2 (keypad uses only variants; gaps fixed upstream in `button.ts`). ✓
- **Singleton app with simple reactive state** → Task 3 (`singleton` Window + `createSignal` display). ✓
- **Engine logic bun-tested headless** → Task 2 (pure `engine.ts`, the project's leaf-logic rule). ✓

**Hand-off to Phase 4:** Text editor — the first document app + first collab app. Needs DocumentWindow, TextField, CodeEditor, Webview, the `pc-os-widgets/collab` lib, and the full `pc-os/yjs` pipeline. Substantially larger; gets its own plan with the collab architecture spelled out.
