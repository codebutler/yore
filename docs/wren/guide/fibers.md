# Fibers

A fiber is a paused-and-resumable line of execution, a bit like a thread. But
fibers are *cooperative*: Wren never switches fibers on its own. Control moves
only when a fiber calls, yields to or transfers to another. That keeps every
program deterministic. Fibers are cheap, so create as many as you like.

Fibers are also how Wren handles errors; see
[Error Handling](help://wren:guide:errors). Their class is
[Fiber](help://wren:core:Fiber).

## Fibers in pc

All code runs in a fiber. When you press **Run** in Scribe, your script runs
in a main fiber that Wren creates for you.

Desktop calls that wait for something, such as `Dialog.prompt` or
`Time.sleep`, suspend that fiber until they finish and then return the
result. You write them as ordinary calls, top to bottom, with no callbacks:

```wren
import "system/dialog" for Dialog
import "std/time" for Time

var name = Dialog.prompt("Your name?")
Time.sleep(500)
System.print("Hello, %(name)") //> Hello, Ada
```

See [Dialog](help://wren:desktop:Dialog) and
[Time](help://wren:desktop:Time).

## Creating and calling fibers

`Fiber.new` takes a function with zero or one parameter. Creating a fiber
doesn't run it. `call()` runs it until it finishes or gives up control, then
returns to the caller. A fiber that has finished is *done*.

```wren
var fiber = Fiber.new {
  System.print("It's alive")
}

System.print(fiber.isDone) //> false
fiber.call()               //> It's alive
System.print(fiber.isDone) //> true
```

Calling a fiber that is already done is an error.

```wren error
var fiber = Fiber.new { 1 }
fiber.call()
fiber.call()
//! Cannot call a finished fiber
```

## Yielding

Unlike a function, a fiber can stop in the middle and pick up there later.
`Fiber.yield()` hands control back to the fiber that called this one, and
remembers where it stopped. The next `call()` resumes it from that point.

```wren
var fiber = Fiber.new {
  System.print("Before yield")
  Fiber.yield()
  System.print("Resumed")
}

System.print("Before call") //> Before call
fiber.call()                //> Before yield
System.print("Calling again") //> Calling again
fiber.call()                //> Resumed
System.print("All done")    //> All done
```

## Passing values

Values travel both ways. The value given to the first `call` becomes the
fiber function's parameter. A value given to a later `call` becomes the return
value of the `Fiber.yield()` that is waiting.

```wren
var fiber = Fiber.new {|param|
  System.print(param)
  var result = Fiber.yield()
  System.print(result)
}

fiber.call("First")  //> First
fiber.call("Second") //> Second
```

In the other direction, the value passed to `Fiber.yield(value)` becomes the
return value of `call`. A fiber can hand back a whole series of values this
way, one per yield. When its function finishes, `call` returns the function's
result.

```wren
var fiber = Fiber.new {
  Fiber.yield("Reply")
  return "Finished"
}

System.print(fiber.call()) //> Reply
System.print(fiber.call()) //> Finished
```

## Yielding from anywhere

A fiber can yield from any depth of calls, not just from its own function.
Here the yield happens inside the function passed to `each`, and the whole
call stack pauses with it:

```wren
var counter = Fiber.new {
  (1..3).each {|i| Fiber.yield(i) }
}

var values = []
while (true) {
  var v = counter.call()
  if (counter.isDone) break
  values.add(v)
}
System.print(values) //> [1, 2, 3]
```

This makes fibers a good fit for generators, state machines and turn-based
logic.

## Transferring control

`call()` remembers the caller, so a yield or finish returns to it. For a
scheduler that treats fibers as peers, use `transfer()` instead. It switches
to the target and forgets where it came from. Control returns only when some
fiber transfers (or calls) back. `Fiber.current` is the running fiber.

```wren
var main = Fiber.current
var worker = Fiber.new {
  System.print("in worker")
  main.transfer()
  System.print("not reached")
}

worker.transfer()      //> in worker
System.print("back in main") //> back in main
```

Most scripts never need `transfer()`; `call()` and `Fiber.yield()` cover the
usual cases.
