# Wrench live preview of bound properties: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Wrench's Design canvas, a bound property shows the value its formula produces (Calc's display reads `0`, an operator's Selected its real state) instead of `= formula` or the row default.

**Architecture:** A one-shot, sandboxed headless boot of the form — project modules' top level, the form's tray components and its bindings, but not Load and no event handlers — in a worker VM with fake desktop services and a watchdog, built on the Tests panel's headless booter (`sdk/wren/runtime/testing/program-host.ts`). It returns each bound row's value; the VM is disposed at once. Wrench runs it debounced after edits and paints the values; Properties keeps showing `= formula`.

**Tech Stack:** TypeScript, Wren worker VMs, bun:test, agent-browser.

**Decision (Eric, 2026-10-27):** reverse F15 decision 5 / F16 § 5.5 ("no code runs in the designer") for bound-row previews, option A of three (live preview / sample values / styled formula).

## Global Constraints

- What runs: every project module's top-level code, the form's `tray_()` and `bindings_()` — exactly what a Run does before Load. Never Load, Show, event handlers, or a `Main.run()`.
- Where: a worker VM (`thread: "worker"`), the desktop services are the program-host fakes (no real files, network, mail, dialogs), with a watchdog of 500 ms per boot that ends the VM (`onNotResponding: (c) => c.end()`).
- One-shot: boot, read every bound row, dispose. No VM survives a preview, so timers and other components can't keep running.
- When: debounced 300 ms after the form's document, any module's code, or the form's code changes; at most one preview in flight per open form (a newer request supersedes an older one; its result is dropped).
- What is read: for each `binds` entry of each control, the row's value as the widget reports it after `bindings_()` (`instance.get(key)`), marshalled to `PropValue` (string, number, boolean, or colour text). A value that isn't a scalar is skipped.
- Display: before the first preview arrives (or when a preview fails), a bound text row shows its formula as today and other bound rows their default; once a preview arrives, every bound row it read paints that value. A preview failure (compile error, runtime error, watchdog) keeps the last good values, and reports one line to Wrench's Output per distinct error (not per keystroke).
- Properties still shows the row as bound (`= formula`); the preview never writes the document.
- Applies to built-in controls on the canvas (incl. Repeater ghost rows and UserControl-forwarded props only if it falls out naturally; otherwise they keep today's behaviour — say which).
- Debug: `localStorage["yore.wrench.previewDebug"]="1"` → `[wrench-preview]` lines (request, boot ms, values read, errors, superseded).
- No app-specific branches. Gates: `bun run lint && bun run format:check && bun run typecheck` plus each task's named tests.

## Review Focus

1. A form whose module top level loops forever: the watchdog ends the preview within ~500 ms, the designer stays responsive, Output shows one line.
2. A form with a Timer component bound into a row: one preview reads the value once; no timer keeps ticking afterwards (no further VM activity).
3. Typing quickly in a Code tab: previews are debounced and superseded; no stale result paints over a newer one.
4. A module that calls a desktop service at top level (files, network): it hits the fakes, never the real service.
5. Calc: the display reads `0` on the canvas; with `CalcState` changed so `pending` starts as `"+"`, the `+` key paints selected.

---

### Task 1: `previewBoundValues` — the headless one-shot boot

**Files:**
- Modify: `sdk/wren/runtime/testing/program-host.ts` (an option that boots through `bindings_()` and stops before Load — e.g. `stopBeforeLoad: true` — reusing the existing boot sequence; no copy of it)
- Create: `sdk/wren/runtime/design-preview.ts` — `previewBoundValues(project: ProjectDoc, formName: string, opts: { file?: string; libraries?: …; signal?: AbortSignal; budgetMs?: number }): Promise<BoundPreview>`; `BoundPreview = { values: ReadonlyMap<string /* controlId */, Readonly<Record<string, PropValue>>>; error?: string }`
- Test: `sdk/wren/runtime/design-preview.test.ts`

**Interfaces:**
- Produces: `previewBoundValues` and `BoundPreview` as above. It never throws for program faults (compile/runtime/watchdog → `error` with an empty or partial `values`); it rejects only when aborted.

- [ ] **Step 1: Write the failing tests:** (a) a form with a Label whose Text is bound to `Data.greeting` where a module defines `class Data { static greeting { "hi" } }` → values has `{ text: "hi" }` for that control; (b) a module with `class S { static init() { __v = Signal.new(0) } static v { __v } }` + top-level `S.init()`, a Label bound to `S.v.value` → `0`; a Button's Selected bound to `S.v.value == 0` → `true`; (c) a form with a Load handler that would set a Label's text — the preview shows the bound value, and Load never ran (a module counter Load increments stays 0, read through a second bound row); (d) a module top level `while (true) {}` → resolves within ~1 s with `error` naming the watchdog; (e) a compile error in form code → `error` with the compiler's message; (f) a module that writes a file through `system/files` at top level → resolves, and the real VFS is untouched (the fakes took it); (g) aborting the signal mid-boot rejects and disposes the VM.
- [ ] **Step 2: Run** `bun test sdk/wren/runtime/design-preview.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** on program-host (worker thread, fakes, watchdog `{ budgetMs: 500, onNotResponding: (c) => c.end() }`), read each bound row via the control instances' `get(key)`, marshal, dispose in `finally`.
- [ ] **Step 4: Run** the test file plus `sdk/wren/runtime/testing/*.test.ts` and `sdk/wren/runtime/binds.test.ts`, then `bun run typecheck` — Expected: PASS; existing program-host behaviour unchanged.
- [ ] **Step 5: Commit** — `feat(wrench): a one-shot headless preview of a form's bound values`.

### Task 2: The designer paints previewed values

**Files:**
- Create: `apps/wrench/live-preview.ts` — `createLivePreview({ project: () => ProjectDoc, form: () => string | null, onValues, onError })` → `{ request(): void; values(): ReadonlyMap<…>; dispose(): void }`: the debounce (300 ms), supersede, last-good values, one Output line per distinct error, the debug lines
- Modify: `apps/wrench/view.ts` (`designProps` ~1846: a bound row the preview read shows its previewed value; otherwise today's behaviour; request a preview when the design doc / module code / form code changes; dispose with the view)
- Test: `apps/wrench/live-preview.test.ts`, `apps/wrench/view.test.ts`

**Interfaces:**
- Consumes: `previewBoundValues` (Task 1).

- [ ] **Step 1: Write the failing tests:** live-preview: three `request()`s within 300 ms boot once; a slower older preview resolving after a newer one is dropped; an error keeps the last values and calls `onError` once for the same message twice; `dispose()` aborts an in-flight preview. view: a bound Text row on the canvas shows the previewed value after the preview resolves and `= formula` before; a bound boolean row paints the previewed value; Properties still shows the formula.
- [ ] **Step 2: Run** `bun test apps/wrench/live-preview.test.ts apps/wrench/view.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Use the form's Output channel Wrench already uses for design-time messages (find where UserControl preview errors go).
- [ ] **Step 4: Run** the Step 2 files plus `apps/wrench/store.test.ts` and `bun run typecheck`, lint, format:check — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(wrench): the designer paints bound properties' live values`.

### Task 3: Docs, verification, PR

- [ ] **Step 1:** Record the reversal: a short dated note in `docs/superpowers/plans/2026-09-30-wrench-f15.md` (decision 5) and `docs/superpowers/plans/2026-10-01-f16-reactive-binding-design.md` (§ 5.5 and the "Not design-time execution" line) pointing to this plan; update `apps/wrench/help.md`'s Data binding section (the canvas shows a bound property's current value; Properties shows the formula; what runs and what doesn't).
- [ ] **Step 2:** Gates: `bun run lint && bun run format:check && bun run typecheck` — exit 0.
- [ ] **Step 3:** agent-browser (`?user=Eric&saver=0&welcome=0`), DOM and `&renderer=skia`: open Calc in Wrench (Save Copy) — the display reads `0`; edit `CalcState` so the display starts at `"42"` → the canvas updates within a second; add `while (true) {}` to a module top level → the canvas keeps its last values, Output shows one watchdog line, Wrench stays responsive; remove it → values come back. Screenshot each; read every PNG.
