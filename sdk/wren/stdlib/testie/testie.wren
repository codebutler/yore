// wren-testie/testie — testie's Testie/Test/Skipper (upstream testie.wren at
// ea0bc9b), source-compatible, host-driven. `Testie.test(name, fn)` builds the
// suite and calls run(). run() asks the host ("testing.suite", with the
// suite's plan) whether a runner is bound:
//   "driven" → the suite registers with TestieHost_ (the bootstrap) and the
//              runner interprets run_/failed_/finish_ per test, each its own
//              interpret, so an abort ends only that test;
//   ""       → upstream's own loop runs here (Scribe, a droplet) and prints.
// Upstream's CuteReporter, Process.exit and Stdout.flush are Wren Console's;
// a local run prints through PlainReporter instead.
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
class HostReporter {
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
    _entries = []      // Test objects and section names, co-mingled (upstream's _tests)
    _tests = []        // the Test objects alone; a test's index is the plan's `index`
    _sections = []     // the describe/context names around the test being declared
    _name = name
    _options = {}
    _fails = 0
    _afterEach = _beforeEach = Fn.new {}
    _emitted = 0       // how many entries the reporter has heard of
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
  reporter { _reporter || (_driven ? HostReporter : PlainReporter) }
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
      "tests": (0..._tests.count).map {|i|
        return {"index": i, "path": _tests[i].path, "skip": _tests[i].skip}
      }.toList
    }
  }

  run() {
    // Yore has no terminal: messages carry no ANSI colour on either path.
    Expect.withoutColors
    var answer = Host.call("testing.suite", JSON_.stringify(plan_()))
    if (answer == "driven") {
      _driven = true
      Expect.driven_ = true
      TestieHost_.register_(this)
      return
    }
    runLocal_()
  }

  // ── Host-driven ───────────────────────────────────────────────────────
  // The reporter is made on the first test; sections are reported as the
  // runner reaches the first test after them, so a user reporter hears
  // upstream's exact order.
  reporter_() {
    if (_r == null) {
      if (_entries.count == 0 || !(_entries[0] is String)) _name = _name + "\n"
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
    // Upstream's order: success, then afterEach. An afterEach that aborts
    // fails the test (the host records one fail); the reporter then hears
    // fail after success, and failed_ must not run afterEach again.
    _inAfterEach = t
    _afterEach.call()
    _inAfterEach = null
  }
  failed_(t, message, line) {
    _fails = _fails + 1
    reporter_().fail(_tests[t].name, FailedFiber_.new(message, line))
    // An afterEach that aborted has run already; never run it twice.
    if (_inAfterEach == t) {
      _inAfterEach = null
    } else {
      _afterEach.call()
    }
  }
  finish_() {
    emitUpTo_(null)
    reporter_().done()
  }

  // ── No runner (upstream's loop) ───────────────────────────────────────
  runLocal_() {
    if (_entries.count == 0 || !(_entries[0] is String)) _name = _name + "\n"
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

// What a reporter's fail(name, fiber) gets under a runner, in place of the
// fiber upstream hands it: `error` is the message (a String), `line` the
// test file's line the failure was at, or null when the VM did not say.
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
