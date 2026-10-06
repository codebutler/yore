# StoreHistory

A `StoreHistory` is a [Store](help://ref:lib/store:Store)'s undo history,
its `history`. Every change to the Store is one step — `Add`, `Remove`,
`Move`, `Clear`, a field's `done → true`, or the label a `transact` gave —
kept as the operations that made it. Undo re-applies their inverses as a
new, unrecorded change; redo applies them again. A running Wrench form with
a Store in its tray shows this history in its History panel, and Ctrl+Z
undoes the last step.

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
var milk = todos.add(Todo.new("Milk"))
milk.done.set(true)
System.print(todos.history.timeline["steps"].map {|s| s["label"] }.toList) //> [Add, done → true]
todos.history.undo()
System.print(milk.done.value) //> false
```

### canUndo

Whether a step can be undone.

### canRedo

Whether an undone step can be redone.

### undo()

Undoes the last step: its changes are put back as a new, unrecorded change.
False when there is none.

### redo()

Redoes the last undone step. False when there is none.

### jumpTo(position)

Applies exactly `position` steps, undoing or redoing however many it takes.

### clear(reason)

Starts the history over, saying why — what a Store does when another
program writes its file.

### timeline

The steps, oldest first — the applied ones, then the undone ones — with how
many are applied, as the History panel reads them: a Map with `steps` (each
`{"id", "label"}`), `position`, `enabled`, `reset` (the `clear` reason's
step, or null) and `dropped`.

### subscribe(fn)

Hears every change to the history: a step recorded, undone or redone, the
history cleared. The Fn it returns stops it.
