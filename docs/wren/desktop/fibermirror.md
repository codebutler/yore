# FiberMirror

A mirror inspecting a [Fiber](help://wren:core:Fiber): its execution state,
caller fiber, error, and live call stack frames. Obtain one with
`Mirror.reflect(fiber)` or `FiberMirror.new(fiber)`.

```wren
import "std/mirror" for Mirror
var f = Fiber.new { Fiber.yield() }
f.call()
var fm = Mirror.reflect(f)
System.print(fm.state) //> other
System.print(fm.frameCount > 0) //> true
```

### FiberMirror.new(fiber)

Creates a [FiberMirror](help://ref:std/mirror:FiberMirror) for `fiber`. Aborts if
`fiber` is not a [Fiber](help://wren:core:Fiber).

### reflectee

The reflected [Fiber](help://wren:core:Fiber).

### classMirror

A [ClassMirror](help://ref:std/mirror:ClassMirror) for `Fiber`.

### state

The fiber's current state: `"running"`, `"try"`, `"root"`, `"other"`, `"done"`,
or `"aborted"`.

### isDone

Whether the fiber has finished executing (`reflectee.isDone`).

### error

The error value that aborted the fiber, or `null` if it did not abort.

### caller

A [FiberMirror](help://ref:std/mirror:FiberMirror) for the fiber that called this
one, or `null` when there is no caller.

### stackTrace

The fiber's active call frames, innermost first, as a [List](help://wren:core:List)
of maps with `"module"`, `"function"`, and `"line"` keys.

### frameCount

Number of active call frames on the fiber.

### toString

Returns `"FiberMirror(<state>)"`.
