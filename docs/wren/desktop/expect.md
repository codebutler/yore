# Expect

`Expect.value(x)` (or `Expect.that(x)`) wraps a value for a matcher. A
matcher that does not hold aborts the test with a message saying what was
expected and what was received, which is how a
[Testie](help://ref:wren-testie/testie:Testie) test fails.

```wren
import "wren-testie/testie" for Expect
Expect.value(1 + 1).toEqual(2)
Expect.value([1, 2]).toEqual([1, 2])
Expect.that { null.count }.toAbortWith("Null does not implement 'count'.")
```

Lists and maps compare by their contents
([DeepEqual](help://ref:wren-testie/src/expect:DeepEqual)); anything else with `==`.

### Expect.new(value)

Wraps `value` for a matcher.

### Expect.that(v)

Wraps `v` for a matcher.

### Expect.value(v)

Wraps `v` for a matcher.

### Expect.withoutColors

Turns off the ANSI colours in failure messages (the test runner and
TapReporter already do).

### toEqual(v)

Holds when the value equals `v`; lists and maps by their contents.

### toNotEqual(v)

Holds when the value does not equal `v`.

### toBe(v)

The same as `toEqual`.

### toNotBe(v)

The same as `toNotEqual`.

### toBeGreaterThan(v)

Holds when the value is greater than `v`.

### toBeGreaterThanOrEqual(v)

Holds when the value is greater than or equal to `v`.

### toBeLessThan(v)

Holds when the value is less than `v`.

### toBeLessThanOrEqual(v)

Holds when the value is less than or equal to `v`.

### toIncludeSameItemsAs(v)

Holds when the value has the same items as the list `v`, in any order.

### toBeDefined()

Holds when the value is not null.

### toBeNull()

Holds when the value is null.

### toAbortWith(expectedMessage)

Calls the value (a block) and holds when it aborts with `expectedMessage`.

### abortsWith(errorMessage)

The old name of `toAbortWith`.

### toNotAbort()

Calls the value (a block) and holds when it does not abort.

### expr(expression, isNegated)

`expression`, or its opposite when `isNegated` is true.

### raise(message)

Fails the test with `message`: for a matcher of your own.

### assert(expression, errorMessage)

Fails the test with `errorMessage` unless `expression` is true.
