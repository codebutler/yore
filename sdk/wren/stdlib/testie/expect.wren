// wren-testie/src/expect — testie's Expect, DeepEqual and ExpectError
// (upstream src/expect.wren at ea0bc9b), source-compatible. Two changes:
//   - an abort carries the message STRING: the VM reports a non-string
//     abort as "[error object]", so a failing test would lose its message;
//     upstream's toAbortWith reads `f.error.error` for an ExpectError and
//     `f.error` otherwise, so every upstream test observes the same thing;
//   - when a runner drives the suite (Testie.run sets Expect.driven_), the
//     matcher, expected and actual are posted to it ("testing.expect") right
//     before the abort, so a test panel can show them beside the message.
//     A failure that toAbortWith/toNotAbort catches posts nothing.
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
  static withoutColors { __withColors = false }
  static driven_=(v) { __driven = v }
  static driven_ { __driven == true }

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
  // A boolean XOR (upstream's name).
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
    var f = attempt_()
    var errorMessage = f.error
    if (f.error && f.error is ExpectError) errorMessage = f.error.error
    if (errorMessage == null) {
      raise_("toAbortWith", expectedMessage, null, "Expected error '%(expectedMessage)' but no error occurred")
      return
    }
    if (errorMessage != expectedMessage) {
      raise_("toAbortWith", expectedMessage, errorMessage,
        "Expected error '%(expectedMessage)' but got %(errorMessage)")
    }
  }
  toNotAbort() {
    var f = attempt_()
    if (f.error != null) raise_("toNotAbort", null, f.error, "Expected no error but got: %(f.error)")
  }
  // Runs the block under test in a fiber of its own; an Expect failing
  // inside it is caught here, so it is not reported to the runner.
  attempt_() {
    var f = Fiber.new { _value.call() }
    __catching = (__catching || 0) + 1
    f.try()
    __catching = __catching - 1
    return f
  }

  // upstream's names, kept for subclasses and user code
  raise(message) { ExpectError.throw(message) }
  assert(expression, errorMessage) {
    if (!expression) raise(errorMessage)
  }

  assert_(expression, matcher, expected, message) {
    if (!expression) raise_(matcher, expected, _value, message)
  }
  raise_(matcher, expected, actual, message) {
    if (__driven == true && (__catching || 0) == 0) {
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
    if (__withColors == false) reset = fade = red = green = white = ""
    var err = "%(fade)expect(%(reset)%(red)received%(fade)).%(methodName)(%(reset)%(green)expected%(fade))\n\n"
    err = err + "%(white)Expected:%(reset) " + green + printValue_(expected) + reset + "\n"
    err = err + "%(white)Received:%(reset) " + red + printValue_(received) + reset
    return err
  }
}
