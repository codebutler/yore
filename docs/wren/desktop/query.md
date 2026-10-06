# Query

A `Query` is a live view of some of a [Store](help://ref:lib/store:Store)'s
records: what `where` and `sortBy` give. Its `items` is a
[Computed](help://ref:std/signal:ReadSignal) over the Store and every cell the
query's block reads, so a Repeater over a query keeps its rows across a
re-sort, and a label bound to `open.count` follows every tick.

```wren
import "std/signal" for Signal
import "lib/store" for Store
// In Wrench a Record generates this class; here it is written out.
class Todo {
  construct new(text) {
    _text = Signal.new(text)
    _done = Signal.new(false)
  }
  text { _text }
  done { _done }
  valid { true }
  data { {"text": _text.value, "done": _done.value} }
  cell_(name) { name == "done" ? _done : _text }
  static from(data) { Todo.new(data["text"]) }
}
var todos = Store.new(Todo)
var open = todos.where {|t| !t.done.value }.sortBy {|t| t.text.value }
todos.add(Todo.new("pear"))
todos.add(Todo.new("apple"))
System.print(open.items.value.map {|t| t.text.value }.toList) //> [apple, pear]
```

### items

The records the query holds now, in order, as a Computed.

### count

How many it holds. Live when read in a formula.

### first

Its first record, or null when it holds none.

### where(fn)

The records `fn` is true for, as a live query of their own.

### sortBy(fn)

The records ordered by what `fn` gives for each (a Num, a String or a Bool),
as a live query.

### find(fn)

The first record `fn` is true for, or null. Live when read in a formula.

### toString

The query and how many records it holds, as text.
