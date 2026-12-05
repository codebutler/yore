# Standalone Wren Apps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Wrench form app (Calc, Tasks, Telnet, Porthole) packaged with the Bun build runs on the single-app runtime with only the Wren modules and services its program reaches.

**Architecture:** The build reads the prepared Wren program's imports, closes them over the generated modules a returned value can bring in, and emits a reduced bindings source that serves only those modules. The `.wap` registers as `createSingleAppRuntime`'s one catalog entry, the Bun launcher starts the existing Wren worker composition (`sdk/wren/vm-worker.ts`), and service bindings come from the same import-graph selection native apps use. The full-desktop Wrench runtime is deleted.

**Tech Stack:** TypeScript, Bun (build, workers, tests), the Wren VM (`vendor/wren/wren.wasm`), the generated Wren bindings (`sdk/wren/generated/`).

**Spec:** `docs/superpowers/specs/2026-12-04-standalone-wren-apps-design.md`

## Global Constraints

- The packaged app runs on `createSingleAppRuntime` (`shell/platforms/macos-app/runtime.ts`); `shell/platforms/yoreos.ts` is not in its graph.
- The carried Wren module set is derived from the prepared program (`prepareProgram`, `sdk/wren/runtime/program-source.ts`) and the generated descriptors. No hand-written module list, and no branch on an app id, `.wap` name or Wren class name.
- A module the package does not carry fails at the Wren `import` with "`<module>` is not available in a standalone app". There is no fallback to the full bindings or the desktop runtime.
- Wren drawing fails with "Wren drawing is not available in a standalone app".
- A program importing `@libraries/…` is refused at build time with a message naming the library. `wallpaper`/`saver` entries are skipped and listed with the reason.
- "No designer" means Wrench's designer UI; `sdk/wren/generated/designer/` stays.
- YoreOS behaviour is unchanged (browser and Bun desktop).
- `.claude/rules/platform-layering.md` "Platforms" and `shell/platforms/seams.ts` stay accurate.

## Review Focus

