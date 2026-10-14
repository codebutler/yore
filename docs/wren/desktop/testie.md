# Testie

A `Testie` is a suite of tests, written as in
[wren-testie](https://github.com/joshgoebel/wren-testie): the block you give
it declares tests with `test` (or its aliases `should` and `must`), groups
them with `describe` (or `context`), and sets aside the ones not ready yet
with the second block parameter, `skip`. `beforeEach` and `afterEach` run
around every test. A test fails when it aborts, which every
[Expect](help://ref:wren-testie/testie:Expect) matcher does when its expectation does
not hold.

`Testie.test(name) { … }` declares the suite and runs it. Where a test
runner is bound (a project's test files), the runner takes the suite and
runs each test on its own, showing the results itself; elsewhere (Scribe, a
droplet) the suite runs at once and prints a summary. The options map may
name a `"reporter"` class (such as
[TapReporter](help://ref:wren-testie/reporters/tap:TapReporter)) and a `"timeout"` in
milliseconds for each test; other keys are ignored.

```wren
import "wren-testie/testie" for Testie, Expect
Testie.test("Math") {|it, skip|
  it.describe("adding") {
    it.should("add") { Expect.value(1 + 1).toEqual(2) }
  }
  skip.should("divide") { }
}
```

A reporter is any class with `new(name)`, `start(count)`, `section(name)`,
`success(name)`, `fail(name, fiber)` (the fiber's `error` is the failure
message), `skip(name)` and `done()`.

### Testie.test(name, fn)

Declares a suite named `name`, filled by `fn` (called with the suite and its
skipper), and runs it.

### Testie.test(name, options, fn)

As `Testie.test(name, fn)`, with an options map: `"reporter"` (a reporter
class) and `"timeout"` (milliseconds per test).

### Testie.new(name, fn)

A suite named `name`, filled by `fn`, not yet run: set its `reporter`, then
call `run()`.

### Testie.new(name, options, fn)

As `Testie.new(name, fn)`, with an options map (see `Testie.test`).

### name

The suite's name.

### test(name, fn)

Declares a test named `name` whose body is the block `fn`.

### should(name, fn)

Another name for `test`.

### must(name, fn)

Another name for `test`.

### skip(name, fn)

Declares a test that is reported as skipped instead of run.

### describe(name, fn)

Groups the tests `fn` declares under the section `name`.

### context(name, fn)

Another name for `describe`.

### beforeEach(fn)

A block run before every test.

### afterEach(fn)

A block run after every test, whether it passed or failed.

### expect(v)

The same as `Expect.that(v)`.

### reporter

The reporter class the suite reports to.

### reporter=(reporter)

Sets the reporter class, before `run()`.

### run()

Runs the suite: hands it to the test runner when one is bound, and
otherwise runs every test now and reports to its reporter.
