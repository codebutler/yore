# Slice D — Calc styles itself in the designer: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `apps/calc/calc.wap`'s `formLoad` keeps only program logic (init and two bindings); every look it set in code is a designer property, mobile override or state look, so the Wrench canvas shows the real calculator.

**Architecture:** Data-only change to one project file, written in the canonical form the project serializer produces, verified against the pre-change run window in both renderers.

**Tech Stack:** Wrench project YAML (`sdk/wren/runtime/project-model.ts`), Wren, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-wrench-state-styles-design.md` (slice D). Depends on slices A–C (#1964, #1987, #2012), which this branch stacks on.

## Global Constraints

- After the change `formLoad` is exactly: `CalcState.init()`, `resultText.bindText(CalcState.displaySignal)`, and the four operator keys' `bindSelected(Signal.computed { CalcState.pending == <tag> })`. `formKeyDown`, `keyClick`, the `CalcState`/`Verbs` modules, help and verbs are unchanged.
- The file must be byte-stable under the project serializer: `serializeProject(parseProject(text)) === text` (use the real serializer to write it — load, edit through form-model helpers, serialize — rather than hand-typing YAML).
- Mapping of every removed line (the binding decisions):
  - `this.background = Color.window`, `body.background(Color.window)` → deleted (a run form already paints the window colour; `formPaint` in `run-view.ts`).
  - `resultText`: `ariaLabel("Calculator display")` → prop `ariaLabel`; `.padX(mobile ? 20 : 10)` → `padX: 10`, mobile `padX: 20`; `.padY(mobile ? 18 : 8)` → `padY: 8`, mobile `padY: 18`; `.lineHeight(1.05)` → `lineHeight: 1.05`; `.nowrap()` → `nowrap: true`; `.rounded(0)`, `.minW(0)` (Fill already gives 0), `.displayFont()` (the `font: display 26px` prop already says it) → deleted.
  - Every key: `.ariaLabel(button.text)` → deleted (a Button's caption is its accessible name); `.noOutline()` → deleted (keys keep the focus ring — an intended visible change); `.size(mobile ? 28 : 18)` → the key's `font` prop at 18px, mobile 28px; operators and `=`: `.weight("bold")` → bold in the same Font value; `.rounded(0)`, `.minW(0)` → deleted; `.padX(0)` → `padX: 0`; `.padY(mobile ? 0 : 8)` → `padY: 8`, mobile `padY: 0`.
  - `=` and operators' `.hover`/`.active` → deleted (slice A washes now layer over their tints — an intended small difference in hover/pressed alpha).
  - Operators' `.selectedStyle(background accent@0.28, foreground foreground)` → a Selected state look `{ background: accent@0.28, foreground: foreground, border: accent@0.4 }` (the border keeps the key's normal accent 0.4 border instead of slice A's default latched 0.7 border, so the pending operator looks as it did).
  - `keyZero.colSpan(2)` → `colSpan: 2`.
  - `if (mobile) keypad.grow().minH(0).gridRows([fr 1 ×5])` → keypad mobile overrides `heightSizing: fill` and `gridRowSizes: "1 1 1 1 1"`.
  - Imports drop to what the remaining code uses.
- No toolkit, runtime or Wrench code changes in this slice. If a mapping can't be expressed, stop and report — don't add code to make it fit.
- Gates: `bun run lint && bun run format:check && bun run typecheck`; tests `apps/calc/*.test.ts` and the sample/fixture-loading tests.

## Review Focus

1. Pending operator (press 7 then +): background accent 0.28, foreground, border unchanged from before — DOM and Skia.
2. Mobile layout: keypad fills the remaining height with five equal rows; keys 28px; display padding 20/18.
3. Keyboard focus: tabbing to a key shows the focus ring (it didn't before — intended).
4. The designer canvas (Wrench, Design tab) shows the styled calculator, not grey placeholder keys.
5. The display text doesn't wrap and right-aligns at 26px display font with line height 1.05.

---

### Task 1: Rewrite `calc.wap`

**Files:**
- Modify: `apps/calc/calc.wap`
- Create (throwaway, not committed): a bun script under `$TMPDIR` that parses the project with `parseProject`, applies the mapping with the form-model helpers (`setProp`, `setMobileValue`/`setMobileOverride`, `setStateLook`, `setStateValue`), replaces the form's `code`, and writes `serializeProject(...)` back.
- Test: `apps/calc/calc-wrap.test.ts` (add a test)

- [ ] **Step 1: Write the failing test** in `calc-wrap.test.ts`, "Calc's form code only wires behaviour": parse `calc.wap`; the form code contains no `.hover(`, `.active(`, `.selectedStyle(`, `.padX(`, `.padY(`, `.rounded(`, `.size(`, `.noOutline(`, `Screen.mobile`; each operator key has `states.selected` = `{ background: "accent@0.28", foreground: "foreground", border: "accent@0.4" }` (as stored text); `keyZero.props.colSpan === 2`; the keypad's `mobile.gridRowSizes === "1 1 1 1 1"`; `serializeProject(parseProject(text)) === text`.
- [ ] **Step 2: Run** `bun test apps/calc/calc-wrap.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the mapping with the script; read the resulting diff and confirm only the intended props/mobile/states/code changed.
- [ ] **Step 4: Run** `bun test apps/calc/` plus the sample/fixture-loading tests (`git grep -l "test-fixtures/wrench\|\.wap" -- '*.test.ts'`) and `bun run lint && bun run format:check && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(calc): Calc's looks live in the designer`.

### Task 2: Verify against the pre-change Calc

- [ ] **Step 1:** Serve this branch and a reference worktree at this branch's base (`git worktree add $TMPDIR/pc-ref-calc <base>`), each with `python3 dev-server.py <port>`.
- [ ] **Step 2:** agent-browser (`?user=Eric&saver=0&welcome=0`), DOM and `&renderer=skia`, desktop and a mobile viewport (`set viewport 390 844` plus whatever makes `isMobile()` true — check `sdk/system/environment.ts`): open the installed Calc (`agentOpen({file:'/Apps/Accessories/Calc.wap'})` runs it) on both revs; screenshot rest, hover an operator, press-and-hold an operator, pending operator (7 then +), Tab focus on a key. Compare pairs; the only differences allowed are the Global Constraints' "intended" ones.
- [ ] **Step 3:** Open Calc in Wrench on both revs (Design tab) and screenshot the canvas: before = plain keys, after = the styled calculator.
- [ ] **Step 4:** Read every PNG; list each pair as identical or as an intended difference.
