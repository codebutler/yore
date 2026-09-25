# Lists

A list is an ordered collection of elements, numbered from zero. Write one as
comma-separated values in square brackets. The elements can be of any type,
mixed freely. Lists are instances of [List](help://wren:core:List).

```wren
var things = [1, "banana", true]
System.print(things) //> [1, banana, true]
```

## Reading elements

Pass an index to the subscript operator. Negative indexes count back from the
end.

```wren
var trees = ["cedar", "birch", "oak", "willow"]
System.print(trees[0])    //> cedar
System.print(trees[1])    //> birch
System.print(trees[-1])   //> willow
System.print(trees[-2])   //> oak
System.print(trees.count) //> 4
```

An index outside the list is a runtime error:

```wren error
var trees = ["cedar", "birch"]
System.print(trees[5])
//! Subscript out of bounds
```

## Slices

A [range](help://wren:guide:values) subscript returns a new list with the
elements in that range. Inclusive and exclusive ranges both work, and
negative bounds count from the end, so `list[0..-1]` copies the whole list.

```wren
var trees = ["cedar", "birch", "oak", "willow"]
System.print(trees[1..2])  //> [birch, oak]
System.print(trees[1...2]) //> [birch]
System.print(trees[0..-1]) //> [cedar, birch, oak, willow]
```

## Changing elements

Lists are mutable. Replace an element with the subscript setter:

```wren
var trees = ["cedar", "birch", "oak"]
trees[1] = "spruce"
System.print(trees) //> [cedar, spruce, oak]
```

`add` appends an element, and `insert` puts one at a position, moving the
rest along. You may insert right after the last element, but no further. A
negative index counts back from the size the list will have after the insert.

```wren
var letters = ["a", "b", "c"]
letters.add("d")
System.print(letters)   //> [a, b, c, d]
letters.insert(0, "z")
System.print(letters)   //> [z, a, b, c, d]
letters.insert(-2, "e")
System.print(letters)   //> [z, a, b, c, e, d]
```

`+` joins two lists into a new one, and `*` repeats a list.

```wren
System.print(["a", "b"] + ["c", "d"]) //> [a, b, c, d]
System.print([0] * 3)                 //> [0, 0, 0]
```

## Removing elements

`removeAt` removes the element at an index. `remove` removes the first element
equal to a value. Both return what they removed, and the elements after it
move up. `remove` returns `null` if the value isn't there.

```wren
var letters = ["a", "b", "c", "d"]
System.print(letters.removeAt(1))    //> b
System.print(letters)                //> [a, c, d]
System.print(letters.remove("a"))    //> a
System.print(letters)                //> [c, d]
System.print(letters.remove("nope")) //> null
```

`clear()` empties the list.

```wren
var trees = ["cedar", "birch"]
trees.clear()
System.print(trees)         //> []
System.print(trees.isEmpty) //> true
```

## Searching and sorting

```wren
var nums = [3, 1, 2]
System.print(nums.contains(2)) //> true
System.print(nums.indexOf(2))  //> 2
System.print(nums.indexOf(9))  //> -1
nums.sort()
System.print(nums)             //> [1, 2, 3]
nums.sort {|a, b| a > b }
System.print(nums)             //> [3, 2, 1]
```

`sort()` sorts in place in ascending order. The block form takes a function
that returns `true` when `a` belongs before `b`.

## Lists are sequences

A list is a [Sequence](help://wren:core:Sequence), so `for` walks it and the
sequence methods work on it. `map` and `where` return lazy sequences; call
`toList` to get a list back.

```wren
var nums = [1, 2, 3, 4]
System.print(nums.map {|n| n * n }.toList)       //> [1, 4, 9, 16]
System.print(nums.where {|n| n % 2 == 0 }.toList) //> [2, 4]
System.print(nums.reduce {|sum, n| sum + n })    //> 10
System.print(nums.join(", "))                    //> 1, 2, 3, 4
System.print(List.filled(3, "x"))                //> [x, x, x]
```

The [List](help://wren:core:List) reference lists every method.
