# Store

A `Store` holds a program's records — a project's Record class, whose fields
are [Signal](help://ref:std/signal:Signal) cells — in order, as a live list.
Everything a formula reads of it follows it: `items`, `count`, a `where`
query, the `selection` cell. The Store tracks its records' cells too, so a
Checkbox linked to `todo.done` changes the Store: `persist` saves it and
`history` records the change as a step you can undo. In Wrench a Store is a
component in a form's tray; in code it is made like any object.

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
var todos = Store.new(Todo)   // .persist("Todos.json") keeps it in a file
var open = todos.where {|t| !t.done.value }
var first = todos.add(Todo.new("Milk"))
first.done.set(true)            // a store change: saved, and a step "done → true"
System.print(open.count) //> 0
todos.history.undo()
System.print(open.count) //> 1
```

Every change is one history step (`Add`, `Remove`, `Move`, `Clear`, a field's
`done → true`); `transact(label) { … }` makes many changes one step, and a
field's edits within half a second coalesce into one. Undo puts a step back
as a new, unrecorded change, so a shared Store (`share`, in a later slice)
undoes only what this peer did.

The records' plain shape is the Record's `<Name>Data`: what `persist` writes
as a JSON array, and what `from` rebuilds a record from.

### Store.new(type)

A Store of records of `type`, the Record class: `Store.new(Todo)`. The class
is what `persist` rebuilds records with (its `from`).

### items

Every record, in order, as a [Computed](help://ref:std/signal:ReadSignal): a
Repeater's Items or a formula reading `items.value` follows adds, removes and
moves.

### count

How many records it holds. Live when read in a formula.

### state

A Computed of `"loading"` while `persist` reads the file, `"ready"` once the
Store can be changed, or `"failed"` when the file could not be read (`error`
says why).

### error

A Computed of why loading failed, or null.

### valid

A Computed of whether every record's rules hold (each one's `valid`).

### selection

The selected record, or null: a cell a list control's Selected links to and
a detail field's formula reads (`store.selection.value.name`). Removing the
selected record clears it.

### history

The Store's undo history, a [StoreHistory](help://ref:lib/store:StoreHistory):
`undo`, `redo`, `jumpTo`, the `timeline` the History panel shows.

### add(item)

Adds a record at the end and returns it. One step, "Add".

### insert(index, item)

Adds a record at `index` and returns it. One step, "Add".

### remove(item)

Removes a record. One step, "Remove". A record the Store does not hold is
left alone.

### removeWhere(fn)

Removes every record `fn` is true for, as one step, "Remove".

```text
todos.removeWhere {|t| t.done.value }
```

### move(item, index)

Moves a record to `index`. One step, "Move".

### clear()

Removes every record. One step, "Clear".

### transact(label, fn)

Runs `fn`; every change it makes — adds, removes, cells set — is one step
named `label`. A transact inside another joins the outer one.

```text
todos.transact("Tick all") {
  for (t in todos.items.value) t.done.set(true)
}
```

### where(fn)

The records `fn` is true for, as a live [Query](help://ref:lib/store:Query).
The query follows the Store and every cell `fn` reads.

### sortBy(fn)

The records ordered by what `fn` gives for each (a Num, a String or a Bool),
as a live Query.

### find(fn)

The first record `fn` is true for, or null. Live when read in a formula.

### seed(data)

Starts the Store with records made from the maps in `data`, without adding
undo steps. Call it before `persist` to provide default data when the file
does not yet exist. An existing file takes precedence. Returns the Store:
`Store.new(Todo).seed([{"text": "First", "done": false}]).persist(path)`.

### persist(path)

Keeps the Store in the file at `path`: read now (`state` goes from
`"loading"` to `"ready"`, or `"failed"`), saved 400 ms after each change as
a JSON array of the records' plain shape, and read again when another
program writes the file — the history then starts over, saying so. A
missing file uses the rows from `seed`, or starts empty. Returns the Store, so
`Store.new(Todo).persist(path)` reads as one.

A path with no leading `/` (`"Todos.json"`, `"Lists/todos.json"`) is a file in
the program's own data folder: an app's is `Files.appDataFolder` of its app
id; a program that is no app (a script, a run in Wrench) keeps its files in a
folder named after it (`Program.title`, any `/` made `-`) inside
`Files.appDataFolder("scripts") + "/Data"`. A path from `/` is used as given.
The folders above the file are made on the first save.

### share(link, name)

Mirrors the records through the shared list called `name` of a
[Share](help://ref:lib/share:Share) (`store.share(share, "items")`): everyone
in its session holds the same records, by each one's `id`. A change someone
else makes lands in the records in place (nothing is recorded: the document
changed under you); a change made here is written to the list once the host
is there — `state` is `"loading"` until then, and nothing can be added or
removed — and the last writer of a record wins. Undo stays this program's
own steps. A Store may `persist` and `share` both: the host keeps the file,
and a session it hosts starts with the file's records (in either order —
`persist` then `share`, or `share` then `persist`). A Store that joins
somebody else's session leaves its own file as it is: what is changed there
is kept by the host. Returns the Store.

### ids

The records' ids, in order: the stable `id` each record carries in the file
and the shared list. A record undo or redo puts back keeps its id.

### path

The path `persist` keeps the Store in, or null.

### onReady(fn)

Runs `fn` once the Store is ready — now, when it already is. Returns the
Store.

### onFailed(fn)

Runs `fn` with the error text when loading fails — now, when it already has.
Returns the Store.

### dispose()

Lets go of the file watch and writes a pending save now. A Wrench form does
this for its tray Stores when it unloads.

### toString

The Store and how many records it holds, as text.
