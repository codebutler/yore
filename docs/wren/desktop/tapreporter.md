# TapReporter

A [Testie](help://ref:wren-testie/testie:Testie) reporter that prints the results in
the [Test Anything Protocol](https://testanything.org) (version 13): a plan
line, then `ok` or `not ok` for each test, with the section's name before
the test's and the failure message as `#` diagnostics.

```wren
import "wren-testie/testie" for Testie, Expect
import "wren-testie/reporters/tap" for TapReporter
Testie.test("Math", {"reporter": TapReporter}) {|it, skip|
  it.test("adds") { Expect.value(1 + 1).toEqual(2) }
  skip.test("divides") { }
}
```

### TapReporter.tapVersion

The TAP version it prints, 13.

### TapReporter.new(name)

A reporter for the suite `name`.

### testNumber

How many tests it has reported.

### start(numTestsToRun)

Prints the TAP header and the plan.

### section(name)

Puts `name` before the names of the tests that follow.

### success(name)

Prints `ok` for a passing test.

### fail(name, fiber)

Prints `not ok` for a failing test, then its message and line.

### skip(name)

Prints `ok … # SKIP` for a skipped test.

### bail(message)

Prints `Bail out!` with `message`.

### done()

Ends the report.
