# System

A handful of static methods the VM provides for printing and timing. You
never create a `System`; call its methods on the class.

In pc, `System.print` and `System.write` output goes to the console of
whatever is running the script — Scribe's console, or a droplet's output.

```wren
System.print("Hello, world!")  //> Hello, world!
```

### System.clock

The number of seconds, with a fraction, since the program started. Its
starting point is arbitrary, so only the difference between two readings
means anything — use it to time a stretch of code. For the date and time of
day, use [Time](help://wren:desktop:Time).

```wren
var start = System.clock
var total = 0
for (i in 1..10000) total = total + i
var elapsed = System.clock - start
System.print(elapsed >= 0)  //> true
```

### System.gc()

Asks the VM to run a garbage collection now, freeing memory held by objects
nothing refers to any more. You never need to call it — the VM collects on
its own — but it can make memory measurements steadier. Returns `null`.

### System.print()

Prints an empty line.

### System.print(obj)

Prints `obj` followed by a newline, and returns `obj`. A value that is not a
string is converted with its `toString`; if that does not return a string,
`[invalid toString]` is printed instead.

```wren
System.print("I like bananas")  //> I like bananas
System.print([1, 2, 3])         //> [1, 2, 3]
```

### System.printAll(sequence)

Prints every element of `sequence`, each converted with `toString`, with
nothing between them, then a newline.

```wren
System.printAll([1, [2, 3], 4])  //> 1[2, 3]4
System.printAll(["a", "b", "c"]) //> abc
```

### System.write(obj)

Prints `obj` like `print` does, but without the newline, and returns `obj`.
Several writes in a row build up one line.

```wren
System.write("4 + 5 = ")
System.write(4 + 5)
System.print()  //> 4 + 5 = 9
```

### System.writeAll(sequence)

Prints every element of `sequence`, each converted with `toString`, with
nothing between them and no newline after.

```wren
System.writeAll([1, 2, 3])
System.print(" and done")  //> 123 and done
```
