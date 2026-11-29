# List

An ordered, indexable, growable collection of values, written `[1, 2, 3]`.
Lists hold values of any type, mixed freely. See
[lists](help://wren:guide:lists) for a tour.

A list is a [Sequence](help://wren:core:Sequence), so it also has `map`,
`where`, `each`, `contains`, `join`, `reduce` and the rest of Sequence's
methods.

Indexes start at `0`. Wherever a method takes an index, a negative one
counts back from the end: `-1` is the last element.

```wren
var list = ["a", "b", "c"]
System.print(list[0])      //> a
System.print(list[-1])     //> c
System.print(list.count)   //> 3
```

### List.filled(size, element)

Creates a list of `size` elements, each set to `element`. Every slot holds
the same value, so filling with a list or other object shares one object
rather than making copies.

```wren
System.print(List.filled(3, 0))  //> [0, 0, 0]
```

Aborts the fiber if `size` is not a non-negative integer.

### List.new()

Creates a new empty list, the same as `[]`.

### [index]

Returns the element at `index`.

```wren
var list = ["a", "b", "c"]
System.print(list[1])   //> b
System.print(list[-1])  //> c
```

If `index` is a [Range](help://wren:core:Range), returns a new list of the
elements it covers. `list[0..-1]` copies the whole list.

```wren
var list = ["a", "b", "c"]
System.print(list[0..1])   //> [a, b]
System.print(list[1..-1])  //> [b, c]
```

Aborts the fiber if `index` is not an integer or range, or is out of bounds.

### [index]=(value)

Replaces the element at `index` with `value`.

```wren
var list = ["a", "b", "c"]
list[1] = "new"
System.print(list)  //> [a, new, c]
```

Aborts the fiber if `index` is not an integer or is out of bounds — you
cannot grow a list by assigning past its end; use `add` or `insert`.

### add(item)

Appends `item` to the end of the list and returns `item`.

```wren
var list = [1, 2]
System.print(list.add(3))  //> 3
System.print(list)         //> [1, 2, 3]
```

### clear()

Removes every element from the list.

### count

The number of elements in the list.

### insert(index, item)

Inserts `item` at `index`, shifting later elements along, and returns
`item`. `index` may be one past the last index, to append.

```wren
var list = ["a", "b", "c", "d"]
list.insert(1, "e")
System.print(list)  //> [a, e, b, c, d]
```

A negative `index` counts back from the end of the list as it will be
*after* the insert, so `-1` appends and `-2` inserts before the last
element:

```wren
var list = ["a", "b"]
list.insert(-1, "d")
list.insert(-2, "c")
System.print(list)  //> [a, b, c, d]
```

Aborts the fiber if `index` is not an integer or is out of bounds.

### removeAt(index)

Removes the element at `index`, shifting later elements back to close the
gap, and returns it.

```wren
var list = ["a", "b", "c", "d"]
System.print(list.removeAt(1))   //> b
System.print(list.removeAt(-1))  //> d
System.print(list)               //> [a, c]
```

Aborts the fiber if `index` is not an integer or is out of bounds.

### remove(value)

Removes the first element equal (`==`) to `value`, shifting later elements
back, and returns it. If no element matches, returns `null` and leaves the
list alone.

```wren
var list = ["a", "b", "c", "b"]
System.print(list.remove("b"))          //> b
System.print(list)                      //> [a, c, b]
System.print(list.remove("not found"))  //> null
```

### indexOf(value)

Returns the index of the first element equal (`==`) to `value`, or `-1` if
there is none.

```wren
var list = [0, 1, 2, 3, 4]
System.print(list.indexOf(3))   //> 3
System.print(list.indexOf(20))  //> -1
```

### swap(index0, index1)

Swaps the elements at `index0` and `index1`. Aborts the fiber if either
index is out of bounds.

```wren
var list = [0, 1, 2, 3, 4]
list.swap(0, 3)
System.print(list)  //> [3, 1, 2, 0, 4]
```

### addAll(other)

Appends every element of `other`, any [Sequence](help://wren:core:Sequence),
to the end of the list, in order. Returns `other`.

```wren
var list = [0, 1, 2]
list.addAll([3, 4])
list.addAll(5..6)
System.print(list)  //> [0, 1, 2, 3, 4, 5, 6]
```

### sort()

Sorts the list in place, smallest first, using each element's `<`
operator, and returns the list. It is a merge sort: O(n log n) whatever the
order of the list, and stable, so equal elements keep their order.

```wren
System.print([4, 1, 3, 2].sort())  //> [1, 2, 3, 4]
```

Every pair of elements must support `<`. Numbers do; strings do not, so
sorting strings needs a comparer (below). Aborts the fiber if an element
does not implement `<`.

### sort(comparer)

Sorts the list in place, ordered by the function `comparer`, and returns the
list. `comparer` takes two elements `a` and `b` and returns `true` if `a`
belongs before `b`. The default is `{|a, b| a < b }`.

```wren
var list = [9, 6, 8, 7]
list.sort {|a, b| a > b }
System.print(list)  //> [9, 8, 7, 6]
```

Strings have no `<`, so compare something that does — here, their lengths:

```wren
var words = ["kiwi", "fig", "banana"]
words.sort {|a, b| a.count < b.count }
System.print(words)  //> [fig, kiwi, banana]
```

Aborts the fiber if `comparer` is not a function.

### toString

The list as a string: its elements' `toString`s, separated by `, ` and
wrapped in brackets. Strings inside are not quoted.

```wren
System.print([1, "two", [3], null])  //> [1, two, [3], null]
```

### +(other)

Returns a new list with the elements of this list followed by those of
`other`, which can be any [Sequence](help://wren:core:Sequence). Neither
operand changes.

```wren
var letters = ["a", "b", "c"]
System.print(letters + ["d", "e"])  //> [a, b, c, d, e]
System.print([1] + (2..3))          //> [1, 2, 3]
```

### *(count)

Returns a new list with this list's elements repeated `count` times. Aborts
the fiber if `count` is not a non-negative integer.

```wren
System.print([1, 2] * 3)  //> [1, 2, 1, 2, 1, 2]
```