1. **A handle of a class whose module the program never imported** (e.g. a `Files` call returning an `Entry`, or a widget event's sample class). It must arrive as its class, not fail. Task 1 tests the closure includes it.
2. **Modules Wrench inserts for the program** (prelude: `system/program`, `system/wallpaper`, `std/color`; per project `gui/form`, `gui/commands`, `system/tray`; control types' modules and `std/font` from `control-source.ts`). Calc's forms must load. Task 1 tests these are in Calc's set.
3. **⌘Q while the Wren VM is parked in a host call** (e.g. waiting on a dialog). Quit must finish, and the worker must be terminated, not left running. Task 4 tests it.
4. **A Wren runtime error in a packaged app.** It is reported the way YoreOS reports it (Wrench's runtime error path), not a silently frozen window. Task 4 tests a fixture `.wap` that throws in its Load event.
5. **Calc in YoreOS after the run-time split.** It opens and computes in the browser exactly as before. Task 3 checks it with agent-browser.

---

### Task 1: The carried Wren module set

**Files:**
- Create: `scripts/native/scriptc/standalone/wren-modules.ts`, `scripts/native/scriptc/standalone/wren-modules.test.ts`

**Interfaces:**
- Produces:
  - `export async function programWrenImports(project: ProjectDoc): Promise<string[]>`: every Wren module path the **prepared** program imports. It runs `prepareProgram` with a `readLibrary` that rejects `@libraries/…`. It reads `import "<path>"` from all units plus `prelude`, `boot`, `answers`, `documents` and `startup`. It excludes the project's own units.
  - `export function closeWrenModules(imports: readonly string[]): string[]`: sorted generated module paths. The set is the imports plus every module owning a class that a reached module's members return, take as a record field, or pass to a block, recursively. Use `GENERATED_MODULES` descriptors (`sdk/wren/generated/index.ts`) and the bootstrap's class→module map. Hand-written library modules (`std/json`, `std/signal`, …) pass through as-is.
  - `export class WrenLibraryRefusal extends Error`: thrown by `programWrenImports` with message `"<project name> imports the Wrench library <name>, which standalone apps do not carry yet"`.

- [ ] **Step 1: Write the failing tests:**
  - **Calc's set:** `closeWrenModules(await programWrenImports(calc))` contains `gui/form`, `system/program`, `std/color`, `std/font`, and the module of every control type Calc's forms place. It contains no module under `apps/`.
  - **Closure follows returned classes:** a fixture whose only import is `system/files` gets the module owning `Entry`, and whatever `Entry`'s members return, transitively.
  - **Shipped form apps load:** every shipped form app (Calc, Tasks, Telnet, Porthole, read through `SHIPPED_WRAP_PROJECTS`) returns a set. Every path in it is a `GENERATED_MODULES` path or a hand-written library module.
  - **Libraries are refused:** Hearts (`apps/wrench/samples/`) throws `WrenLibraryRefusal`, and its message names `Card Table`.
- [ ] **Step 2: Run** `bun test scripts/native/scriptc/standalone/wren-modules.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement both functions and the refusal in `wren-modules.ts`.**
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(standalone): the Wren modules a packaged program reaches`.

### Task 2: A bindings source that carries only its modules

**Files:**
- Modify: `sdk/wren/generated-bindings-source.ts` (add `modules`), `sdk/wren/stdlib.ts` (`loadStdlibModules`, `stdlibModuleNames`, `stdlibBindings` honour it), and the Wren `Runtime.modules` / `RuntimeModules_` source they emit
- Test: `sdk/wren/stdlib.test.ts`, a new `sdk/wren/reduced-modules-vm.test.ts`

**Interfaces:**
- Produces: `GeneratedBindingsSource.modules?: readonly string[]`. Absent means every generated module (today's behaviour; `fullGeneratedBindings` sets none). Present means only these generated modules' Wren source is served and listed. A Wren `import` of any other generated module fails to compile with the message `"<module> is not available in a standalone app"`.
- Consumes: Task 1's `closeWrenModules` output is what the build passes as `modules` (Task 4).

- [ ] **Step 1: Write the failing tests:**
  - A VM bound to a source with `modules: ["std/color", "system/program"]` compiles `import "std/color" for Color`.
  - The same VM fails `import "system/files" for Files` with a compile error whose text contains `system/files is not available in a standalone app`.
  - `Runtime.modules` lists only the carried modules plus the hand-written ones.
  - With `fullGeneratedBindings`, today's `stdlib.test.ts` expectations are unchanged.
- [ ] **Step 2: Run** `bun test sdk/wren/stdlib.test.ts sdk/wren/reduced-modules-vm.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The module loader (`loadStdlibModules`, served through `createVM({ modules })`) omits uncarried generated modules. The VM's missing-module path reports the standalone message for a known generated path that the source does not carry, and Wren's usual message for an unknown path.
- [ ] **Step 4: Run** the tests plus `bun test sdk/wren` for the VM suites that touch modules (`stdlib`, `*-vm.test.ts` that import). Expected: PASS.
- [ ] **Step 5: Commit** `feat(wren): a bindings source serves only the modules it carries`.

### Task 3: The run-time half of the Wrench runtime

**Files:**
- Create: `scripts/native/scriptc/standalone/fixtures/wren-run-entry.ts` (imports `installedAppModule` from `sdk/wren/runtime/made-app.ts`, the packaged run-time entry), `scripts/native/scriptc/standalone/wren-graph.test.ts`
- Modify: whichever of `sdk/wren/runtime/runtime.ts`, `made-app.ts` and their imports reach Wrench's IDE side. Cut each edge at the composition (a seam the YoreOS root binds; a packaged app leaves it `unavailable`), as single-app Task 3 did for speech.

**Interfaces:**
- Produces: a graph from `wren-run-entry.ts` with no file under `apps/wrench/`, `sdk/wren/language/`, `shell/platforms/yoreos.ts`, `shell/app-providers.ts`, `shell/wrap-app-provider.ts` or `shell/file-manager/`, and none of `sdk/wren/debug-engine.ts`, `sdk/wren/runtime/edit-continue.ts` or `sdk/wren/runtime/design-preview.ts`.

- [ ] **Step 1: Write the failing test.** `wren-graph.test.ts` bundles `wren-run-entry.ts` (`Bun.build({ write: false, metafile: true })`, as `graph-size.test.ts` does) and asserts none of the paths above is an input. It prints the count and bytes.
- [ ] **Step 2: Run it.** Expected: FAIL, printing each offending chain (`inspectImportGraph`).
- [ ] **Step 3: Cut each chain at the composition.** Record each chain and its cut in the commit message.
- [ ] **Step 4: Run** the test, `bun test sdk/wren/runtime`, and `bun run typecheck`. Expected: PASS. Then run agent-browser on `bun run dev`: `?user=x&saver=0&welcome=0`, open Calc, compute `7-2` and read `5`. Open Wrench, run a sample with a breakpoint, and confirm it stops. Read both screenshots.
- [ ] **Step 5: Commit** `refactor(wren): a made app's run time reaches no Wrench IDE code`.

### Task 4: Build and run a `.wap` on the single-app runtime

**Files:**
- Modify:
  - `scripts/native/scriptc/standalone/build-app.ts`: a `.wap` package's emitted modules.
  - `scripts/native/scriptc/standalone/package.ts`: drop `wrenchRuntime`.
  - `scripts/native/scriptc/standalone/bun-launcher.ts`: Wren worker, drop the refusal.
  - `scripts/native/scriptc/standalone/wren.ts`: take a bindings source.
  - `shell/platforms/macos-app/session.ts`: drop the Wrench branch.
  - `shell/platforms/seams.ts`, if a seam changes.
  - `.claude/rules/platform-layering.md` "Platforms".
- Delete: `shell/platforms/macos-app/wrench-runtime.ts`.
- Create: `scripts/native/scriptc/standalone/fixtures/throws-on-load.wap` (a form whose Load raises).
- Test: `scripts/native/scriptc/standalone/session.test.ts`, `build-app` tests.

**Interfaces:**
- Consumes: Task 1 (`programWrenImports`, `closeWrenModules`, `WrenLibraryRefusal`), Task 2 (`GeneratedBindingsSource.modules`), Task 3 (`wren-run-entry.ts`).
- Produces:
  - For a `.wap`, `build-app.ts` emits `wren-bindings.ts`. It exports a `GeneratedBindingsSource` named `"<label>"`, with `complete: false`, `modules` set to the closure, and a `load()` that imports only the carried modules' `sdk/wren/generated/<path>/host.ts`.
  - `main.ts` registers the `.wap`'s app rows (`installedWrapRows`) as the catalog. It binds the source and the Wren worker, and passes the bindings `reachedBindings` finds over `wren-bindings.ts` plus `wren-run-entry.ts`.
  - `bindPackagedWren(createWorker, source: GeneratedBindingsSource)`.
  - The Bun launcher bundles `sdk/wren/vm-worker.ts` as `Resources/app/wren-worker.mjs`. A worker `surface` attach replies with the error `"Wren drawing is not available in a standalone app"`.
  - The build prints `skipped <entry id> (<kind>): standalone packages run apps only` for `wallpaper`/`saver` entries.

- [ ] **Step 1: Write the failing tests** (session tests run the package presented without building, as the existing ones do):
  - The Calc package opens a window and evaluates `7-2` to `5` through its toolkit actions.
  - `openApp("other")` rejects with `other is not available in a standalone app`.
  - The `throws-on-load.wap` package reports its runtime error through Wrench's error path (the error text reaches the reported fault), and the window does not freeze silently.
  - ⌘Q while the program is parked in a host call (a fixture awaiting a prompt) quits, and the Wren worker is terminated.
  - Building Hearts fails with Task 1's library message.
  - Building a fixture `.wap` with a wallpaper entry prints the skip line.
  - A packaged program creating a Wren-painted `Canvas` gets the drawing message.
- [ ] **Step 2: Run** `bun test scripts/native/scriptc/standalone`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement**, delete `wrench-runtime.ts` and `AppPackage.wrenchRuntime`, and update the "Platforms" section.
- [ ] **Step 4: Run** `bun test scripts/native/scriptc/standalone shell/platforms`, `bun run lint`, `bun run format:check` and `bun run typecheck` (check-platform-seams included). Expected: PASS.
- [ ] **Step 5: Commit** `feat(standalone): Wrench form apps run on the single-app runtime`.

### Task 5: Size gate and Calc.app

**Files:**
- Modify: `scripts/native/scriptc/standalone/graph-size.test.ts` (add Calc)

- [ ] **Step 1: Add the Calc case.** Build Calc's generated `main.ts` in memory. Assert no input under `shell/app-providers.ts`, `shell/wrap-app-provider.ts`, `shell/file-manager/`, `shell/platforms/yoreos.ts`, `apps/wrench/` or `sdk/wren/language/`. Assert the input count is below a bound: measure it, then set the bound with headroom and record the measured number in the test's comment, as Glyphs' gate does. Print the count and bytes.
- [ ] **Step 2: Run** it. Expected: PASS. Record the count, bytes and the executable's size, and compare them with Glyphs (738 files / 8.1 MB).
- [ ] **Step 3: Build and launch.**
  1. Build `Calc.app` with `build-app.ts --bun --bundle` into `/Users/eric/Code/standalone-check/apps/`. Never under `/tmp`.
  2. Check it with `codesign --verify --deep --strict`.
  3. Launch the executable for 15 s; expect no stderr.
  4. Drive `7-2` through the probe harness, read `5`, and compare a screenshot with Calc in YoreOS. Read the PNG.
- [ ] **Step 4: Commit** `test(standalone): Calc ships without the desktop`. Open the PR with the numbers and the screenshot (`gh pr create --attach`).
