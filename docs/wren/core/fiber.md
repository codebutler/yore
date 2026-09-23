# Fiber

A fiber is a lightweight coroutine: a function with its own call stack that
can pause part-way through and be resumed later. Fibers are how Wren does
generators, cooperative multitasking, and error handling — a runtime error
aborts the fiber it happens in, and another fiber can catch it with `try`.
See [fibers](help://wren:guide:fibers) and
[errors](help://wren:guide:errors).

Your script itself runs in a fiber. Creating a fiber does not run it; `call`
starts it, runs it until it finishes or yields, and then returns to you.

```wren
var counter = Fiber.new {
  for (i in 1..3) Fiber.yield(i)
}

while (true) {
  var n = counter.call()
  if (counter.isDone) break
  System.print(n)
}
//> 1
//> 2
//> 3
```

**Waiting in pc.** Don't use fibers to wait for time to pass or for the user:
the desktop library's calls block for you — `Time.sleep` (see
[Time](help://wren:desktop:Time)) and the [Dialog](help://wren:desktop:Dialog)
methods pause your script and resume it when they finish.

### Fiber.new(function)

Creates a fiber that will run `function`, without starting it.

```wren
var fiber = Fiber.new {
  System.print("I won't get printed")
}
```

`function` must be a real function ([Fn](help://wren:core:Fn)), and may take
zero parameters or one — the one parameter receives the value passed to the
first `call`, `try` or `transfer`. Aborts the fiber if `function` is not a
function or takes more than one parameter.

### Fiber.abort(message)

Raises a runtime error in the current fiber, with `message` as the error.
The fiber stops; if a fiber up the chain started it with `try`, that `try`
returns `message`, and otherwise the whole script stops with the error.

```wren
var fiber = Fiber.new { Fiber.abort("Out of cheese.") }
System.print(fiber.try())  //> Out of cheese.
```

`message` is usually a string, but can be any value — `try` and `error`
return it unchanged. If `message` is `null`, `abort` does nothing and the
fiber carries on.

```wren error
Fiber.abort("Something bad happened.") //! Something bad happened.
```

### Fiber.current

The fiber that is running right now.

```wren
var fiber = Fiber.new { Fiber.current }
System.print(fiber.call() == fiber)  //> true
```

### Fiber.suspend()

Pauses the current fiber and stops the interpreter, handing control back to
whatever runs the VM. In a host that resumes fibers itself, that is how Wren
code waits for the host.

pc never resumes a suspended fiber, so in Scribe or a droplet
`Fiber.suspend()` simply ends the script where it stands: nothing after it
runs — not in this fiber, and not in any fiber that called it — and no error
is reported.

```wren
System.print("before")    //> before
Fiber.suspend()
System.print("after")
```

### Fiber.yield()

Pauses the current fiber and returns control to the fiber that started it
with `call` (or `try`). That fiber's `call` returns `null`.

```wren
var fiber = Fiber.new {
  System.print("Before yield")
  Fiber.yield()
  System.print("After yield")
}

fiber.call()
System.print("After call")
fiber.call()
//> Before yield
//> After call
//> After yield
```

When the paused fiber is resumed, `Fiber.yield()` returns the value passed to
that `call` or `transfer`, or `null` if none was passed.

```wren
var fiber = Fiber.new {
  System.print(Fiber.yield())  //> value
}

fiber.call()         // runs to the yield
fiber.call("value")  // resumes it
```

If nothing called the current fiber — your script's top level, or a fiber
reached by `transfer` — there is nowhere to return to, and yielding ends the
script like `Fiber.suspend()`.

### Fiber.yield(value)

Like `Fiber.yield()`, but the caller's `call` returns `value`.

```wren
var fiber = Fiber.new {
  Fiber.yield("value")
}

System.print(fiber.call())  //> value
```

### call()

Starts the fiber, or resumes it where it yielded, and runs it until it
yields or finishes. Returns the value it yielded, or its function's return
value if it finished. The same as `call(null)`.

If the fiber has a runtime error, the error does not stop at the fiber: it
aborts the caller too, and so on up the chain, until something that used
`try` catches it. Aborts the calling fiber if this fiber has already
finished (`Cannot call a finished fiber.`) or failed, or is already running
further up the chain.

### call(value)

Like `call()`, but passes `value` in. The first time, it becomes the
argument of the fiber's function, if the function takes one:

```wren
var fiber = Fiber.new {|param|
  System.print(param)  //> begin
}

fiber.call("begin")
```

When resuming a yielded fiber, it becomes the return value of the fiber's
`Fiber.yield()`:

```wren
var fiber = Fiber.new {
  System.print(Fiber.yield())  //> resume
}

fiber.call()
fiber.call("resume")
```

### error

The error the fiber aborted with, or `null` if it has not aborted. An error
raised by the VM is its message as a string; an error raised with
`Fiber.abort` is whatever value was passed.

```wren
var fiber = Fiber.new {
  123.badMethod
}

fiber.try()
System.print(fiber.error)  //> Num does not implement 'badMethod'.
```

### isDone

Whether the fiber can no longer run: its function has returned, or it
aborted with an error. It is `false` while the fiber is running or paused at
a yield.

```wren
var fiber = Fiber.new { Fiber.yield() }
fiber.call()
System.print(fiber.isDone)  //> false
fiber.call()
System.print(fiber.isDone)  //> true
```

### transfer()

Pauses the fiber that is running and switches to this one, resuming it where
it left off (or starting it). Unlike `call`, `transfer` does not remember
where it came from: when the fiber yields, there is no caller to return to,
and when it finishes the script ends. To come back, a fiber transfers back
explicitly — so keep a reference to the fiber you started in.

```wren
var main = Fiber.current

var fiber = Fiber.new {
  System.print("inside fiber")
  main.transfer()
}

fiber.transfer()
System.print("back in main")
//> inside fiber
//> back in main
```

### transfer(value)

Like `transfer()`, but passes `value` to the fiber: it becomes the argument
of the fiber's function when starting it, or the return value of the
`transfer` (or `yield`) where the fiber paused.

```wren
var main = Fiber.current

var fiber = Fiber.new {|value|
  System.print("fiber got %(value)")
  var reply = main.transfer("hello?")
  System.print("fiber got %(reply)")
}

var message = fiber.transfer(5)
System.print("main got %(message)")
fiber.transfer(32)
System.print("never printed: the fiber finished, so the script ended")
//> fiber got 5
//> main got hello?
//> fiber got 32
```

### transferError(error)

Transfers to this fiber and puts it into an error state, with `error` as its
`error` value — as if it had called `Fiber.abort(error)` where it paused.

```wren
var A = Fiber.new {
  System.print("transferred to A")
  B.transferError("error!")
}

var B = Fiber.new {
  System.print("started B")
  A.transfer()
  System.print("never printed")
}

B.try()
System.print(B.error)
//> started B
//> transferred to A
//> error!
```

(`A` and `B` are capitalized so each fiber's body can refer to the other: a
top-level name starting with a capital letter may be used before its
declaration.) After this, `B` has failed and can no longer be called.

### try()

Like `call()`, but catches a runtime error in the fiber instead of letting
it abort the caller. If the fiber aborts, `try` returns its error; otherwise
it returns what the fiber yielded or returned, just as `call` would.

```wren
var fiber = Fiber.new {
  123.badMethod
}

var error = fiber.try()
System.print("Caught error: " + error)
//> Caught error: Num does not implement 'badMethod'.
```

A fiber that has aborted can't be run again.

### try(value)

Like `try()`, but passes `value` in, as `call(value)` does.

```wren
var fiber = Fiber.new {|value|
  value.badMethod
}

System.print(fiber.try("just a string"))
//> String does not implement 'badMethod'.
```
