# Wrench Testing Implementation Plan

## Refresh (2026-10-13)

Re-checked against `origin/main` at merge `2e823c7e6` (186 commits after the first draft). Two passes: the prior pass (commit `d194e0e3b`) and this one. Every file each task names was re-read; anchors below are current line numbers (approximate where marked `~`).

**Prior pass (`d194e0e3b`).** Format 11 → the bump is 12, fixtures included (deviation 7); Make App strips tests from the `.wap` only, never the project (Task 1.6 `withoutTests`); snapshots are `snapshots/<name>.png` project resources (deviation 13, Task 4.4), since #1567 embeds resources in the project file; `ToolButton`/`CodeBlock` → `Button.look("tool")`/`Text.style("codeBlock")` (Task 3.3); the removed Shopping List / Countdown samples → Tic-Tac-Toe and Reversi (Tasks 2.5, 5.1); Task 2.2's `setHandler` → `wireByName`; `Date.now.year` → `Date.now().year`; Tasks 2.5/2.6's sketches → full tests.

**This pass.**
- **Deviations.** 7: the bundled `apps/{calc,clock,telnet}/*.wap` are format-11 projects (#1651) and join the sed (57 files). 11: PictureBox is gone; a form snapshot composes Canvases and retained pictures (`Shape`). 11a: `TestRun.start()` boots the DEFAULT Run Target (#1634), never the toolbar pick; a terminal target (#1613) has no window. 13: `addResource` refuses `/` — relaxed in Task 4.4 (**OPEN**); resource edits keep no undo step, so the "one undo step" claim is dropped. 14: `Date.now().epoch`. **17 (new, OPEN):** `Run` and `Frame` are already generated classes (`gui/styled-text.Run`, `gui/toolkit.Frame`) and classes are registered by bare name, so the plan now says `TestRun`/`TestFrame` throughout and Task 2.3 gains a duplicate-name generator check.
- **1.2:** anchors (`stdlib.ts:84-97`, `reference.ts:710-733`); `DESKTOP_INTERNAL` lists the testie module's undocumented public classes, or `apps/help/wren-ref.test.ts`'s coverage gate fails; that test joins Step 9 and the PR 1 gate.
- **1.4:** `WATCHDOG_MESSAGE` lives in `sdk/wren/index.ts` and is not needed — import dropped; `libraries` documented as `snapshotLibraries(…).texts`.
- **1.6:** sed over `git grep -l '^version: 11$' -- '*.wrench' '*.wap'`; the format comment in `project-model.ts`; explicit `git add`.
- **1.7:** `refactor.ts` `codeOf`/`writeCode` must reach test files (a rename's edits were silently dropped); view.ts `unitName`/`isUnit`/`renameUnit`/`.expanded`/`buildCode` and index.ts `removeUnit` named; test files are ordinary (not `scratch`) language units; a concrete `language-provider.test.ts` case; `css/icons.css` is gone — glyphs are `ICON_ASSETS` in `sdk/platform/icon-assets.ts` (every glyph the plan uses exists).
- **1.8:** `ProjectEntry` → `WrenchEntry`; the nonexistent `libraryTexts` → `snapshotLibraries`; `activeTestUnit`/`testName` defined; the key test uses the file's `base`; the chord sits before `wrenchKeyCommand`'s `inText` return and joins view.ts's `global` list.
- **2.1:** anchors `test-run.ts:640-730, 1050-1210`; timers keep their `formId` (`currentForm`); the terminal methods and embedded-resource reader stay in the host.
- **2.2:** no PUBLIC_WREN entry for `program-host` (no app imports it).
- **2.3:** generator anchors verified unchanged (no operator tag exists; `methodLines`, `methodSignatures`, `OPERATOR`, `typeRows`, `step`'s `[]` fallback); new Step 6b refuses one class name from two modules; #1651's new `app` caller context is one more context parameter the operator refuses.
- **2.5:** driver mouse events carry `button: "left"` (Reversi's handler ignores anything else); the board-geometry comment matches the headless 40.5px squares.
- **3.1 / 3.3:** icon registry; `TreeNode` has no detail column; `new Menu().items([...])` (a getter) → `replaceItems`; `openMenu` takes the environment; panel and layout anchors.
- **3.2:** rewritten. Code editing is one shared session projected by DOM and Skia; the ▶ column is a third gutter `kind` (contract, session intent, kernel event) realized in BOTH `dom/code-editor.ts` and `skia-editor.ts`, with tests in the existing `editor-line-markers.test.ts` / `code-editor.test.ts` shapes (the old `stateOf`/`applyGutter` helpers never existed).
- **3.4:** `runtime.ts`'s `toRunPause` is a private closure → the runner exports `testPause`; the view's debug calls route through `runDebug`; #1650's `inspectGlobals` does not interact.
- **3.5:** apps cannot import `sdk/platform/storage.ts` → `storage` from `sdk/system/prefs/app-state.ts`; "save" is Save Now (`saveNow`); a concrete pure test.
- **4.1:** `recording-surface.test.ts` is new; concrete test; a recorded `drawImage` keeps only its byte count and cannot be replayed (Help says so).
- **4.3:** the host's existing `paintFrame` → `paintSized`; a returned interface crosses as a value class, so `f.rects[0].x` (not `["x"]`) and the record interfaces are named; the `GAME` fixture is wired by name.
- **4.4:** Shape pictures via `replayPicture`; the store change; `runtime/testing/snapshots` joins PUBLIC_WREN.
- **5.1:** the draw sequence's comment was wrong (X 0,2,3,7,8; O 1,4,5,6); `c.radius`; `samples.test.ts` already imports `projectResource`.
- **Checked, unchanged:** Tasks 1.1, 1.3 (`tokenize`'s kinds and lines verified), 1.5, 2.6 (bar the rename), 2.7, 4.2, 5.2, 5.3. Wrench has no tests concept of its own yet; #1604's binding tools do not touch this plan; #1612 makes `bun run test` the CI command (targeted `bun test <file>` per task stays).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Wrench user writes testie-compatible tests in Wren inside a project's Tests section and runs them from Wrench: unit tests of Wren code, form tests that drive the project's forms headless (`TestRun`, `TestForm`, `Fake.*`), recorded-frame queries and PNG snapshots, with a Tests panel, gutter ▶, Debug Test, and a Help chapter.

**Architecture:** A plain-Wren `wren-testie/testie` module (same classes and behaviour as upstream) collects tests and hands them to a host runner in `sdk/wren/runtime/testing/`, which boots one worker VM per test file and drives each test as its own interpret (an uncaught abort fails only that test). `TestRun.start()` boots the project in a second, fresh worker VM through the headless program host promoted out of `test-run.ts`; the test VM reaches the program's controls as handles on the same host widgets, and one set of fakes is bound into both VMs. The Wren-facing classes (`TestRun`, `TestForm`, `TestFrame`, `Fake.*`, `Snapshot`) are TypeScript in `sdk/system/testing.ts`, generated into the `system/testing` module; because `sdk/system` may not import `sdk/wren`, they call a contract (`sdk/system/testing/internal/host.ts`) the runner installs. Wrench adds a `tests:` section to the project, the Tests panel, gutter marks, Debug Test, snapshot review and Help.

**Delivery:** 27 tasks across 5 PRs.

**Tech Stack:** TypeScript (strict, DOM-free app code), Wren (vendored fork, worker VMs with watchdog + debugger), the generated Wren bindings (`bun run build:wren-bindings`), the toolkit (`sdk/gui`), CanvasKit (`vendor/canvaskit`) for rasterising snapshots, `bun test`, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-07-wrench-testing-design.md`

## Spec deviations

Each was found while reading the code the spec names; the plan follows the resolution written here.

1. **Two VMs per test, not one.** `bootSource` declares `class Form1_ is Form1 {}` and `WrenchForms_.add_(…)` per form; a second `TestRun.start()` in the same VM would redeclare them (a compile error), while testie's reporter protocol (`start(count)` … `done()`) needs a whole file's tests in ONE VM. So: one **test VM** per test file (worker, watchdog, optional debugger) and a fresh **program VM** per `TestRun.start`/`TestRun.open`, booted by the program host promoted out of `test-run.ts`. `form[name]` is a handle, in the test VM, on the same host widget the program VM holds — the same generated class, the same object, so it is "the real control object" in every observable way. Consequence: **Debug Test** stops at breakpoints in the test file (the spec's "in the test worker"); breakpoints inside form handlers do not stop (the program VM has no debugger). Help says so plainly.
2. **Generator prerequisite, preserving the spec's `form[name]`.** Task 2.3 adds `@wren-operator []` on a TypeScript instance method, including generated dispatch, the canonical `[_]` signature, declarations/docs and language-service coverage. Task 2.4 uses it for `TestForm.lookup(name: string): Widget` → Wren `[name as String] as Widget`. There is no named lookup alias in Wren and no subscript assignment (`[]=`) in this plan.
3. **`Fake.files` keeps the spec's spelling (a static getter) by reading the ACTIVE test, so test runs are serialized page-wide.** A static getter's generated adapter is `() => M.Fake.files` with no caller context (emit-ts.ts `staticProps`), so it cannot be keyed by program. One runner lock: a second **Run Tests** (another Wrench window) waits, and its panel shows "Waiting for <project>'s tests…".
4. **`Expect` aborts with the message STRING.** Measured: `Fiber.abort(obj)` reaches the host as `[error object]`, so a failing test would lose its message. Upstream's `toAbortWith` unwraps an `ExpectError` or takes `f.error` as-is, so a string abort is observationally equal for every upstream test (`abortsWith(err)` compares the string). `ExpectError` stays exported (its `throw()` aborts with the string); the structured record (matcher, expected, actual) is posted to the runner first.
5. **`Fake.random` is deferred.** Wren's `Random.new()` seeds from the clock inside the VM; nothing in `wren_host.c` exposes a seed. The honest fix is fork-first (`wrenSetRandomSeed` in codebutler/wren, then re-vendor) — a follow-up issue, not this plan. Help tells a test author to seed `Random.new(n)` explicitly. The frozen clock still makes `Date`/timers deterministic.
6. **Only seven fakes get Wren driver classes in PR 2** (`files`, `http`, `dialogs`, `clock`, `clipboard`, `audio`, `printer`). The existing mail / rooms / chat / session / shelf / sharing fakes are still bound into both VMs (programs using them work), but their TS-only driving API is not generated this round — follow-up.
7. **`tests:` is a stored-shape change → `PROJECT_VERSION` 12.** project-model.ts's rule ("a change to the stored shape changes this number"; no upgrades) applies; every `version: 11` file — `apps/wrench/samples/`, `test-fixtures/wrench/` and its `legacy-samples/`, and the bundled `.wap` projects `apps/calc/calc.wap`, `apps/clock/clock.wap`, `apps/telnet/telnet.wap` (#1651; 57 files today, `git grep -l '^version: 11' -- '*.wrench' '*.wap'`) — is rewritten by sed in the same task. If main bumps the format again first, take the next number; the task never hard-codes 12 outside the constant and its test.
8. **Layering:** `sdk/system` may not import `sdk/wren` (`scripts/check-layer-direction.mjs` line 11). `sdk/system/testing.ts` is a contract + installer (`setTestingHost`, then the pattern of the since-deleted `setWindowPresenter` global; #2096 moved such desktop seams onto the UI environment's host services, `sdk/gui/internal/host-services.ts`); `sdk/wren/runtime/testing/runner.ts` installs the implementation. Apps may import only the `PUBLIC_WREN` list, so the runner's modules are added to it.
9. **TAP reporter prints no source excerpt or stack** (upstream uses Wren Console's `Mirror`); it prints `# at line N` after the message (the test file's line; no path). Likewise a `TestResult`'s failure carries its message and that one line, not the spec's Wren stack: the stack is deferred to PR 3's Tests panel.
10. **Test modules do not `import` project classes.** A project is one Wren module; the project source is compiled into the test VM as library lines (`{ library: true }`), so forms', modules' and records' classes are in scope by name and the test file's lines are the user lines (failure lines, breakpoints).
11. **`Snapshot.of(form)`** renders the form's Canvas controls (their Paint handler's frame) and every control showing a retained picture (a `Shape`; PictureBox is gone since the toolkit consolidation, and `picture(name)` on test-run.ts's `TestRun` already finds the picture a control's canvas shows) composited at their rects on a window-colour background of the form's size; other controls are not painted (the headless renderer has no pixels). Documented in Help.
11a. **`TestRun.start()` boots the DEFAULT Run Target** (#1634): the host starts `project.startup`, which `resolveDefaultTarget` (`project-model.ts`) keeps equal to the default target entry's `startup` — never the Wrench toolbar's current Run Target pick, so a test means the same thing whatever the IDE shows. A test of another target's form calls `TestRun.open(formName)`. On a `Main.run()` startup (no startup form) it returns a `TestForm` over the first window the program showed (`ProgramHost.windows[0]`): `name` is its title, `shown`/`close()`/`press`/`advance` work, and `form[name]` aborts with `A window built in code has no named controls; use its widgets' own API.` A program that showed no window aborts `TestRun.start(): the program showed no window.` Code-built windows get no drivers beyond that in this plan. A terminal target (#1613) shows no window, so `TestRun.start()` aborts the same way; its classes are tested directly (a `Fake.terminal` over test-run's `terminal: { args, lines }` option is a follow-up).
12. **`press(key)`** targets the control the test last drove (`click`/`type`/`select`), else the form.
13. **Snapshots are project resources, not files beside the project.** The spec put them "beside the project file (the same place B3 resources live)"; since #1567 resources live INSIDE the project file (`resources:`, base64), so the same rule now means a resource named `snapshots/<name>.png`. That also covers drafts and built-in samples (several samples share one folder, so loose files would collide), and needs no VFS writes. Make App strips them (Task 1.6's `withoutTests`). Review images (the new picture and the difference) are held in the test result until **Accept** (`store.setResource`, or `addResource` for a new one) or **Reject** (dropped); nothing is written for a failing snapshot. Resource edits are project edits outside any undo history (as Add Resource is today). **(OPEN)** `ProjectStore.addResource` refuses any name with `/` ("Choose a plain resource file name.") although the format's `resourceName` rule allows relative paths; Task 4.4 relaxes the store's check to the model's rule (exported as `isResourceName`). A test run never sets the store's `running` flag (it would refuse the write); only a Start does.
14. **`Fake.clock.set` takes epoch milliseconds** (`Date.now().epoch`), not a `Date` value: one number crosses both ways and `Date` already exposes it. **`Fake.clock`** also drives the program host's `Date` stub (previously a fixed 2003 instant) and gives timers due times so `advance(ms)` fires them in order and re-arms `every`.
15. **The default reporter is host-driven:** results stream from the runner (which is authoritative on pass/fail from the interpret's result code); the module's default `WrenchReporter` class is a no-op so `Testie.reporter` always exists; a user-set reporter gets every call in upstream order.
15a. **No ANSI colour anywhere:** `Testie.run()` calls `Expect.withoutColors` on both paths (Yore has no terminal), so failure messages are the plain text the tests assert.
16. **`Testie.run()` outside the runner** (Scribe) runs upstream's own `Fiber.try` loop and prints; `Host.call("testing.suite", …)` answers `""` where no runner is bound.
17. **(OPEN) The spec's `Run` and `Frame` are renamed `TestRun` and `TestFrame`.** Both names are taken by generated classes: `gui/styled-text.Run` (a styled-text run, since #1098) and `gui/toolkit.Frame` (the titled group box, toolkit consolidation 5/6). The binding runtime keys every generated class by its bare name (`stdlib.ts` builds `classModules[d.name]`; `emit-wren.ts`'s `Refs_.registerClass`/`ClassModules_` and `reference.ts`'s `moduleOfClass` look a class up by name), so a second `Run` silently replaces the first — and the generator does not refuse it (no two generated classes share a name today). Recommended ruling, applied below: the `system/testing` handles are one `Test*` family (`TestRun`, `TestForm`, `TestApp`, `TestFrame`; the fakes stay `Fake*`, `Snapshot`/`SnapshotMatch` are free), and Task 2.3 adds the generator check that would have caught it. If the owner prefers the spec's names, the alternative is per-module class identity in the binding runtime — a separate, larger change. (`test-run.ts`'s TypeScript `TestRun` interface is not generated, so it does not collide.)

## Global Constraints

- The Wren module is `system/testing` (`sdk/system/testing.ts`); the testie module paths are `wren-testie/testie`, `wren-testie/src/expect`, `wren-testie/vendor/colors`, `wren-testie/reporters/tap`. No module path, class, file or identifier uses "wrench" except inside `apps/wrench/` (Wrench names the IDE only).
- Every Wren-facing class is TypeScript with JSDoc, generated by `bun run build:wren-bindings`; no hand-written descriptors or wrappers. Every public member has a one-sentence JSDoc and a ```` ```wren ```` `@example` that runs under `apps/help/wren-examples.test.ts`.
- No back-compat for Wrench projects: `PROJECT_VERSION` bumps to 12, no migration; samples and fixtures are rewritten.
- Apps are DOM-free toolkit TypeScript (`tsconfig.nodom.json`); `apps/wrench` imports only public `sdk/` modules and the `PUBLIC_WREN` list in `scripts/check-public-imports.mjs`.
- Shared layers never branch on app identity; the runner knows nothing about Wrench.
- Targeted tests only: run `bun test <file>` per task, never the whole suite. Gates per PR: `bun run lint && bun run format:check && bun run typecheck` plus the PR's test files.
- Upstream wren-testie is read-only provenance (pinned commit `ea0bc9b6c4696e8d777013c92ab4605e8b49c6e4`, MIT). Never contact upstream.
- UI PRs (3, 4, 5) are verified with agent-browser (`?user=Eric&saver=0&welcome=0`), screenshots attached with `gh pr create --attach`.
- One blog post, in PR 5. Never commit `blog/feed.xml` or `apps/help/sdk-index.json`. Never push to `main`. Stage files explicitly (`git add <path>`), never `git add -A`.
- Each PR is cut from `wrench-testing` (which tracks `origin/main`) as `wrench-testing-N`, stacked on the previous PR's branch, and opened against `main` once the previous one merged (retarget before deleting a merged base: see memory `gh stacked PR + --delete-branch`).

## Review Focus

Inputs the spec implies but no task's tests exercise directly; each line's test is added to the owning task below.

1. **A test that never returns a value but never finishes (an `every` timer re-armed forever inside `form.advance`)** must end by the per-test timeout, not hang the runner — Task 1.5's timeout test covers a compute loop; Task 2.7 adds `advance` with a re-arming `every` bounded by the given ms.
2. **A test file whose top level throws before any `Testie.test`** (an `import` of a module that does not exist) must fail the file with the message and line, not report "0 tests" as success — Task 1.5.
3. **Two suites in one file where the first's reporter is user-set and the second's is not** — the user reporter must receive only its own suite's calls — Task 1.5.
4. **`TestRun.start()` twice in one test** returns the running form (spec), but **`TestRun.start()` after `form.close()` on a one-form project** must boot a fresh program, not return a closed handle — Task 2.6.
5. **A snapshot name with a path separator or a `..`** must be refused with a clear message, never stored outside the `snapshots/` resource prefix — Task 4.4.
6. **Subscript lookup must be generated end to end.** Task 2.3 proves tag → descriptor → generated TS adapter → Wren `[_]` → dispatch, typed heads and editor behaviour. Tasks 2.4–2.6 prove `form["entry"]` is the live concrete widget (including subtype members), missing names and code-built windows abort clearly, and no named lookup alias leaks into Wren. Task 5.1 exercises it in shipped samples.

## File Structure

**PR 1 — module, runner, project Tests section, Run ▸ Run Tests to Output**
- Create `vendor/wren-testie/SOURCE.md`, `vendor/wren-testie/LICENSE`, `vendor/wren-testie/fixtures/{expect.wren,deepequals.test.wren,tap-success.spec.wren,tap-skip.spec.wren,tap-fail.spec.wren}`, `vendor/wren-testie/fixtures/expected/*.json` — upstream's own tests as conformance fixtures with their expected outcomes.
- Create `sdk/wren/stdlib/testing-host.wren` (bootstrap: TestieHost_), `sdk/wren/stdlib/testie/testie.wren` (Testie, Test, Skipper, WrenchReporter, FailedFiber_), `expect.wren` (Expect, DeepEqual, ExpectError), `colors.wren` (Colors), `tap.wren` (TapReporter).
- Modify `sdk/wren/stdlib-files.ts` (module paths), `sdk/wren/stdlib.ts` (generic loader), `sdk/wren/reference.ts` (IMPORTABLE_MODULES, DESKTOP_CLASSES); create `docs/wren/desktop/{testie,expect,deepequal,tapreporter}.md`.
- Create `sdk/wren/runtime/testing/protocol.ts` (result/plan/filter types), `runner.ts` (`runTests`), `runner.test.ts`, `conformance.test.ts`, `test-outline.ts` (+ test) — the line map of `Testie.test`/`describe`/`test` calls (used by filters now, the gutter in PR 3).
- Modify `sdk/wren/runtime/project-model.ts` (+ test): `tests` section, `PROJECT_VERSION = 12`; the version line of every `.wrench` under `apps/wrench/samples/` and `test-fixtures/wrench/` and of the bundled `apps/{calc,clock,telnet}/*.wap`; `withoutTests` for Make App; `apps/wrench/index.ts` (Make App writes the app body without tests).
- Modify `apps/wrench/project-store.ts` (+ test), `apps/wrench/view.ts` (Explorer Tests folder, Add Test), `apps/wrench/index.ts` (Run ▸ Run Tests, Run Tests in File → Output), `apps/wrench/store.ts` (`run-tests` key), `apps/wrench/language-provider.ts` (test units), `apps/wrench/refactor.ts` (a rename's edits reach test files), `scripts/check-public-imports.mjs` (PUBLIC_WREN).

**PR 2 — `TestRun`/`TestForm` drivers and `Fake.*`**
- Modify `sdk/wren/gen/{tags,program,gen.test}.ts`, `sdk/wren/bindings/{emit-wren,signatures,lint}.ts`, `sdk/wren/language/{service,heads.test,signature-highlight.test}.ts`, `.claude/rules/wren.md` — generated subscript operators; inspect `gen/ir.ts`, `gen/emit-ts.ts` and `scripts/build-wren-bindings.mjs` and keep their existing pipeline. Regenerate bindings, declarations and `docs/wren/SIGNATURES.md`.
- Create `sdk/wren/runtime/testing/fakes.ts` (+ test): the stubs lifted out of test-run.ts, with a simulated clock.
- Create `sdk/wren/runtime/testing/program-host.ts`: `startProgramHost` promoted from test-run.ts (createVM directly; main or worker thread; watchdog); `sdk/wren/runtime/test-run.ts` becomes a thin wrapper.
- Create `sdk/system/testing.ts` (`@wren-service`; TestRun, TestForm, TestApp, Fake, FakeFiles, FakeHttp, FakeDialogs, FakeClock, FakeClipboard, FakeAudio, FakePrinter), `sdk/system/testing/internal/host.ts` (contract + `setTestingHost`), generated `sdk/wren/generated/system/testing/*`.
- Modify `runner.ts` (install the host; a `TestingContext` per test), `apps/help/wren-examples.test.ts` (example fakes).

**PR 3 — Tests panel, gutter ▶, Debug Test, run on save**
- Create `apps/wrench/tests-model.ts` (+ test), `apps/wrench/tests-view.ts`.
- Modify the shared code-editing seam for `testMarks` / `onTestMarkClick` — `sdk/platform/renderer/code-editor-contract.ts` (state), `sdk/platform/renderer/editing-contract.ts` (gutter input + intent), `sdk/gui/internal/text-editing.ts` (gutter → intent), `sdk/gui/internal/widgets/code-editor.ts` (widget), `sdk/gui/widget-kernel.ts` + `sdk/platform/renderer/types.ts` (the `code-editor-test-mark` event) — and both realizations, `sdk/platform/renderer/dom/code-editor.ts` and `sdk/platform/renderer/skia-editor.ts`; then `apps/wrench/code-view.ts`, `view.ts`, `index.ts`, `settings.ts`, `runner.ts` (debug option).

**PR 4 — `TestFrame` queries, `Snapshot` + review**
- Modify `sdk/platform/drawing/recording-surface.ts` (`replayCommands`); create `sdk/platform/drawing/raster.ts` (+ worker + test), `sdk/wren/runtime/testing/frame.ts` (+ test), `snapshots.ts` (+ test); modify `sdk/system/testing.ts` (TestFrame, Snapshot, SnapshotMatch, `TestForm.paint`), `program-host.ts`, `runner.ts`, `sdk/wren/runtime/project-model.ts` (`isResourceName`), `apps/wrench/project-store.ts` (`addResource` takes `snapshots/…` names), `tests-view.ts`, `index.ts`.

**PR 5 — samples with tests, Help chapter, blog post**
- Modify `apps/wrench/samples/tic-tac-toe.wrench`, `apps/wrench/samples/reversi.wrench`, `apps/wrench/samples.test.ts`, `apps/wrench/help.md`; create `blog/2026-10-??-wrench-testing.md`.

---

# PR 1 — testie module, host runner, Tests section, Run ▸ Run Tests

Branch: `git checkout -b wrench-testing-1 wrench-testing`.

### Task 1.1: Vendor testie's tests as conformance fixtures

**Files:**
- Create: `vendor/wren-testie/SOURCE.md`, `vendor/wren-testie/LICENSE`, `vendor/wren-testie/fixtures/expect.wren`, `vendor/wren-testie/fixtures/deepequals.test.wren`, `vendor/wren-testie/fixtures/tap-success.spec.wren`, `vendor/wren-testie/fixtures/tap-skip.spec.wren`, `vendor/wren-testie/fixtures/tap-fail.spec.wren`, `vendor/wren-testie/fixtures/expected/expect.json`, `vendor/wren-testie/fixtures/expected/deepequals.test.json`, `vendor/wren-testie/fixtures/expected/tap-success.spec.json`, `vendor/wren-testie/fixtures/expected/tap-skip.spec.json`, `vendor/wren-testie/fixtures/expected/tap-fail.spec.json`

**Interfaces:**
- Produces: fixture files whose import specifiers are rewritten to module names; `expected/<fixture>.json` of shape `{ "results": [{ "path": [...], "status": "pass"|"fail"|"skip", "message"?: "…" }], "reporter": ["start 2", "section Success section", "success test 1", …], "output"?: "…TAP text…" }` read by Task 1.4's conformance test.

- [ ] **Step 1: Clone upstream read-only into the scratchpad and copy the fixtures**

```bash
cd "$TMPDIR" && rm -rf testie-src && git clone -q --depth 1 https://github.com/joshgoebel/wren-testie testie-src && cd testie-src && git rev-parse HEAD
# expect ea0bc9b6c4696e8d777013c92ab4605e8b49c6e4; if it differs, pin THAT sha in SOURCE.md and re-read the files
cd /Users/eric/.paseo/worktrees/25nhaapq/wrench-testing
mkdir -p vendor/wren-testie/fixtures/expected
cp "$TMPDIR/testie-src/LICENSE" vendor/wren-testie/LICENSE
cp "$TMPDIR/testie-src/tests/expect.wren" vendor/wren-testie/fixtures/expect.wren
cp "$TMPDIR/testie-src/tests/deepequals.test.wren" vendor/wren-testie/fixtures/deepequals.test.wren
cp "$TMPDIR/testie-src/tests/tap_data/success.spec.wren" vendor/wren-testie/fixtures/tap-success.spec.wren
cp "$TMPDIR/testie-src/tests/tap_data/skip.spec.wren" vendor/wren-testie/fixtures/tap-skip.spec.wren
cp "$TMPDIR/testie-src/tests/tap_data/fail.spec.wren" vendor/wren-testie/fixtures/tap-fail.spec.wren
```

- [ ] **Step 2: Rewrite the relative imports to module names (the only edit to the fixtures)**

```bash
cd vendor/wren-testie/fixtures
sed -i '' -e 's#"\.\./testie"#"wren-testie/testie"#; s#"\.\./\.\./testie"#"wren-testie/testie"#; s#"\.\./src/expect"#"wren-testie/src/expect"#; s#"\.\./vendor/colors"#"wren-testie/vendor/colors"#; s#"\.\./\.\./reporters/tap"#"wren-testie/reporters/tap"#' *.wren
grep -n '^import' *.wren
```
Expected: every import names `wren-testie/…`; `tests/tap_reporter.wren` and `tests/index.wren` are NOT copied (they shell out to `wrenc` / import by file).

- [ ] **Step 3: Write SOURCE.md**

```markdown
# wren-testie (conformance fixtures)

Source: https://github.com/joshgoebel/wren-testie — commit `ea0bc9b6c4696e8d777013c92ab4605e8b49c6e4` (v0.3.2), MIT (LICENSE).
Read-only provenance: nothing is ever sent upstream.

Nothing here is executed by the desktop. `sdk/wren/stdlib/testie/` is OUR
implementation of testie's public surface (same classes, same behaviour,
host-driven); these files are upstream's own tests, copied as fixtures so
`sdk/wren/runtime/testing/conformance.test.ts` can prove the two agree.

Edits to the fixtures: import specifiers rewritten from relative paths to
module names (`"../testie"` → `"wren-testie/testie"`). Nothing else.
`tests/tap_reporter.wren` (spawns `wrenc`) and `tests/index.wren` are left out.

`expected/<fixture>.json` is written by hand from upstream's source: each
test's path and status, the reporter call sequence, and for the TAP
fixtures the TAP text our reporter prints (no source excerpt or stack —
upstream's come from Wren Console's Mirror, which pc's VM has not).
```

- [ ] **Step 4: Write the expected outcomes (from reading upstream's sources)**

`expected/expect.json` (upstream `tests/expect.wren`, suite "Expect tests", 9 tests, all pass):
```json
{
  "results": [
    { "path": ["Expect tests", "equality"], "status": "pass" },
    { "path": ["Expect tests", "expected equality failures"], "status": "pass" },
    { "path": ["Expect tests", "numeric comparison"], "status": "pass" },
    { "path": ["Expect tests", "nullity"], "status": "pass" },
    { "path": ["Expect tests", "lists"], "status": "pass" },
    { "path": ["Expect tests", "maps"], "status": "pass" },
    { "path": ["Expect tests", "class that doesn't implement `==`"], "status": "pass" },
    { "path": ["Expect tests", "class that does implement `==`"], "status": "pass" },
    { "path": ["Expect tests", "exceptions"], "status": "pass" }
  ],
  "reporter": ["start 9", "success equality", "success expected equality failures", "success numeric comparison", "success nullity", "success lists", "success maps", "success class that doesn't implement `==`", "success class that does implement `==`", "success exceptions", "done"]
}
```
`expected/deepequals.test.json`: suite "DeepEqual tests"; sections in order "Compare simple values" (numbers, booleans, strings, ranges), "Compare lists" (empty lists, short lists, nested lists), "Compare maps" (empty maps, short maps, nested maps), "Mixed lists and maps" (mixed lists and maps), "Compare objects" (basic object equality, objects with == method) — 13 tests, all `pass`; `reporter` is `start 13`, then `section <name>` before each section's tests, `success <test>` each, `done`. Paths are `["DeepEqual tests", "<section>", "<test>"]`.
`expected/tap-success.spec.json`:
```json
{ "results": [ { "path": ["Test successfully", "test 1"], "status": "pass" }, { "path": ["Test successfully", "test 2"], "status": "pass" } ],
  "reporter": ["start 2", "success test 1", "success test 2", "done"],
  "output": "TAP version 13\n1..2\nok 1 test 1\nok 2 test 2\n" }
```
`expected/tap-skip.spec.json`: results pass / skip, reporter `["start 2", "success test 1", "skip test 2", "done"]`, output `"TAP version 13\n1..2\nok 1 test 1\nok 2 test 2 # SKIP\n"`.
`expected/tap-fail.spec.json`:
```json
{ "results": [
    { "path": ["Test failures", "Success section", "test 1"], "status": "pass" },
    { "path": ["Test failures", "Failure section", "test 2"], "status": "fail",
      "message": "expect(received).toEqual(expected)\n\nExpected: 42\nReceived: 4" } ],
  "reporter": ["start 2", "section Success section", "success test 1", "section Failure section", "fail test 2", "done"],
  "output": "TAP version 13\n1..2\nok 1 Success section: test 1\nnot ok 2 Failure section: test 2\n# expect(received).toEqual(expected)\n#\n# Expected: 42\n# Received: 4\n#\n# at line 12\n" }
```

- [ ] **Step 5: Commit**

```bash
git add vendor/wren-testie
git commit -m "chore(wren): vendor wren-testie's tests as conformance fixtures (pinned ea0bc9b)"
```

### Task 1.2: The testie-compatible Wren module

**Files:**
- Create: `sdk/wren/stdlib/testie/colors.wren`, `sdk/wren/stdlib/testie/expect.wren`, `sdk/wren/stdlib/testie/testie.wren`, `sdk/wren/stdlib/testie/tap.wren`, `sdk/wren/stdlib/testing-host.wren` (a BOOTSTRAP file: `TestieHost_` must be a variable of module `main`, where the runner's library interprets compile — the same reason `WrenchForms_` lives in the prelude)
- Modify: `sdk/wren/stdlib-files.ts` (`STDLIB_FILES` gains the bootstrap file; `STDLIB_MODULE_FILES` the four modules), `sdk/wren/stdlib.ts:84-97` (`loadStdlibModules`), `sdk/wren/reference.ts:428-443` (`IMPORTABLE_MODULES`) and `:710-733` (`DESKTOP_CLASSES`)
- Create: `docs/wren/desktop/testie.md`, `docs/wren/desktop/expect.md`, `docs/wren/desktop/deepequal.md`, `docs/wren/desktop/tapreporter.md`
- Test: `sdk/wren/stdlib/testie/testie.test.ts`

**Interfaces:**
- Produces (Wren): bootstrap class `TestieHost_` (in scope in every stdlib VM's `main`); module `wren-testie/testie` exporting `Testie`, `Expect`, `WrenchReporter`, `FailedFiber_`; `wren-testie/src/expect` exporting `Expect`, `DeepEqual`, `ExpectError`; `wren-testie/vendor/colors` exporting `Colors`; `wren-testie/reporters/tap` exporting `TapReporter`.
- Produces (host protocol, consumed by Task 1.3): `Host.call("testing.suite", json)` where json is `{"name": string, "timeout": number|null, "tests": [{"index": n, "path": [string…], "skip": bool}]}`; the host answers `"driven"` (the runner drives) or `""` (no runner: run locally). `Host.post("testing.expect", json)` with `{"matcher": string, "expected": string|null, "actual": string|null}` right before an Expect aborts. Library entry points the runner interprets: `TestieHost_.run_(s, t)`, `TestieHost_.failed_(s, t, message)`, `TestieHost_.finish_(s)`.

- [ ] **Step 1: Write the failing module test**

```ts
// sdk/wren/stdlib/testie/testie.test.ts
import { describe, expect, test } from "bun:test";
import { createTestVM } from "../../test-vm.ts";

const SUITE = `import "wren-testie/testie" for Testie, Expect
Testie.test("Math") {|it, skip|
  it.describe("adding") {
    it.should("add") { Expect.value(1 + 1).toEqual(2) }
    it.should("fail") { Expect.value(1 + 1).toEqual(3) }
  }
  skip.should("later") { }
}
`;

describe("wren-testie/testie", () => {
  test("with no runner bound, run() runs the suite in the VM and prints like upstream", async () => {
    const vm = await createTestVM({ stdlib: true });
    expect(await vm.interpret(SUITE)).toBe(0);
    const out = vm.output();
    expect(out).toContain("Math");
    expect(out).toContain("adding");
    expect(out).toContain("[ok] add");
    expect(out).toContain("[fail] fail");
    expect(out).toContain("[skip] later");
    expect(out).toContain("expect(received).toEqual(expected)");
    expect(out).toContain("Tests:  1 failed, 1 skipped, 1 passed, 3 total");
    vm.dispose();
  });

  test("with a runner bound, run() hands over the plan and TestieHost_ drives each test", async () => {
    const plans: unknown[] = [];
    const expects: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "testing.suite": (arg) => {
          plans.push(JSON.parse(arg));
          return "driven";
        },
        "testing.expect": (arg) => void expects.push(JSON.parse(arg)),
      },
    });
    expect(await vm.interpret(SUITE)).toBe(0);
    expect(plans).toEqual([
      {
        name: "Math",
        timeout: null,
        tests: [
          { index: 0, path: ["Math", "adding", "add"], skip: false },
          { index: 1, path: ["Math", "adding", "fail"], skip: false },
          { index: 2, path: ["Math", "later"], skip: true },
        ],
      },
    ]);
    expect(await vm.interpret("TestieHost_.run_(0, 0)", { library: true })).toBe(0);
    expect(await vm.interpret("TestieHost_.run_(0, 1)", { library: true })).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      "expect(received).toEqual(expected)\n\nExpected: 3\nReceived: 2",
    );
    expect(expects).toEqual([{ matcher: "toEqual", expected: "3", actual: "2" }]);
    expect(await vm.interpret('TestieHost_.failed_(0, 1, "boom", 5)', { library: true })).toBe(0);
    expect(await vm.interpret("TestieHost_.run_(0, 2)", { library: true })).toBe(0);
    expect(await vm.interpret("TestieHost_.finish_(0)", { library: true })).toBe(0);
    // The default reporter is silent under a runner: results stream from the host.
    expect(vm.output()).toBe("");
    vm.dispose();
  });

  test("a {\"timeout\": ms} option reaches the plan; unknown options are ignored", async () => {
    const plans: { timeout: number | null }[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: { "testing.suite": (arg) => (plans.push(JSON.parse(arg)), "driven") },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie
Testie.test("Slow", {"timeout": 12000, "colour": "blue"}) {|it| it.test("x") {} }
`),
    ).toBe(0);
    expect(plans[0]!.timeout).toBe(12000);
    vm.dispose();
  });

  test("a user reporter receives upstream's call order with a String fiber.error", async () => {
    const vm = await createTestVM({
      stdlib: true,
      methods: { "testing.suite": () => "driven", "testing.expect": () => null },
    });
    expect(
      await vm.interpret(`import "wren-testie/testie" for Testie, Expect
class Rec {
  construct new(name) { System.print("new %(name)") }
  start(n) { System.print("start %(n)") }
  section(n) { System.print("section %(n)") }
  success(n) { System.print("success %(n)") }
  fail(n, f) { System.print("fail %(n) %(f.error is String)") }
  skip(n) { System.print("skip %(n)") }
  done() { System.print("done") }
}
var s = Testie.new("S") {|it, skip|
  it.context("c") { it.test("a") {} }
  it.test("b") { Expect.value(1).toBe(2) }
  skip.test("d") {}
}
s.reporter = Rec
s.run()
`),
    ).toBe(0);
    await vm.interpret("TestieHost_.run_(0, 0)", { library: true });
    await vm.interpret("TestieHost_.run_(0, 1)", { library: true });
    await vm.interpret('TestieHost_.failed_(0, 1, "msg", 10)', { library: true });
    await vm.interpret("TestieHost_.run_(0, 2)", { library: true });
    await vm.interpret("TestieHost_.finish_(0)", { library: true });
    expect(vm.output()).toBe(
      "new S\nstart 2\nsection c\nsuccess a\nfail b true\nskip d\ndone\n",
    );
    vm.dispose();
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun test sdk/wren/stdlib/testie/testie.test.ts`
Expected: FAIL — `Could not load module 'wren-testie/testie'`.

- [ ] **Step 3: Write `colors.wren` (upstream's `vendor/colors.wren`, the `Colors` class only — drop the commented-out AnsiPrinter)**

```wren
// wren-testie/vendor/colors — ANSI escape constants, as upstream testie's
// vendored copy declares them. The Wrench panel strips none of these: both
// our Expect and TapReporter are run `withoutColors`.
class Colors {
  static BLACK { "\u001b[30m" }
  static RED { "\u001b[31m" }
  static GREEN { "\u001b[32m" }
  static YELLOW { "\u001b[33m" }
  static BLUE { "\u001b[34m" }
  static MAGENTA { "\u001b[35m" }
  static CYAN { "\u001b[36m" }
  static WHITE { "\u001b[37m" }
  static BLACK_B { "\u001b[40m" }
  static RED_B { "\u001b[41m" }
  static GREEN_B { "\u001b[42m" }
  static YELLOW_B { "\u001b[43m" }
  static BLUE_B { "\u001b[44m" }
  static MAGENTA_B { "\u001b[45m" }
  static CYAN_B { "\u001b[46m" }
  static WHITE_B { "\u001b[47m" }
  static RESET { "\u001b[0m" }
  static BOLD { "\u001b[1m" }
  static UNDERLINED { "\u001b[4m" }
  static BLINK { "\u001b[5m" }
  static REVERSED { "\u001b[7m" }
  static INVISIBLE { "\u001b[8m" }
}
```

- [ ] **Step 4: Write `expect.wren` — upstream's `src/expect.wren` with two changes: `ExpectError.throw()` aborts with the message string, and `raise` posts the structured record when driven**

```wren
// wren-testie/src/expect — testie's Expect, DeepEqual and ExpectError
// (upstream src/expect.wren at ea0bc9b), source-compatible. Two changes:
//   - an abort carries the message STRING: the VM reports a non-string
//     abort as "[error object]", so a failing test would lose its message;
//     upstream's toAbortWith reads `f.error.error` for an ExpectError and
//     `f.error` otherwise, so every upstream test observes the same thing;
//   - when a runner drives the suite (Expect.driven_ is set by Testie.run),
//     the matcher, expected and actual are posted to it first, so the
//     Tests panel shows them beside the message.
import "main" for Host, JSON_
import "wren-testie/vendor/colors" for Colors as Color

class ExpectError {
  construct new(error) { _error = error }
  static throw(error) { ExpectError.new(error).throw() }
  error { _error }
  throw() { Fiber.abort(_error) }
  toString { _error }
}

class DeepEqual {
  static isEqual(a, b) {
    if (a is List && b is List) return listEqual_(a, b)
    if (a is Map && b is Map) return mapEqual_(a, b)
    return a == b
  }
  static listEqual_(a, b) {
    if (a.count != b.count) return false
    for (i in 0...a.count) if (!isEqual(a[i], b[i])) return false
    return true
  }
  static mapEqual_(a, b) {
    if (a.count != b.count) return false
    for (key in a.keys) {
      if (!b.containsKey(key)) return false
      if (!isEqual(a[key], b[key])) return false
    }
    return true
  }
}

class Expect {
  static classInitialize() {
    __withColors = true
    __driven = false
  }
  static withoutColors { __withColors = false }
  static driven_=(v) { __driven = v }
  static driven_ { __driven }

  construct new(value) { _value = value }
  static that(v) { Expect.new(v) }
  static value(v) { Expect.new(v) }

  toBe(v) { toEqual(v) }
  toNotBe(v) { toNotEqual(v) }
  toEqual(v) { toEqual_(v, false) }
  toNotEqual(v) { toEqual_(v, true) }
  toEqual_(v, isNegated) {
    var not = isNegated ? "not " : ""
    var method = isNegated ? "toNotEqual" : "toEqual"
    if (_value is List && v is List) {
      assert_(expr(DeepEqual.isEqual(_value, v), isNegated), method, v,
        "Expected list %(printValue_(_value)) %(not)to be %(printValue_(v))")
      return
    }
    if (v is Map && _value is Map) {
      assert_(expr(DeepEqual.isEqual(_value, v), isNegated), method, v,
        "Expected %(_value) %(not)to be %(v)")
      return
    }
    assert_(expr(_value == v, isNegated), method, v, buildErrorMessage_(v, _value, method))
  }
  expr(expression, isNegated) { (expression && !isNegated) || (!expression && isNegated) }

  toBeGreaterThan(v) { assert_(_value > v, "toBeGreaterThan", v, "Expected %(_value) to be greater than %(v)") }
  toBeGreaterThanOrEqual(v) { assert_(_value >= v, "toBeGreaterThanOrEqual", v, "Expected %(_value) to be greater than or equal to %(v)") }
  toBeLessThan(v) { assert_(_value < v, "toBeLessThan", v, "Expected %(_value) to be less than %(v)") }
  toBeLessThanOrEqual(v) { assert_(_value <= v, "toBeLessThanOrEqual", v, "Expected %(_value) to be less than or equal to %(v)") }

  toIncludeSameItemsAs(v) {
    assert_(_value.count == v.count, "toIncludeSameItemsAs", v, "Expected %(_value) to have same count as %(v)")
    for (item in _value) {
      assert_(v.contains(item), "toIncludeSameItemsAs", v, "Expected %(_value) to have same items as %(v) ('%(item)' is missing)")
    }
  }

  toBeDefined() { assert_(_value != null, "toBeDefined", null, "Expected %(_value) to be defined (not null)") }
  toBeNull() { assert_(_value == null, "toBeNull", null, "Expected %(_value) to be null") }

  #!deprecated
  abortsWith(errorMessage) { toAbortWith(errorMessage) }
  toAbortWith(expectedMessage) {
    var f = Fiber.new { _value.call() }
    f.try()
    var errorMessage = f.error
    if (f.error && f.error is ExpectError) errorMessage = f.error.error
    if (errorMessage == null) {
      raise_("toAbortWith", expectedMessage, null, "Expected error '%(expectedMessage)' but no error occurred")
      return
    }
    assert_(errorMessage == expectedMessage, "toAbortWith", expectedMessage,
      "Expected error '%(expectedMessage)' but got %(errorMessage)")
  }
  toNotAbort() {
    var f = Fiber.new { _value.call() }
    f.try()
    assert_(f.error == null, "toNotAbort", null, "Expected no error but got: %(f.error)")
  }

  // upstream's names, kept for subclasses and user code
  raise(message) { ExpectError.throw(message) }
  assert(expression, errorMessage) { if (!expression) raise(errorMessage) }

  assert_(expression, matcher, expected, message) {
    if (!expression) raise_(matcher, expected, _value, message)
  }
  raise_(matcher, expected, actual, message) {
    if (__driven) {
      Host.post("testing.expect", JSON_.stringify({
        "matcher": matcher,
        "expected": expected == null ? null : printValue_(expected),
        "actual": actual == null ? null : printValue_(actual)
      }))
    }
    ExpectError.throw(message)
  }
  printValue_(v) {
    if (v is String) return "`%(v)`"
    if (v is List) return "[" + v.map {|x| printValue_(x) }.join(", ") + "]"
    return "%(v)"
  }
  buildErrorMessage_(expected, received, methodName) {
    var bold = Color.BOLD
    var reset = Color.RESET
    var fade = Color.BLACK + bold
    var red = Color.RED
    var green = Color.GREEN
    var white = Color.WHITE + bold
    if (!__withColors) reset = fade = red = green = white = ""
    var err = "%(fade)expect(%(reset)%(red)received%(fade)).%(methodName)(%(reset)%(green)expected%(fade))\n\n"
    err = err + "%(white)Expected:%(reset) " + green + printValue_(expected) + reset + "\n"
    err = err + "%(white)Received:%(reset) " + red + printValue_(received) + reset
    return err
  }
}
Expect.classInitialize()
```
Note `printValue_` of a String adds backticks, so `expected: "3"` in the test (a Num) has none — matches the test's expectation.

- [ ] **Step 5: Write `testie.wren`**

```wren
// wren-testie/testie — testie's Testie/Test/Skipper (upstream testie.wren at
// ea0bc9b), source-compatible, host-driven. `Testie.test(name, fn)` builds the
// suite and calls run(). run() asks the host ("testing.suite") whether a
// runner is bound: "driven" → the suite registers with TestieHost_ and the
// runner interprets run_/failed_/finish_ per test (each its own interpret,
// so an abort ends only that test and a form driver may park the fiber);
// "" → upstream's own loop runs here (Scribe, a droplet) and prints.
import "main" for Host, JSON_, TestieHost_
import "wren-testie/src/expect" for Expect

class Test {
  construct new(name, fn, path) {
    _name = name
    _fn = fn
    _path = path
    _skip = false
  }
  skip { _skip }
  name { _name }
  fn { _fn }
  path { _path }
  skip() { _skip = true }
}

// The default reporter under a runner: silent (results stream from the host).
class WrenchReporter {
  construct new(name) {}
  start(count) {}
  section(name) {}
  success(name) {}
  fail(name, fiber) {}
  skip(name) {}
  done() {}
}

// Standing in for upstream's CuteReporter when no runner is bound: plain text.
class PlainReporter {
  construct new(name) {
    _fail = _skip = _success = 0
    _fails = []
    _section = name.trim()
    System.print(name)
  }
  start(n) {}
  section(name) {
    _section = name.trim()
    System.print("\n  %(name)\n")
  }
  skip(name) {
    _skip = _skip + 1
    System.print("  [skip] %(name)")
  }
  success(name) {
    _success = _success + 1
    System.print("  [ok] %(name)")
  }
  fail(name, fiber) {
    _fail = _fail + 1
    System.print("  [fail] %(name)")
    _fails.add([_section, name, fiber.error])
  }
  done() {
    System.print()
    for (f in _fails) {
      System.print("● %(f[0]) -> %(f[1])\n")
      System.print(f[2])
      System.print()
    }
    var groups = []
    if (_fail > 0) groups.add("%(_fail) failed")
    if (_skip > 0) groups.add("%(_skip) skipped")
    groups.add("%(_success) passed")
    groups.add("%(_fail + _skip + _success) total")
    System.print("Tests:  %(groups.join(", "))\n")
  }
}

class Testie {
  initialize_(name, fn) {
    _entries = []      // Test objects and section-name Strings, co-mingled (upstream's _tests)
    _tests = []        // Test objects alone, by index (the plan's `index`)
    _sections = []     // the describe/context names around the test being declared
    _name = name
    _options = {}
    _fails = 0
    _afterEach = _beforeEach = Fn.new {}
    _emitted = 0       // how many entries the reporter has seen (sections + tests)
    _started = false
    fn.call(this, Skipper.new(this))
  }
  construct new(name, fn) { initialize_(name, fn) }
  construct new(name, options, fn) {
    initialize_(name, fn)
    _options = options
    for (option in options) {
      if (option.key == "reporter") _reporter = option.value
    }
  }
  static test(name, fn) { Testie.new(name, fn).run() }
  static test(name, options, fn) { Testie.new(name, options, fn).run() }

  expect(v) { Expect.that(v) }
  afterEach(fn) { _afterEach = fn }
  beforeEach(fn) { _beforeEach = fn }
  reporter=(v) { _reporter = v }
  reporter { _reporter || (__driven ? WrenchReporter : PlainReporter) }
  name { _name }

  must(name, fn) { test(name, fn) }
  should(name, fn) { test(name, fn) }
  describe(name, fn) { context(name, fn) }
  test(name, fn) {
    var t = Test.new(name, fn, [_name] + _sections + [name])
    _entries.add(t)
    _tests.add(t)
    return t
  }
  skip(name, fn) { test(name, fn).skip() }
  context(name, fn) {
    _entries.add(name)
    _sections.add(name)
    fn.call()
    _sections.removeAt(-1)
  }

  plan_() {
    var timeout = _options["timeout"]
    return {
      "name": _name,
      "timeout": timeout is Num ? timeout : null,
      "tests": _tests.map {|t| {"index": _tests.indexOf(t), "path": t.path, "skip": t.skip} }.toList
    }
  }

  run() {
    // Yore has no terminal: messages carry no ANSI colour on either path.
    Expect.withoutColors
    var answer = Host.call("testing.suite", JSON_.stringify(plan_()))
    if (answer == "driven") {
      __driven = true
      Expect.driven_ = true
      TestieHost_.register_(this)
      return
    }
    runLocal_()
  }

  // ── Host-driven ───────────────────────────────────────────────────────
  // The reporter object is made on the first test; sections are reported
  // as the runner reaches the first test after them, so a user reporter
  // hears upstream's exact order.
  reporter_() {
    if (_r == null) {
      if (!(_entries[0] is String)) _name = _name + "\n"
      _r = reporter.new(_name)
      _r.start(_tests.count)
    }
    return _r
  }
  emitUpTo_(test) {
    var r = reporter_()
    while (_emitted < _entries.count && _entries[_emitted] != test) {
      var e = _entries[_emitted]
      if (e is String) r.section(e)
      _emitted = _emitted + 1
    }
    if (_emitted < _entries.count) _emitted = _emitted + 1
  }
  runOne_(t) {
    var test = _tests[t]
    emitUpTo_(test)
    if (test.skip) {
      reporter_().skip(test.name)
      return
    }
    _beforeEach.call()
    test.fn.call()
    reporter_().success(test.name)
    _afterEach.call()
  }
  failed_(t, message, line) {
    // A stand-in for the fiber upstream hands a reporter: `.error` is the
    // message (a String), `.line` the test file's line when the VM knew it.
    var fiber = FailedFiber_.new(message, line)
    _fails = _fails + 1
    reporter_().fail(_tests[t].name, fiber)
    _afterEach.call()
  }
  finish_() {
    emitUpTo_(null)
    reporter_().done()
  }

  // ── No runner (upstream's loop) ───────────────────────────────────────
  runLocal_() {
    if (!(_entries[0] is String)) _name = _name + "\n"
    var r = reporter.new(_name)
    r.start(_tests.count)
    for (entry in _entries) {
      if (entry is String) {
        r.section(entry)
        continue
      }
      if (entry.skip) {
        r.skip(entry.name)
        continue
      }
      _beforeEach.call()
      var fiber = Fiber.new(entry.fn)
      var error = fiber.try()
      if (error) {
        _fails = _fails + 1
        r.fail(entry.name, fiber)
      } else {
        r.success(entry.name)
      }
      _afterEach.call()
    }
    r.done()
  }
}

class FailedFiber_ {
  construct new(message, line) {
    _message = message
    _line = line
  }
  error { _message }
  line { _line }
}

class Skipper {
  construct new(that) { _that = that }
  test(a, b) { _that.skip(a, b) }
  should(a, b) { _that.skip(a, b) }
  must(a, b) { _that.skip(a, b) }
}
```
and the bootstrap file `sdk/wren/stdlib/testing-host.wren` (compiled into `main` of every stdlib VM, after `droplet.wren` in `STDLIB_FILES`):
```wren
// The runner's handle on the suites a test file registered: it interprets
// these as library lines (module "main"), so the class lives in the
// bootstrap, not in the testie module a test file imports.
class TestieHost_ {
  static suites_ {
    if (__suites == null) __suites = []
    return __suites
  }
  static register_(suite) { suites_.add(suite) }
  static run_(s, t) { suites_[s].runOne_(t) }
  static failed_(s, t, message, line) { suites_[s].failed_(t, message, line) }
  static finish_(s) { suites_[s].finish_() }
}
```
`__driven` on `Testie` is a class-static field: declare its reader `static driven_ { __driven == true }` if the typecheck of Wren statics in `emitUpTo_` needs it; the `reporter` getter above reads it directly.

- [ ] **Step 6: Write `tap.wren`**

```wren
// wren-testie/reporters/tap — upstream reporters/tap.wren at ea0bc9b, without
// its StackTraceReport (Wren Console's Mirror): the failure diagnostic is the
// message, then `# at line N` from the fiber's error line when known.
import "wren-testie/src/expect" for Expect

Expect.withoutColors

class TapReporter {
  static tapVersion { 13 }
  construct new(name) {
    _name = name
    _fail = _skip = _success = 0
    _showNumTestsWhenDone = true
    _section = ""
  }
  testNumber { _fail + _skip + _success }
  start(numTestsToRun) {
    System.print("TAP version %(this.type.tapVersion)")
    System.print("1..%(numTestsToRun)")
    _showNumTestsWhenDone = false
  }
  section(name) { _section = "%(name): " }
  skip(name) {
    _skip = _skip + 1
    System.print("ok %(testNumber) %(_section)%(name) # SKIP")
  }
  success(name) {
    _success = _success + 1
    System.print("ok %(testNumber) %(_section)%(name)")
  }
  printDiagnostic_(text) {
    for (line in text.split("\n")) System.print("# %(line)".trimEnd())
  }
  fail(name, fiber) {
    _fail = _fail + 1
    System.print("not ok %(testNumber) %(_section)%(name)")
    printDiagnostic_(fiber.error.toString)
    printDiagnostic_("")
    printDiagnostic_(TapReporter.where_(fiber))
  }
  // The runner's failed_ stand-in fiber carries no line; a local run's does.
  static where_(fiber) { "at line %(TapReporter.line_(fiber))" }
  static line_(fiber) { fiber is Fiber && fiber.error is String ? "?" : "?" }
  bail(message) { System.print("Bail out! %(message)") }
  done() {
    if (_showNumTestsWhenDone) System.print("1..%(testNumber)")
  }
}
```
`where_`/`line_` read the stand-in fiber's `line` (Task 1.2 step 5's `FailedFiber_`): replace the two placeholders with `static where_(fiber) { "at line %(fiber is FailedFiber_ && fiber.line != null ? fiber.line : "?")" }` — `tap.wren` imports it: `import "wren-testie/testie" for FailedFiber_`. The runner (Task 1.4) passes the failing line as the fourth argument of `TestieHost_.failed_`.

- [ ] **Step 7: Register the module files and generalize the loader**

`sdk/wren/stdlib-files.ts`: `STDLIB_FILES` gains `"sdk/wren/stdlib/testing-host.wren"` as its last entry, and
```ts
export const STDLIB_MODULE_FILES: Readonly<Record<string, string>> = {
  "std/json": "sdk/std/json.wren",
  "std/signal": "sdk/std/signal.wren",
  "lib/store": "sdk/lib/store.wren",
  "lib/share": "sdk/lib/share.wren",
  "wren/stdlib/folder-action": "sdk/wren/stdlib/folder-action.wren",
  "wren-testie/testie": "sdk/wren/stdlib/testie/testie.wren",
  "wren-testie/src/expect": "sdk/wren/stdlib/testie/expect.wren",
  "wren-testie/vendor/colors": "sdk/wren/stdlib/testie/colors.wren",
  "wren-testie/reporters/tap": "sdk/wren/stdlib/testie/tap.wren",
};
```
`sdk/wren/stdlib.ts` `loadStdlibModules`: replace the five hard-coded `out[X_MODULE] = await fetchText(…)` lines with
```ts
  for (const [name, file] of Object.entries(STDLIB_MODULE_FILES)) {
    if (name === FOLDER_ACTION_MODULE) continue;
    out[name] = await fetchText(file);
  }
```
(keep the folder-action line with its `import "main"` prefix as it is; delete the now-unused `STORE_MODULE`/`SHARE_MODULE` consts if nothing else reads them — `grep -n STORE_MODULE sdk/wren/stdlib.ts`).

`sdk/wren/reference.ts`: add to `IMPORTABLE_MODULES`
```ts
  "wren-testie/testie": ["Testie", "Expect", "WrenchReporter"],
  "wren-testie/src/expect": ["Expect", "DeepEqual", "ExpectError"],
  "wren-testie/vendor/colors": ["Colors"],
  "wren-testie/reporters/tap": ["TapReporter"],
```
and to `DESKTOP_CLASSES` (after `Share`):
```ts
  { name: "Testie", file: "sdk/wren/stdlib/testie/testie.wren", module: "wren-testie/testie" },
  { name: "Expect", file: "sdk/wren/stdlib/testie/expect.wren", module: "wren-testie/testie" },
  { name: "DeepEqual", file: "sdk/wren/stdlib/testie/expect.wren", module: "wren-testie/src/expect" },
  { name: "TapReporter", file: "sdk/wren/stdlib/testie/tap.wren", module: "wren-testie/reporters/tap" },
```
`moduleOfClass("Expect")` must answer `wren-testie/testie` (the import a user writes): keep the testie entry FIRST in `IMPORTABLE_MODULES` so `Object.entries` finds it first.
And `DESKTOP_INTERNAL` (reference.ts:850, empty today) becomes `new Set(["Test", "Skipper", "WrenchReporter", "PlainReporter", "ExpectError", "Colors"])`: `apps/help/wren-ref.test.ts` ("every public stdlib class is documented or listed as internal") parses every `STDLIB_MODULE_FILES` file, and these are public names that get no page of their own (`FailedFiber_`/`TestieHost_` are `_`-private and skipped).

- [ ] **Step 8: Doc pages** — `docs/wren/desktop/testie.md` (`# Testie`, one paragraph: a suite, `test/should/must`, `describe/context`, `skip`, `beforeEach/afterEach`, `reporter=`, `{"timeout": ms}`; a 10-line example), `expect.md` (`# Expect`, the matcher list and that a failure aborts with its message), `deepequal.md`, `tapreporter.md` (one paragraph each). Follow `docs/wren/desktop/store.md`'s shape (an H1, prose, a ```` ```wren ```` block).

- [ ] **Step 9: Run the module test and the library/reference gates**

Run: `bun test sdk/wren/stdlib/testie/testie.test.ts sdk/wren/reference.test.ts sdk/wren/language/library.test.ts sdk/wren/language/diagnostics.test.ts apps/help/wren-ref.test.ts`
Expected: PASS. If `library.test.ts` asserts a fixed class count, update it for the four new classes.

- [ ] **Step 10: Commit**

```bash
git add sdk/wren/stdlib/testie sdk/wren/stdlib-files.ts sdk/wren/stdlib.ts sdk/wren/reference.ts docs/wren/desktop/testie.md docs/wren/desktop/expect.md docs/wren/desktop/deepequal.md docs/wren/desktop/tapreporter.md
git commit -m "feat(wren): testie-compatible test module (wren-testie/*) in the stdlib"
```

### Task 1.3: Result protocol and the test outline (lines of `Testie.test` / `describe` / `test` calls)

**Files:**
- Create: `sdk/wren/runtime/testing/protocol.ts`, `sdk/wren/runtime/testing/test-outline.ts`
- Test: `sdk/wren/runtime/testing/test-outline.test.ts`

**Interfaces:**
- Produces (`protocol.ts`):
```ts
export type TestStatus = "pass" | "fail" | "skip" | "new-snapshot";
export interface TestFailure {
  readonly message: string;
  /** 1-based line in the test file, or null when the VM reported none. */
  readonly line: number | null;
  readonly matcher?: string;
  readonly expected?: string;
  readonly actual?: string;
}
export interface TestResult {
  /** The test module's id (ModuleDoc.id). */
  readonly file: string;
  /** Suite name, describe names…, test name. Empty for a file-level failure. */
  readonly path: readonly string[];
  readonly status: TestStatus;
  readonly ms: number;
  readonly failure?: TestFailure;
}
export interface TestFilter { readonly file: string; readonly path?: readonly string[] }
export interface SuitePlan {
  readonly name: string;
  readonly timeout: number | null;
  readonly tests: readonly { readonly index: number; readonly path: readonly string[]; readonly skip: boolean }[];
}
export interface TestSummary { readonly passed: number; readonly failed: number; readonly skipped: number; readonly newSnapshots: number; readonly ms: number }
export const DEFAULT_TEST_TIMEOUT_MS = 5000;
export function matchesFilter(path: readonly string[], filter: TestFilter | undefined, file: string): boolean
```
- Produces (`test-outline.ts`): `testOutline(source: string): TestMark[]` where `TestMark = { line: number; kind: "suite" | "section" | "test" | "skip"; name: string; path: string[] }` — the gutter's rows (PR 3) and the "run this one" filter.

- [ ] **Step 1: Write the failing outline test**

```ts
// sdk/wren/runtime/testing/test-outline.test.ts
import { expect, test } from "bun:test";
import { testOutline } from "./test-outline.ts";

const SRC = `import "wren-testie/testie" for Testie, Expect
Testie.test("Score") {|it, skip|
  it.beforeEach { }
  it.describe("line clears") {
    it.should("score 100 for one line") {
      Expect.value(1).toEqual(1)
    }
    skip.should("tetris bonus") { }
    it.context("nested") {
      it.test("deep") { }
    }
  }
  it.must("top level") { }
}
var other = Testie.new("Other", {"timeout": 100}) {|do| do.test("x") { } }
other.run()
`;

test("every Testie.test / new, describe/context and test/should/must line, with its path", () => {
  expect(testOutline(SRC)).toEqual([
    { line: 2, kind: "suite", name: "Score", path: ["Score"] },
    { line: 4, kind: "section", name: "line clears", path: ["Score", "line clears"] },
    { line: 5, kind: "test", name: "score 100 for one line", path: ["Score", "line clears", "score 100 for one line"] },
    { line: 8, kind: "skip", name: "tetris bonus", path: ["Score", "line clears", "tetris bonus"] },
    { line: 9, kind: "section", name: "nested", path: ["Score", "line clears", "nested"] },
    { line: 10, kind: "test", name: "deep", path: ["Score", "line clears", "nested", "deep"] },
    { line: 13, kind: "test", name: "top level", path: ["Score", "top level"] },
    { line: 15, kind: "suite", name: "Other", path: ["Other"] },
    { line: 15, kind: "test", name: "x", path: ["Other", "x"] },
  ]);
});

test("a call whose name is not a string literal is skipped; unbalanced braces never throw", () => {
  expect(testOutline(`Testie.test(name) {|it| it.test("a") { }`)).toEqual([]);
  expect(testOutline(`Testie.test("S") {|it| it.test(label) { } }`)).toEqual([
    { line: 1, kind: "suite", name: "S", path: ["S"] },
  ]);
});
```

- [ ] **Step 2: Run it to see it fail** — `bun test sdk/wren/runtime/testing/test-outline.test.ts` → FAIL (module not found).

- [ ] **Step 3: Write `protocol.ts` (the interfaces above) with `matchesFilter`**

```ts
export function matchesFilter(path: readonly string[], filter: TestFilter | undefined, file: string): boolean {
  if (!filter) return true;
  if (filter.file !== file) return false;
  if (!filter.path) return true;
  return filter.path.every((part, i) => path[i] === part);
}
```

- [ ] **Step 4: Write `test-outline.ts` over `tokenize` from `sdk/wren/outline.ts`**

```ts
// Where a test file declares its suites, sections and tests — by token
// shape, not by running it: `Testie.test("…")` / `Testie.new("…")` opens a
// suite, `<x>.describe("…")` / `.context("…")` a section, `.test/.should/
// .must("…")` a test and `.skip("…")` (or `skip.test/should/must`) a skipped
// one. Braces track nesting so each row knows its path. Pure.
import { tokenize, type Token } from "../../outline.ts";

export interface TestMark {
  readonly line: number;
  readonly kind: "suite" | "section" | "test" | "skip";
  readonly name: string;
  readonly path: readonly string[];
}

const SECTION = new Set(["describe", "context"]);
const TEST = new Set(["test", "should", "must"]);

export function testOutline(source: string): TestMark[] {
  const tokens = tokenize(source);
  const out: TestMark[] = [];
  // Open scopes: each a name pushed at its `{` depth, popped when that brace closes.
  const scopes: { name: string; depth: number }[] = [];
  let depth = 0;
  // A pending frame: a call matched but its `{` not yet seen.
  let pending: { name: string; kind: TestMark["kind"]; line: number } | null = null;
  const literal = (t: Token | undefined): string | null =>
    t && t.kind === "string" ? t.text.slice(1, -1) : null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === "punct" && t.text === "{") {
      depth++;
      if (pending) scopes.push({ name: pending.name, depth });
      pending = null;
      continue;
    }
    if (t.kind === "punct" && t.text === "}") {
      while (scopes.length && scopes.at(-1)!.depth === depth) scopes.pop();
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (t.kind !== "ident") continue;
    const dot = tokens[i - 1];
    const receiver = tokens[i - 2];
    const paren = tokens[i + 1];
    if (!dot || dot.text !== "." || !receiver || receiver.kind !== "ident" || paren?.text !== "(") continue;
    const name = literal(tokens[i + 2]);
    if (name === null) continue;
    let kind: TestMark["kind"] | null = null;
    if (receiver.text === "Testie" && (t.text === "test" || t.text === "new")) kind = "suite";
    else if (SECTION.has(t.text)) kind = "section";
    else if (t.text === "skip" || (receiver.text === "skip" && TEST.has(t.text))) kind = "skip";
    else if (TEST.has(t.text)) kind = "test";
    if (!kind) continue;
    const path = [...scopes.map((s) => s.name), name];
    out.push({ line: t.line, kind, name, path });
    // A suite or section opens a scope at its block; a test's block is a leaf.
    if (kind === "suite" || kind === "section") pending = { name, kind, line: t.line };
  }
  return out;
}
```
Note: `Testie.new("Other", …) {|do| do.test("x") { } }` — the `new` opens a scope at its `{`, so `x`'s path is `["Other", "x"]`; the suite row keeps `line: 15` (the `new` token's line). A `Testie.test(name)` with no literal yields nothing (the test above), and its block's tests are then recorded with no suite in their path — acceptable for an outline.

- [ ] **Step 5: Run the outline test** — `bun test sdk/wren/runtime/testing/test-outline.test.ts` → PASS.

- [ ] **Step 6: Commit**

```bash
git add sdk/wren/runtime/testing/protocol.ts sdk/wren/runtime/testing/test-outline.ts sdk/wren/runtime/testing/test-outline.test.ts
git commit -m "feat(wren): test result protocol and the test-file outline"
```

### Task 1.4: The host runner and the conformance test

**Files:**
- Create: `sdk/wren/runtime/testing/runner.ts`
- Test: `sdk/wren/runtime/testing/runner.test.ts`, `sdk/wren/runtime/testing/conformance.test.ts`

**Interfaces:**
- Produces:
```ts
export interface TestFile { readonly id: string; readonly name: string; readonly code: string }
export interface RunTestsOptions {
  readonly project: ProjectDoc;                // forms, modules, records compile into every test VM
  readonly files: readonly TestFile[];        // in Project Explorer order
  readonly filter?: TestFilter;
  readonly onResult: (result: TestResult) => void;
  /** System.print from a test file (the Output panel). */
  readonly onOutput?: (text: string) => void;
  /** A compile error in the project or a test file: Problems. */
  readonly onProblem?: (problem: { file: string | null; line: number | null; message: string }) => void;
  readonly file?: string;                      // the project's own path (library imports)
  /** The libraries it imports, by absolute path → text (what `snapshotLibraries(…).texts` reads; test-run.ts takes the same map). */
  readonly libraries?: ReadonlyMap<string, string>;
  /** Overrides DEFAULT_TEST_TIMEOUT_MS for suites that set none. */
  readonly timeoutMs?: number;
  /** PR 2 fills these in; PR 1 passes none. */
  readonly bindings?: readonly ServiceBinding[];
  readonly methods?: Record<string, (arg: string) => unknown>;
  /** Called with each test VM and the file it runs, after it is made (PR 3's debugger hooks it). */
  readonly onVM?: (vm: WrenVM, file: TestFile) => void;
  readonly vm?: Pick<VMOptions, "debug">;
}
export interface TestRunHandle { readonly done: Promise<TestSummary>; stop(): void }
export function runTests(opts: RunTestsOptions): TestRunHandle
```

- [ ] **Step 1: Write the failing runner test**

```ts
// sdk/wren/runtime/testing/runner.test.ts
import { describe, expect, test } from "bun:test";
import { blankProject, addModule, setModuleCode } from "../project-model.ts";
import { runTests } from "./runner.ts";
import type { TestResult } from "./protocol.ts";

function withScore() {
  const { project, id } = addModule(blankProject());
  return setModuleCode(project, id, `class Score {\n  static clear(n) { n == 4 ? 800 : n * 100 }\n}\n`);
}
async function run(code: string, extra: Partial<Parameters<typeof runTests>[0]> = {}) {
  const results: TestResult[] = [];
  const output: string[] = [];
  const handle = runTests({
    project: withScore(),
    files: [{ id: "t_1", name: "ScoreTest", code }],
    onResult: (r) => results.push(r),
    onOutput: (t) => output.push(t),
    ...extra,
  });
  const summary = await handle.done;
  return { results, output, summary };
}

describe("runTests", () => {
  test("runs each test, streams a result per test, project classes are in scope", async () => {
    const { results, summary } = await run(`import "wren-testie/testie" for Testie, Expect
Testie.test("Score") {|it, skip|
  it.describe("line clears") {
    it.should("score 100 for one line") { Expect.value(Score.clear(1)).toEqual(100) }
    it.should("score a tetris") { Expect.value(Score.clear(4)).toEqual(801) }
  }
  skip.should("later") { }
}
`);
    expect(results.map((r) => [r.path.join(" › "), r.status])).toEqual([
      ["Score › line clears › score 100 for one line", "pass"],
      ["Score › line clears › score a tetris", "fail"],
      ["Score › later", "skip"],
    ]);
    expect(results[1]!.failure).toMatchObject({
      message: "expect(received).toEqual(expected)\n\nExpected: 801\nReceived: 800",
      line: 5,
      matcher: "toEqual",
      expected: "801",
      actual: "800",
    });
    expect(results[1]!.file).toBe("t_1");
    expect(summary).toMatchObject({ passed: 1, failed: 1, skipped: 1 });
  });

  test("a runtime error fails that test with its message and line; the rest still run", async () => {
    const { results } = await run(`import "wren-testie/testie" for Testie, Expect
Testie.test("S") {|it|
  it.test("boom") { null.count }
  it.test("after") { Expect.value(true).toBe(true) }
}
`);
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(results[0]!.failure).toMatchObject({ message: "Null does not implement 'count'.", line: 3 });
  });

  test("a filter runs only the tests under a path prefix", async () => {
    const { results } = await run(
      `import "wren-testie/testie" for Testie
Testie.test("A") {|it| it.test("one") {}  it.test("two") {} }
Testie.test("B") {|it| it.test("three") {} }
`,
      { filter: { file: "t_1", path: ["A", "two"] } },
    );
    expect(results.map((r) => r.path.join("/"))).toEqual(["A/two"]);
  });

  test("System.print in a test reaches onOutput", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
Testie.test("A") {|it| it.test("one") { System.print("hello") } }
`);
    expect(output.join("")).toContain("hello\n");
  });

  test("beforeEach and afterEach run around each test; afterEach runs after a failure", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
Testie.test("A") {|it|
  it.beforeEach { System.print("before") }
  it.afterEach { System.print("after") }
  it.test("ok") { System.print("ok") }
  it.test("bad") { Fiber.abort("bad") }
}
`);
    expect(output.join("")).toBe("before\nok\nafter\nbefore\nafter\n");
  });
});
```

- [ ] **Step 2: Run it to see it fail** — `bun test sdk/wren/runtime/testing/runner.test.ts` → FAIL (module not found).

- [ ] **Step 3: Write `runner.ts`**

```ts
// The host runner (spec § 2): one worker VM per test file; the project's
// forms, modules and records compiled into it as library lines (so the test
// file's lines are the user lines); every test driven as its own interpret
// (TestieHost_.run_), so an uncaught abort fails only that test; a watchdog
// End when a test overruns its suite's timeout. Knows nothing about Wrench:
// the IDE hands it files, hears results, and shows them.
import { createVM } from "../../index.ts";
import type { ServiceBinding } from "../../bindings/define.ts";
import type { VMOptions, WrenVM } from "../../types.ts";
import { preludeForms, preludeSource, runnableFormCode, runnableUserControlCode } from "../prelude.ts";
import { projectSource, type ProjectDoc } from "../project-model.ts";
import { resolveLibraries } from "../libraries.ts";
import { DEFAULT_TEST_TIMEOUT_MS, matchesFilter, type SuitePlan, type TestFilter, type TestResult, type TestSummary } from "./protocol.ts";

export interface TestFile { readonly id: string; readonly name: string; readonly code: string }
export interface RunTestsOptions { /* as in Interfaces above */ }
export interface TestRunHandle { readonly done: Promise<TestSummary>; stop(): void }

interface ErrorRecord { type: number; module: string; line: number; message: string }

export function runTests(opts: RunTestsOptions): TestRunHandle {
  let stopped = false;
  let current: WrenVM | null = null;
  const summary = { passed: 0, failed: 0, skipped: 0, newSnapshots: 0, ms: 0 };
  const started = performance.now();
  const report = (r: TestResult) => {
    if (r.status === "pass") summary.passed++;
    else if (r.status === "fail") summary.failed++;
    else if (r.status === "skip") summary.skipped++;
    else summary.newSnapshots++;
    opts.onResult(r);
  };
  const done = (async () => {
    const resolved = await resolveLibraries(opts.project, opts.file ?? "", async (path) => opts.libraries?.get(path) ?? null);
    for (const file of opts.files) {
      if (stopped) break;
      if (opts.filter && opts.filter.file !== file.id) continue;
      await runFile(file, resolved.modules);
    }
    summary.ms = Math.round(performance.now() - started);
    return summary;
  })();

  async function runFile(file: TestFile, modules: Readonly<Record<string, string>>): Promise<void> {
    const p = opts.project;
    const runnable: ProjectDoc = {
      ...p,
      forms: p.forms.map((f) => ({ id: f.id, doc: { ...f.doc, code: runnableFormCode(f.doc.code, f.doc.form.name) ?? f.doc.code } })),
      userControls: p.userControls.map((u) => ({ id: u.id, doc: { ...u.doc, code: runnableUserControlCode(u.doc.code, u.doc.form.name) ?? u.doc.code } })),
    };
    const plans: SuitePlan[] = [];
    let expectRecord: { matcher: string; expected: string | null; actual: string | null } | null = null;
    let records: ErrorRecord[] = [];
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      modules,
      ...(opts.file ? { mainPath: opts.file } : {}),
      library: preludeSource(preludeForms(p.forms), preludeForms(p.userControls), p.records),
      methods: {
        "testing.suite": (arg: string) => {
          plans.push(JSON.parse(arg) as SuitePlan);
          return "driven";
        },
        "testing.expect": (arg: string) => {
          expectRecord = JSON.parse(arg);
          return null;
        },
        ...opts.methods,
      },
      hosts: { bindings: opts.bindings ?? [] },
      write: (text) => opts.onOutput?.(text),
      onError: (type, module, line, message) => void records.push({ type, module, line, message }),
      // The budget is the runner's own per-test timer (below); the VM's clock only has to exist.
      watchdog: { budgetMs: 60 * 60 * 1000, onNotResponding: () => {} },
      ...(opts.vm ?? {}),
    });
    current = vm;
    opts.onVM?.(vm, file);
    try {
      const source = projectSource(runnable).source;
      if ((await vm.interpret(source, { library: true })) !== 0) {
        const first = records.find((r) => r.type === 0) ?? records[0];
        opts.onProblem?.({ file: null, line: null, message: `The project does not compile: ${first?.message ?? "unknown error"}` });
        report({ file: file.id, path: [], status: "fail", ms: 0, failure: { message: `The project does not compile: ${first?.message ?? ""}`, line: null } });
        return;
      }
      records = [];
      const loaded = await vm.interpret(file.code);
      if (loaded !== 0) {
        const first = records.find((r) => r.type === 0) ?? records.find((r) => r.type === 1);
        const line = lineOf(records);
        opts.onProblem?.({ file: file.id, line, message: first?.message ?? "The test file failed to load." });
        report({ file: file.id, path: [], status: "fail", ms: 0, failure: { message: first?.message ?? "The test file failed to load.", line } });
        return;
      }
      for (let s = 0; s < plans.length; s++) {
        const plan = plans[s]!;
        const timeoutMs = plan.timeout ?? opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
        let ran = false;
        for (const t of plan.tests) {
          if (stopped) return;
          if (!matchesFilter(t.path, opts.filter, file.id)) continue;
          ran = true;
          const begun = performance.now();
          if (t.skip) {
            await vm.interpret(`TestieHost_.run_(${s}, ${t.index})`, { library: true });
            report({ file: file.id, path: t.path, status: "skip", ms: 0 });
            continue;
          }
          records = [];
          expectRecord = null;
          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            vm.watchdog?.end();
          }, timeoutMs);
          const rc = await vm.interpret(`TestieHost_.run_(${s}, ${t.index})`, { library: true });
          clearTimeout(timer);
          const ms = Math.round(performance.now() - begun);
          if (rc === 0) {
            report({ file: file.id, path: t.path, status: "pass", ms });
            continue;
          }
          const message = timedOut
            ? `Timed out after ${timeoutMs} ms`
            : (records.find((r) => r.type === 1)?.message ?? records[0]?.message ?? "failed");
          const line = lineOf(records);
          report({
            file: file.id, path: t.path, status: "fail", ms,
            failure: { message, line, ...(expectRecord ? { matcher: expectRecord.matcher, ...(expectRecord.expected !== null ? { expected: expectRecord.expected } : {}), ...(expectRecord.actual !== null ? { actual: expectRecord.actual } : {}) } : {}) },
          });
          records = [];
          await vm.interpret(`TestieHost_.failed_(${s}, ${t.index}, ${JSON.stringify(message)}, ${line ?? "null"})`, { library: true });
        }
        if (ran) await vm.interpret(`TestieHost_.finish_(${s})`, { library: true });
      }
    } finally {
      current = null;
      void vm.dispose();
    }
  }
  /** The first stack frame in the test file ("main" is the caller's source). */
  function lineOf(records: readonly ErrorRecord[]): number | null {
    const frame = records.find((r) => r.type === 2 && r.module === "main" && r.line > 0);
    if (frame) return frame.line;
    const compile = records.find((r) => r.type === 0 && r.module === "main" && r.line > 0);
    return compile ? compile.line : null;
  }
  return {
    done,
    stop() {
      stopped = true;
      current?.watchdog?.end();
    },
  };
}
```
Check two things while implementing: (a) `resolveLibraries`' return shape (`sdk/wren/runtime/libraries.ts`) — `resolved.modules` as test-run.ts uses it; (b) no watchdog constant is imported: `WATCHDOG_MESSAGE` (re-exported by `sdk/wren/index.ts` from `debug-protocol.ts`) would only matter if the timed-out check read the message, and the `timedOut` flag decides.

- [ ] **Step 4: Run the runner test** — `bun test sdk/wren/runtime/testing/runner.test.ts` → PASS. If `line` comes back off by the prelude's lines, the project source was not interpreted with `{ library: true }`; if `"[error object]"` appears, `Expect` is aborting with an object — fix `expect.wren`.

- [ ] **Step 5: Write the conformance test**

```ts
// sdk/wren/runtime/testing/conformance.test.ts
// Upstream wren-testie's own tests (vendor/wren-testie/fixtures) run on OUR
// module through the runner, and produce the results, reporter call order and
// TAP text upstream's runner produces (expected/*.json, written from upstream's
// source). A difference here is a compatibility bug.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { blankProject } from "../project-model.ts";
import { runTests } from "./runner.ts";
import type { TestResult } from "./protocol.ts";

