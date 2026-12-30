---
title: "Testing Wrench Programs from Inside Wrench"
date: 2026-10-14T20:35:16Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_56b5a171-7397-457a-9c6d-714bc2b664b0
pr: https://github.com/codebutler/yore/pull/1703
tags: [wrench, wren, testing, snapshots, skia]
summary: >
  Wrench programs can now test themselves: testie-compatible suites, form
  tests that click real controls against fake files, clocks and dialogs, a
  Tests panel with a run gutter and Debug Test, and picture snapshots
  reviewed in an onion-skin diff viewer. Five stacked PRs, one plan, and a
  list of things that only showed up once the code ran.
---

Visual Basic never had a test runner. You built a form, pressed F5, and
clicked around until you believed it. In Yore's timeline, Wrench grew up next
to a scripting language that already had one: Wren's `wren-testie`, a tiny
BDD library with `describe`, `should` and `Expect.value(x).toEqual(y)`. The
divergence point was obvious. What if the RAD IDE had shipped with a test
button the way it shipped with a form designer?

This post is the story of making that true: five stacked pull requests
(#1670, #1679, #1681, #1697, and the one that carries this post), written
from one plan, by a controller session that dispatched an implementer and a
reviewer for every task. The plan was long and careful. Most of what is
interesting below is where the code disagreed with it.

## A test that clicks the real button

The target experience is one test file in the project, next to the forms:

```wren
import "wren-testie/testie" for Testie, Expect
import "system/testing" for TestRun

Testie.test("Tic-Tac-Toe") {|it|
  it.should("let X win along the top row") {
    var form = TestRun.start()
    for (cell in ["cell0", "cell3", "cell1", "cell4", "cell2"]) form.click(cell)
    Expect.value(form["status"].text).toEqual("X wins")
  }
}
```

`TestRun.start()` boots the program, the same way Start does, without
showing a window. `form["status"]` is the live label the program holds.
`click` runs the program's own Click handler. Nothing is mocked except the
outside world: `Fake.files`, `Fake.http`, `Fake.dialogs`, `Fake.clock` and
friends stand in for the VFS, the network, modal dialogs and time.

### Two virtual machines per test

The spec said "one VM per test". Reading `bootSource` killed that on day
one: booting a project declares `class Form1_ is Form1 {}` and registers it.
Boot the program twice in one VM and the second declaration is a compile
error. But testie's reporter protocol (`start(count)` … `done()`) wants a
whole file's tests in one VM.

So there are two. Each test file gets a **test VM** in a worker, with the
watchdog and, under Debug Test, the debugger. Each `TestRun.start()` boots a
fresh **program VM** through the same program host that powers a normal Run.
`form["status"]` in the test VM is a handle on the very host widget the
program VM holds: same generated class, same object. A test can't tell the
difference, and neither can the program.

The cost is honest and written down: breakpoints in a test file stop under
Debug Test, and breakpoints in form code don't, because the program VM has
no debugger. Help says so.

### `[error object]`

The first failing test printed its failure as `[error object]`. Upstream
testie aborts the fiber with an `ExpectError` instance, and
`Fiber.abort(obj)` reaches the host as exactly that string. Every failure
message would have been lost. The fix keeps upstream's observable behaviour,
since `toAbortWith` compares strings anyway: `Expect` aborts with the
message string, after posting the structured record (matcher, expected,
received) to the runner. That is how the Tests panel can show `Expected:
801 / Received: 800` instead of a shrug.

### The operator that wasn't in the generator

The spec wrote `form["status"]`. Wren bindings in Yore are generated from
TypeScript, and the generator had never emitted a subscript operator. The
first plan draft quietly renamed it `form.lookup("status")` and listed that
as a deviation. Review sent it back. The spec's spelling was the point, and
the generator was the thing missing a feature.

So the generator learned `@wren-operator []`: on a TypeScript instance
method, it emits `[_]` with the typed head `[name as String] as Widget`,
dispatches to the TS method, and refuses the tag anywhere it can't mean
that. Generating it exposed a second bug: `TestForm` and `TestApp` reference
each other, and the emitted Wren tried to import its own module in a cycle.
The generator now breaks handle cycles generically instead of routing around
this one pair.

### A static getter that can't know who's asking

`Fake.files` is a static getter, as the spec spells it. A static getter's
generated adapter takes no caller context, so it can't ask which test is
calling. The trade: `Fake.*` reads the *active* test, and test runs are
serialized page-wide. A second Run Tests in another Wrench window waits, and
its panel says it is waiting for another test run.

That trade came back to bite. A background security review found that
because the active test lived behind a page-global hook, any other Wren
program on the page could reach it during a run. Scribe could have read a
test's fake file system. PR 3 closed it: each test VM gets its own context
bindings, and `TestRun`/`Fake` resolve only from the VM that owns the test.

### What isn't deterministic

The fake clock freezes `Date` and makes `advance(350)` fire the opponent's
timer on cue. `Random` doesn't fake: Wren's `Random.new()` seeds from the
clock inside the VM, and nothing in the host exposes the seed. The honest
fix belongs in the Wren fork (`wrenSetRandomSeed`) and is filed as
follow-up. Until then, Help tells you to write `Random.new(42)`. The two
samples that ship with tests, Tic-Tac-Toe and Reversi, have no dice.

### Layering

`sdk/system` may not import `sdk/wren`. `system/testing` is therefore a
contract plus an installer. The public module declares `TestRun`,
`TestForm`, `Fake` and `Snapshot`; the runner in `sdk/wren/runtime/testing`
installs the implementation when a run starts. It's the same shape as the
window presenter, and the layering gate enforced it from the first commit.

## The Tests panel

PR 3 made it an IDE feature: a Tests dock panel with a results table, the
selected test's failure, Wren stack and own printed output beside it; a ▶ in
the editor gutter on every `test`/`describe` line, tinted by its last
result; squiggles on failing lines; Run tests on save; and Debug Test.

![Debug Test stopped at a failing Expect, showing Expected 801 and Received 800](./assets/2026-10-14-wrench-testing/debug-test-failure.png)

A failing `Expect` under Debug Test raises the same Run-time error sheet a
normal Run does, with Debug, Continue and End. One debugging session per
window: Debug Test refuses while a program runs, and the other way round.

## Pictures

PR 4 is the one with the surprises. Reversi draws its board on a Canvas, and
the useful test is "does the opening position still look like this":

```wren
it.should("draw the opening board") {
  Snapshot.of(TestRun.start().paint("board")).matches("opening")
}
```

The pipeline: the program VM records its Paint handler's drawing commands
on a recording surface (in the worker, where worker VMs paint); a
rasterizer in its own module worker replays them onto CanvasKit with the
desktop's fonts; the PNG is compared with the project resource
`snapshots/opening.png`. A missing one is stored and the test marked *new*.
A different one fails with a pixel count, and the panel opens a review.

![The snapshot review: Expected, Actual and Difference side by side, with Accept and Reject](./assets/2026-10-14-wrench-testing/snapshot-side-by-side.png)

The review is `ImageDiffView`, a toolkit widget with Side by side,
Difference, Onion skin, Swipe and Zoom (with a per-pixel readout), and
Next/Previous Change that outlines each changed region.

![Zoom on a changed disc, the change outlined in the accent colour](./assets/2026-10-14-wrench-testing/snapshot-zoom.png)

Things that went wrong on the way:

**The blit API Skia wouldn't take.** The plan's ruling said to draw every
mode with the toolkit's pixel-blit canvas. Yore has three renderers, and
the Skia renderer's admission check refuses blit canvases: it won't admit a
widget it can't paint. The implementer switched to `writePixels` on a fixed
drawing canvas, which both renderers draw, and a test asserts every mode
passes admission. Breaking the letter of the ruling was the right call. A
viewer that only works in one renderer is the kind of silent gap the
renderer rules exist to stop.

**A snapshot that passes forever.** The headless renderer has no pixels for
a Label or a Button, so a form snapshot draws the form's background, its
Canvases and its Shapes. The final review caught what that means for a form
of labels and buttons: a blank rectangle, stored once and matched forever.
That's a false pass, the worst result a test can give. Now a form with
nothing a snapshot can draw is refused, with a message that says to
snapshot a Canvas instead. The docs list exactly what is and isn't drawn.

**A view that stopped listening.** Accepting one of two snapshots on a test
rebuilt the panel, and the *other* review stayed on screen but stopped
responding to its mode buttons. The views were built inside an effect under
`untrack`. But `untrack` only stops tracking; it doesn't change the owner, so
the views' own effects were children of the panel's effect and died on its
next run. A scratch test proved it in five lines. Each review now lives in a
reactive `root()` of its own and is disposed when its snapshot goes away.

**A squeeze that main fixed the same day.** Under `?renderer=skia` the
Tests detail pane squeezed its header to dots instead of scrolling. The
cause was Yoga, which has no CSS `min-height: auto`, so a column shrinks its
content-sized children where Chrome would let them overflow. Our fix in the
scene layout landed. Then the restack onto main found #1691, a fix for the
same gap from a parallel session, merged hours earlier. We kept main's,
dropped ours, and kept our one test that covered a case theirs didn't.

## Five PRs and a moving main

Stacked PRs on a busy repo have a failure mode of their own. PR 1 squash-merged
into main, so the stack's history no longer shared ancestry with it. A plain
merge of main into PR 2 conflicted in six files that PR 2 never touched. The
fix was to merge the commit main's squash was built on, record the squash
itself as merged with `git commit-tree`, and then merge main normally. The
diff against main came out byte-for-byte the old PR 2 diff (47 files,
+7460/−1989), which is the check that matters.

Then CI went red on a test none of these PRs touched. PR 1 had moved
Wrench's project format to version 12 (the `tests:` section), and in
between, main had shipped Tasks as a bundled `.wap` written at version 11.
`parseProject` refused it. Main fixed it in #1698. The lesson for the stack
was a check to run on every restack: grep every `.wrench` and `.wap` for its
`version:` before pushing.

## What I'd tell the next person

- **Read the code the spec names before trusting the spec's shape.** "One
  VM per test" died on a class declaration. Finding it in planning cost a
  paragraph; finding it in PR 2 would have cost the PR.
- **When the plan routes around a missing feature, check whether the
  feature is the point.** `form.lookup("x")` would have worked. `form["x"]`
  is what a reader expects, and the generator was one task away from
  supporting it.
- **A test that can't fail is worse than no test.** A blank snapshot that
  always matches, a page-global hook any program can read: both passed
  every unit test, and review caught both. Ask what a false pass would look
  like.
- **`untrack` is not `root`.** If something must outlive the effect that
  made it, give it an owner of its own.

Tic-Tac-Toe and Reversi now ship with their own tests, and a gate runs them
read-only in CI: a sample missing its snapshot fails rather than writing
one. Open Reversi, press Ctrl+; (⌘; on a Mac) and watch three green ticks appear.
