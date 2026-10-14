# Wrench testing — design

**Goal.** A Wrench user writes tests for their project in Wren and runs them
inside Wrench: plain unit tests of Wren code, and form tests that drive the
project's forms headless (click, type, advance time, read what was drawn).
The game rewrites (`docs/superpowers/plans/2026-10-01-wrench-game-rewrite-readiness.md`)
ship with tests written this way.

**Decisions (Eric, 2026-10-07).**
1. Both unit tests and form tests, one runner.
2. Tests are named blocks.
3. Tests live in the project's Tests section; Run ▸ Run Tests, a gutter ▶ per
   test, and a Tests panel.
4. Tests run in a sealed sandbox the test can control (`Fake`).
5. Drawing is checked both by queries on the recorded frame and by picture
   snapshots.
6. The test API is **fully compatible with wren-testie**
   (github.com/joshgoebel/wren-testie, MIT): testie test files run in Wrench
   unchanged.

**Out of scope.** Code coverage, mutation testing, benchmarks, tests that run
outside Wrench (a CLI runner), and running tests against made apps. No back-compat
concerns: Wrench is new.

---

## 1. The test API (Wren)

### 1.1 testie, source-compatible

```wren
import "wren-testie/testie" for Testie, Expect

Testie.test("Score") {|it, skip|
  it.beforeEach { … }
  it.afterEach { … }
  it.describe("line clears") {          // also: it.context(name) { … }
    it.should("score 100 for one line") {   // also: it.test, it.must
      Expect.value(Score.new().clear(1)).toEqual(100)
    }
    skip.should("tetris bonus") { … }   // also: it.skip(name) { … }
  }
}
```

Compatibility is defined by testie's public surface at a pinned upstream commit:

- **`Testie`**: `static test(name, fn)`, `static test(name, options, fn)`,
  `new(name, fn)`, `new(name, options, fn)`, `run()`, `reporter=`;
  inside the block `it.test/should/must(name, fn)`, `it.describe/context(name, fn)`,
  `it.skip(name, fn)`, `it.beforeEach(fn)`, `it.afterEach(fn)`; the optional
  second block parameter is a skipper with the same `test/should/must`.
- **`Expect`**: `Expect.value(v)`, `Expect.that(v)`; `toBe`, `toNotBe`,
  `toEqual`, `toNotEqual` (deep for List and Map), `toBeGreaterThan`,
  `toBeGreaterThanOrEqual`, `toBeLessThan`, `toBeLessThanOrEqual`,
  `toIncludeSameItemsAs`, `toBeDefined`, `toBeNull`, `toAbortWith(message)`,
  `toNotAbort()`, the deprecated `abortsWith`, and `Expect.withoutColors`.
- **Reporters**: a class with `new(name)`, `start(count)`, `section(name)`,
  `success(name)`, `fail(name, fiber)`, `skip(name)`, `done()`; set with
  `reporter=`. testie's `"wren-testie/reporters/tap"` path is provided.

**Implemented, not vendored.** testie's code imports Wren Console's `io`,
`os` and `random`, ends with `Process.exit(1)`, and runs each test in
`Fiber.try()`; form-driver calls suspend the test fiber on host work, which
`Fiber.try()` would read as completion. So Wrench ships its own module at
testie's import paths, same classes, same behaviour, plus:

- tests are collected, then run by the host runner (§ 2), so each test can be
  suspended, timed out and isolated;
- in Wrench the default reporter streams to the Tests panel; a user-set
  reporter still receives every call, in testie's order;
- a failure records the failing `Expect` (expected, actual, matcher) and its
  source line.

**Conformance.** testie's own examples and test files are vendored under
`vendor/wren-testie/` (MIT, pinned commit, provenance in `SOURCE.md`) as
fixtures; a bun test runs them on our module and asserts the same pass/fail/
skip results and reporter call sequence testie's own runner would produce
(the expected outcomes are written out per fixture from testie's source and
checked in beside them). Read-only provenance: nothing is ever sent upstream.

### 1.2 Additions (separate modules, so testie files stay untouched)

The module is `system/testing`, beside `system/program` and `system/files`:
it is part of the Yore SDK, not of the IDE. "Wrench" names only the IDE, so
no module path uses it.

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for Run, Fake, Snapshot