const DIR = new URL("../../../../vendor/wren-testie/fixtures/", import.meta.url);
const fixtures = readdirSync(DIR).filter((f) => f.endsWith(".wren"));

// A reporter that prints each call, set on every suite so the order is observable.
const TRACE = `
class TraceReporter_ {
  construct new(name) {}
  start(n) { System.print("start %(n)") }
  section(n) { System.print("section %(n)") }
  success(n) { System.print("success %(n)") }
  fail(n, f) { System.print("fail %(n)") }
  skip(n) { System.print("skip %(n)") }
  done() { System.print("done") }
}
`;

interface Expected {
  results: { path: string[]; status: string; message?: string }[];
  reporter: string[];
  output?: string;
}

describe("wren-testie conformance", () => {
  for (const name of fixtures) {
    test(name, async () => {
      const code = readFileSync(new URL(name, DIR), "utf8");
      const expected = JSON.parse(readFileSync(new URL(`expected/${name.replace(/\.wren$/, ".json")}`, DIR), "utf8")) as Expected;
      // Results and the module's own output (the TAP fixtures set their reporter).
      const results: TestResult[] = [];
      let output = "";
      await runTests({
        project: blankProject(),
        files: [{ id: name, name, code }],
        onResult: (r) => results.push(r),
        onOutput: (t) => (output += t),
      }).done;
      expect(results.map((r) => ({ path: r.path, status: r.status, ...(r.failure ? { message: r.failure.message } : {}) }))).toEqual(
        expected.results.map((r) => ({ path: r.path, status: r.status, ...(r.message ? { message: r.message } : {}) })),
      );
      if (expected.output !== undefined) expect(output).toBe(expected.output);
      // The reporter call order: the same file with every suite's reporter replaced by the tracer.
      const traced = TRACE + code.replace(/Testie\.test\(("[^"]*"),\s*\{[^}]*\}\s*\)/g, "Testie.test($1, {\"reporter\": TraceReporter_})").replace(/Testie\.test\(("[^"]*")\)\s*\{/g, "Testie.test($1, {\"reporter\": TraceReporter_}) {");
      let trace = "";
      await runTests({ project: blankProject(), files: [{ id: name, name, code: traced }], onResult: () => {}, onOutput: (t) => (trace += t) }).done;
      expect(trace.trimEnd().split("\n")).toEqual(expected.reporter);
    });
  }
});
```
The `fail.spec` TAP text ends `# at line 12` because the runner passes the failing line into `failed_` (Task 1.2 step 6).

- [ ] **Step 6: Run it** — `bun test sdk/wren/runtime/testing/conformance.test.ts` → PASS for all five fixtures. If `tests/expect.wren`'s "exceptions" test fails on `toAbortWith("Expected error 'foo' but no error occurred")`, `raise_` must still abort with the plain message (not a decorated one).

- [ ] **Step 7: Commit**

```bash
git add sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts sdk/wren/runtime/testing/conformance.test.ts
git commit -m "feat(wren): host test runner (one worker VM per file) + testie conformance"
```

### Task 1.5: Runner edges — timeout, a file that throws at load, two suites, stop

**Files:**
- Modify: `sdk/wren/runtime/testing/runner.test.ts`, `sdk/wren/runtime/testing/runner.ts`

- [ ] **Step 1: Add the failing tests**

```ts
  test("a test that computes forever is ended by the suite's timeout and fails; the next test runs", async () => {
    const { results } = await run(`import "wren-testie/testie" for Testie
Testie.test("Slow", {"timeout": 300}) {|it|
  it.test("spin") { while (true) {} }
  it.test("after") {}
}
`);
    expect(results.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(results[0]!.failure?.message).toBe("Timed out after 300 ms");
  }, 10000);

  test("a file whose top level throws fails the file with the line, before any test", async () => {
    const problems: unknown[] = [];
    const { results } = await run(`import "wren-testie/testie" for Testie
import "nowhere/missing" for Nothing
Testie.test("A") {|it| it.test("one") {} }
`, { onProblem: (p) => problems.push(p) });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ path: [], status: "fail" });
    expect(results[0]!.failure?.line).toBe(2);
    expect(problems).toHaveLength(1);
  });

  test("two suites in a file: a user reporter on the first hears only its own calls", async () => {
    const { output } = await run(`import "wren-testie/testie" for Testie
class Rec {
  construct new(n) {}
  start(n) { System.print("start %(n)") }
  section(n) {}
  success(n) { System.print("ok %(n)") }
  fail(n, f) {}
  skip(n) {}
  done() { System.print("done") }
}
Testie.test("A", {"reporter": Rec}) {|it| it.test("a1") {} }
Testie.test("B") {|it| it.test("b1") { System.print("in b1") } }
`);
    expect(output.join("")).toBe("start 1\nok a1\ndone\nin b1\n");
  });

  test("stop() ends the run after the current test", async () => {
    const results: TestResult[] = [];
    const handle = runTests({
      project: withScore(),
      files: [{ id: "t_1", name: "T", code: `import "wren-testie/testie" for Testie
Testie.test("A") {|it| it.test("one") {} it.test("two") {} it.test("three") {} }
` }],
      onResult: (r) => {
        results.push(r);
        if (results.length === 1) handle.stop();
      },
    });
    await handle.done;
    expect(results).toHaveLength(1);
  });
```

- [ ] **Step 2: Run** — `bun test sdk/wren/runtime/testing/runner.test.ts`. Expected: the timeout and stop tests pass with Task 1.4's code; the load-error test may fail if `lineOf` prefers a compile record — a missing import is a RUNTIME error (`Could not load module`) whose stack frame is line 2; verify `records` carries a `type: 2, module: "main", line: 2` frame. Fix `lineOf` if not.

- [ ] **Step 3: Commit** — `git add sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts && git commit -m "test(wren): runner timeout, load failure, two suites, stop"`.

### Task 1.6: The project's `tests:` section (PROJECT_VERSION 12)

**Files:**
- Modify: `sdk/wren/runtime/project-model.ts` (`PROJECT_VERSION`, `ProjectDoc.tests`, `blankProject`, `codeOnlyProject`, `projectNames`, add/remove/rename/setCode, `serializeProject`, `parseProject`, `shareProject`), `sdk/wren/runtime/project-model.test.ts`, every `.wrench` under `apps/wrench/samples/` and `test-fixtures/wrench/` and the bundled `apps/calc/calc.wap`, `apps/clock/clock.wap`, `apps/telnet/telnet.wap` (`version: 11` → `version: 12`), `apps/wrench/index.ts` (Make App)
- Grep first: `git grep -ln "version: 11\|PROJECT_VERSION\|userControls: \[\]" -- 'apps/*.ts' 'sdk/*.ts'` — every object literal that builds a `ProjectDoc` by hand (tests, `made-app.ts`, `new-project.ts`, `make-usercontrol.ts`, the New Project templates `emptyProject`/`formAppProject`/`codeOnlyProject`/`terminalProject`/`documentProject`…) needs `tests: []`; the typecheck lists them.

**Interfaces:**
- Produces: `ProjectDoc.tests: readonly ModuleDoc[]`; `newTestId()` (`t_` prefix); `testCode(name)` (the starter file); `addTest(p, id?) → { project, id }`; `removeTest(p, id)`; `renameTest(p, id, name, reserved?)`; `setTestCode(p, id, code)`; `testById(p, id)`; YAML key `tests:` (left out when empty, like `userControls`).

- [ ] **Step 1: Write the failing tests** (append to `project-model.test.ts`)

```ts
describe("tests section", () => {
  test("a new project has no tests; addTest adds a starter file named Test1 and round-trips", () => {
    const p = blankProject();
    expect(p.tests).toEqual([]);
    const { project, id } = addTest(p);
    expect(id.startsWith("t_")).toBe(true);
    expect(project.tests[0]).toMatchObject({ id, name: "Test1" });
    expect(project.tests[0]!.code).toContain('import "wren-testie/testie" for Testie, Expect');
    // PR 2 adds `import "system/testing" for TestRun, Fake` once that module exists.
    const text = serializeProject(project);
    expect(text).toContain("\ntests:\n  - id: " + id);
    expect(parseProject(text)).toEqual(project);
    // An empty section is left out of the file.
    expect(serializeProject(p)).not.toContain("tests:");
  });
  test("test names share the project's class namespace; rename follows the class line", () => {
    const { project, id } = addTest(blankProject());
    expect(() => renameTest(project, id, "Form1")).toThrow();
    const renamed = renameTest(setTestCode(project, id, "class Test1 {\n}\n"), id, "ScoreTest");
    expect(renamed.tests[0]).toMatchObject({ name: "ScoreTest", code: "class ScoreTest {\n}\n" });
    expect(removeTest(renamed, id).tests).toEqual([]);
  });
  test("the project format is 12; a version 11 file is refused", () => {
    expect(PROJECT_VERSION).toBe(12);
    expect(() => parseProject("version: 11\nproject: {}\nforms: []\n")).toThrow(WRONG_VERSION);
  });
  test("projectSource leaves tests out: they compile only in a test VM", () => {
    const { project } = addTest(blankProject());
    expect(projectSource(project).units.map((u) => u.kind)).not.toContain("test");
  });
});
```

- [ ] **Step 2: Run** — `bun test sdk/wren/runtime/project-model.test.ts` → FAIL (`addTest` undefined).

- [ ] **Step 3: Implement** — in `project-model.ts`:
```ts
export const PROJECT_VERSION = 12 as const;
export const newTestId = () => randomId("t_");
/** A new test file: one passing example, the imports a test needs. */
export function testCode(name: string): string {
  return [
    'import "wren-testie/testie" for Testie, Expect',
    "",
    `Testie.test("${name}") {|it, skip|`,
    '  it.should("pass") {',
    "    Expect.value(1 + 1).toEqual(2)",
    "  }",
    "}",
    "",
  ].join("\n");
}
export function addTest(p: ProjectDoc, id = newTestId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Test");
  return { project: { ...p, tests: [...p.tests, { id, name, code: testCode(name) }] }, id };
}
export function removeTest(p: ProjectDoc, id: string): ProjectDoc {
  const tests = p.tests.filter((t) => t.id !== id);
  return tests.length === p.tests.length ? p : { ...p, tests };
}
export function testById(p: ProjectDoc, id: string): ModuleDoc | undefined {
  return p.tests.find((t) => t.id === id);
}
export function renameTest(p: ProjectDoc, id: string, name: string, reserved?: ReadonlySet<string>): ProjectDoc {
  const t = testById(p, id);
  if (!t || t.name === name) return p;
  const reason = validateModuleName(p, id, name, reserved);
  if (reason) throw new Error(reason);
  return setTest(p, id, { name, code: renameFormClass(t.code, t.name, name) });
}
export function setTestCode(p: ProjectDoc, id: string, code: string): ProjectDoc {
  return setTest(p, id, { code });
}
function setTest(p: ProjectDoc, id: string, change: Partial<ModuleDoc>): ProjectDoc { /* as setModule, over p.tests */ }
```
- `ProjectDoc` gains `readonly tests: readonly ModuleDoc[];` (a test module has the same `{ id, name, code }` shape; a test's class line is optional — `renameFormClass` is a no-op when no `class <old>` is present, verify in `code-model.ts`).
- `projectNames` adds each test's name (`out.set(t.name, \`the test ${t.name}\`)`), so a test cannot be named like a form or module.
- `blankProject` / `codeOnlyProject`: `tests: []`.
- `serializeProject`: `...(p.tests.length ? { tests: p.tests.map((t) => ({ id: t.id, name: t.name, code: t.code })) } : {})` after `userControls`.
- `parseProject`: parse `raw.tests` exactly as `rawModules` (same name check, `code` default `testCode(name)`); `claim(ids, …)` and `claim(names, …)` for each; return `{ …, tests }`.
- `shareProject`: reconcile `tests` like `modules` (identity kept when unchanged).
- Samples, fixtures and bundled apps: `sed -i '' 's/^version: 11$/version: 12/' $(git grep -l '^version: 11$' -- '*.wrench' '*.wap')` (57 files: 15 samples, 39 fixtures, the three `.wap` projects #1651 registers from installed files — WRONG_VERSION would refuse them at boot otherwise); update the format comment at the top of `project-model.ts` (`//   version: 11`); then fix every hand-built `ProjectDoc` the typecheck reports (`bun run typecheck`). `sdk/system/files/internal/vfs-instance.test.ts`'s `"version: 11\n"` is an opaque body (never parsed) and stays.
- Make App leaves tests and snapshots out of the APP, never out of the project. In `apps/wrench/index.ts` (~line 1370) one `body = serializeProject(packaged)` is written both back into the project (`entry.store.restore(packaged, "Make App")`, `vfs.patchById`) and into the `.wap` (`vfsWrite(backingPath, { … body … })`). Stripping `packaged` would delete the user's tests. Add to `project-model.ts`:
```ts
/** What a made app carries: the project without its tests and their
 *  snapshot resources (`snapshots/…`, Task 4.4). */
export function withoutTests(p: ProjectDoc): ProjectDoc {
  const resources = p.resources?.filter((r) => !r.name.startsWith("snapshots/"));
  return { ...p, tests: [], ...(p.resources ? { resources } : {}) };
}
```
  and in index.ts keep `body` for the project and write `body: serializeProject(withoutTests(packaged))` into the `.wap` record only. Test in `project-model.test.ts`: a project with one test and resources `help.md` and `snapshots/board.png` → `withoutTests` keeps `help.md`, drops the snapshot and the test, and leaves the input untouched.

- [ ] **Step 4: Run** — `bun test sdk/wren/runtime/project-model.test.ts apps/wrench/samples.test.ts sdk/wren/runtime/project-yaml.test.ts` → PASS; `bun run typecheck` → clean (add `tests: []` wherever it reports a missing property).

- [ ] **Step 5: Commit**

```bash
git add sdk/wren/runtime/project-model.ts sdk/wren/runtime/project-model.test.ts apps/wrench/samples/*.wrench test-fixtures/wrench/*.wrench test-fixtures/wrench/legacy-samples/*.wrench apps/calc/calc.wap apps/clock/clock.wap apps/telnet/telnet.wap apps/wrench/index.ts
git add <each file with a hand-built ProjectDoc the typecheck pointed at>   # by path, e.g. sdk/wren/runtime/made-app.ts apps/wrench/new-project.ts — never a blanket add
git commit -m "feat(wrench): a project's tests: section (format 12)"
```

### Task 1.7: Tests in the project store, the Explorer, the editor and the language service

**Files:**
- Modify: `apps/wrench/project-store.ts` (`tests` signal, `addTest/removeTest/renameTest/setTestCode/testCode(id)`, `reconcile`, `openInitialTabs` untouched), `apps/wrench/project-store.test.ts`, `apps/wrench/view.ts` (`TESTS_FOLDER` node, `testSource(id)` for `buildCode`, Remove via `opts.onRemove`), `apps/wrench/index.ts` (the document menu's "Add Test" row, `removeUnit` handles a test), `apps/wrench/language-provider.ts:641-645` (`units()`: test units), `apps/wrench/language-provider.test.ts`, `apps/wrench/refactor.ts:93-102` (`codeOf`/`writeCode` read and write test files, so a rename's edits reach them)

- [ ] **Step 1: Write the failing store test** (append to `project-store.test.ts`)

```ts
  test("addTest adds a test file and opens its code tab; removeTest closes it", () => {
    const store = createProjectStore(blankProject());
    const id = store.addTest();
    expect(store.tests.get().map((t) => t.name)).toEqual(["Test1"]);
    expect(store.activeTab.get()).toBe(codeTabId(id));
    expect(store.testCode(id).get()).toContain("Testie.test(\"Test1\")");
    store.setTestCode(id, "// edited\n");
    expect(store.project.get().tests[0]!.code).toBe("// edited\n");
    store.removeTest(id);
    expect(store.tests.get()).toEqual([]);
    expect(store.tabs.get().some((t) => t.unit === id)).toBe(false);
  });
```
and to `language-provider.test.ts` (add `addTest`, `blankProject`, `setTestCode` to its project-model import):
```ts
test("a test file is a language unit: it imports testie and sees the project's classes", () => {
  const { project, id } = addTest(blankProject());
  const p = setTestCode(project, id, `import "wren-testie/testie" for Testie, Expect
Testie.test("Form") {|it| it.should("exist") { Expect.value(Form1).toBeDefined() } }
`);
  expect(wrenchLanguageProvider(() => p).units().find((u) => u.id === id)).toMatchObject({ id, label: "Test1" });
  const codes = serviceFor(p).diagnostics(id).map((d) => d.code);
  expect(codes).not.toContain("not-imported");
  expect(codes).not.toContain("missing-import");
});
```

- [ ] **Step 2: Run** — `bun test apps/wrench/project-store.test.ts apps/wrench/language-provider.test.ts` → FAIL.

- [ ] **Step 3: Implement**
- `project-store.ts`: mirror every `modules` member for `tests` — `readonly tests: ReadSignal<readonly ModuleDoc[]>`, `addTest(): string` (refuses while running/read-only like `addModule`; `open({ id: codeTabId(id), kind: "code", unit: id })`), `removeTest(id)`, `renameTest(id, name): string | null`, `setTestCode(id, code)`, `testCode(id): ReadSignal<string>` (as `moduleCode`), `reconcile` closes tabs of removed tests and sets the `tests` signal.
- `view.ts`: `const TESTS_FOLDER = "*tests";` and in `explorerNodes` after the Modules folder:
```ts
          ...(p.tests.length
            ? [{ id: TESTS_FOLDER, label: "Tests", icon: "folder", renamable: false,
                 children: p.tests.map((t) => ({ id: t.id, label: t.name, icon: "check-double" })) }]
            : []),
```
(`check-double` is in `ICON_ASSETS`, `sdk/platform/icon-assets.ts`; `css/icons.css` is gone). Add `TESTS_FOLDER` to the Explorer tree's `.expanded([...])` list (~view.ts:4444). `unitName(id)` (~view.ts:3386) also answers a test's name (`testName(id)`, a `computed` like `moduleName`), so `isUnit` treats a test row as a unit and Remove/Rename reach it; `onActivate` for a test id → `project.openCode(id)`; `renameUnit` (~view.ts:4434) calls `project.renameTest(id, name)` when the id is a test; `buildCode(unit)` (~view.ts:3698) picks `form ? formSource(form, unit) : isTest(unit) ? testSource(unit) : moduleSource(unit)` — `testSource` is a copy of `moduleSource` (~view.ts:3421) over `project.testCode` / `project.setTestCode`, `className: testName(id)`, `procedureKind: "static"`, `addProcedure: () => null` (tests have no Procedure dropdown target), no `debug` until PR 3. `cx.action("add-test", () => void project.addTest())` beside `add-module` (~view.ts:631), and an "Add Test" row wherever the Explorer's context menu offers Add Module (~view.ts:4547, 4608).
- `index.ts` `extraMenuItems` (~line 380): after "Add Module": `new Menu("Add Test").icon("check-double").enabled(!isRunning(entryOf(win))).onClick(() => void entryOf(win)?.store.addTest())`. `removeUnit(entry, unit)` (~line 1427; `onRemove` already routes there): before the form/module lookups, `const test = testById(project, unit); if (test) { if (await confirmDialog("Remove the test " + test.name + " from the project?", { title: "Remove", okLabel: "Remove", parent: entry.win })) entry.store.removeTest(unit); return; }`.
- `language-provider.ts` `units()`: add `...p.tests.map((t) => ({ id: t.id, source: t.code, label: t.name }))` after modules. They are ordinary units, not `scratch`: references, rename and Problems must include test files (a scratch unit is left out of all three). The cost — a class a test file declares is visible to the program's units in the editor though it never compiles with them — is accepted and noted in Help.
- `refactor.ts`: `codeOf(unit)` falls back to `project.tests.get().find((t) => t.id === unit)?.code` before `""`, and `writeCode(unit, code)` calls `project.setTestCode(unit, code)` for a test id (today it would call `setModuleCode`, which ignores an id it does not know, and drop the edit).

- [ ] **Step 4: Run** — the two test files → PASS; `bun run typecheck`.

- [ ] **Step 5: Commit** — `git add apps/wrench/project-store.ts apps/wrench/project-store.test.ts apps/wrench/view.ts apps/wrench/index.ts apps/wrench/language-provider.ts apps/wrench/language-provider.test.ts apps/wrench/refactor.ts && git commit -m "feat(wrench): Tests in the Project Explorer, Add Test, test files as language units"`.

### Task 1.8: Run ▸ Run Tests / Run Tests in File, printing to Output

**Files:**
- Modify: `apps/wrench/index.ts` (`runTests(entry, filter?)`, menu rows), `apps/wrench/store.ts` (`run-tests` command + `WRENCH_SHORTCUTS["run-tests"] = "mod+;"`), `apps/wrench/view.ts` (action + global key list), `apps/wrench/store.test.ts` (the key mapper), `scripts/check-public-imports.mjs` (PUBLIC_WREN)

- [ ] **Step 1: Failing key-mapper test** (append where `wrenchKeyCommand`'s F5 case is tested in `apps/wrench/store.test.ts`)
```ts
  test("Ctrl/⌘+; runs the tests", () => {
    expect(wrenchKeyCommand({ ...base, key: ";", ctrl: true })).toEqual({ type: "run-tests" });
    expect(wrenchKeyCommand({ ...base, key: ";", meta: true })).toEqual({ type: "run-tests" });
    // Like ⌘/Ctrl+\, it works from a Code tab (a test file is where you are).
    expect(wrenchKeyCommand({ ...base, key: ";", ctrl: true, inText: true })).toEqual({ type: "run-tests" });
  });
```
(inside `describe("wrenchKeyCommand")`, which declares `const base = { ctrl: false, meta: false, alt: false, shift: false, inText: false }`.)

- [ ] **Step 2: Run** — `bun test apps/wrench/store.test.ts` → FAIL.

- [ ] **Step 3: Implement**
- `store.ts`: `| { type: "run-tests" }` in `WrenchKeyCommand`; `"run-tests": "mod+;"` in `WRENCH_SHORTCUTS`; in `wrenchKeyCommand` (store.ts:743), right after the `"\\"` → `split-right` chord and before the `if (event.inText || event.alt) return null;` line, so it fires while typing in a Code tab: `if ((event.ctrl || event.meta) && !event.alt && !event.shift && event.key === ";") return { type: "run-tests" };`. Add `"run-tests"` to view.ts's `global` list (~line 4978) so the view does not drop it while a text field has focus.
- `scripts/check-public-imports.mjs` PUBLIC_WREN (line 32): add `"runtime/testing/runner"`, `"runtime/testing/protocol"`, `"runtime/testing/test-outline"` (Task 4.4 adds `"runtime/testing/snapshots"`, which `index.ts` and `samples.test.ts` import).
- `view.ts`: `cx.action("run-tests", () => opts.onRunTests())` and `"run-tests"` in the `global` key list; `WrenchViewOptions` gains `onRunTests: (filter?: TestFilter) => void`.
- `index.ts`:
```ts
  const testName = (p: ProjectDoc, id: string) => testById(p, id)?.name ?? id;
  /** The test file in front, when the active tab is one's Code tab. */
  function activeTestUnit(entry: WrenchEntry | undefined): string | null {
    const tab = entry ? parseTabId(entry.store.activeTab.get() ?? "") : null;
    return tab?.kind === "code" && entry && testById(entry.store.snapshot(), tab.unit) ? tab.unit : null;
  }
  async function runProjectTests(entry: WrenchEntry, filter?: TestFilter): Promise<void> {
    if (entry.testRun) return;
    const snapshot = entry.store.snapshot();
    if (!snapshot.tests.length) {
      entry.view.output({ kind: "info", text: "// No tests. Add one with Project ▸ Add Test." });
      return;
    }
    const { runTests } = await import("../../sdk/wren/runtime/testing/runner.ts");
    entry.view.clearOutput();
    entry.view.dock.show("output").activatePanel("output");
    entry.view.output({ kind: "info", text: `// Running tests${filter ? ` in ${testName(snapshot, filter.file)}` : ""}…` });
    const handle = runTests({
      project: snapshot,
      files: snapshot.tests.map((t) => ({ id: t.id, name: t.name, code: t.code })),
      filter,
      file: entry.path,
      // The libraries as Make App reads them (snapshotLibraries is already imported in index.ts).
      libraries: new Map(Object.entries((await snapshotLibraries(snapshot, entry.path, (p) => vfsReadText(p).catch(() => null))).texts)),
      onResult: (r) => {
        const mark = r.status === "pass" ? "✓" : r.status === "skip" ? "–" : "✗";
        const where = r.path.length ? r.path.join(" › ") : testName(snapshot, r.file);
        entry.view.output({
          kind: r.status === "fail" ? "error" : "info",
          text: `${mark} ${where} (${r.ms} ms)${r.failure ? `\n    ${r.failure.message.replace(/\n/g, "\n    ")}` : ""}`,
          ...(r.failure?.line ? { unit: r.file, line: r.failure.line } : {}),
        });
      },
      onOutput: (text) => entry.view.print({ kind: "stdout", text: text.replace(/\n$/, "") }),
      onProblem: (p) => { if (p.file) entry.view.setDiagnostics(new Map([[p.file, [{ line: p.line ?? 1, message: p.message, severity: "error" }]]])); },
    });
    entry.testRun = handle;
    const summary = await handle.done;
    entry.testRun = null;
    entry.view.output({ kind: summary.failed ? "error" : "info", text: `// ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped (${summary.ms} ms)` });
  }
```
Menu rows in `extraMenuItems` after "Restart": `new Menu("Run Tests").icon("check-double").shortcutHint(keyOf("run-tests")).onClick(() => { const e = entryOf(win); if (e) void runProjectTests(e); })` and `new Menu("Run Tests in File").enabled(activeTestUnit(entryOf(win)) !== null).onClick(() => { const e = entryOf(win); const unit = activeTestUnit(e); if (e && unit) void runProjectTests(e, { file: unit }); })` (`parseTabId` from `./project-store.ts`, `testById` from the project model). Wire `onRunTests: (filter) => { const e = entryOf(); if (e) void runProjectTests(e, filter); }` into the view options object (`index.ts` ~line 840, beside `onRemove`). `WrenchEntry` (index.ts:134) gains `testRun: TestRunHandle | null` (initialised `testRun: null` in the literal `newEntry` (~index.ts:730-766) returns, beside `shareInfo: null`); the `onAppWindowClose` handler in `bindLifecycleListeners` and `onQuit` call `entry.testRun?.stop()`.

- [ ] **Step 4: Verify in the browser** — start `bun run dev -- --port 8123` (unsandboxed per memory), `bunx agent-browser --args "--no-sandbox" open "http://localhost:8123/?user=Eric&saver=0&welcome=0"`, open Wrench, titlebar menu ▸ Add Test, then Run Tests: the Output panel shows `✓ Test1 › pass (N ms)` and the summary. Change `toEqual(2)` to `toEqual(3)`, run again: a `✗` line with the message; clicking it opens the test at line 6. Screenshot to `$TMPDIR/pr1-output.png`.

- [ ] **Step 5: Commit** — `git add apps/wrench/index.ts apps/wrench/view.ts apps/wrench/store.ts apps/wrench/store.test.ts scripts/check-public-imports.mjs && git commit -m "feat(wrench): Run ▸ Run Tests prints results to Output (Ctrl/⌘+;)"`.

### PR 1 gates and PR

- [ ] `bun run lint && bun run format:check && bun run typecheck`
- [ ] `bun test sdk/wren/stdlib/testie sdk/wren/runtime/testing sdk/wren/runtime/project-model.test.ts sdk/wren/runtime/project-yaml.test.ts apps/wrench/project-store.test.ts apps/wrench/language-provider.test.ts apps/wrench/store.test.ts apps/wrench/samples.test.ts sdk/wren/reference.test.ts sdk/wren/language/diagnostics.test.ts apps/help/reference.test.ts apps/help/wren-ref.test.ts`
- [ ] `git push -u origin wrench-testing-1` then `gh pr create --base main --title "feat(wrench): testie-compatible tests — module, runner, Tests section, Run ▸ Run Tests" --attach "$TMPDIR/pr1-output.png#Run Tests in Output" --body-file "$TMPDIR/pr1-body.md"` — the body lists the spec deviations 1, 4, 7, 9, 10, 15, 15a, 16, and states the staged gap: in PR 1 a test VM binds the REAL stdlib services (a `Dialog.alert` in a test opens a real dialog) until PR 2 binds the fakes and ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

---

# PR 2 — `TestRun` / `TestForm` drivers and `Fake.*`

Branch: `git checkout -b wrench-testing-2 wrench-testing-1` (retarget to `main` after PR 1 merges).

### Task 2.1: Lift the fakes out of `test-run.ts` into `fakes.ts`, with a simulated clock

**Files:**
- Create: `sdk/wren/runtime/testing/fakes.ts`
- Test: `sdk/wren/runtime/testing/fakes.test.ts`
- Modify: `sdk/wren/runtime/test-run.ts:640-730` (the seeded state: `files`, `fileTypes`, `tones`, `audio`, `web`/`webReply`, `printed`, the `FakeTimer` table and `makeTimer`) and `:1050-1210` (the `hosts.bindings` stubs) — use `createFakes`; behaviour unchanged. The `wrench.terminal*` methods (#1613) and the embedded-resource reader (`projectResource`, #1567) stay in the host, not the fakes.

**Interfaces:**
- Produces:
```ts
export interface FakeClock {
  /** Epoch ms the program's Date reads; fixed at 2003-09-23 10:08:30 local by default (test-run's instant). */
  now(): number;
  set(epochMs: number): void;
  /** Move time on: timers due by then fire in due order (an `every` re-arms, an `after` runs once). */
  advance(ms: number): Promise<void>;
}
export interface FakeDialogs {
  /** Queue an answer. Answers are taken IN ORDER: the next dialog takes the head of the queue when its message contains the head's `match` ("" matches any); a head whose `match` does not fit the dialog shown is a test bug and fails the test: `expected a dialog matching "<match>" but "<message>" was shown`. */
  answer(match: string, choice: string | boolean | null): void;
  /** Every message shown, in order ("? message" for a prompt). */
  shown(): readonly string[];
  /** An unanswered dialog fails the test (true: the default in the runner) or returns its default (test-run's model). */
  strict: boolean;
}
export interface FakeHttp { respond(url: string, body: string, status?: number): void; requests(): readonly string[]; strict: boolean }
export interface FakeFilesApi { read(path): string | null; write(path, text): void; exists(path): boolean; list(folder): readonly string[]; readonly map: Map<string, string> }
export interface Fakes {
  readonly bindings: readonly ServiceBinding[];
  readonly files: FakeFilesApi; readonly dialogs: FakeDialogs; readonly http: FakeHttp; readonly clock: FakeClock;
  readonly clipboard: { text: string }; readonly audio: { played(): readonly Record<string, unknown>[]; now: number };
  readonly printer: { pages(): readonly PrintedDocument[] };
  /** test-run.ts's TestRunOptions seeds: answers, files, web, network, mailbox, chat, sessions, shelf, sharing, screenName, apps. */
  readonly timers: FakeTimerTable;     // what test-run's timers()/tick() read
  reset(): void;                        // fresh state, same bindings (between tests)
}
export function createFakes(opts: FakeOptions = {}): Fakes
```
`FakeTimerTable` is the `userTimers` array + `makeTimer` from test-run.ts (test-run.ts:684-730), each timer now carrying `due: number` (clock.now + ms at arm). A timer still belongs to the form whose code made it (`formId`): `make` reads it from `FakeOptions.currentForm?: () => string | null`, which test-run passes as `() => currentForm`; its `fn` is the `WrenCallback` test-run stores, or a plain `() => void` in the headless tests below. `tick(id)` keeps its semantics; `advance(ms)` is: `const end = now + ms; loop: pick the live, enabled timer with the smallest due ≤ end; set now = due; fire it (re-arm `every`/`timer` at due + ms, kill `after`); until none; now = end`. Firing runs the same `fn`/`ticks` path `tick` uses and awaits the callbacks' interprets through a `settle` hook the host passes in (`FakeOptions.settle?: () => Promise<number>`).

- [ ] **Step 1: Failing tests** (`fakes.test.ts`, headless: no VM)
```ts
import { describe, expect, test } from "bun:test";
import { createFakes } from "./fakes.ts";

describe("fakes", () => {
  test("the clock is frozen at test-run's instant and moves only by set/advance", async () => {
    const f = createFakes();
    expect(new Date(f.clock.now()).getFullYear()).toBe(2003);
    f.clock.set(Date.UTC(2026, 0, 1));
    expect(f.clock.now()).toBe(Date.UTC(2026, 0, 1));
    await f.clock.advance(1500);
    expect(f.clock.now()).toBe(Date.UTC(2026, 0, 1) + 1500);
  });
  test("advance fires due timers in order; every re-arms, after runs once", async () => {
    const fired: string[] = [];
    const f = createFakes();
    f.timers.make("every", 100, () => void fired.push("e"));
    f.timers.make("after", 250, () => void fired.push("a"));
    await f.clock.advance(300);
    expect(fired).toEqual(["e", "e", "a", "e"]);
    await f.clock.advance(100);
    expect(fired).toEqual(["e", "e", "a", "e", "e"]);
  });
  test("dialogs: queued answers match by text; strict mode refuses an unanswered one", () => {
    const f = createFakes();
    f.dialogs.answer("Save", "Yes");
    expect(f.dialogs.take("Save changes?", "No")).toBe("Yes");
    expect(() => f.dialogs.take("Delete?", "No")).toThrow(/no answer was queued for the dialog "Delete\?"/);
    f.dialogs.strict = false;
    expect(f.dialogs.take("Delete?", "No")).toBe("No");
    expect(f.dialogs.shown()).toEqual(["Save changes?", "Delete?", "Delete?"]);
  });
  test("http: a stubbed URL answers; an unstubbed one is refused in strict mode and a 404 otherwise", () => {
    const f = createFakes();
    f.http.respond("https://x/a", "A");
    expect(f.http.reply("https://x/a")).toMatchObject({ status: 200, body: "A" });
    expect(() => f.http.reply("https://x/b")).toThrow(/no response was stubbed for https:\/\/x\/b/);
    f.http.strict = false;
    expect(f.http.reply("https://x/b")).toMatchObject({ status: 404 });
    expect(f.http.requests()).toEqual(["https://x/a", "https://x/b", "https://x/b"]);
  });
  test("reset clears state but keeps the binding objects", () => {
    const f = createFakes();
    const before = f.bindings;
    f.files.write("/Home/a.txt", "x");
    f.reset();
    expect(f.files.exists("/Home/a.txt")).toBe(false);
    expect(f.bindings).toBe(before);
  });
});
```
(`dialogs.take(message, fallback)` and `http.reply(url)` are the internal entry points the stubs call; expose them on the interfaces.)

- [ ] **Step 2: Run** — `bun test sdk/wren/runtime/testing/fakes.test.ts` → FAIL.

- [ ] **Step 3: Implement `fakes.ts`** by MOVING the stub code out of `test-run.ts` (`stub(Files…)`, `Clipboard`, `Dialog`, `Timers`/`Timer`, `DateDesc`, `Audio`, `Identity`, `Http`, `Printer`, `AppsDesc`, the room/mail/nostr/chat/session/shelf/sharing hub bindings) into `createFakes`, parametrized by a mutable `state` object that `reset()` replaces. `DateDesc.now` reads `clock.now()`; `Timers.every/after` and `Timer.new` go through `timers.make(kind, ms, fn, enabled)` which stamps `due = clock.now() + ms`. `Dialog` stubs call `dialogs.take(message, fallback)`: with `strict`, a message with no queued answer throws `new Error(\`no answer was queued for the dialog "${message}"\`)`; test-run passes `strict: false` and seeds `answers` as before (an `answers` seed is `answer("", v)` per entry). `Http` stubs call `http.reply(url)` (strict throws `no response was stubbed for ${url}`; test-run passes `strict: false` + `web` seed). Keep `tones`/`printed`/`clipboard` as they are, behind the `audio`/`printer`/`clipboard` views.
- Then in `test-run.ts`: `const fakes = createFakes({ answers: opts.answers, files: opts.files, web: opts.web, network, mailbox, chat, sessions, shelf, sharing, screenName, apps, strictDialogs: false, strictHttp: false, settle: () => settled() })` and `hosts.bindings: fakes.bindings`; `timers()`/`tick()`/`messages`/`clipboard`/`tones`/`audio`/`printed` read from `fakes`. Every existing test-run consumer must pass unchanged.

- [ ] **Step 4: Run** — `bun test sdk/wren/runtime/testing/fakes.test.ts sdk/wren/runtime/run-forms.test.ts sdk/wren/runtime/test-painter.test.ts sdk/wren/runtime/document-runtime.test.ts sdk/wren/runtime/tray-model.test.ts apps/wrench/samples.test.ts` → PASS (these are the heaviest consumers of the moved stubs; also run any `*.test.ts` under `sdk/wren/runtime/` that `grep -l "answers:\|files:\|web:" sdk/wren/runtime/*.test.ts` lists).

- [ ] **Step 5: Commit** — `git add sdk/wren/runtime/testing/fakes.ts sdk/wren/runtime/testing/fakes.test.ts sdk/wren/runtime/test-run.ts && git commit -m "refactor(wren): test-run's fakes become createFakes with a simulated clock"`.

### Task 2.2: Promote the headless program host (`startProgramHost`)

**Files:**
- Create: `sdk/wren/runtime/testing/program-host.ts` (the body of `startTestRun`, moved)
- Modify: `sdk/wren/runtime/test-run.ts` → a thin wrapper (no PUBLIC_WREN entry: no app imports the host; the runner does)
- Test: `sdk/wren/runtime/testing/program-host.test.ts`

**Interfaces:**
- Produces: `export interface ProgramHostOptions extends TestRunOptions { readonly fakes?: Fakes; readonly thread?: "main" | "worker"; readonly watchdog?: WrenWatchdogOptions }` and `export async function startProgramHost(p: ProjectDoc, opts: ProgramHostOptions = {}): Promise<ProgramHost>` where `ProgramHost` is today's `TestRun` interface plus `readonly fakes: Fakes`, `focusedControl(): string | null` (the last control a driver touched), `close(form?: string): Promise<number>` (dispatch `[formId, "close"]` through `WrenchHost_.dispatch_`, the modal loop's tuple), `dispose(): Promise<void>`, and `vm` typed as `{ interpret; errors(); output(); dispose; debugger?; watchdog? }` (the host's own capture, not `TestVM`).
- `startTestRun(p, opts)` in `test-run.ts` = `startProgramHost(p, { ...opts, thread: opts.stepInto ? "worker" : "main" })` and returns the same `TestRun` shape (`vm` as before).

- [ ] **Step 1: Failing test**
```ts
// sdk/wren/runtime/testing/program-host.test.ts
import { describe, expect, test } from "bun:test";
import { addControl, setCode } from "../form-model.ts";
import { blankProject, replaceForm } from "../project-model.ts";
import { wireByName } from "../test-wiring.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";

// `go_Click` / `Form_Click` are wired by name (test-wiring.ts), as the
// runtime's own tests do; Wrench itself wires events explicitly.
function project() {
  const p = blankProject();
  let doc = addControl(p.forms[0]!.doc, "Button", { rect: { x: 10, y: 10, width: 80, height: 24 }, id: "c_b", name: "go" }).doc;
  doc = setCode(doc, `import "gui/form" for Form
import "system/dialog" for Dialog
import "std/time" for Date
class Form1 is Form {
  go_Click() { Dialog.alert("now %(Date.now().year)") }
}
`);
  return wireByName(replaceForm(p, "f_1", doc));
}

describe("startProgramHost", () => {
  test("boots on a worker VM with a watchdog and shared fakes; close() unloads the form", async () => {
    const fakes = createFakes();
    fakes.clock.set(Date.UTC(2030, 5, 1));
    const host = await startProgramHost(project(), { fakes, thread: "worker", watchdog: { budgetMs: 2000, onNotResponding: (c) => c.end() } });
    expect(host.shown()).toEqual(["Form1"]);
    expect(await host.click("go")).toBe(0);
    expect(fakes.dialogs.shown()).toEqual(["now 2030"]);
    expect(host.focusedControl()).toBe("go");
    await host.close();
    expect(host.shown()).toEqual([]);
    await host.dispose();
  });
  test("a handler that never yields is ended by the watchdog and reported as the interpret's failure", async () => {
    const p = wireByName(replaceForm(blankProject(), "f_1", setCode(blankProject().forms[0]!.doc, `import "gui/form" for Form
class Form1 is Form {
  Form_Click() { while (true) {} }
}
`)));
    const host = await startProgramHost(p, { thread: "worker", watchdog: { budgetMs: 300, onNotResponding: (c) => c.end() } });
    expect(await host.fire("Form", "Click")).not.toBe(0);
    await host.dispose();
  }, 10000);
});
```
(`setHandler` takes the control registry and a list of ids, so these fixtures wire by name with `wireByName`, as `test-painter.test.ts` does. `fakes.clock.set` takes epoch ms; 2030-06-01 UTC is 2030 in every time zone.)

- [ ] **Step 2: Run** — FAIL (module not found).

- [ ] **Step 3: Implement** — move `startTestRun`'s body into `startProgramHost`. Replace `createTestVM({...})` with `createVM({ thread: opts.thread ?? "main", stdlib: true, modules, mainPath, library, methods, hosts: { bindings: fakes.bindings, onBindings, caller, callbacks }, program, debug (when stepInto), watchdog: opts.watchdog, write: (t) => chunks.push(t), onError: (type, module, line, message) => errors.push(…) })` and expose `vm = { id, interpret, output: () => chunks.join(""), errors: () => errors.slice(), reset, dispose, debugger, watchdog }`. `fakes = opts.fakes ?? createFakes({ …seeds from opts, strictDialogs: false, strictHttp: false })`; when `opts.fakes` is given, the seeds in `opts` are ignored (the caller seeded them). Track `focused` in `click`/`input`/`type`/`fire` (set to the control's name). `close(form?)`: `const id = form ? formOf(form) : p.forms[0]!.id; return vm.interpret(\`WrenchHost_.dispatch_(${JSON.stringify([id, "close"])})\`, { library: true })` then `settled()`. `dispose()` = `vm.dispose()` + dispose fakes' hubs only when the host made them.
- `test-run.ts` keeps its header comment, re-exports `TestRun`/`TestRunOptions`/`PrintedDocument` types and defines `startTestRun` as the wrapper above (`vm` must still satisfy `TestVM`'s shape: `id`, `interpret`, `output`, `errors`, `reset`, `dispose`, `debugger?`).

- [ ] **Step 4: Run** — `bun test sdk/wren/runtime/testing/program-host.test.ts sdk/wren/runtime/step-into.test.ts sdk/wren/runtime/run-forms.test.ts sdk/wren/runtime/test-painter.test.ts apps/wrench/samples.test.ts` → PASS.

- [ ] **Step 5: Commit** — `git add sdk/wren/runtime/testing/program-host.ts sdk/wren/runtime/testing/program-host.test.ts sdk/wren/runtime/test-run.ts && git commit -m "refactor(wren): the headless program host is startProgramHost; test-run wraps it"`.

### Task 2.3: Generate Wren subscript operators from `@wren-operator []`

**Files:**
- Modify: `sdk/wren/gen/tags.ts`, `sdk/wren/gen/program.ts`, `sdk/wren/gen/gen.test.ts`, `sdk/wren/bindings/emit-wren.ts`, `sdk/wren/bindings/signatures.ts`, `sdk/wren/bindings/lint.ts`, `sdk/wren/language/service.ts`, `sdk/wren/language/heads.test.ts`, `sdk/wren/language/signature-highlight.test.ts`, `.claude/rules/wren.md` (§ Bindings tag vocabulary)
- Read/reuse: `scripts/build-wren-bindings.mjs`, `sdk/wren/gen/ir.ts`, `sdk/wren/gen/emit-ts.ts`, `sdk/wren/bindings/dispatch.ts`, `sdk/wren/language/{heads,library,declaration-source}.ts`, `sdk/wren/{declarations-document,signatures-document}.ts`
- Generated: regenerate through `bun run build:wren-bindings`; no production source uses the tag until Task 2.4, so this task should leave the committed generated tree unchanged. The fixture below is generated in a temporary root, never hand-authored descriptors/wrappers.

**Interfaces:**
- Consumes: JSDoc `@wren-operator []` on a public, non-static TypeScript class method with exactly one required, non-rest, non-context, non-hidden parameter and a non-void, non-fluent return. Promise results may use the existing async adapter. This first version intentionally excludes interface signatures, module functions, constructors, accessors, value classes and other operators (including `[]=`).
- Produces: `Tags.operator?: "[]"`; `FunctionIR.name = "[]"`, preserving `tsName` (e.g. `lookup`). The existing IR already separates Wren and TS names; do not add a parallel operator dispatch table. `emit-ts.ts`'s `members()` quotes descriptor keys and `hostFile()` calls `o.${f.tsName}` under `${str(f.name)}`: it can already emit `"[]": (a, _c) => o.lookup(a.name)` once the reader preserves both names.
- Produces: descriptor `methods["[]"]`; emitted Wren `[name] { ... }`; canonical signature `[_]`; display `[name]`; typed head `[name as String] as String` for the fixture, and `[name as String] as Widget` for TestForm in Task 2.4. The host wire is `<module>.<Class>.[]` (instance dispatch still carries the handle and parameters normally).
- No new handwritten Wren wrapper, descriptor, namespace or compatibility alias. `lookup` is only the TS method; Wren calls `object[name]`.

- [ ] **Step 1: Write failing tag and reader tests** (append to `sdk/wren/gen/gen.test.ts`, reusing `fixture`, `service`, `problems`)

```ts
const indexedSource = service(`/** A named catalogue.
 * @wren-handle
 */
export class Catalog {
  /** Makes a catalogue. */
  constructor() {}
  /** Reads the item named name.
   * @wren-operator []
   */
  lookup(name: string): string { return "item:" + name; }
  /** Reads a normal method beside the operator. */
  label(name: string): string { return "label:" + name; }
}`);

test("a TS method has a Wren operator name and keeps its TS call target", () => {
  const parsed = readTags(
    [{ name: "wren-operator", text: "[]" }], "member", "sdk/catalog.ts: Catalog.lookup",
  );
  expect(parsed.errors).toEqual([]);
  expect(parsed.tags.operator).toBe("[]");
  const root = fixture({ "sdk/catalog.ts": indexedSource });
  const ir = readProgram(root, ["sdk/catalog.ts"]);
  const cls = ir.modules[0]!.classes.find((c) => c.name === "Catalog")!;
  expect(cls.methods.map((m) => [m.name, m.tsName])).toEqual([
    ["[]", "lookup"], ["label", "label"],
  ]);
  const files = emitProgram(ir);
  expect(files.get("sdk/wren/generated/catalog/Catalog.ts")).toContain('"[]": method(');
  expect(files.get("sdk/wren/generated/catalog/host.ts")).toContain('"[]": (a, _c) => o.lookup(a.name)');
  expect(files.get("sdk/wren/generated/catalog/Catalog.ts")).not.toContain('"lookup":');
});
```

Add table-driven refusal cases using `problems({ "sdk/catalog.ts": source })`: `@wren-operator` with empty text, `+`, `[]=`, extra words or a duplicate tag; a tag on a module/class/field/accessor/constructor/interface method/module function/static method; zero/two parameters, optional/defaulted/rest/hidden/context parameters; a void/fluent result, a value class, and two distinct methods both tagged `[]`. Require each diagnostic to name the file, declaration and reason. Reject member-level `@wren-name` combined with the operator; allow `@wren-name key name` to rename its parameter (test that display is `[name]`, adapter still passes `a.name` to the TS `key` parameter). Reject incompatible `@wren-static`, `@wren-instance`, `@wren-nowait`, `@wren-local`, event/reader/binding/designer refinements instead of silently ignoring them.

```bash
bun test sdk/wren/gen/gen.test.ts
```
Expected: FAIL (unknown tag and the method is still named `lookup`).

- [ ] **Step 2: Teach the tag reader and program reader**

In `tags.ts`, add `operator?: "[]"` to `Tags`, vocabulary entry `"wren-operator": { sites: ["member"], arg: "text" }`, and a switch case accepting exactly `[]`. Validate duplicate tags and conflicts after parsing so tag order cannot change the result. In `program.ts`, validate the AST placement as well: `TagSite = "member"` also covers functions, constructors and accessors. `fillClass` collects accessors before normal methods, so validate their tags on that path too. Reject operators on value/interface classes and duplicate operator methods before `emit-ts.ts` can write duplicate object keys. Take the operator path before `bindX`/`onX`/`toString` and fluent-property conventions; it must be an ordinary instance method with a subscript spelling, not accidentally an event or property.

After `readFunction` maps the parameter and result types, apply the constraints above and return `name: tags.operator ?? name` with the existing `tsName`. Keep `FunctionIR` and `emit-ts.ts`'s existing naming/adaptation machinery; update their comments if needed, not their dispatch architecture. Run the Step 1 command → PASS.

- [ ] **Step 3: Write a failing round trip using the emitted fixture files**

Append this test to `gen.test.ts`. Add imports for `pathToFileURL` from `node:url`, `createTestVM` from `../test-vm.ts`, `bindHost` from `../bindings/dispatch.ts`, `emitWren` from `../bindings/emit-wren.ts`, `bindingSignatures`, `signaturesMarkdown` from `../bindings/signatures.ts`, `lintDescriptor` from `../bindings/lint.ts`, `bindingLangClass` from `../language/library.ts`, and `classSource` from `../language/declaration-source.ts`.

```ts
test("a generated subscript compiles, dispatches and describes the same member", async () => {
  const root = fixture({ "sdk/catalog.ts": indexedSource });
  const files = emitProgram(readProgram(root, ["sdk/catalog.ts"]));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  // Generated imports resolve to the real binding machinery, not a test wrapper.
  symlinkSync(join(REPO, "sdk/wren/bindings"), join(root, "sdk/wren/bindings"));
  const { Catalog } = await import(pathToFileURL(join(root, "sdk/wren/generated/catalog/Catalog.ts")).href);
  const { bindings } = await import(pathToFileURL(join(root, "sdk/wren/generated/catalog/host.ts")).href);
  expect(lintDescriptor(Catalog)).toEqual([]);
  expect(bindingSignatures(Catalog).find((s) => s.signature === "[_]")).toMatchObject({
    display: "[name]", kind: "operator", isStatic: false,
    wire: "catalog.Catalog.[]", typed: "[name as String] as String",
  });
  expect(signaturesMarkdown([Catalog])).toContain("`[_]`");
  expect(signaturesMarkdown([Catalog])).toContain("`[name as String] as String`");
  const declaration = classSource(bindingLangClass(Catalog, null)).lines.join("\n");
  expect(declaration).toContain("[name as String] as String");
  expect(declaration).not.toContain("lookup(");
  const source = emitWren([Catalog]);
  expect(source).toContain("[name] {");
  expect(source).not.toContain("[](name)");
  const host = bindHost(bindings);
  const vm = await createTestVM({ stdlib: true, library: source, methods: host.methods });
  try {
    expect(await vm.interpret('var catalog = Catalog.new()\nSystem.print(catalog["milk"])\nSystem.print(catalog.label("milk"))')).toBe(0);
    expect(vm.output()).toBe("item:milk\nlabel:milk\n");
    expect(await vm.interpret('catalog[42]')).toBe(2);
    expect(vm.errors().some((e) => e.message.includes("Expected 'String' argument"))).toBe(true);
  } finally {
    vm.dispose();
    host.dispose();
  }
});
```

```bash
bun test sdk/wren/gen/gen.test.ts
```
Expected: FAIL: descriptor lint permits only VM operators today; `methodLines`/`methodSignatures` still emit `[](name)`/`[](_)`.

- [ ] **Step 4: Emit the subscript head and signature, keeping normal dispatch**

In `bindings/emit-wren.ts::methodLines`, use this head for the supported operator:
```ts
const head = name === "[]"
  ? `[${ps.join(", ")}]`
  : `${prefix}${name}(${ps.join(", ")})`;
```
The operator has exactly one required parameter, so it never enters the shorter-arity forwarder (`this.name(...)`). Preserve the existing `callBody({ wire, lead, params, returns, local, nowait })` path: argument checking, handle decode and host dispatch are the same as a method. Keep ordinary-method emission unchanged.

In `bindings/signatures.ts::methodSignatures`, special-case `name === "[]"` for all three spellings:
```ts
signature: name === "[]" ? "[_]" : `${isStatic ? "static " : ""}${name}(${names.map(() => "_").join(",")})`,
display: name === "[]" ? `[${names.join(", ")}]` : `${name}(${names.join(", ")})`,
typed: name === "[]"
  ? `[${typedParams(m.params, names)}]${returns(m.returns)}`
  : `${name}${ofParams(m)}(${typedParams(m.params, names)})${returns(m.returns)}`,
```
`OPERATOR` already classifies `[]`; `bindingLangClass` already reads `[name]` via `memberName`/`displayParams`. In `bindings/lint.ts`, allow this host-backed instance operator in the class-method loop, retaining existing VM operator support and rejecting invalid subscript arity/optional arguments. Keep static/service operators rejected. `dispatch.ts` indexes instance methods by the descriptor key: the generated host adapter uses `"[]"` and calls TS `lookup`. The Step 3 VM test must prove that path without handwritten descriptors, wrappers, or a dispatcher special case.

```bash
bun test sdk/wren/gen/gen.test.ts sdk/wren/bindings/bindings.test.ts sdk/wren/bindings/roundtrip.test.ts
```
Expected: PASS, including the normal `label(name)` regression.

- [ ] **Step 5: Test the language-service path and close the signature-help detection gap**

`heads.ts::memberHead` already has `m.name === "[]"` and `"[]="` branches. `library.ts` already preserves subscript parameters; `service.ts::step` already infers the declared result for a class's `[]`, so completion after an index and hover can reuse them. Add to `heads.test.ts`:
```ts
test("a subscript uses the index type and declared result", () => {
  const member: LangMember = {
    name: "[]", kind: "method", isStatic: false, display: "[name]",
    params: [{ name: "name", type: cls("String") }], returns: cls("Widget"),
  };
  expect(memberHead(member)).toBe("[name as String] as Widget");
});
```
Unlike the head formatter, `service.ts::enclosingCall` currently stops only at `(`, `calleeAt` expects an identifier before it, and `parameterSpans` searches only for `(`. Add a failing regression in `signature-highlight.test.ts` with the existing `pos` helper and provider:
```ts
test("signature help finds a subscript's index argument", () => {
  const source = `var items = ["milk"]
items[0]
`;
  const svc = createWrenLanguageService({
    library: () => library, provider: provider(() => [{ id: "main", source }]),
  });
  const help = svc.signatureHelp("main", pos(source, "items[0]", "[", 1));
  expect(help).not.toBeNull();
  expect(help!.activeParameter).toBe(0);
  expect(help!.signatures[help!.active]!.label).toContain("[");
  expect(help!.signatures[help!.active]!.parameters).toHaveLength(1);
});
```
Extend the call detector to distinguish a postfix `[` after a receiver expression from a list literal; infer that receiver and resolve its `[]` overloads with `chainStart`, `inferTokens` and `overloadsOf`. Teach `parameterSpans` to start at `[` for a subscript head (preserve generic `(of …)` handling). Cover a caret after the opening bracket and after its argument, an unfinished subscript, nested subscripts/calls, list literals inside ordinary calls, and existing string/comment suppression. Do not offer operator names as dot-completion items; completion should show the indexed result's members.

Completion needs one more edit: `service.ts::typeRows` sets a completion type's `element` from `subscriptElement(type, env)` only, which answers List and Map, so `catalog["milk"].` completes nothing for a class with its own `[]`. (`step()` already falls back to the class's `[]` result for hover and inference; `typeRows` does not.) Give it the same fallback:
```ts
  function typeRows(type: Type, own = false): CodeEditorCompletionType {
    const indexed = isStaticType(type) ? undefined : memberOf(type, "[]");
    const element = isStaticType(type)
      ? undefined
      : (subscriptElement(type, env) ??
        (indexed?.member.returns
          ? asSeenFrom(indexed.member.returns, type, indexed.owner.name, env)
          : undefined));
```
The completion table already pulls in `rows.element`'s rows (`need(rows.element)`), so `String`'s members arrive with no further change. The `completionMembersAt(…, ["catalog", "[]"], 2)` assertion below fails before this edit and passes after it.

In Step 3's generated fixture test, add the following after its declaration assertions. Add `loadWrenLibrary` to its `../language/library.ts` import, `createWrenLanguageService` from `../language/service.ts`, and `completionMembersAt` from `../../platform/renderer/code-editor-completion.ts`. This injects the **generated descriptor**, not an invented `LangMember`; Task 2.4 repeats against the shipped TestForm descriptor returning Widget.
```ts
const library = await loadWrenLibrary((path) => Bun.file(join(REPO, path)).text(), {});
const fixtureLibrary = {
  ...library,
  classes: new Map([...library.classes, ["Catalog", bindingLangClass(Catalog, null)]]),
};
const editorSource = 'var catalog = Catalog.new()\ncatalog["milk"].trim()\n';
const editor = createWrenLanguageService({
  library: () => fixtureLibrary,
  provider: { units: () => [{ id: "main", source: editorSource }] },
});
expect(editor.hover("main", 'catalog["milk"]', { line: 2, col: 9 })?.text).toContain(
  "[name as String] as String",
);
expect(completionMembersAt(editor.completionScope("main"), ["catalog", "[]"], 2)?.map((m) => m.name)).toContain("trim");
const indexedHelp = editor.signatureHelp("main", { line: 2, col: 9 });
expect(indexedHelp).not.toBeNull();
expect(indexedHelp!.activeParameter).toBe(0);
const signature = indexedHelp!.signatures[indexedHelp!.active]!;
expect(signature.label).toBe("Catalog.[name as String] as String");
expect(signature.parameters.map((p) => signature.label.slice(p.start, p.end))).toEqual([
  "name as String",
]);
```

```bash
bun test sdk/wren/gen/gen.test.ts sdk/wren/language/heads.test.ts sdk/wren/language/signature-highlight.test.ts sdk/wren/language/arguments.test.ts sdk/wren/language/service.test.ts
```
Expected: the new signature-help cases fail before the detector change, then all PASS; existing completion/hover paths stay green.

- [ ] **Step 6: Document the tag and verify the generator entry point**

Add a row to `.claude/rules/wren.md`'s **full tag vocabulary**: `@wren-operator []`, public instance method on a handle class, exactly one required index argument, exposes `[name]` instead of the TS method name. Include the `lookup(name: string): Widget` JSDoc example from Task 2.4, the canonical `[_]`/typed `[name as String] as Widget` spellings, conflict rules, and that `[]=` is unsupported. `@wren-name` still accepts identifiers/parameter renames; it is not an operator escape hatch.

Read `scripts/build-wren-bindings.mjs` end to end: it already writes `emitProgram` output, then `signaturesDocument()` and `declarationFiles()`, and checks all three with `--check`. Retain that single generation command; no handwritten declaration or SIGNATURES entry. Its `--root` fixture skips declarations and uses a signatures stand-in, so Step 3 explicitly tests the real descriptor-to-doc functions, while Task 2.4 gates the actual generated `system/testing` files.

```bash
bun run build:wren-bindings
bun scripts/build-wren-bindings.mjs --check
bun test sdk/wren/gen/gen.test.ts sdk/wren/bindings/bindings.test.ts sdk/wren/bindings/roundtrip.test.ts sdk/wren/declarations.test.ts sdk/wren/language/heads.test.ts sdk/wren/language/signature-highlight.test.ts sdk/wren/language/arguments.test.ts sdk/wren/language/service.test.ts apps/help/reference.test.ts
```
Expected: PASS; no generated diff until a production consumer is added in Task 2.4.

- [ ] **Step 6b: Refuse a generated class name declared by two modules (deviation 17)**

The binding runtime registers every generated class by its bare name (`Refs_.registerClass(name, cls)`, `ClassModules_`, `stdlib.ts`'s `classModules[d.name]`), so a second module's class of the same name silently replaces the first. Append to `gen.test.ts`:
```ts
test("two modules may not generate classes with one name", () => {
  const handle = (doc: string) => service(`/** ${doc}
 * @wren-handle
 */
export class Run {
  /** Makes one. */
  constructor() {}
  /** Its text. */
  text(): string { return ""; }
}`);
  expect(problems({ "sdk/a.ts": handle("A run."), "sdk/b.ts": handle("Another run.") })).toEqual([
    expect.stringContaining("Run"),
  ]);
  expect(problems({ "sdk/a.ts": handle("A run."), "sdk/b.ts": handle("Another run.") })[0]).toMatch(
    /sdk\/b\.ts.*Run.*already.*sdk\/a\.ts|sdk\/a\.ts.*Run.*already.*sdk\/b\.ts/,
  );
});
```
In `program.ts`'s `readProgram`, after every module's classes are read, walk them once with a `Map<name, file>` and push `${file}: the class ${name} is already generated from ${first} — generated class names are global (the binding runtime registers classes by name); rename one.` for the second. Run `bun run build:wren-bindings` to prove today's tree has no duplicate (it has none: `ls sdk/wren/generated/*/*/*.ts sdk/wren/generated/*/*/*/*.ts | grep -v '/host.ts$\|/index.ts$' | xargs -n1 basename | sort | uniq -d` is empty; `generated/designer/` holds designer metadata, not classes), and so that Task 2.4's `system/testing` would have failed had it kept the spec's `Run` (taken by `gui/styled-text`) or `Frame` (taken by `gui/toolkit`).

- [ ] **Step 7: Commit**
```bash
git add sdk/wren/gen/tags.ts sdk/wren/gen/program.ts sdk/wren/gen/gen.test.ts sdk/wren/bindings/emit-wren.ts sdk/wren/bindings/signatures.ts sdk/wren/bindings/lint.ts sdk/wren/language/service.ts sdk/wren/language/heads.test.ts sdk/wren/language/signature-highlight.test.ts .claude/rules/wren.md
git commit -m "feat(wren): generate subscript operators from TypeScript JSDoc"
```

### Task 2.4: The `system/testing` contract and TypeScript classes

**Files:**
- Create: `sdk/system/testing/internal/host.ts`, `sdk/system/testing.ts`
- Generated: `sdk/wren/generated/system/testing/*`, `docs/wren/SIGNATURES.md`, `docs/wren/declarations/system/testing.wren` (by `bun run build:wren-bindings`)
- Test: `sdk/system/testing.test.ts` (headless, over a fake context), `sdk/wren/declarations.test.ts` (shipped operator), `sdk/wren/language/signature-highlight.test.ts` (shipped TestForm completion/hover/signature help)

**Interfaces:**
- Consumes: Task 2.3's `@wren-operator []`; TS uses `FormDriver.lookup(name)` internally, Wren uses only `form[name]`. `TestForm` is a handle class (`@wren-handle`); its declared result is `Widget`, while the generated `handleClass` machinery preserves the actual widget subclass at runtime.
- Produces (`internal/host.ts`):
```ts
export interface DriverModifiers { readonly shift?: boolean; readonly ctrl?: boolean; readonly alt?: boolean; readonly meta?: boolean }
export interface FormDriver {
  readonly name: string;
  lookup(name: string): Widget;                       // throws `Form1 has no control "x"`
  isShown(): boolean;
  click(name: string): Promise<void>;
  doubleClick(name: string): Promise<void>;
  type(name: string, text: string): Promise<void>;
  press(key: string, modifiers?: DriverModifiers): Promise<void>;
  select(name: string, value: string): Promise<void>;
  drag(from: string, to: string): Promise<void>;
  pointer(name: string, phase: "down" | "move" | "up", x: number, y: number): Promise<void>;
  advance(ms: number): Promise<void>;
  close(): Promise<void>;
  open(form: string): Promise<FormDriver>;             // another form of the same running program
}
export interface TestingContext {
  start(): Promise<FormDriver>;
  open(form: string): Promise<FormDriver>;
  readonly fakes: FakeSet;                             // declared locally; no sdk/wren import
}
```
Because `sdk/system` cannot import `sdk/wren`, `host.ts` declares its own `FakeSet` interface (the `files/dialogs/http/clock/clipboard/audio/printer` views with the methods the Wren classes call) and `Fakes` in `fakes.ts` structurally satisfies it (add `satisfies FakeSet` there in Task 2.5).
```ts
let provider: (() => TestingContext | null) | null = null;
/** Installed by the test runner (sdk/wren/runtime/testing/runner.ts). */
export function setTestingHost(fn: (() => TestingContext | null) | null): void { provider = fn; }
/** The test running now; throws when none is (TestRun and Fake work only inside a test). */
export function currentTest(): TestingContext {
  const cx = provider?.();
  if (!cx) throw new YoreError("TestRun and Fake work only inside a running test.", "NO_TEST");
  return cx;
}
```
- Produces (`sdk/system/testing.ts`, `@wren-service`): classes `TestRun` (static `start(): Promise<TestForm>`, `open(form: string): Promise<TestForm>`), `TestForm` (private ctor; `name`, `app: TestApp`, `shown: boolean` getters; `lookup(name: string): Widget` tagged `@wren-operator []` (Wren `[name as String] as Widget`); the drivers above returning `Promise<void>`; `close()`), `TestApp` (private ctor; `open(form): Promise<TestForm>`), `Fake` (static getters `files: FakeFiles`, `http: FakeHttp`, `dialogs: FakeDialogs`, `clock: FakeClock`, `clipboard: FakeClipboard`, `audio: FakeAudio`, `printer: FakePrinter`), and the seven fake classes (private ctors):
  - `FakeFiles`: `write(path, text)`, `read(path): string` (aborts `NOT_FOUND` when absent), `exists(path): boolean`, `list(folder): string[]`.
  - `FakeHttp`: `respond(url, body)`, `respond(url, status, body)` use one TS method `respond(url: string, bodyOrStatus: string | number, body?: string): void`. The scalar union maps to `t.oneOf(t.string, t.num)` and the optional last parameter generates both Wren arities. A string second argument requires absent `body` and calls `http.respond(url, bodyOrStatus)`; a numeric second argument requires a string `body` and calls `http.respond(url, body, bodyOrStatus)` (the internal fake takes body before status). Reject the other combinations with a clear error. Do not rename two methods to `respond`: `emit-ts.ts::members` keys by name, not arity. `requests: string[]` getter.
  - `FakeDialogs`: `answer(match: string, choice: string | boolean): void` (a string choice or a confirm's boolean, a supported scalar union); `shown: string[]` getter.
  - `FakeClock`: `set(epochMs: number)` (`Date` value crosses as fields; take a `number` and document `Date.now().epoch`), `advance(ms: number): Promise<void>`, `now: number` getter.
  - `FakeClipboard`: `read(): string`, `write(text: string): void`.
  - `FakeAudio`: `played: JsonValue` getter with `@wren-type List(of Map)`; tone options are JSON.
  - `FakePrinter`: `pages: number` (count of printed documents' pages) and `text: string` (every printed line joined) — the simplest useful readers; the full `PrintedDocument` shape stays TS-only.
  Every member: one-sentence JSDoc + a ```` ```wren ```` example. `TestRun.start`'s example is `if (false) TestRun.start()` (the harness has no project); `Fake.*` examples run against the harness fakes Task 2.6 installs.

- [ ] **Step 1: Failing test** (`sdk/system/testing.test.ts`)
```ts
import { expect, test } from "bun:test";
import { setTestingHost, currentTest, type TestingContext } from "./testing/internal/host.ts";
import { Fake, TestRun } from "./testing.ts";

test("without a runner, Run and Fake abort with NO_TEST", async () => {
  setTestingHost(null);
  expect(() => currentTest()).toThrow(/only inside a running test/);
  expect(() => Fake.files).toThrow(/only inside a running test/);
  await expect(TestRun.start()).rejects.toThrow(/only inside a running test/);
});

test("Fake.files reads and writes the active test's files", () => {
  const files = new Map<string, string>();
  const cx = { fakes: { files: { read: (p: string) => files.get(p) ?? null, write: (p: string, t: string) => void files.set(p, t), exists: (p: string) => files.has(p), list: () => [...files.keys()] } } } as unknown as TestingContext;
  setTestingHost(() => cx);
  Fake.files.write("/Home/a.txt", "hi");
  expect(Fake.files.read("/Home/a.txt")).toBe("hi");
  expect(() => Fake.files.read("/Home/b.txt")).toThrow(/NOT_FOUND|There is no/);
  // The same handle object for the same context (identity for the bindings).
  expect(Fake.files).toBe(Fake.files);
  setTestingHost(null);
});
```

Add this regression to `sdk/wren/declarations.test.ts` (import the generated `TestForm`, plus `bindingSignatures` from `./bindings/signatures.ts`). Before Task 2.4 generation its import fails; after generation it must pass:
```ts
test("TestForm declares the generated subscript and no named lookup alias", () => {
  const members = bindingSignatures(TestForm);
  expect(members.find((m) => m.signature === "[_]")).toMatchObject({
    display: "[name]", typed: "[name as String] as Widget", kind: "operator",
    wire: "system/testing.TestForm.[]",
  });
  expect(members.some((m) => /^(lookup|control)\(/.test(m.signature))).toBe(false);
  const declaration = declarationFiles().get("docs/wren/declarations/system/testing.wren")!;
  expect(declaration).toContain("[name as String] as Widget");
  const digest = readFileSync(join(ROOT, "docs/wren/SIGNATURES.md"), "utf8");
  expect(digest).toContain("`system/testing.TestForm.[]`");
  expect(digest).toContain("`[name as String] as Widget`");
});
```
In `language/signature-highlight.test.ts`, load the real generated library and use:
```wren
import "system/testing" for TestRun
var form = TestRun.start()
form["entry"].visible
```
Assert `completionMembersAt(scope, ["form", "[]"], 3)` includes `visible` and `enabled`, hover on `form["entry"]` contains `[name as String] as Widget`, and signature help after `[` (line 3, col 6) says `TestForm.[name as String] as Widget` with active parameter 0 and the span `name as String`. Also assert `form`'s completion members contain neither `lookup` nor `control`. This consumes generated descriptors, as the editor does; it never executes `TestRun.start()`.

- [ ] **Step 2: Run** — `bun test sdk/system/testing.test.ts sdk/wren/declarations.test.ts sdk/wren/language/signature-highlight.test.ts` → FAIL (the new source/generated module is absent).

- [ ] **Step 3: Implement** `host.ts` (above) and `testing.ts` (file-level JSDoc with `@wren-service`, an overview and an `@example` using `TestRun.start()` under `if (false)`). Each `Fake.<x>` getter: `static get files(): FakeFiles { return FakeFiles.for(currentTest()) }` where `for` is a static maker reading a module-level `WeakMap<TestingContext, FakeFiles>`. Each `TestForm` driver forwards to the `FormDriver`; `lookup(name)` returns `this.driver.lookup(name)` under `@wren-operator []` (code below).

The member on `TestForm` is exactly this (with `private readonly driver: FormDriver` set by its private constructor and `Widget` imported from `../gui/toolkit.ts`):
```ts
/** Reads the named control as its live widget; aborts when the name is absent.
 * @wren-operator []
 * @example
 * ```wren
 * import "system/testing" for TestRun
 * if (false) {
 *   var form = TestRun.start()
 *   System.print(form["entry"].visible)
 * }
 * ```
 */
lookup(name: string): Widget {
  return this.driver.lookup(name);
}
```
Do not implement `control` or export `lookup` as a second Wren member. Lookup itself may return a hidden/disabled widget so tests can inspect/change it; only drivers refuse to drive one. The Wren-facing result is the live widget, not a test wrapper or a copy. `wrapWidget` uses the registered concrete prototype (`bindings/marshal.ts::handleClass`); cover that with Task 2.5's `Input` test.

- [ ] **Step 4: Generate and check** — `bun run build:wren-bindings` then `bun scripts/build-wren-bindings.mjs --explain Fake` (expect `files` … `printer` as static props), `bun scripts/build-wren-bindings.mjs --explain TestForm` (drivers as methods, IR method `name: "[]", tsName: "lookup"` returning `Widget`; the emitted signature is `[_]`). Fix any generation error it names (an `unknown`, a missing description). Run `bun scripts/build-wren-bindings.mjs --check` and `bun test sdk/system/testing.test.ts sdk/wren/bindings/bindings.test.ts sdk/wren/declarations.test.ts sdk/wren/language/signature-highlight.test.ts sdk/wren/gen/not-generated.test.ts apps/help/reference.test.ts` → PASS. Inspect `sdk/wren/generated/system/testing/{TestForm,host}.ts`: the descriptor and adapter are keyed `"[]"`, the adapter calls `o.lookup(a.name)` and wraps its result through `wrapWidget`, and neither emits a `control`/`lookup` Wren method.

- [ ] **Step 5: Commit** — `git add sdk/system/testing.ts sdk/system/testing/internal/host.ts sdk/system/testing.test.ts sdk/wren/declarations.test.ts sdk/wren/language/signature-highlight.test.ts sdk/wren/generated docs/wren/SIGNATURES.md docs/wren/declarations && git commit -m "feat(system): system/testing — TestRun, TestForm, Fake.* for Wren tests (generated)"`.

### Task 2.5: The runner installs the testing host; `TestRun.start()` boots a program VM

**Files:**
- Modify: `sdk/wren/runtime/testing/runner.ts`, `sdk/wren/runtime/testing/fakes.ts` (`satisfies FakeSet`)
- Create: `sdk/wren/runtime/testing/form-driver.ts` (`FormDriver` over a `ProgramHost`)
- Test: `sdk/wren/runtime/testing/form-driver.test.ts`, `sdk/wren/runtime/testing/runner.test.ts` (an end-to-end Wren test using `TestRun`/`Fake`)

**Interfaces:**
- Produces: `createFormDriver(host: ProgramHost, formName: string): FormDriver`; in `runner.ts`, a module-level `active: TestingContext | null` with `setTestingHost(() => active)` installed once at import, set for each test's duration, plus a `runLock: Promise<void>` so two `runTests` calls run one after the other (`onWaiting?: () => void` option fires when a run has to wait).

- [ ] **Step 1: Failing driver test**
```ts
// sdk/wren/runtime/testing/form-driver.test.ts — over two shipped samples:
// Tic-Tac-Toe (a form of Text cells; with no YoreLink session it plays both
// sides locally) and Reversi (a Canvas board; the computer answers through
// Timers.after(350)).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../project-model.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";
import { createFormDriver } from "./form-driver.ts";

const sample = (file: string) =>
  parseProject(readFileSync(new URL(`../../../../apps/wrench/samples/${file}`, import.meta.url), "utf8"));

describe("FormDriver", () => {
  test("clicks play a game; lookup() is the live widget; missing and hidden controls refuse", async () => {
    const host = await startProgramHost(sample("tic-tac-toe.wrench"), { fakes: createFakes() });
    const form = createFormDriver(host, "Match");
    expect(host.get("status", "text")).toBe("X to play");
    for (const cell of ["cell0", "cell3", "cell1", "cell4", "cell2"]) await form.click(cell);
    expect(host.get("status", "text")).toBe("X wins");
    expect(form.lookup("cell0").kind).toBe("text");
    expect(form.lookup("cell0").getText()).toBe("X");
    expect(form.lookup("cell0")).toBe(form.lookup("cell0"));
    expect(() => form.lookup("nope")).toThrow('Match has no control "nope"');
    await expect(form.click("nope")).rejects.toThrow('Match has no control "nope"');
    host.type("cell8", "visible", false);
    await expect(form.click("cell8")).rejects.toThrow("cell8 is hidden");
    await host.dispose();
  });

  test("pointer reaches a Canvas; advance runs the program's timers on the fake clock", async () => {
    const host = await startProgramHost(sample("reversi.wrench"), { fakes: createFakes() });
    const form = createFormDriver(host, "Reversi");
    expect(host.get("scoreText", "text")).toBe("Black 2    White 2");
    // Square (row 2, col 3): Black's opening move, flipping the white disc
    // at (3, 3). The handler divides by `board.width.min(board.height) / 8`
    // (40.5 in the headless layout, as samples.test.ts's Reversi test uses;
    // 40 at the placed 320px) — (140, 100) is that square either way.
    await form.pointer("board", "down", 140, 100);
    expect(host.get("scoreText", "text")).toBe("Black 4    White 1");
    expect(host.get("statusText", "text")).toBe("White thinking...");
    await form.advance(349);
    expect(host.get("statusText", "text")).toBe("White thinking...");
    await form.advance(1);
    expect(host.get("statusText", "text")).toBe("Black to move");
    const [black, white] = String(host.get("scoreText", "text")).match(/\d+/g)!.map(Number);
    expect(black! + white!).toBe(6);
    await host.dispose();
  });
});
```
If Reversi's status after White's move differs (White may have to pass), read the sample's `computer_`/`advance_` and assert what it does; never change the sample to fit the test.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement `form-driver.ts`**
```ts
export function createFormDriver(host: ProgramHost, formName: string): FormDriver {
  const formId = host.formId(formName);          // add `formId(name)` to ProgramHost (formOf)
  const resolve = (name: string): string => {
    const id = host.controlId(name, formId);     // add: byName lookup scoped to the form; null → throw
    if (id === null) throw new Error(`${formName} has no control "${name}"`);
    if (host.get(id, "visible") === false) throw new Error(`${name} is hidden`);
    if (host.get(id, "enabled") === false) throw new Error(`${name} is disabled`);
    return id;
  };
  const failed = (rc: number, what: string) => { if (rc !== 0) throw new Error(`${what} failed: ${host.vm.errors().map((e) => e.message).join("; ")}`); };
  const driver: FormDriver = {
    name: formName,
    lookup(name) {
      const id = host.controlId(name, formId);
      if (id === null) throw new Error(`${formName} has no control "${name}"`);
      return host.widget(id);                  // add `widget(id): Widget` to ProgramHost
    },
    isShown: () => host.shown().includes(formName),
    async click(name) { failed(await host.click(resolve(name)), `click ${name}`); },
    async doubleClick(name) { failed(await host.fire(resolve(name), "DoubleClick"), `doubleClick ${name}`); },
    async type(name, text) { failed(await host.input(resolve(name), text), `type into ${name}`); },
    async press(key, modifiers = {}) {
      const target = host.focusedControl() ?? "Form";
      failed(await host.fire(target, "KeyDown", { key, ...modifiers }), `press ${key}`);
      failed(await host.fire(target, "KeyUp", { key, ...modifiers }), `press ${key}`);
    },
    async select(name, value) { const id = resolve(name); host.type(id, "value", value); failed(await host.fire(id, "Change"), `select ${name}`); },
    async drag(from, to) {
      const a = resolve(from), b = resolve(to);
      failed(await host.fire(a, "MouseDown", { x: 1, y: 1, button: "left" }), `drag ${from}`);
      failed(await host.fire(b, "MouseMove", { x: 1, y: 1, button: "left" }), `drag ${from}`);
      failed(await host.fire(b, "MouseUp", { x: 1, y: 1, button: "left" }), `drag ${from}`);
    },
    async pointer(name, phase, x, y) { failed(await host.fire(resolve(name), phase === "down" ? "MouseDown" : phase === "up" ? "MouseUp" : "MouseMove", { x, y, button: "left" }), `pointer ${name}`); },
    async advance(ms) { await host.fakes.clock.advance(ms); },
    async close() { failed(await host.close(formName), `close ${formName}`); },
    async open(form) { failed(await host.showForm(form), `open ${form}`); return createFormDriver(host, form); },
  };
  return driver;
}
```
Mouse events carry `button: "left"` because handlers read it (Reversi's `boardMouseDown` returns at once unless `e.button == "left"`, as `samples.test.ts`'s Reversi test passes it); a right button is a follow-up `pointer(name, phase, x, y, button)` overload. `open(form)` interprets `startSource({ form: host.formId(form) })` as a library line (the same `.show()` the startup uses) — add `showForm(name)` to `ProgramHost` for it. `press` on a `Checkbox`/`Button` with Enter/Space: the KeyDown reaches the form's handler route only; the toolkit's own key activation is not simulated here (document).

- [ ] **Step 4: Wire the runner** — in `runner.ts`:
```ts
import { setTestingHost, type TestingContext, type FormDriver } from "../../../system/testing/internal/host.ts";
let active: TestingContext | null = null;
setTestingHost(() => active);
let runLock: Promise<void> = Promise.resolve();
```
`runTests` chains on `runLock` (`const mine = runLock.then(run); runLock = mine.catch(() => {}); if (lockBusy) opts.onWaiting?.()`). Per test: `const fakes = createFakes({ strictDialogs: true, strictHttp: true, settle })`; create the test VM with `hosts.bindings: fakes.bindings` ONCE per file (fakes `reset()` between tests; bindings are stable objects). Per test, before `run_`: `let program: ProgramHost | null = null; active = { fakes, start: () => program ? Promise.resolve(createFormDriver(program, program.startupForm())) : boot(), open: (f) => boot().then(d => d.open(f)) }` where `boot()` = `startProgramHost(opts.project, { fakes, thread: "worker", file: opts.file, libraries: opts.libraries, watchdog: { budgetMs: timeoutMs, onNotResponding: (c) => c.end() } })` (a worker: `createVM` requires it for the watchdog). After the test: `active = null; await program?.dispose(); fakes.reset()`. `settle` for `advance` = `() => program?.settled() ?? Promise.resolve(0)` (expose `settled()` on `ProgramHost`). A `startProgramHost` boot failure (the project does not compile) rejects `TestRun.start()` → the test fails with that message ✓.

- [ ] **Step 5: End-to-end runner test** (append to `runner.test.ts`, over `tic-tac-toe.wrench` parsed as in the driver test)
```ts
  test("a Wren test drives the startup form and indexes its live controls", async () => {
    const results: TestResult[] = [];
    await runTests({
      project: sample("tic-tac-toe.wrench"),
      files: [{ id: "t", name: "T", code: String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
import "gui/toolkit" for Text
Testie.test("Tic-Tac-Toe") {|it|
  it.should("let X win along the top row") {
    var form = TestRun.start()
    for (cell in ["cell0", "cell3", "cell1", "cell4", "cell2"]) form.click(cell)
    var status = form["status"]
    Expect.value(status is Text).toBe(true)
    Expect.value(status.text).toEqual("X wins")
    Expect.value(form["cell0"].text).toEqual("X")
    Expect.value(form["status"]).toBe(status)
    Expect.value(form.shown).toBe(true)
  }
  it.should("start fresh each test") {
    var form = TestRun.start()
    Expect.value(form["status"].text).toEqual("X to play")
    Expect.value(TestRun.start()).toBe(form)
  }
  it.should("refuse a missing subscript, naming the form and control") {
    var form = TestRun.start()
    Expect.that { form["nope"] }.toAbortWith("Match has no control \"nope\"")
  }
  it.should("refuse a hidden control, naming it") {
    var form = TestRun.start()
    form["cell8"].visible(false)
    Expect.that { form.click("cell8") }.toAbortWith("cell8 is hidden")
  }
}
` }],
      onResult: (r) => results.push(r),
    }).done;
    expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
      ["let X win along the top row", "pass", undefined], ["start fresh each test", "pass", undefined], ["refuse a missing subscript, naming the form and control", "pass", undefined], ["refuse a hidden control, naming it", "pass", undefined],
    ]);
  }, 20000);
```
(`Expect.value(TestRun.start()).toBe(form)`: two handles on one host object compare equal in Wren only if the bindings intern by identity — they do (`ids: Map<object, string>`); if `==` on handles is not identity, compare `.name` instead.)

- [ ] **Step 6: Run** — `bun test sdk/wren/runtime/testing/form-driver.test.ts sdk/wren/runtime/testing/runner.test.ts` → PASS.

- [ ] **Step 7: Commit** — `git add sdk/wren/runtime/testing/form-driver.ts sdk/wren/runtime/testing/form-driver.test.ts sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts sdk/wren/runtime/testing/fakes.ts sdk/wren/runtime/testing/program-host.ts && git commit -m "feat(wren): TestRun.start boots a program VM per test; form drivers; fakes shared by both VMs"`.

### Task 2.6: Fresh program after close; `Fake.dialogs`, `Fake.http`, `Fake.files`, `Fake.clock` from Wren; Help examples

**Files:**
- Modify: `sdk/wren/runtime/testing/runner.test.ts`, `runner.ts`, `apps/help/wren-examples.test.ts`

- [ ] **Step 1: Failing tests** (append to `runner.test.ts`; add `addControl`, `setCode` from `../form-model.ts`, `codeOnlyProject`, `setModuleCode` to the `../project-model.ts` import, and `wireByName` from `../test-wiring.ts`)
```ts
/** Form1 with four buttons and a label, each button reaching one desktop
 *  service the fakes stand in for. */
function servicesProject(): ProjectDoc {
  const p = blankProject();
  let doc = p.forms[0]!.doc;
  for (const [name, y] of [["save", 10], ["fetch", 40], ["stamp", 70], ["ask", 100]] as const)
    doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, name }).doc;
  doc = addControl(doc, "Text", { rect: { x: 100, y: 10, width: 200, height: 24 }, name: "label" }).doc;
  doc = setCode(doc, `import "gui/form" for Form
import "system/dialog" for Dialog
import "system/files" for Files
import "net/http" for Http
import "std/time" for Date
class Form1 is Form {
  save_Click() {
    if (Dialog.confirm("Save changes?")) Files.writeText("/Home/list.json", "[]")
  }
  fetch_Click() { label.text = Http.fetch("https://api/x").text() }
  stamp_Click() { label.text = "%(Date.now().year)" }
  ask_Click() {
    Dialog.confirm("Really?")
    Http.fetch("https://api/other")
  }
}
`);
  return wireByName(replaceForm(p, "f_1", doc));
}

async function runWren(project: ProjectDoc, code: string): Promise<TestResult[]> {
  const results: TestResult[] = [];
  await runTests({ project, files: [{ id: "t", name: "T", code }], onResult: (r) => results.push(r) }).done;
  return results;
}

test("the fakes drive the program; TestRun.start after close boots a fresh one", async () => {
  const results = await runWren(servicesProject(), String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Fake
Testie.test("Fakes") {|it|
  it.should("answer, store, respond and tell the time") {
    Fake.dialogs.answer("Save", true)
    var f = TestRun.start()
    f.click("save")
    Expect.value(Fake.dialogs.shown).toEqual(["Save changes?"])
    Expect.value(Fake.files.read("/Home/list.json")).toEqual("[]")
    f.close()
    var g = TestRun.start()
    Expect.value(g.shown).toBe(true)
    Expect.value(g == f).toBe(false)
    Fake.http.respond("https://api/x", "pong")
    g.click("fetch")
    Expect.value(g["label"].text).toEqual("pong")
    Expect.value(Fake.http.requests).toEqual(["https://api/x"])
    Fake.clock.set(10000000000)
    g.click("stamp")
    Expect.value(g["label"].text).toEqual("1970")
  }
  it.should("start the next test with fresh fakes") {
    Expect.value(Fake.dialogs.shown).toEqual([])
    Expect.value(Fake.files.exists("/Home/list.json")).toBe(false)
  }
}
`);
  expect(results.map((r) => [r.path.at(-1), r.status, r.failure?.message])).toEqual([
    ["answer, store, respond and tell the time", "pass", undefined],
    ["start the next test with fresh fakes", "pass", undefined],
  ]);
}, 20000);

test("an unanswered dialog and an unstubbed request fail the test, naming them", async () => {
  const results = await runWren(servicesProject(), String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun, Fake
Testie.test("Refusals") {|it|
  it.should("refuse the dialog") { TestRun.start().click("ask") }
  it.should("refuse the request") {
    Fake.dialogs.answer("Really?", true)
    TestRun.start().click("ask")
  }
}
`);
  expect(results.map((r) => r.status)).toEqual(["fail", "fail"]);
  expect(results[0]!.failure?.message).toContain('no answer was queued for the dialog "Really?"');
  expect(results[1]!.failure?.message).toContain("no response was stubbed for https://api/other");
}, 20000);

test("a code-built window is a TestForm without named controls; no window refuses", async () => {
  const windowed = setModuleCode(codeOnlyProject(), "m_main", `import "gui/toolkit" for Window, Box
class Main {
  static run() { Window.new().title("Clock").setBodySize(200, 80).children([Box.new()]).show() }
}
`);
  const shown = await runWren(windowed, String.raw`import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun
Testie.test("Main") {|it|
  it.should("expose the window") {
    var form = TestRun.start()
    Expect.value(form.shown).toBe(true)
    Expect.value(form.name).toEqual("Clock")
    form.press("Escape")
    form.advance(100)
    Expect.that { form["entry"] }.toAbortWith("A window built in code has no named controls; use its widgets' own API.")
    form.close()
    Expect.value(form.shown).toBe(false)
  }
}
`);
  expect(shown.map((r) => [r.status, r.failure?.message])).toEqual([["pass", undefined]]);
  const silent = setModuleCode(codeOnlyProject(), "m_main", "class Main {\n  static run() {}\n}\n");
  const none = await runWren(silent, String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("Main") {|it| it.should("refuse") { TestRun.start() } }
`);
  expect(none[0]!.failure?.message).toContain("TestRun.start(): the program showed no window.");
}, 20000);
```
`10000000000` ms is 1970-04-26, inside 1970 in every time zone (epoch 0 is 1969 west of UTC). A failure reached through a driver reads `click ask failed: …`, so the refusal assertions use `toContain`.

- [ ] **Step 2: Run** — `bun test sdk/wren/runtime/testing/runner.test.ts` → FAIL where `TestRun.start()` after `close()` returns the old handle or subscript lookup on a code-built window gives the wrong error.

- [ ] **Step 3: Implement** — in the runner's context: `start()` boots again when `program && program.shown().length === 0` (the program closed its last form), disposing the old host first. For `STARTUP_MAIN` projects, `createFormDriver` is given the first entry of `host.windows` (deviation 11a): `name` = `window.getTitle()`, `form[name]` aborts with the message there, `close()` = `window.close()`, and the runner aborts `TestRun.start(): the program showed no window.` when `host.windows` is empty after start. Dialog/Http refusals already throw from the fakes (strict) — the message reaches the Wren fiber as the abort message ✓.

- [ ] **Step 4: Help examples** — in `apps/help/wren-examples.test.ts`'s `fakeDesktop()`, install the testing host for the examples: `setTestingHost(() => exampleContext)` where `exampleContext = { fakes: createFakes({ strictDialogs: false, strictHttp: false }), start: () => Promise.reject(new Error("no project in the examples")), open: … }`. Every `Fake.*` example in `sdk/system/testing.ts` then runs (`Fake.files.write("/Home/x.txt", "hi")` … `//> hi`). Run: `bun test apps/help/wren-examples.test.ts apps/help/ts-examples.test.ts` → PASS.

- [ ] **Step 4b: The starter test file** — `testCode(name)` in `project-model.ts` gains the line `'import "system/testing" for TestRun, Fake'` after the testie import, and `project-model.test.ts`'s starter assertion checks it.

- [ ] **Step 5: Commit** — `git add sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts apps/help/wren-examples.test.ts sdk/wren/runtime/project-model.ts sdk/wren/runtime/project-model.test.ts && git commit -m "feat(wren): fakes from Wren (dialogs, files, http, clock); fresh program after close"`.

### Task 2.7: `advance` with a re-arming `every` is bounded

**Files:**
- Modify: `sdk/wren/runtime/testing/fakes.test.ts`

- [ ] **Step 1:** Add: an `every(10)` timer whose callback arms another `every(10)` each tick; `await clock.advance(100)` resolves with `now` advanced exactly 100 and at most 10 + 9 + … firings counted — assert the promise settles (wrap in `Promise.race` with a 2 s rejection). **Step 2:** Run → if it hangs, `advance`'s loop must schedule by the snapshot of timers due ≤ end and only re-arm beyond `end` after the loop (fix). **Step 3:** Commit `git add sdk/wren/runtime/testing/fakes.ts sdk/wren/runtime/testing/fakes.test.ts && git commit -m "test(wren): advance() is bounded by its ms even when timers re-arm"`.

### PR 2 gates and PR

- [ ] `bun run lint && bun run format:check && bun run typecheck` (includes `build-wren-bindings --check`)
- [ ] `bun test sdk/wren/gen/gen.test.ts sdk/wren/bindings/roundtrip.test.ts sdk/wren/language/heads.test.ts sdk/wren/language/signature-highlight.test.ts sdk/wren/language/arguments.test.ts sdk/wren/language/service.test.ts sdk/wren/runtime/testing sdk/system/testing.test.ts sdk/wren/runtime/run-forms.test.ts sdk/wren/runtime/step-into.test.ts sdk/wren/runtime/test-painter.test.ts apps/wrench/samples.test.ts apps/help/wren-examples.test.ts apps/help/ts-examples.test.ts sdk/wren/bindings/bindings.test.ts sdk/wren/declarations.test.ts`
- [ ] Browser check: in Wrench, Add Test → paste a `TestRun.start()` form test against the project's Form1 → Run Tests: Output shows ✓; `form["entry"]` returns its Input and permits reading/changing its value; a `form["missing"]` test shows ✗ with `Form1 has no control "missing"`. Screenshot `$TMPDIR/pr2-output.png`.
- [ ] `git push -u origin wrench-testing-2`; `gh pr create --base main --title "feat(system): system/testing — TestRun, TestForm and Fake.* for Wrench tests" --attach "$TMPDIR/pr2-output.png#A form test in Output"`; body lists deviations 1, 3, 5, 6, 8, 11a, 12, 14, 17 (the `Test*` names, pending the owner's ruling) and the generator prerequisite (item 2): `form[name]` now matches the spec.

---

# PR 3 — Tests panel, gutter ▶, Debug Test, run on save

Branch: `git checkout -b wrench-testing-3 wrench-testing-2`.

### Task 3.1: Per-test output, and the Tests model (pure)

The panel is a table of results with the selected test's detail beside it (owner's direction, 2026-10-14): what a test printed is part of its result, so the runner attributes output to the test that was running.

**Files:**
- Modify: `sdk/wren/runtime/testing/protocol.ts` (`TestResult.output`), `sdk/wren/runtime/testing/runner.ts` (attribute writes), `sdk/wren/runtime/testing/runner.test.ts`
- Create: `apps/wrench/tests-model.ts`
- Test: `apps/wrench/tests-model.test.ts`

**Interfaces:**
- Produces (`protocol.ts`): `TestResult.output: readonly TestOutputLine[]` with `TestOutputLine = { readonly source: "test" | "program"; readonly text: string }` — every line written while that test ran, in order: the test VM's `System.print` (`"test"`) and the program VM's (`"program"`, a form test's program under `TestRun.start`). Lines are split on `\n`; a write's trailing partial line joins the next write; a bare `\n` ends the current line (an empty `System.print()` is an empty line here, unlike Output, because a test's transcript is kept verbatim). Writes outside any test (a file's top level, `finish_`) go to `onOutput` only, as now. `onOutput` keeps receiving everything (Output still shows it).
- Produces (`tests-model.ts`):
```ts
export type TestRunPhase = "idle" | "waiting" | "running" | "done";
export interface TestRow {
  readonly id: string;                    // rowId(file, path)
  readonly file: string;                  // test module id
  readonly fileName: string;              // the module's name
  readonly path: readonly string[];       // suite, describe…, test
  readonly line: number | null;           // the test's line (outline), for Run/Debug and "Go to test"
  readonly status: TestStatus | "pending";
  readonly ms: number | null;
  readonly result: TestResult | null;
}
export interface TestsModel {
  readonly phase: ReadSignal<TestRunPhase>;
  readonly rows: ReadSignal<readonly TestRow[]>;          // declaration order (file, then outline order), filtered
  readonly filter: Signal<string>;                        // matches any path part or the file name, case-insensitive
  readonly summary: ReadSignal<string>;                   // "23 passed, 1 failed, 2 skipped (812 ms)" / "Running… 3 of 26"
  readonly selected: Signal<string | null>;               // a row id
  readonly selectedRow: ReadSignal<TestRow | null>;
  readonly failed: ReadSignal<readonly TestFilter[]>;     // Rerun Failed (one per failed test)
  readonly marks: ReadSignal<ReadonlyMap<string, readonly { line: number; status: TestStatus | "none" }[]>>;  // gutter, per file
  begin(expected: readonly { file: string; name: string; outline: readonly TestMark[] }[], filter?: TestFilter): void;
  waiting(): void;
  result(r: TestResult): void;
  finish(summary: TestSummary): void;
  reset(): void;
}
export function createTestsModel(): TestsModel;
export function rowId(file: string, path: readonly string[]): string;   // `${file}\u0000${path.join("\u0000")}`
```
A file-level failure (`path: []`) is a row of its own (`path` shown as the file name). A result for a path the outline missed is appended after that file's rows. Selecting nothing keeps the last selection when its row survives a new `begin`.

- [ ] **Step 1: Failing runner test** (append to `runner.test.ts`)
```ts
  test("each result carries what was printed while it ran", async () => {
    const { results, output } = await run(`import "wren-testie/testie" for Testie
System.print("top level")
Testie.test("A") {|it|
  it.test("one") {
    System.print("a")
    System.write("b")
    System.print("c")
    System.print()
  }
  it.test("two") { }
}
`);
    expect(results[0]!.output).toEqual([
      { source: "test", text: "a" },
      { source: "test", text: "bc" },
      { source: "test", text: "" },
    ]);
    expect(results[1]!.output).toEqual([]);
    expect(output.join("")).toContain("top level");
  });
```
A form test's program output is covered in Task 3.3's runner test once the program host's writes are forwarded (Step 3).

- [ ] **Step 2: Failing model tests**
```ts
import { describe, expect, test } from "bun:test";
import { root } from "../../sdk/std/signal.ts";
import { createTestsModel, rowId } from "./tests-model.ts";
import { testOutline } from "../../sdk/wren/runtime/testing/test-outline.ts";

const CODE = `import "wren-testie/testie" for Testie
Testie.test("Score") {|it, skip|
  it.describe("lines") { it.should("one") {} it.should("four") {} }
  skip.should("later") {}
}
`;
const FILES = [{ file: "t_1", name: "ScoreTest", outline: testOutline(CODE) }];

describe("tests model", () => {
  test("begin lists every test as pending; results update rows, marks, failed and the summary", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      expect(m.phase.get()).toBe("running");
      expect(m.rows.get().map((r) => [r.path.join(" › "), r.status, r.line])).toEqual([
        ["Score › lines › one", "pending", 3],
        ["Score › lines › four", "pending", 3],
        ["Score › later", "pending", 4],
      ]);
      m.result({ file: "t_1", path: ["Score", "lines", "one"], status: "pass", ms: 3, output: [{ source: "test", text: "hi" }] });
      m.result({ file: "t_1", path: ["Score", "lines", "four"], status: "fail", ms: 5, output: [], failure: { message: "boom", line: 3 } });
      expect(m.summary.get()).toBe("Running… 2 of 3");
      m.result({ file: "t_1", path: ["Score", "later"], status: "skip", ms: 0, output: [] });
      m.finish({ passed: 1, failed: 1, skipped: 1, newSnapshots: 0, ms: 9 });
      expect(m.phase.get()).toBe("done");
      expect(m.summary.get()).toBe("1 passed, 1 failed, 1 skipped (9 ms)");
      expect(m.marks.get().get("t_1")).toEqual([
        { line: 2, status: "fail" },          // a suite line takes its worst test's status
        { line: 3, status: "fail" },          // `lines` and both tests sit on line 3: the worst wins
        { line: 4, status: "skip" },
      ]);
      expect(m.failed.get()).toEqual([{ file: "t_1", path: ["Score", "lines", "four"] }]);
      m.selected.set(rowId("t_1", ["Score", "lines", "one"]));
      expect(m.selectedRow.get()?.result?.output).toEqual([{ source: "test", text: "hi" }]);
    });
  });
  test("the filter matches any path part or the file name; the selection survives a rerun", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      m.filter.set("FOUR");
      expect(m.rows.get().map((r) => r.path.at(-1))).toEqual(["four"]);
      m.filter.set("scoretest");
      expect(m.rows.get()).toHaveLength(3);
      m.selected.set(rowId("t_1", ["Score", "later"]));
      m.begin(FILES);
      expect(m.selectedRow.get()?.path.at(-1)).toBe("later");
    });
  });
  test("a file-level failure is a row named after the file", () => {
    root(() => {
      const m = createTestsModel();
      m.begin(FILES);
      m.result({ file: "t_1", path: [], status: "fail", ms: 0, output: [], failure: { message: "Could not load module", line: 2 } });
      expect(m.rows.get().find((r) => r.path.length === 0)).toMatchObject({ fileName: "ScoreTest", status: "fail" });
    });
  });
});
```

- [ ] **Step 3: Run** both files → FAIL. **Implement:** in `runner.ts`, a per-test line buffer: while a test's `run_` (and its `failed_`) interprets are in flight, the test VM's `write` appends to it (still forwarding to `onOutput`); the program host gets a `write` option (`ProgramHostOptions.write?: (text) => void`, added to `program-host.ts`) that the runner points at the same buffer with `source: "program"`. Flush a pending partial line when the test ends. Then `tests-model.ts` with signals/computeds over the outline's `test`/`skip` marks keyed by `rowId`.

- [ ] **Step 4: Run** `bun test sdk/wren/runtime/testing/runner.test.ts apps/wrench/tests-model.test.ts` → PASS; lint/format/typecheck.

- [ ] **Step 5: Commit** — `git add sdk/wren/runtime/testing/protocol.ts sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts sdk/wren/runtime/testing/program-host.ts apps/wrench/tests-model.ts apps/wrench/tests-model.test.ts && git commit -m "feat(wrench): per-test output and the Tests panel model"`.

### Task 3.2: `CodeEditor.testMarks` — a ▶ gutter with status

Code editing is ONE shared session (`sdk/gui/internal/text-editing.ts`) that the DOM and Skia renderers only project (#1400, #1482): a gutter press is an `EditingInput` `{ type: "gutter", kind, offset, bounds }`, the session turns it into a presentation `intent`, and the widget kernel dispatches the intent as a `WidgetEvent`. Breakpoints and code-action lightbulbs already work this way; the ▶ column is a third `kind` on the same path, realized by both renderers (renderer-boundary rule 5: the policy is shared before either renderer draws it).

**Files:**
- Modify: `sdk/platform/renderer/code-editor-contract.ts` (`CodeEditorTestMark`; `CodeEditorState.testMarks: readonly CodeEditorTestMark[] | null`, beside `breakpoints` ~line 359), `sdk/platform/renderer/editing-contract.ts` (the gutter input's `kind` at ~56 gains `"test"`; the presentation `intent` union at ~143 gains `{ type: "test"; line; bounds }`), `sdk/gui/internal/text-editing.ts:888-906` (the `"gutter"` case), `sdk/gui/internal/widgets/code-editor.ts` (initial `testMarks: null` in `#state` ~line 76; `testMarks()` beside `breakpoints()` ~277; `onTestMarkClick()` beside `onCodeActionClick()` ~634), `sdk/platform/renderer/types.ts` (a `code-editor-test-mark` member of the `WidgetEvent` union beside `code-editor-code-action` ~1919, and its subscription flag beside `codeEditorCodeAction` ~1371), `sdk/gui/widget-kernel.ts` (the event key ~434, `onCodeEditorTestMarkEvent` beside `onCodeEditorCodeActionEvent` ~967, the intent → event map ~4860-4868), `sdk/platform/renderer/dom/code-editor.ts` (gutter width ~1152 and the line-number column's width ~1440; the per-line `button()` helper ~1502-1556), `sdk/platform/renderer/skia-editor.ts` (gutter width ~153 and ~1238; the per-line `control()` helper ~1296-1318). `git grep -n "code-editor-code-action\|codeEditorCodeAction" -- sdk` lists every place an action click crosses; a test-mark click crosses the same ones (including `dom/dom-renderer.ts` ~2931's adapter callbacks if the DOM editor reports through them).
- Test: `sdk/gui/internal/editor-line-markers.test.ts` (the session's gutter intents), `sdk/gui/internal/widgets/code-editor.test.ts` (the retained value and the event)

**Interfaces:**
- Produces: `CodeEditorTestMark = { readonly line: number; readonly status: "none" | "pass" | "fail" | "skip" | "new" }`; `CodeEditor.testMarks(marks: readonly CodeEditorTestMark[] | null): this` (`null`, the default: no column at all, so every other editor stays pixel-identical; `[]`: the column with no marks); `CodeEditor.onTestMarkClick(handler: (line: number, bounds: CodeEditorBounds) => void): this`. A press on a marked line's ▶ is the input `{ type: "gutter", kind: "test", offset, bounds }` → intent `{ type: "test", line, bounds }` (only when `codeState.testMarks` marks that line) → event `{ type: "code-editor-test-mark", id, line, bounds }`. The column is 16px, placed after the breakpoint column and before the lightbulb and fold columns. DOM: a `button` per marked line holding a `span` masked with `iconAsset("play")` (the fold chevrons' recipe, ~1560) — an SVG glyph, not a text character — coloured by status: none `rgb(var(--c-fg) / .5)`, pass `rgb(var(--c-success))`, fail `rgb(var(--c-danger))`, skip `rgb(var(--c-fg) / .35)`, new `rgb(var(--c-accent))`, `aria-label` "Run test on line N". Skia: a filled right-pointing triangle path in `this.colorFor?.({ token, opacity })` of the same tokens, pushed onto `#gutterTargets` as `{ type: "gutter", kind: "test", offset, bounds }`. Test marks are a state value redrawn from each push (Wrench recomputes them from the outline on every edit), so they need no `EditorLineMarkers` kind.

- [ ] **Step 1: Failing tests**

Append to `sdk/gui/internal/editor-line-markers.test.ts` (it already builds a `TextEditingSession` with code constraints):
```ts
test("a test-mark gutter press is an intent only on a marked line", () => {
  const codeState = new CodeEditor()
    .doc("one\ntwo\nthree")
    .testMarks([{ line: 2, status: "fail" }]).state.content.codeEditor!;
  const session = new TextEditingSession(codeState.document);
  const constraints = { code: true, codeState };
  const bounds = { left: 1, top: 2, right: 17, bottom: 22 };
  expect(
    session.apply({ input: { type: "gutter", kind: "test", offset: 5, bounds } }, false, constraints)
      .intent,
  ).toEqual({ type: "test", line: 2, bounds });
  expect(
    session.apply({ input: { type: "gutter", kind: "test", offset: 0, bounds } }, false, constraints)
      .intent,
  ).toBeNull();
  // No column: nothing is a test press.
  const plain = new CodeEditor().doc("one\ntwo").state.content.codeEditor!;
  expect(
    session.apply(
      { input: { type: "gutter", kind: "test", offset: 5, bounds } },
      false,
      { code: true, codeState: plain },
    ).intent,
  ).toBeNull();
  session.dispose();
});
```
Append to `sdk/gui/internal/widgets/code-editor.test.ts` (beside "CodeEditor reports gutter clicks without changing its breakpoints"):
```ts
test("CodeEditor test marks are a closed retained value; a click reports the line and bounds", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { testMarks: null } } },
  });
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor().testMarks([{ line: 3, status: "fail" }]);
  expect(editor.snapshot()).toMatchObject({
    state: { content: { codeEditor: { testMarks: [{ line: 3, status: "fail" }] } } },
  });
  const seen: [number, CodeEditorBounds][] = [];
  editor.onTestMarkClick((line, bounds) => void seen.push([line, bounds]));
  editor.mount(renderer, "wrench");
  const bounds = { left: 0, top: 0, right: 16, bottom: 20 };
  renderer.emit({ type: "code-editor-test-mark", id: editor.id, line: 3, bounds });
  expect(seen).toEqual([[3, bounds]]);
  expect(editor.testMarks(null).snapshot()).toMatchObject({
    state: { content: { codeEditor: { testMarks: null } } },
  });
});
```
(add `import type { CodeEditorBounds } from "../../../platform/renderer/code-editor-contract.ts";` — the type `onCodeActionClick` already takes.)

- [ ] **Step 2: Run** — `bun test sdk/gui/internal/editor-line-markers.test.ts sdk/gui/internal/widgets/code-editor.test.ts` → FAIL (`testMarks` is not a function).
- [ ] **Step 3: Implement** the contract, session, widget and kernel pieces above, then both renderers: in each, the gutter width adds `(testMarks !== null ? 16 : 0)` wherever it adds the breakpoint column's 16 (DOM ~1152 and ~1440; Skia ~153 and ~1238), and the per-line helper gains the `"test"` kind (DOM `button("test", …)` with the masked `play` span; Skia `control("test", …)` drawing the triangle), placed at the breakpoint column's right edge.
- [ ] **Step 4: Run** — the two test files → PASS; `bun test sdk/gui/internal/text-editing.test.ts sdk/platform/renderer/skia-editor-paragraphs.test.ts` (unchanged behaviour); `bun run typecheck` (production `sdk/gui` compiles without `lib.dom`). In the browser (Task 3.3 Step 2) check the ▶ column under both renderers: the default DOM desktop and `?renderer=skia`.
- [ ] **Step 5: Commit** — `git add sdk/platform/renderer/code-editor-contract.ts sdk/platform/renderer/editing-contract.ts sdk/gui/internal/text-editing.ts sdk/gui/internal/widgets/code-editor.ts sdk/gui/internal/widgets/code-editor.test.ts sdk/gui/internal/editor-line-markers.test.ts sdk/gui/widget-kernel.ts sdk/platform/renderer/types.ts sdk/platform/renderer/dom/code-editor.ts sdk/platform/renderer/skia-editor.ts && git commit -m "feat(toolkit): CodeEditor.testMarks — a run gutter with per-line status (DOM and Skia)"` (add `sdk/platform/renderer/dom/dom-renderer.ts` if Step 3 touched it).

### Task 3.3: The Tests panel — results table, per-test detail, gutter ▶, Rerun Failed, Stop

**Files:**
- Create: `apps/wrench/tests-view.ts`
- Modify: `apps/wrench/view.ts` (panel `tests` beside `problems` in `WRENCH_DEFAULT_LAYOUT`'s bottom group and the `closePanel` list; `WrenchViewOptions` gains `tests: TestsModel`, `onRunTests(filter?)`, `onDebugTest(filter)`, `onStopTests()`, `onTestsOnSave(on)`, `testsOnSave: ReadSignal<boolean>`), `apps/wrench/code-view.ts` (`CodeSource.testMarks?`, `onTestMark?`), `apps/wrench/index.ts` (model owned per entry; `runProjectTests` feeds it; Output lines stay), `sdk/wren/runtime/testing/runner.test.ts` (program output attribution)

**Interfaces:**
- Produces: `createTestsView(opts: { model: TestsModel; onRunAll(): void; onRerunFailed(): void; onStop(): void; onRunRow(row: TestRow): void; onDebugRow(row: TestRow): void; onGoTo(file: string, line: number): void; menu: Menu }): { root: Widget }`. Layout, all toolkit widgets:
  - a `Toolbar`: `Button.look("tool")` Run All `play` / Rerun Failed `reload` / Stop `stop` (each `bindEnabled` on the phase), a `Spacer`, a `SearchField` bound to `model.filter`;
  - a `SplitView` (`persistKey: "wrench.tests.split"`, ratio, the detail pane collapsible) with:
    - **left — a `DataTable`** (`persist("wrench.tests.table")`, sortable columns): Status (an `Icon` cell: `check` pass, `close` fail, `minus` skip, `plus` new-snapshot, `clock` pending; sort key severity fail < new < pending < pass < skip), Test (`path.join(" › ")`, or the file name for a file-level row), File (`fileName`), Time (`12 ms`, sort key ms). Rows are `model.rows` mapped to `DataTableRow`s with `selected: row.id === model.selected`; `onRowClick` selects, `onRowDblClick` → `onGoTo(file, failure line ?? test line)`, `onRowContextMenu` → a menu: Run, Debug, Go to Test. `empty("No tests yet. Run Tests (Ctrl+;) runs every test file.")`;
    - **right — the selected row's detail**, a column: a header `Text` (the test's path, its status and time); for a failure, its message in a `Text` with `.style("codeBlock")` and `expected`/`actual` as `FormRow`s plus a `Go to line N` link button; then a read-only `Console` (no prompt) titled Output whose entries are the row's `result.output` (`stdout` for test lines, `info` for program lines, prefixed `program: `), cleared and refilled when the selection changes. A row with no result shows "Not run yet."; no selection shows `EmptyState("Select a test to see its output.")`. PR 4 adds the snapshot view to this pane (Task 4.5).
  - a `StatusBar` with `model.summary` and, while `phase === "waiting"`, "Waiting for another project's tests…".

- [ ] **Step 1: Failing runner test for program output** (append to `runner.test.ts`, over a one-form project whose `go_Click` prints `"clicked"`, built and wired as in Task 2.2's fixture)
```ts
  test("a form test's result carries the program's output too", async () => {
    const results = await runWren(printingProject(), String.raw`import "wren-testie/testie" for Testie
import "system/testing" for TestRun
Testie.test("P") {|it| it.test("click") {
  System.print("before")
  TestRun.start().click("go")
} }
`);
    expect(results[0]!.output).toEqual([
      { source: "test", text: "before" },
      { source: "program", text: "clicked" },
    ]);
  }, 20000);
```
- [ ] **Step 2:** Write `tests-view.ts` and register the panel beside `problems` (~view.ts:4761): `.panel({ id: "tests", title: "Tests", icon: "check-double", minWidth: 320, content: testsView.root, menu: testsMenu })`, with `testsMenu = new Menu().replaceItems([new Menu("Run tests on save").indicator("check").bindChecked(opts.testsOnSave).onClick(() => opts.onTestsOnSave(!opts.testsOnSave.get()))])`. Add `"tests"` after `"problems"` in the default layout's bottom `dockTabs([...])` and in the list it closes (view.ts:409-447). Run Tests shows and activates the panel (as Run errors do for Output).
- Gutter: `buildCode(unit)` for a test unit passes `testMarks: computed(() => opts.tests.marks.get().get(unit) ?? testOutline(code).map((m) => ({ line: m.line, status: "none" })))`; `onTestMark(line, bounds)` opens a menu (Run, Debug) for the most specific outline mark on that line.
- Failures also become editor marks: index.ts keeps `entry.testDiagnostics: Map<unit, CodeEditorDiagnostic[]>` from results, merged into `setDiagnostics` the way `combinedMarks` (index.ts:188) merges run marks, cleared on the next `begin`.
- `runProjectTests` calls `model.begin(files with outlines, filter)`, `model.result` per result, `model.finish(summary)`; `onWaiting` → `model.waiting()`; Rerun Failed runs `model.failed.get()` sequentially; Stop → `entry.testRun?.stop()`.

- [ ] **Step 3: Browser verification (agent-browser)** — a project with a passing test that prints two lines, a failing test, a skipped test and a form test whose program prints: Run Tests shows the panel; the table lists four rows with status icons and times; sorting by Status puts the failure first; clicking the passing row shows its two printed lines in the detail Console; clicking the failure shows message, expected/actual and Go to line, and double-click opens the Code tab at the failing line with a squiggle; the form test's row shows `program: …` lines; the gutter shows ▶ per test line tinted by status; ▶ → Run runs just that test. Screenshots: `$TMPDIR/pr3-panel.png` (failure selected), `$TMPDIR/pr3-output.png` (passing row's output), `$TMPDIR/pr3-gutter.png`.

- [ ] **Step 4:** `bun run typecheck`; `bun test sdk/wren/runtime/testing/runner.test.ts apps/wrench/tests-model.test.ts apps/wrench/view.test.ts`. **Step 5:** `git add apps/wrench/tests-view.ts apps/wrench/view.ts apps/wrench/code-view.ts apps/wrench/index.ts sdk/wren/runtime/testing/runner.test.ts && git commit -m "feat(wrench): Tests panel — results table, per-test output, gutter ▶, Rerun Failed, Stop"`.

### Task 3.4: Debug Test

**Files:**
- Modify: `sdk/wren/runtime/testing/runner.ts` (`debug` option), `apps/wrench/index.ts` (`debugProjectTest(entry, filter)`), `apps/wrench/view.ts` (the debugger panels follow `entry.pause` as they do for a Run)
- Test: `sdk/wren/runtime/testing/runner.test.ts`

**Interfaces:**
- Produces: `RunTestsOptions.debug?: { breakpoints: ReadonlyMap<string, readonly number[]>; onPause(pause: WrenDebugPause & { file: string }): void }` and `export function testPause(p: WrenDebugPause, file: string): RunPause` (runner.ts: the `RunPause`/`RunFrame` shapes of `sdk/wren/runtime/runtime.ts:342/371` — a non-library frame is `{ unit: file, line: f.line }` because the test file is the VM's user source, a library frame (stdlib, prelude, the project compiled as library lines, testie) is `{ unit: null, library: true }`; `globals` is the pause's own. `runtime.ts`'s `toRunPause` is a closure inside `startRun` and maps project lines, so it cannot be reused) → the test VM is created with `debug: { stopOnErrors: true, onPause }` and `vm.debugger.setBreakpoints(lines of that file)` right after creation; `TestRunHandle.debug: { resume(action); breakNow(); setBreakpoints(byUnit); evaluate(source, frame); children(ref); paused(): WrenDebugPause | null } | null`.

- [ ] **Step 1: Failing runner test**
```ts
  test("with debug, a breakpoint in the test file stops the test; resume finishes it", async () => {
    const pauses: number[] = [];
    let handle!: ReturnType<typeof runTests>;
    handle = runTests({
      project: withScore(),
      files: [{ id: "t_1", name: "T", code: `import "wren-testie/testie" for Testie, Expect
Testie.test("A") {|it|
  it.test("one") {
    var x = Score.clear(1)
    Expect.value(x).toEqual(100)
  }
}
` }],
      onResult: () => {},
      debug: { breakpoints: new Map([["t_1", [5]]]), onPause: (p) => { pauses.push(p.line); handle.debug!.resume("continue"); } },
    });
    const summary = await handle.done;
    expect(pauses).toEqual([5]);
    expect(summary.passed).toBe(1);
  }, 10000);
```
- [ ] **Step 2: Run** → FAIL. **Step 3:** Implement: pass `debug` through `createVM`; interpret `TestieHost_.run_` with `{ library: true, debug: true }` when debugging (library glue stops only in the caller's program it calls — the test file); the per-test timer must not fire while paused (`watchdog.debugPaused` is handled by the worker client; the runner clears its own timer on `onPause` and re-arms on resume). **Step 4:** Run → PASS.
- [ ] **Step 5: Wrench wiring** — `debugProjectTest(entry, filter)` = `runProjectTests(entry, filter, { debug: true })`: `breakpoints: entry.breakpoints.lines.get()` (the same `BreakpointStore`, keyed by unit id, so a test file's F9 marks are already there), `onPause: (p) => entry.pause.set(testPause(p, p.file))`, and `entry.pause.set(null)` when the run ends; the view's `debug.*` options in index.ts (~line 849) route through `runDebug` (~line 802), which becomes `() => entryOf()?.testRun?.debug ?? entryOf()?.run?.debug ?? null` — `TestRunHandle.debug` implements the subset of `RunDebug` (runtime.ts:385) they call (`resume`, `evaluate`, `children`, `setBreakpoints`; `breakNow`/`runToCursor`/`setNextStatement` report "not available while debugging a test" in Output). Locals and Call Stack read `RunPause.frames`/`globals` as for a Run; #1650's `inspectGlobals()` is an idle-VM read for Buzz and Scribe and plays no part here; the gutter menu's **Debug** row and a Tests-panel row context menu "Debug" call it. Browser check: F9 on a test line, gutter ▶ Debug → Locals shows `x`, F5 continues, the result lands. Screenshot `$TMPDIR/pr3-debug.png`.
- [ ] **Step 6:** `git add sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts apps/wrench/index.ts apps/wrench/view.ts && git commit -m "feat(wrench): Debug Test runs one test under the debugger in the test worker"`.

### Task 3.5: Run tests on save (per project)

**Files:**
- Modify: `apps/wrench/settings.ts` (pure: the key and the record's shape, beside `SETTINGS_KEY`), `apps/wrench/settings.test.ts`, `apps/wrench/index.ts` (read/write through `storage` from `sdk/system/prefs/app-state.ts`, as `loadSettings`/`saveSettings` do at index.ts:250/317 — an app may not import `sdk/platform/storage.ts`; run after Save Now)

- [ ] **Step 1: Failing test** (append to `settings.test.ts`, adding `TESTS_ON_SAVE_KEY`, `parseTestsOnSave`, `testsOnSave`, `withTestsOnSave` to its `./settings.ts` import):
```ts
test("tests-on-save is a per-project record: inode → boolean, off by default", () => {
  expect(TESTS_ON_SAVE_KEY).toBe("yore.wrench.testsOnSave");
  expect(testsOnSave(parseTestsOnSave(null), "i_1")).toBe(false);
  const on = withTestsOnSave(parseTestsOnSave("{}"), "i_1", true);
  expect(testsOnSave(on, "i_1")).toBe(true);
  expect(testsOnSave(on, "i_2")).toBe(false);
  expect(parseTestsOnSave(JSON.stringify(withTestsOnSave(on, "i_1", false)))).toEqual({});
  // Anything that is not a record of booleans reads as nothing on.
  expect(parseTestsOnSave('{"i_1": "yes"}')).toEqual({});
  expect(parseTestsOnSave("not json")).toEqual({});
});
```
- [ ] **Step 2: Implement** — `settings.ts`: `export const TESTS_ON_SAVE_KEY = "yore.wrench.testsOnSave"`, `parseTestsOnSave(raw: string | null): Readonly<Record<string, true>>`, `testsOnSave(map, inode): boolean`, `withTestsOnSave(map, inode, on)` (drops the key when off). `index.ts`: `const testsOnSaveMap = () => parseTestsOnSave(storage.get(TESTS_ON_SAVE_KEY))`; the view's `testsOnSave` signal is per entry, seeded from `testsOnSave(testsOnSaveMap(), entry.id)`; `onTestsOnSave(on)` writes `storage.set(TESTS_ON_SAVE_KEY, JSON.stringify(withTestsOnSave(testsOnSaveMap(), entry.id, on)))` and sets the signal. "Save" here is Save Now (`saveNow`, index.ts:2058 — autosave is continuous, so running tests on every autosave would run them per keystroke pause): after its `flushSave`/checkpoint, `if (testsOnSave(testsOnSaveMap(), entry.id)) void runProjectTests(entry)`.
- [ ] **Step 3:** `bun test apps/wrench/settings.test.ts` → PASS.
- [ ] **Step 4:** `git add apps/wrench/settings.ts apps/wrench/settings.test.ts apps/wrench/index.ts && git commit -m "feat(wrench): Run tests on save (per project, Tests panel menu)"`.

### PR 3 gates and PR

- [ ] `bun run lint && bun run format:check && bun run typecheck`
- [ ] `bun test apps/wrench/tests-model.test.ts apps/wrench/settings.test.ts apps/wrench/view.test.ts sdk/gui/internal/widgets/code-editor.test.ts sdk/gui/internal/editor-line-markers.test.ts sdk/gui/internal/text-editing.test.ts sdk/wren/runtime/testing apps/toolbar-rule.test.ts` (the toolbar rule lives at `apps/toolbar-rule.test.ts`: the Tests panel's Run All / Rerun Failed / Stop are tools, none of its banned commands)
- [ ] agent-browser: write a passing and a failing test, Run All, click through to the failure, Debug one, flip Run tests on save and save. Screenshots `pr3-panel.png`, `pr3-gutter.png`, `pr3-debug.png`.
- [ ] `git push -u origin wrench-testing-3`; `gh pr create --base main --title "feat(wrench): Tests panel, gutter ▶, Debug Test, run on save" --attach … ×3`; body notes deviation 1's Debug Test consequence.

---

# PR 4 — `TestFrame` queries, `Snapshot` + review

Branch: `git checkout -b wrench-testing-4 wrench-testing-3`.

### Task 4.1: Replay recorded Painter commands onto any drawing backend

**Files:**
- Modify: `sdk/platform/drawing/recording-surface.ts` (export `replayCommands`)
- Test: `sdk/platform/drawing/recording-surface.test.ts`

**Interfaces:**
- Produces: `export function replayCommands(backend: DrawingBackend, commands: readonly PainterCommand[]): void` — one backend call per command, in order (the inverse of what `RecordingSurface` records; `replayPicture` is the `PictureCommand` twin).

- [ ] **Step 1: Failing test** — create `sdk/platform/drawing/recording-surface.test.ts` (none exists yet). A `RecordingSurface`'s `begin(frame)` IS a `DrawingBackend`, so the test needs no Painter (and no `sdk/gui` import from this platform test):
```ts
import { expect, test } from "bun:test";
import { RecordingSurface, replayCommands } from "./recording-surface.ts";
import type { PaintSpec } from "./surfaces.ts";

const paint = (color: string): PaintSpec => ({
  color, alpha: 1, mode: "fill", strokeWidth: 1, cap: "butt", join: "miter", miter: 4,
  antialias: true, blend: "sourceOver", shader: null, pathEffect: null, maskFilter: null, imageFilter: null,
});

test("replaying a recorded frame onto a backend makes the same calls in order", () => {
  const first = new RecordingSurface();
  const a = first.begin(1);
  a.clear("window");
  a.save();
  a.translate(1, 2);
  a.drawRect(10, 20, 8, 8, paint("accent"));
  a.drawCircle(5, 5, 3, paint("#102030"));
  a.drawText("hi", 4, 90, paint("text"), { name: "", size: 16, bold: false, italic: false, underline: false });
  a.clipRect(0, 0, 20, 20, false);
  a.restore();
  const recorded = first.end(1);
  const second = new RecordingSurface();
  replayCommands(second.begin(1), recorded);
  expect(second.end(1)).toEqual(recorded);
});

test("a recorded drawImage keeps only its byte count, so replay skips it", () => {
  const first = new RecordingSurface();
  first.begin(1).drawImage(new Uint8Array([1, 2, 3]), 0, 0, 4, 4, null);
  const second = new RecordingSurface();
  replayCommands(second.begin(1), first.end(1));
  expect(second.end(1)).toEqual([]);
});
```
(`PaintSpec` and `FontSpec` are `surfaces.ts`'s full records; a theme colour travels as its token text, as `test-painter.test.ts` sees `paint: { color: "accent" }` recorded.) **Step 2:** `bun test sdk/platform/drawing/recording-surface.test.ts` → FAIL (`replayCommands` is not exported). **Step 3:** Implement a `switch (c.op)` over every `PainterCommand` variant, calling the backend method `RecordingSurface`'s constructor maps it from (`drawRoundRect` → `drawRRect`, `clipRoundRect` → `clipRRect`, `concat` spreads `matrix`); `drawImage` records `bytes: image.byteLength` rather than the image, so replay skips it (a snapshot of a canvas that draws images leaves them out — said in Help); the compiler's exhaustiveness check over `never` catches a missed variant. **Step 4:** PASS. **Step 5:** `git add sdk/platform/drawing/recording-surface.ts sdk/platform/drawing/recording-surface.test.ts && git commit -m "feat(drawing): replayCommands — play a recorded frame onto a backend"`.

### Task 4.2: Rasterise a frame to RGBA and PNG (CanvasKit, in a worker on the page)

**Files:**
- Create: `sdk/platform/drawing/raster.ts` (client), `sdk/platform/drawing/raster-worker.ts` (module worker), `sdk/platform/drawing/raster-core.ts` (the CanvasKit work, shared by the worker and the bun path)
- Test: `sdk/platform/drawing/raster.test.ts`

**Interfaces:**
- Produces (`raster.ts`):
```ts
export interface RasterImage { readonly width: number; readonly height: number; readonly rgba: Uint8Array }
export interface Rasterizer {
  rasterize(commands: readonly PainterCommand[], size: { width: number; height: number }, scheme: "light" | "dark"): Promise<RasterImage>;
  encodePng(image: RasterImage): Promise<Uint8Array>;
  decodePng(png: Uint8Array): Promise<RasterImage>;
  dispose(): void;
}
/** On the page: a module worker owning CanvasKit (workers rule). Under bun (`typeof document === "undefined"`): CanvasKit in-process, as canvaskit-surface.test.ts loads it. */
export function createRasterizer(): Rasterizer;
export function diffImages(a: RasterImage, b: RasterImage): { differing: number; diff: RasterImage } | null;   // null when sizes differ; pure
```
`raster-core.ts`: `rasterizeWith(kit, …)` builds a `KitSurface(kit, (w, h) => kit.MakeSurface(w, h), { width, height, density: 1 }, { colorScheme: scheme, palette: themePalette(scheme) }, new Map())`, registers it under a fresh id, `replayCommands(surface, commands)` through `drawingBackend(id, frame)`, `flush()`, `snapshot()`; `encodePng` = `kit.MakeImage({ width, height, colorType: RGBA_8888, alphaType: Unpremul, colorSpace: SRGB }, rgba, width * 4).encodeToBytes(kit.ImageFormat.PNG)`; `decodePng` = `kit.MakeImageFromEncoded(bytes).readPixels(0, 0, …)`. The worker protocol: `{ id, op: "rasterize"|"encode"|"decode", … }` → `{ id, result }` with transferables, death handling per `.claude/rules/workers.md`.

- [ ] **Step 1: Failing test** (bun path): rasterise `[clear window, drawRect(2,2,4,4, accent)]` at 10×10 light → `rgba` at (1,1) is the light window colour and at (4,4) the accent (`themePalette("light").accent.rgb`); `encodePng` → bytes start `89 50 4E 47`; `decodePng(encodePng(img))` equals `img`; `diffImages` of two images differing in one pixel reports `differing: 1` and a diff image red there, transparent elsewhere. **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS (`bun test sdk/platform/drawing/raster.test.ts`). **Step 5:** `git add sdk/platform/drawing/raster.ts sdk/platform/drawing/raster-worker.ts sdk/platform/drawing/raster-core.ts sdk/platform/drawing/raster.test.ts && git commit -m "feat(drawing): rasterise recorded frames to RGBA/PNG (CanvasKit in a worker)"`.

### Task 4.3: `TestFrame` queries (pure) and `TestForm.paint`

**Files:**
- Create: `sdk/wren/runtime/testing/frame.ts`
- Test: `sdk/wren/runtime/testing/frame.test.ts`
- Modify: `sdk/system/testing/internal/host.ts` (`FormDriver.paint(name): Promise<FrameData>`; `FrameData = { commands: PainterCommand[]; width; height; pixel(x, y): Promise<[r,g,b,a]> }`), `sdk/system/testing.ts` (`TestFrame` class: `commands: JsonValue` (`@wren-type List(of Map)`), `rects`, `circles`, `texts`, `lines` getters returning lists of NAMED interfaces — `FrameRect`, `FrameCircle`, `FrameText`, `FrameLine`, exported from `testing.ts` (the generator refuses an anonymous object type, and an interface a member returns crosses as a value class, so Wren reads `f.rects[0].x`, not `["x"]`) — and `paths: number`, `textAt(x, y): string | null`, `pixel(x, y): Promise<number[]>` (`[r, g, b, a]`), `size: FrameSize` (`{ width; height }`, named likewise); `TestForm.paint(name): Promise<TestFrame>`), `sdk/wren/runtime/testing/form-driver.ts` (`paint` → `host.paint(name)` + the rasterizer for `pixel`), regenerate bindings

**Interfaces:**
- Produces (`frame.ts`): `frameQueries(commands)` → `{ rects: { x; y; width; height; color: string | null; stroke: boolean }[]; circles: { x; y; radius; color }[]; texts: { text; x; y; size: number; color }[]; lines: { x0; y0; x1; y1; color }[]; paths: number; textAt(x, y): string | null }` where `color` is the PaintSpec's colour text (`paint.color` as recorded) and `textAt` uses RecordingSurface's metric (half the font size per character wide, four fifths tall above the baseline).

- [ ] **Step 1: Failing test** over a hand-built `PainterCommand[]` (one `drawRect`, one `drawRoundRect`, one `drawCircle`, one `drawText` of "hi" at (10, 20) size 16, one `drawLine`, two `drawPath`): `rects` has 2 entries, `texts[0]` is `{ text: "hi", x: 10, y: 20, size: 16 }`, `textAt(12, 15)` → `"hi"`, `textAt(12, 25)` → `null`, `paths` → 2. **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** `program-host.ts`: the host's internal `paintFrame(name, size)` (test-run.ts:1430 before the move) already computes the painter's width and height; make it return `{ commands, width, height }`, keep `paint(name)` / `frame(name, elapsed)` returning `.commands` (their callers are unchanged), and expose `paintSized(name): Promise<{ commands; width; height }>` on `ProgramHost`. `form-driver.ts`: `paint(name)` → `const frame = await host.paintSized(resolve(name))` then `{ ...frame, pixel: async (x, y) => { const img = await rasterizer.rasterize(frame.commands, frame, "light"); const i = (y * img.width + x) * 4; return [...img.rgba.subarray(i, i + 4)]; } }` with one `createRasterizer()` per runner, disposed with it. `testing.ts`'s `TestFrame` wraps `FrameData` with `frameQueries`. Regenerate: `bun run build:wren-bindings`; `--explain TestFrame`.
- [ ] **Step 6:** Runner end-to-end (append to `runner.test.ts`, project = test-painter.test.ts's `project(GAME)` — a 200×100 Canvas `canvas1` — passed through `wireByName`, as that file does, since `GAME` names its handlers `canvas1_Paint`/`Form_Load`): a Wren test `var f = TestRun.start().paint("canvas1"); Expect.value(f.rects.count).toEqual(1); Expect.value(f.rects[0].x).toEqual(10); Expect.value(f.textAt(5, 88)).toEqual("size 200x100"); Expect.value(f.pixel(0, 0).count).toEqual(4)` passes.
- [ ] **Step 7:** `bun test sdk/wren/runtime/testing/frame.test.ts sdk/wren/runtime/testing/runner.test.ts sdk/wren/runtime/test-painter.test.ts apps/help/wren-examples.test.ts`; `git add sdk/wren/runtime/testing/frame.ts sdk/wren/runtime/testing/frame.test.ts sdk/wren/runtime/testing/form-driver.ts sdk/wren/runtime/testing/program-host.ts sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts sdk/system/testing.ts sdk/system/testing/internal/host.ts sdk/wren/generated docs/wren/SIGNATURES.md docs/wren/declarations && git commit -m "feat(system): TestFrame — query what a Canvas drew in a test (TestForm.paint)"`.

### Task 4.4: `Snapshot.of(frame|form).matches(name)` — compare, write new, report for review

**Files:**
- Create: `sdk/wren/runtime/testing/snapshots.ts`
- Test: `sdk/wren/runtime/testing/snapshots.test.ts`
- Modify: `sdk/wren/runtime/project-model.ts` (`isResourceName`), `apps/wrench/project-store.ts` + test (`addResource` accepts `snapshots/…`), `scripts/check-public-imports.mjs` (PUBLIC_WREN), `protocol.ts` (`TestFailure.snapshot?: { name: string; expected: SnapshotImage | null; actual: SnapshotImage; diff: SnapshotImage | null; differing: number }` with `SnapshotImage = { width: number; height: number; rgba: Uint8Array; png: Uint8Array }` — decoded by the runner's rasterizer, because the IDE may not import `sdk/platform/` (Task 4.5's viewer needs the pixels); the runner runs on the page, so results carry them in memory; `TestResult.status "new-snapshot"` already exists), `runner.ts` (`snapshots?: SnapshotStore` option; `context.snapshot(...)`), `host.ts` (`TestingContext.snapshot(target: FrameData | FormDriver, name): Promise<"match" | "new" | "different">`), `testing.ts` (`Snapshot` static `of(frame: TestFrame): SnapshotMatch`, `of(form: TestForm)` → one TS method `of(target: TestFrame | TestForm)` — a union of two handle classes is a `oneOf` ✓; `SnapshotMatch.matches(name): Promise<void>` aborts on a difference with the message `Snapshot "<name>" differs (N pixels) — review it in the Tests panel.` and records `new`), regenerate

**Interfaces:**
- Produces (`snapshots.ts`):
```ts
export interface SnapshotStore {           // the IDE: the project's resources; bun tests: a Map
  read(name: string): Promise<Uint8Array | null>;      // resource `snapshots/<name>.png`
  write(name: string, png: Uint8Array): Promise<void>; // a NEW snapshot only; a difference is never written
}
export const SNAPSHOT_PREFIX = "snapshots/";
export function snapshotResourceName(name: string): string;   // `snapshots/${checkSnapshotName(name)}.png`
export function checkSnapshotName(name: string): string;    // throws on "", "/", "\\", "..", control chars; returns name
export function pngDataUrl(png: Uint8Array): string;        // `data:image/png;base64,…` for Image.source (pure)
export async function matchSnapshot(store: SnapshotStore, raster: Rasterizer, name: string, image: RasterImage): Promise<{ status: "match" | "new" | "different"; differing?: number; expected?: Uint8Array; actual?: Uint8Array; diff?: Uint8Array }>
```
`matchSnapshot`: `const stored = await store.read(name)`; none → `store.write(name, png)` → `new`; else decode, `diffImages`; identical → `match`; different (or size mismatch) → `different` with `expected` (the stored PNG), `actual` (the new one) and `diff` (null on a size mismatch), nothing written.

- [ ] **Step 1: Failing tests** — in-memory store (a `Map<string, Uint8Array>`): first call → `new` and the map holds the PNG; same image → `match`; a changed pixel → `different` with `differing: 1`, the three PNGs returned and the map unchanged; `snapshotResourceName("empty board")` → `snapshots/empty board.png`; `checkSnapshotName("../x")`, `("a/b")`, `("")` throw `Snapshot names are file names: "…" is not one.` (Review Focus 5); `pngDataUrl(new Uint8Array([137, 80]))` → `data:image/png;base64,iVA=`. **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Runner: `RunTestsOptions.snapshots?: SnapshotStore` (when absent, `Snapshot` aborts `Snapshots need a project to keep them in.`). The context's `snapshot(target, name)`: a `FrameData` → rasterise at 1× light; a `FormDriver` → `host.formSnapshot(formName)`: the form's size as canvas, `clear(window)`, then each drawn control's picture replayed inside `save/translate(x, y)/clipRect/restore` at the control's rect (add `formSnapshot` to `program-host.ts`): a Canvas with a Paint handler contributes `paintSized`'s commands (via `replayCommands`), and every other control whose widget holds a Canvas showing a retained picture (a `Shape`'s figure — the search `picture(name)` already does over the widget tree) contributes that `PictureCommand[]` (via `replayPicture`, `surfaces.ts:326`) onto the same backend. PictureBox no longer exists. Outcome `new` → the test's result status is `new-snapshot` (the runner marks the current test `new` unless it later fails); `different` → abort with the message above and `failure.snapshot` set from what `matchSnapshot` returned.
- [ ] **Step 6:** Store first (deviation 13, OPEN): `project-model.ts` exports its `resourceName` rule as `isResourceName(name)`, and `ProjectStore.addResource` (project-store.ts:869-883) replaces its own plain-file-name check (`/[\\/]/.test(name)` → "Choose a plain resource file name.") with `!isResourceName(name)` and the control-character check, so `snapshots/opening.png` is accepted exactly as `parseProjectResources` accepts it; `project-store.test.ts` gains: `addResource("snapshots/a.png", bytes)` → `null` and the resource exists; `addResource("../a.png", bytes)` and `("a\\b.png")` still refuse. Then Wrench: `index.ts` builds the `SnapshotStore` over the project's resources — `read: async (n) => projectResource(entry.store.snapshot(), snapshotResourceName(n))` (`projectResource`, `sdk/wren/runtime/project-model.ts`), `write: async (n, png) => { const refused = entry.store.addResource(snapshotResourceName(n), png); if (refused) throw new Error(refused); }` (a refusal — read-only peer, a Start in progress — fails the test with its message). A new snapshot is therefore a project edit, saved with the project (resource edits keep no undo step, as Add Resource keeps none). Add `"runtime/testing/snapshots"` to PUBLIC_WREN (`scripts/check-public-imports.mjs`). The review UI is Task 4.5's `ImageDiffView` in the Tests panel's detail pane; this task supplies its data and the Accept/Reject operations: **Accept** = `entry.store.setResource(snapshotResourceName(name), actual.png)`, mark the row `pass`; **Reject** = drop the result's images; for a `new-snapshot` result Accept is a no-op (already added) and Reject = `entry.store.removeResource(snapshotResourceName(name))`. Toolbar **Accept All** applies Accept to every `different`/`new` result of the run. The snapshot resources also appear under the Explorer's existing Resources folder. Regenerate bindings.
- [ ] **Step 7:** `bun test sdk/wren/runtime/testing/snapshots.test.ts sdk/wren/runtime/testing/runner.test.ts` (+ an end-to-end: a Wren test with `Snapshot.of(form.paint("canvas1")).matches("empty board")` is `new-snapshot` on the first run and `pass` on the second, against an in-memory store); (the browser check of the review UI is Task 4.5's).
- [ ] **Step 8:** `git add sdk/wren/runtime/testing/snapshots.ts sdk/wren/runtime/testing/snapshots.test.ts sdk/wren/runtime/testing/protocol.ts sdk/wren/runtime/testing/runner.ts sdk/wren/runtime/testing/runner.test.ts sdk/wren/runtime/testing/program-host.ts sdk/system/testing.ts sdk/system/testing/internal/host.ts sdk/wren/generated docs/wren/SIGNATURES.md docs/wren/declarations sdk/wren/runtime/project-model.ts apps/wrench/project-store.ts apps/wrench/project-store.test.ts scripts/check-public-imports.mjs apps/wrench/tests-view.ts apps/wrench/index.ts && git commit -m "feat(wrench): picture snapshots — Snapshot.of(…).matches(name) with review (Accept / Reject)"`.

### Task 4.5: `ImageDiffView` — the graphical snapshot review

A failed snapshot is reviewed by looking at it (owner's direction, 2026-10-14): side by side, the changed pixels, an onion skin, a swipe, and a pixel-level zoom with a readout. The widget is reusable — Version History's image preview is the next caller — so it is a toolkit widget, exported (like `HistoryPanel` from `sdk/gui/document-history.ts`) from a public module that is not a Wren service, so it does not become a Wrench Toolbox control.

**Files:**
- Create: `sdk/gui/internal/image-diff-model.ts` (pure: modes, regions, pixel lookup), `sdk/gui/internal/image-diff-model.test.ts`, `sdk/gui/internal/widgets/image-diff-view.ts`, `sdk/gui/internal/widgets/image-diff-view.test.ts`, `sdk/gui/image-diff.ts` (the public export)
- Modify: `apps/wrench/tests-view.ts` (the detail pane shows the viewer for snapshot results), `apps/wrench/index.ts` (Accept / Reject / Accept All wired to Task 4.4's operations)

**Interfaces:**
- Produces (`image-diff-model.ts`):
```ts
export type ImageDiffMode = "side" | "difference" | "onion" | "swipe" | "zoom";
export interface DiffImage { readonly width: number; readonly height: number; readonly rgba: Uint8Array; readonly png: Uint8Array }
export interface ImageDiffValue {
  readonly expected: DiffImage | null;     // null: a new snapshot (nothing stored yet)
  readonly actual: DiffImage;
  readonly diff: DiffImage | null;         // null: sizes differ, or nothing to compare
  readonly differing: number;
}
export interface Region { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** The changed areas, merged from a `cell`-pixel grid over the diff image's
 *  non-transparent pixels, top-to-bottom then left-to-right. */
export function changedRegions(diff: DiffImage, cell?: number): Region[];      // cell defaults to 16
/** [r, g, b, a] at (x, y), or null outside the image. */
export function pixelAt(image: DiffImage, x: number, y: number): readonly [number, number, number, number] | null;
/** "Expected 320×320, actual 320×300" when the sizes differ, else null. */
export function sizeMismatch(value: ImageDiffValue): string | null;
export const ZOOM_STEPS: readonly number[];   // [1, 2, 4, 8, 16]
```
- Produces (`ImageDiffView`, a `Box` subclass): `value(v: ImageDiffValue | null)` / `bindValue(signal)`; `mode(m)` / `getMode()` (default `"side"`, `"difference"` when `expected` is null is not offered — a new snapshot shows the actual image only); `onAccept(fn)`, `onReject(fn)`; `acceptLabel(text)` (the panel passes "Accept" or "Keep"). Built from toolkit widgets only:
  - a header row: the `differing` count ("312 pixels differ"), `sizeMismatch(value)` when not null, a `Segmented` mode picker (Side by side / Difference / Onion skin / Swipe / Zoom), Prev change / Next change (`Button.look("tool")`, `arrow-up`/`arrow-down`, enabled when `changedRegions` is not empty), Accept / Reject buttons;
  - the stage, one `Canvas` per shown image with `backing(width, height)` and `pixelated()`, painted with the `Painter` (`Bitmap` from `png`):
    - **side**: Expected, Actual, Difference, each captioned, in a row that scrolls together;
    - **difference**: Expected at 35 % opacity, the diff's changed pixels over it in `Color.accent`;
    - **onion**: Expected, then Actual at the `Slider`'s opacity (0–100, default 50);
    - **swipe**: Expected, then Actual clipped (`clipRect`) to the right of a divider at the `Slider`'s position (0–100 % of the width);
    - **zoom**: Expected and Actual side by side at `ZOOM_STEPS` scale (a zoom `Select`), the canvases' CSS size scaled and their backing unchanged so the browser scales nearest-neighbour; the pointer's position over either canvas (`onPointerEvent` sample x/y ÷ scale) shows `x, y — expected r,g,b,a — actual r,g,b,a` in a footer `Text`, from `pixelAt`.
  - Next/Prev change selects the next region and scrolls the stage to it (zoom mode centres it).

- [ ] **Step 1: Failing model tests** (`image-diff-model.test.ts`, pure)
```ts
import { expect, test } from "bun:test";
import { changedRegions, pixelAt, sizeMismatch, type DiffImage } from "./image-diff-model.ts";

const image = (width: number, height: number, set: [number, number][] = []): DiffImage => {
  const rgba = new Uint8Array(width * height * 4);
  for (const [x, y] of set) rgba.set([255, 0, 0, 255], (y * width + x) * 4);
  return { width, height, rgba, png: new Uint8Array() };
};

test("changedRegions merges touching cells and orders them top-to-bottom", () => {
  const diff = image(64, 64, [[1, 1], [17, 2], [40, 50]]);
  expect(changedRegions(diff, 16)).toEqual([
    { x: 0, y: 0, width: 32, height: 16 },
    { x: 32, y: 48, width: 16, height: 16 },
  ]);
  expect(changedRegions(image(8, 8), 16)).toEqual([]);
});

test("pixelAt reads RGBA and refuses outside the image", () => {
  const img = image(4, 4, [[2, 3]]);
  expect(pixelAt(img, 2, 3)).toEqual([255, 0, 0, 255]);
  expect(pixelAt(img, 0, 0)).toEqual([0, 0, 0, 0]);
  expect(pixelAt(img, 4, 0)).toBeNull();
});

test("sizeMismatch names both sizes only when they differ", () => {
  const a = image(320, 320), b = image(320, 300);
  expect(sizeMismatch({ expected: a, actual: b, diff: null, differing: 0 })).toBe("Expected 320×320, actual 320×300");
  expect(sizeMismatch({ expected: a, actual: a, diff: a, differing: 0 })).toBeNull();
  expect(sizeMismatch({ expected: null, actual: a, diff: null, differing: 0 })).toBeNull();
});
```
- [ ] **Step 2: Failing widget test** (`image-diff-view.test.ts`, on the `RecordingRenderer` as the toolkit's other widget tests do — read `sdk/gui/internal/widgets/tool-palette.test.ts` for the pattern): with a value whose diff has two regions, the header reads "N pixels differ", the five modes are offered, choosing Onion skin shows a `Slider`, Next change advances the selected region (exposed as `selectedRegion()` for the test), Accept and Reject report through `onAccept`/`onReject`, and a value with `expected: null` offers no Difference/Onion/Swipe modes.
- [ ] **Step 3: Run** both → FAIL. **Implement** the model, then the widget (toolkit widgets and the `Painter` only; no CSS, no DOM, `sdk/gui` production code compiles without `lib.dom`), then `sdk/gui/image-diff.ts` re-exporting `ImageDiffView` and the model's public types.
- [ ] **Step 4: Wire the panel** — `tests-view.ts`'s detail pane: a row whose result has `failure.snapshot` (or a `new-snapshot` status with its image) shows an `ImageDiffView` above the output Console, its value from the result, `acceptLabel` "Accept" (a difference) or "Keep" (a new snapshot); `onAccept`/`onReject` call the view options `onAcceptSnapshot(row)` / `onRejectSnapshot(row)`, which index.ts implements with Task 4.4's operations; Accept All on the panel toolbar (shown while the run has any `different`/`new` snapshot) applies Accept to each.
- [ ] **Step 5: Browser verification (agent-browser)** — Reversi-like project (a Canvas test with `Snapshot.of(TestRun.start().paint("board")).matches("opening")`): first Run Tests → the row is *new*, the viewer shows the image with Keep / Reject; Keep; change one colour in the Paint handler; Run Tests → the row fails, the viewer shows the count, Side by side, then each mode (Difference shows the changed squares in the accent colour; Onion skin's slider blends; Swipe's divider moves; Zoom at 8× shows the pixel readout under the pointer); Next change jumps to a changed square; Accept → the row turns green and the next run passes. Screenshots: `$TMPDIR/pr4-review-side.png`, `$TMPDIR/pr4-review-difference.png`, `$TMPDIR/pr4-review-zoom.png`.
- [ ] **Step 6:** `bun test sdk/gui/internal/image-diff-model.test.ts sdk/gui/internal/widgets/image-diff-view.test.ts`; lint/format/typecheck. **Commit** — `git add sdk/gui/internal/image-diff-model.ts sdk/gui/internal/image-diff-model.test.ts sdk/gui/internal/widgets/image-diff-view.ts sdk/gui/internal/widgets/image-diff-view.test.ts sdk/gui/image-diff.ts apps/wrench/tests-view.ts apps/wrench/index.ts && git commit -m "feat(gui): ImageDiffView — side by side, difference, onion skin, swipe and zoom; Tests panel snapshot review"`.

### PR 4 gates and PR

- [ ] `bun run lint && bun run format:check && bun run typecheck`
- [ ] `bun test sdk/platform/drawing/recording-surface.test.ts sdk/platform/drawing/raster.test.ts sdk/gui/internal/image-diff-model.test.ts sdk/gui/internal/widgets/image-diff-view.test.ts sdk/wren/runtime/testing apps/help/wren-examples.test.ts sdk/wren/bindings/bindings.test.ts sdk/wren/declarations.test.ts`
- [ ] `git push -u origin wrench-testing-4`; `gh pr create --base main --title "feat(wrench): TestFrame queries and picture snapshots with review" --attach "$TMPDIR/pr4-review-side.png#Snapshot review, side by side" --attach "$TMPDIR/pr4-review-difference.png#Difference mode" --attach "$TMPDIR/pr4-review-zoom.png#Zoom with pixel readout"`; body notes deviations 11 and 13.

---

# PR 5 — samples gain tests, the Help chapter, the blog post

Branch: `git checkout -b wrench-testing-5 wrench-testing-4`.

### Task 5.1: Tests in two game samples, gated by `samples.test.ts`

The spec's goal is that the game rewrites ship with tests written this way. Two of the shipped samples cover both kinds of test with no randomness (deviation 5): Tic-Tac-Toe (a form of Text cells) and Reversi (a Canvas board, a timer-driven opponent, and a snapshot).

**Files:**
- Modify: `apps/wrench/samples/tic-tac-toe.wrench`, `apps/wrench/samples/reversi.wrench` (each gains a `tests:` section; Reversi also a `snapshots/opening.png` resource), `apps/wrench/samples.test.ts`

- [ ] **Step 1: Failing gate** (append to `samples.test.ts`; `DIR` is its existing `./samples/` URL):
```ts
import { runTests } from "../../sdk/wren/runtime/testing/runner.ts";
import type { TestResult } from "../../sdk/wren/runtime/testing/protocol.ts";
import { snapshotResourceName } from "../../sdk/wren/runtime/testing/snapshots.ts";
// `projectResource`, `parseProject`, `readdirSync` and `DIR` are already imported/declared at the top of samples.test.ts.

describe("sample tests", () => {
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".wrench"))) {
    const p = parseProject(readFileSync(new URL(file, DIR), "utf8"));
    if (!p.tests.length) continue;
    test(`${file}: its own tests pass, with every snapshot committed`, async () => {
      const results: TestResult[] = [];
      const summary = await runTests({
        project: p,
        files: p.tests,
        onResult: (r) => results.push(r),
        // Read-only: a shipped sample must already carry its snapshots.
        snapshots: {
          read: async (name) => projectResource(p, snapshotResourceName(name)),
          write: async (name) => {
            throw new Error(`${file} is missing the snapshot "${name}"`);
          },
        },
      }).done;
      expect(results.filter((r) => r.status !== "pass" && r.status !== "skip").map((r) => `${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`)).toEqual([]);
      expect(summary.passed).toBeGreaterThan(0);
    }, 30000);
  }
});
```
Run `bun test apps/wrench/samples.test.ts` → it passes vacuously (no sample has tests yet); Step 2 makes it real.

- [ ] **Step 2: Write the tests in Wrench and save them into the samples.** Open each sample, Project ▸ Add Test, replace the starter with the file below, Run Tests until green, then copy the project's YAML back over the committed sample (format 12 already). Tic-Tac-Toe:
```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun

Testie.test("Tic-Tac-Toe") {|it|
  it.should("start with X to play") {
    Expect.value(TestRun.start()["status"].text).toEqual("X to play")
  }
  it.should("let X win along the top row") {
    var form = TestRun.start()
    for (cell in ["cell0", "cell3", "cell1", "cell4", "cell2"]) form.click(cell)
    Expect.value(form["status"].text).toEqual("X wins")
  }
  it.should("ignore a taken cell") {
    var form = TestRun.start()
    form.click("cell4")
    form.click("cell4")
    Expect.value(form["cell4"].text).toEqual("X")
    Expect.value(form["status"].text).toEqual("O to play")
  }
  it.should("call a full board with no line a draw") {
    var form = TestRun.start()
    for (cell in ["cell0", "cell1", "cell2", "cell4", "cell3", "cell5", "cell7", "cell6", "cell8"]) form.click(cell)
    Expect.value(form["status"].text).toEqual("A draw.")
  }
}
```
(X takes 0, 2, 3, 7, 8 and O takes 1, 4, 5, 6: neither has a line at any move, and the ninth mark fills the board — `draw_()` then reads `A draw.`.) Reversi:
```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun, Snapshot

Testie.test("Reversi") {|it|
  it.should("open with two discs each, drawn as circles") {
    var form = TestRun.start()
    Expect.value(form["scoreText"].text).toEqual("Black 2    White 2")
    var frame = form.paint("board")
    Expect.value(frame.circles.where {|c| c.radius > 10 }.count).toEqual(4)
  }
  it.should("flip a disc, then let White answer after its pause") {
    var form = TestRun.start()
    form.pointer("board", "down", 140, 100)
    Expect.value(form["scoreText"].text).toEqual("Black 4    White 1")
    Expect.value(form["statusText"].text).toEqual("White thinking...")
    form.advance(350)
    Expect.value(form["statusText"].text).toEqual("Black to move")
  }
  it.should("draw the opening board") {
    Snapshot.of(TestRun.start().paint("board")).matches("opening")
  }
}
```
The first Run Tests marks "draw the opening board" *new*; Accept it in the Tests panel, which adds the `snapshots/opening.png` resource, then save. The radius filter keeps the four discs (radius 14.8 on 40px squares) and leaves out the move-hint dots (radius 4).

- [ ] **Step 3: Run the gates** — `bun test apps/wrench/samples.test.ts sdk/wren/language/diagnostics.test.ts` (the diagnostics gate scans the samples' test units too: zero findings) → PASS.

- [ ] **Step 4: Commit** — `git add apps/wrench/samples/tic-tac-toe.wrench apps/wrench/samples/reversi.wrench apps/wrench/samples.test.ts && git commit -m "feat(wrench): Tic-Tac-Toe and Reversi ship with tests"`.

### Task 5.2: Help ▸ Testing

**Files:**
- Modify: `apps/wrench/help.md` (a `## Testing` chapter after `## Debugging`)

- [ ] **Step 1:** Write the chapter: testie basics (suites, `should/test/must`, `describe/context`, `skip`, `beforeEach/afterEach`, `Expect` matchers, `{"timeout": ms}`, a user reporter); form tests (`TestRun.start`, `TestRun.open`, `form["name"]` (live concrete widget, declared as `Widget`; narrow with `is Input` for subtype completion), the drivers, `press` targets the last-driven control, `advance`); fakes (each `Fake.*`, strict dialogs/http, the frozen clock, `Random.new(seed)` by hand); snapshots (`Snapshot.of(frame|form).matches(name)`, the review viewer's five modes — side by side, difference, onion skin, swipe, zoom with the pixel readout — kept in the project as `snapshots/<name>.png` resources (listed under Resources, left out of a made app), review, Accept/Reject, what `of(form)` paints); running (Run ▸ Run Tests, Ctrl/⌘+;, gutter ▶, the Tests panel — its results table and each test's own output beside it — Rerun Failed, Run tests on save, one run at a time across windows); debugging (Debug Test; breakpoints in the test file stop, breakpoints in form code do not); one complete tested sample (Reversi's test file from Task 5.1, verbatim, with its snapshot). **Step 2:** `bun test apps/help/reference.test.ts apps/help/content.test.ts`. **Step 3:** `git add apps/wrench/help.md && git commit -m "docs(wrench): Help ▸ Testing"`.

### Task 5.3: Blog post

- [ ] Invoke the `session-blog-post` skill for the session that ran PRs 1–5 (one post: the two-VM decision, the `[error object]` discovery, the static-getter/serialized-runs trade, the Random seed gap, the layering contract). File `blog/2026-10-DD-wrench-testing.md` with the frontmatter from `blog/README.md` (full UTC `date`, `session`, `pr`, `tags`, `summary`); no quotes of Eric; do not touch `blog/feed.xml`. `git add blog/2026-10-DD-wrench-testing.md && git commit -m "blog: testing Wrench programs from inside Wrench"`.

### PR 5 gates and PR

- [ ] `bun run lint && bun run format:check && bun run typecheck`; `bun test apps/wrench/samples.test.ts sdk/wren/language/diagnostics.test.ts apps/help/reference.test.ts apps/help/content.test.ts`
- [ ] agent-browser: open the Reversi sample, Run Tests → all green in the Tests panel (the snapshot passes against its committed resource); screenshot `$TMPDIR/pr5-sample.png`; Help ▸ Wrench ▸ Testing renders; screenshot `$TMPDIR/pr5-help.png`.
- [ ] `git push -u origin wrench-testing-5`; `gh pr create --base main --title "docs(wrench): tested samples, Help ▸ Testing, blog post" --attach … ×2`.
- [ ] After each PR merges: the spec's issue (if one is open) gets a comment per PR; close it after PR 5 with the follow-ups filed as issues: `Fake.random` (fork seed hook), Wren drivers for the mail/rooms/chat fakes, a debugger in the program VM for Debug Test.

---

## Self-review

- **Spec coverage.** § 1.1 testie surface → Tasks 1.2, 1.4 (conformance), 1.5 (two suites). § 1.2 `TestRun`/`TestForm`/`Fake`/`TestFrame`/`Snapshot` → 2.3–2.6, 4.3, 4.4 (`form[name]` now matches the spec; remaining deviations 3, 5, 6, 11, 11a, 12, 17). § 2 running (worker VM, one VM per file, fresh fakes and program per test, order, timeouts, errors, results, run one, Debug Test) → 1.4, 1.5, 2.5, 3.4. § 3 project `tests:` / Explorer / Add Test / Make App exclusion → 1.6, 1.7 (Make App: Task 1.6 writes `serializeProject(withoutTests(packaged))` into the `.wap` only, so the project keeps its tests); Run ▸ rows + key → 1.8; Tests panel, gutter, inline marker, run on save → 3.1–3.3, 3.5; snapshot review → 4.4; Help → 5.2. § 4 layout → File Structure; the language service learns `system/testing` from generated descriptors (the declaration files are a generated reading view), with explicit operator completion/hover/signature-help tests in 2.3–2.4 and testie through Task 1.2's `DESKTOP_CLASSES`/`IMPORTABLE_MODULES`. § 5 snapshot location (now project resources, deviation 13), determinism (clock yes; random deferred, deviation 5), `Process.exit` not emulated (deviation 16's local path prints only).
- **Placeholders.** Every test step carries real test code. The 2026-10-13 pass replaced the last two sketches (Task 2.5's timer test, now Reversi under `advance`; Task 2.6's fake-service scenarios, now three runner tests over a four-button fixture and two code-only projects). Expected outcomes that depend on a sample's behaviour (Reversi's status after White moves) say to read the sample and assert what it does, never to change the sample. Blog filenames and PR attachments are resolved when those PRs run.
- **Type consistency.** TS `FormDriver.lookup(name): Widget` → tagged `TestForm.lookup(name): Widget` → descriptor/adapter key `[]` → Wren `form[name]`, canonical `[_]`, typed `[name as String] as Widget`. No named lookup alias is generated; concrete widget subclasses survive the handle bridge, while editor completion uses the declared Widget type and normal narrowing. `Tags.operator` changes only the Wren IR name; `tsName` remains the TS dispatch target. `TestingContext.fakes` is `FakeSet` at the system boundary. The FakeHttp overload sketch is corrected to one union/optional TS method, matching the generator's actual name-keyed descriptors. `TestResult`/`TestFilter`/`TestSummary` (1.3) are what the runner (1.4), model (3.1) and samples gate (5.1) use; `Fakes` (2.1) is what `startProgramHost` (2.2), the runner (2.5) and the `FakeSet` contract (2.4, structurally) use; `FormDriver` (2.4) is implemented by `createFormDriver` (2.5) and extended with `paint` (4.3); `PainterCommand` flows from `program-host.paint` → `FrameData` → `frameQueries`/`replayCommands` → `Rasterizer`.
- **Review Focus.** 1 → Task 2.7; 2 → Task 1.5; 3 → Task 1.5; 4 → Task 2.6; 5 → Task 4.4 step 1; 6 → Tasks 2.3–2.6 and 5.1.

- **Plan-revision validation.** Started from a clean `wrench-testing` worktree (no partial edit to retain/discard). Checked all 27 task IDs and references, generator-task source paths, Markdown fences, removal of the old lookup spelling, and `git diff --check`. Syntax-parsed the 16 TypeScript snippets in Tasks 2.3–2.5 without executing them. Implementation tests and regeneration above are instructions for the future PRs, not work performed during this plan-only revision.

- **Rebase check (2026-10-13).** Superseded by the `## Refresh (2026-10-13)` section at the top, which lists both passes' changes per task.
