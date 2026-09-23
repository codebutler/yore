# Sequence

`Sequence` is the abstract base class for anything you can loop over with
`for`. [List](help://wren:core:List), [Map](help://wren:core:Map),
[String](help://wren:core:String) and [Range](help://wren:core:Range) are
all sequences, and so are the lazy results of `map`, `where`, `skip` and
`take`. The methods on this page work on every one of them.

## The iterator protocol

A `for` loop drives a sequence through two methods:

- `iterate(iterator)` — called first with `null`, it returns an iterator
  value for the first element; called again with that iterator, it returns
  the next one. When there are no more elements it returns `false` or
  `null`, and the loop ends.
- `iteratorValue(iterator)` — returns the element an iterator refers to.

So `for (x in seq) { … }` behaves like this loop:

```wren
var seq = ["a", "b", "c"]
var iter = null
while (iter = seq.iterate(iter)) {
  var x = seq.iteratorValue(iter)
  System.print("%(iter): %(x)")
}
//> 0: a
//> 1: b
//> 2: c
```

What the iterator value *is* belongs to the sequence: a list uses the index,
a string the byte offset of each code point, a range the current number.
Each built-in sequence decides what it yields: a string yields one-character
strings, a map yields [MapEntry](help://wren:core:MapEntry) objects, a range
counts by one from `from` toward `to`.

To make your own class a sequence, give it these two methods and inherit
`Sequence` — every method below then works on it:

```wren
class Countdown is Sequence {
  construct new(from) { _from = from }
  iterate(i) {
    if (i == null) return _from > 0 ? _from : false
    return i > 1 ? i - 1 : false
  }
  iteratorValue(i) { i }
}

var c = Countdown.new(3)
System.print(c.toList)                   //> [3, 2, 1]
System.print(c.map {|n| n * 10 }.toList) //> [30, 20, 10]
System.print(c.contains(2))              //> true
```

## Lazy sequences

`map`, `where`, `skip` and `take` don't build a list. They return a new
sequence that holds on to the original and does its work while you iterate.
That means they work on sequences with side effects or no end, and that
changes to the original show through. Call `toList` on the result when you
want a snapshot.

### all(f)

Returns whether every element passes the test `f`, a function taking one
element.

It calls `f` on each element in turn and stops at the first result that is
false (`false` or `null`), returning that result. If every call returns
something true, it returns the last result — `true` for an ordinary test.
An empty sequence returns `true`.

```wren
System.print([1, 2, 3].all {|n| n > 2})  //> false
System.print([1, 2, 3].all {|n| n < 4})  //> true
System.print([].all {|n| false })        //> true
```

### any(f)

Returns whether any element passes the test `f`, a function taking one
element.

It calls `f` on each element in turn and stops at the first result that is
true, returning that result. If none is, it returns `false` — including for
an empty sequence.

```wren
System.print([1, 2, 3].any {|n| n < 1})  //> false
System.print([1, 2, 3].any {|n| n > 2})  //> true
```

### contains(element)

Returns `true` if any element is equal (`==`) to `element`.

```wren
System.print((1..10).contains(7))     //> true
System.print(["a", "b"].contains("c")) //> false
```

[String](help://wren:core:String) has its own `contains`, which looks for a
substring.

### count

The number of elements. Unless the class has a faster version (List, Map and
a string's `bytes` do), this iterates the whole sequence to count it — for a
string it counts code points, not bytes.

```wren
System.print((1..10).count)   //> 10
System.print("héllo".count)   //> 5
```

### count(f)

Returns how many elements pass the test `f`, a function taking one element.

```wren
System.print([1, 2, 3].count {|n| n > 2})  //> 1
System.print([1, 2, 3].count {|n| n < 4})  //> 3
```

### each(f)

Calls the function `f` on each element, in order.

```wren
["one", "two", "three"].each {|word| System.print(word) }
//> one
//> two
//> three
```

### isEmpty

Returns `true` if the sequence has no elements. This is cheaper than
`count == 0`: it only checks for a first element.

```wren
System.print([].isEmpty)        //> true
System.print((1...1).isEmpty)   //> true
System.print("x".isEmpty)       //> false
```

### map(transformation)

Returns a new, lazy sequence that passes each element through the function
`transformation` as it is iterated.

```wren
var doubles = [1, 2, 3].map {|n| n * 2 }
for (n in doubles) System.print(n)
//> 2
//> 4
//> 6
```

Because it is lazy, later changes to the original show through. Call
`toList` to take the results now:

```wren
var numbers = [1, 2, 3]
var doubles = numbers.map {|n| n * 2 }.toList
numbers.add(4)
System.print(doubles)  //> [2, 4, 6]
```

### skip(count)

Returns a new, lazy sequence that leaves out the first `count` elements. If
the original has fewer, the result is empty. Aborts the fiber if `count` is
not a non-negative integer.

```wren
System.print((1..5).skip(2).toList)   //> [3, 4, 5]
```

### take(count)

Returns a new, lazy sequence of at most the first `count` elements. Aborts
the fiber if `count` is not a non-negative integer.

```wren
System.print((1..5).take(2).toList)   //> [1, 2]
```

### where(predicate)

Returns a new, lazy sequence of just the elements for which the function
`predicate` returns something true.

```wren
var odds = (1..6).where {|n| n % 2 == 1 }
for (n in odds) System.print(n)
//> 1
//> 3
//> 5
```

Like `map`, it is lazy; call `toList` to fix the result:

```wren
var numbers = [1, 2, 3, 4, 5, 6]
var odds = numbers.where {|n| n % 2 == 1 }.toList
numbers.add(7)
System.print(odds)  //> [1, 3, 5]
```

### reduce(acc, f)

Combines the elements into one value, starting from `acc`. For each element
it calls the function `f` with the value so far and the element, and keeps
what `f` returns. An empty sequence returns `acc` unchanged.

```wren
System.print([1, 2, 3, 4].reduce(10) {|sum, n| sum + n })  //> 20
System.print([].reduce(0) {|sum, n| sum + n })             //> 0
```

### reduce(f)

Like `reduce(acc, f)`, but starts from the first element and combines the
rest into it.

```wren
System.print([1, 2, 3, 4].reduce {|sum, n| sum + n })  //> 10
System.print([3, 9, 4].reduce {|a, b| a.max(b) })      //> 9
```

Aborts the fiber if the sequence is empty:

```wren error
[].reduce {|a, b| a + b } //! Can't reduce an empty sequence.
```

### join()

Converts each element to a string with `toString` and concatenates them.

```wren
System.print([1, 2, 3].join())  //> 123
```

### join(sep)

Converts each element to a string with `toString` and concatenates them
with `sep` between each pair. Aborts the fiber if `sep` is not a string.

```wren
System.print([1, 2, 3].join(", "))  //> 1, 2, 3
System.print((1..3).join("-"))      //> 1-2-3
```

### toList

Returns a new [List](help://wren:core:List) of all the elements. On a list
it makes a (shallow) copy.

```wren
System.print((1..3).toList)       //> [1, 2, 3]
System.print("abc".toList)        //> [a, b, c]
```