Testie.test("Shopping list") {|it|
  it.should("add an item") {
    var form = Run.start()                 // the startup form, booted headless
    form.type("itemText", "milk")
    form.click("addButton")
    Expect.value(form["items"].count).toEqual(1)
  }
  it.should("save on quit") {
    Fake.dialogs.answer("Save changes?", "Yes")
    var form = Run.start()
    form.click("quitButton")
    Expect.value(Fake.files.read("/Home/list.json")).toEqual("[\"milk\"]")
  }
  it.should("draw an empty board") {
    var form = Run.open("Game")
    form.advance(500)
    Snapshot.of(form.paint("board")).matches("empty board")
  }
}
```

- **`Run`**: `Run.start()` boots the project's startup (a form, or
  `Main.run()`), `Run.open(formName)` boots a named form. Each returns a
  **`TestForm`**. Booting is per test; a second `Run.start()` in one test
  returns the running form.
- **`TestForm`**: `form[name]` is the real control object (the same Wren
  API the program uses); `form.app.open(name)` opens another form of the same
  running program; drivers `click(name)`, `doubleClick(name)`,
  `type(name, text)`, `press(key)`, `press(key, modifiers)`,
  `select(name, value)`, `drag(fromName, toName)`, `pointer(name, phase, x, y)`;
  `advance(ms)` runs timers and pending fibers for `ms` of fake time;
  `paint(name)` returns a **`Frame`**; `shown` and `close()`.
  Driving a disabled or hidden control fails the test, naming the control.
- **`Frame`** (the recorded Canvas/PictureBox drawing, A1's recording Painter):
  `commands` (the list), `rects`, `circles`, `texts`, `lines`, `paths`,
  `textAt(x, y)`, `pixel(x, y)` (rasterised on demand), `size`.
- **`Fake`** — fresh for every test, reset before `beforeEach`:
  - `Fake.files`: an empty in-memory `/Home`; `write`, `read`, `exists`,
    `list`.
  - `Fake.http`: `respond(url, body)`, `respond(url, status, body)`,
    `requests`; an unstubbed request fails the test with its URL.
  - `Fake.dialogs`: `answer(match, choice)`, queued in order; `shown`;
    a dialog with no queued answer fails the test with its text.
  - `Fake.clock`: `set(date)`; Date and Timers are frozen and move only
    by `form.advance(ms)` or `Fake.clock.advance(ms)`.
  - `Fake.random`: `seed(n)`; the default seed is fixed, so a test is
    deterministic without asking.
  - `Fake.clipboard`, `Fake.mail`, `Fake.rooms`: the existing TestRun fakes
    (test-mail, test-rooms, test-chat, test-session, test-sharing), exposed.
  - Audio, printing and notifications are recorded, never played
    (`Fake.audio.played`, `Fake.printer.pages`).
- **`Snapshot.of(frame).matches(name)`**: compares the frame rendered at
  1× in the fixed light theme with `snapshots/<name>.png` beside the project
  file (the same place B3 resources live). Missing → written, and the test
  passes marked *new*. Different → the test fails and the panel offers
  review (§ 3). `Snapshot.of(form).matches(name)` captures the whole form.

All `system/testing` classes are TypeScript services with JSDoc, reaching Wren
through the generated bindings (`bun run build:wren-bindings`); nothing is a
hand-written wrapper. The testie module is plain Wren in `sdk/wren/stdlib/`.

## 2. Running

- **Where.** A dedicated test worker VM (the existing Wren worker, booted in
  test mode), never the VM of the program being designed or run. The design
  surface, a running program and its windows are untouched by a test run.
- **Isolation.** One VM per test file. Every test gets fresh fakes; every
  `Run.start/open` boots a fresh program instance in that VM's headless form
  host (today's `test-run.ts` model: windows are flags, the generated dispatch
  and control host are the real ones).
- **Order.** Files in Project Explorer order, tests in declaration order.
  Collect first (running the file's top level registers tests), then run.
- **Time limits.** A watchdog per test, 5 s of real time by default;
  `Testie.test(name, {"timeout": ms}, fn)` changes it for that suite (testie's
  `options` map; unknown options are ignored, as testie does). A timed-out
  test fails and the VM is replaced before the next file.
- **Errors.** A runtime error, a failed `Expect`, a fake's refusal or a
  timeout fails that test with its message and Wren stack; the remaining
  tests still run. A compile error fails the file with a Problems entry.
- **Results** stream per test: `{file, path: [suite, describe…, name],
  status: pass|fail|skip|new-snapshot, ms, failure?: {message, line,
  expected?, actual?, matcher?}}`.
- **Run one.** The runner takes a filter (file + path prefix); the gutter ▶
  and the panel use it.
- **Debug Test.** Runs one test under Wrench's existing debugger (breakpoints,
  Locals, Call Stack, Watches) in the test worker.

## 3. Wrench UI

- **Project.** The `.wrench` file gains a `tests:` section of test modules
  (`{id, name, code}`, same shape as `modules:`), shown as a **Tests** node in
  the Project Explorer. **Add Test** creates a starter file importing testie
  and `system/testing` with one passing example. Test modules can import the
  project's modules and forms' classes. **Make App** leaves `tests:` and
  `snapshots/` out.
- **Running.** **Run ▸ Run Tests** (Ctrl/⌘+;) runs all; **Run ▸ Run Tests in
  File**; a gutter ▶ beside each `Testie.test`, `describe/context` and
  `test/should/must` line (menu: Run, Debug). Running tests while the program
  is running is allowed: separate VM.
- **Tests panel** (dock tab beside Problems; the panel id `tests`): toolbar
  Run All / Rerun Failed / Stop and a filter field; a tree file → suite →
  describe → test with pass/fail/skip/new marks, timings and counts
  ("23 passed, 1 failed, 2 skipped"). Selecting a failure opens the editor at
  the failing line and shows the message with expected/actual under it; a
  failed test's line also gets an inline marker in the editor. The panel's
  menu holds *Run tests on save* (off by default, persisted per project).
- **Snapshot review.** A failed or new snapshot opens a review view in the
  panel: old, new and difference side by side, **Accept** (writes the new
  PNG) and **Reject**. Accept All for the current run.
- **Help.** A Testing chapter in Wrench Help: testie basics, form tests,
  fakes, snapshots, running and debugging; one tested sample.

## 4. Architecture and build

- `sdk/wren/stdlib/testie/` — the compatible `testie` module (+ `reporters/
  tap`), plain Wren; registered so `import "wren-testie/testie"` resolves.
- `sdk/wren/runtime/testing/` — the host runner (collect, run, filter,
  watchdog, result stream), the headless program host promoted from
  `test-run.ts`, the fakes, `Frame` and `Snapshot`. `test-run.ts` keeps
  serving our own bun tests on top of it (no duplicate harness).
- `sdk/system/testing/` — the TS classes `Run`, `TestForm`, `Frame`, `Fake.*`,
  `Snapshot` with JSDoc, generated into `system/testing`.
- `apps/wrench/` — the Tests section in the project model and Explorer, the
  Tests panel, gutter runs, snapshot review, Make App exclusion, Help.
- The language service learns the testie and `system/testing` declarations
  (completion, hover, types) through the same generated declarations.

**PRs (to main), in order:**
1. testie-compatible module + host runner + conformance fixtures; Tests
   section in the project; Run ▸ Run Tests printing to Output.
2. `Run`/`TestForm` drivers and `Fake.*`.
3. Tests panel, gutter ▶, Debug Test, run on save.
4. `Frame` queries, `Snapshot` + review.
5. Samples gain tests; Help chapter; blog post.

**Verification.** bun tests per layer (conformance fixtures, runner
isolation/timeouts, each fake, drivers, snapshot compare), plus agent-browser
in Wrench: write a passing and a failing test, run all, click through to the
failure, debug one, accept a snapshot; screenshots in each PR.

## 5. Open points decided here

- **Snapshot location**: beside the project file, `snapshots/`, so a
  built-in app's snapshots are committed with it.
- **Determinism**: fixed default random seed and frozen clock, so a test that
  never touches `Fake` is still deterministic.
- **testie's `Process.exit(1)`**: not emulated; a failed run is a red panel.
