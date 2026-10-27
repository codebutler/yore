# Wrench F16 — reactive data binding: design

**Status:** approved (Eric, 2026-10-01): every recommendation in § 18 accepted as written — § 19 records the decisions. Implementation follows § 17's slices, each a PR against `wrench-integration` stacked on the one before, starting from this doc's branch.
**Date:** 2026-10-01
**Branch of record:** `wrench-integration` (read at `a139c4163`).
**Replaces:** the F16 paragraph of
[2026-09-19-wrench-visual-basic-app.md](./2026-09-19-wrench-visual-basic-app.md)
(the `Table` value, `bindItems(people, "name")`, `bind("text", names,
"selected.email")`, the `validate` block) and its placement note in
[2026-09-23-wrench-coverage-track.md](./2026-09-23-wrench-coverage-track.md)
§ 3. The Document view control, also in that paragraph, is argued out of
F16 in § 13.
**Builds on:** G1's `std/signal`, `bind<Prop>`, `each` and the live-property
rule ([2026-09-25-wrench-g1.md](./2026-09-25-wrench-g1.md) § 0 ruling 3,
G1.2 as built); the type notation and checker, T1–T12
([2026-09-29-wren-type-hints.md](./2026-09-29-wren-type-hints.md)); F15's
UserControls and the part-embedding runtime
([2026-09-30-wrench-f15.md](./2026-09-30-wrench-f15.md),
[2026-09-30-f15-g7-handoff.md](./2026-09-30-f15-g7-handoff.md)); G6b-3's
YoreLink `Session`; G7's "a document is a value" runtime; the History panel
(`sdk/gui/document-history.ts`); the bindings generator and its `@wren-tray`
tag (`sdk/wren/gen/tags.ts`).
**Standing rules applied:** no VB6 nostalgia; no back-compat, shims or
migrations; bindings generated from TypeScript JSDoc; no app-specific code in
shared layers; existing system APIs first, every new one flagged (§ 16);
every code field a `CodeEditor` on the shared language service; expensive
work off the main thread.

## 0. Summary

1. **One reactive engine, in the VM.** A property that follows other values
   is a `Computed` pushed through the widget's generated `bind<Prop>`; that is
   G1.2's machinery, kept. F16 fixes the engine's one glitch (§ 2.2), adds
   `batch`, labels and cycle detection, and makes a flush of many pushes one
   message to the page (§ 10.3). The dependency graph never leaves the
   worker.
2. **Two spellings of one thing.** In code a property is given a live formula
   with `label.text = live { … }`; in the Properties pane the same row reads
   `= …`. Both become the same generated binding. `live` is a method on the
   form's base class, not a new word in Wren (§ 2.1).
3. **Records are project-level types with cells for fields.** A Record in
   the Project Explorer generates an annotated Wren class whose fields are
   `Signal(of T)` cells (`todo.done`), a `<Name>Data` T9 record for its plain
   shape (JSON, a Store's file, a YoreLink list), and its validation rules as
   computeds (§ 3). Two-way binding hands over the cell (§ 2.7).
4. **The component tray holds instances, below the form.** Signal, Computed
   and Timer first; Store next; YoreLink `Session` later. Tray items are form
   members in code (`todos`), edited in Properties, never on the surface.
   Catalog: `@wren-tray` on TypeScript classes, and a `#tray` attribute on
   the two Wren-side classes, feeding one list (§ 4).
5. **Repeater:** a container control whose children are a row template
   designed in place (or a UserControl); `items ← todos` in Properties,
   `item`/`index` in the template's formulas, and template events reach the
   host form's handlers with the item as extra parameters (§ 6). The
   form-based Todo sample has no row UI in code.
6. **Store, live queries, a selection cell** replace every cursor (§ 7).
   Transactions are labeled history steps; the run window's History panel
   shows them; a shared Store rides a YoreLink `SharedList` with per-peer
   undo.
7. **Cords** are the binding graph drawn on the form: for the selection, for
   all with Alt held or View ▸ Show Bindings; labeled, pulsing when a run is
   live, red on a cycle, amber on a failure; Verlet rope physics in a
   worker that sleeps when settled, a static catenary under reduced motion;
   Interface-Builder creation by Ctrl-drag or right-drag (§ 8).
8. **Formulas are typed by the T-series**, as one-expression units of the
   language service with the form as receiver: completion, hover, go to
   definition, `type-mismatch` against the row's type, the lvalue rule for
   two-way, a parks-the-VM rule, and static cycle detection (§ 11).
9. **Document view leaves F16** (§ 13): its whole cost is moving Quick
   Look's renderers from `shell/` down to where a toolkit widget may reach
   them, which is a layering slice of its own and shares nothing with
   binding.
10. **Ten slices** (§ 17), the engine first, cords and shared stores last;
    the Todo (Form) sample ships with the Repeater slice.

**Departures from the collected direction**, each argued where it lands and
listed in § 18: template events carry the item as handler *parameters*, not
`e.item` (§ 6.4); the show-all key is Alt (§ 8.2); Document view is split
out (§ 13); the old F16 text's `Table` value and `validate` block are gone
(§ 7, § 3.4).

## 1. What F16 is not

- **Not VB6's Data control**, its `DataSource`/`DataField` string pairs,
  `MoveFirst`/`MoveNext`, `AddNew`/`Update`, `Reposition`/`Validate`. A
  cursor is a position in a list; Wrench has a selection cell and live
  queries instead. Nothing in F16 is an invisible control on the surface
  (M1's rule stands; the tray is the one place a non-visual object lives,
  bindings plan Decision 8).
- **Not a second reactive system.** No binding engine on the page mirroring
  the VM's, no "binding expressions" with their own grammar: a formula is
  Wren, parsed by Wren's compiler, typed by the shared checker.
- **Not string paths.** A binding names its source as code does
  (`todos.value.count`), so rename follows it (§ 12.1) and the type checker
  reads it.
- **Not design-time execution.** F15 decision 5 stands: no VM runs in the
  designer. A bound property shows its default (or its formula text) until
  Run (§ 5.5). The cords' graph at design time is *static* (what formulas
  name), not a live engine.

  > **2026-10-27 note:** reversed for bound-row previews. A one-shot,
  > sandboxed headless boot now supplies each bound property's current
  > value to the canvas (see `2026-10-27-wrench-live-preview.md`).
  > Nothing stays running, and Load and handlers never run.

## 2. The reactive model

### 2.1 Vocabulary

| Word | Is | Today |
|---|---|---|
| **cell** | a writable reactive value: `Signal(of T)` | `std/signal` `Signal.new(v)`, `.value`, `.set(v)` |
| **formula** | a derived read-only value: `Computed(of T)` | `Signal.computed { … }` |
| **effect** | code that runs again when what it read changes | `Signal.effect { … }` |
| **binding** | an effect that writes one widget property from a formula or cell | `widget.bind<Prop>(source)` (G1.2's generic rule) |
| **live property** | a widget property whose read inside a formula tracks the widget's own change event | G1.2's `live_` rule (`slider.value`, `box.checked`) |
| **link** | a two-way binding: a cell drives a property, and the property's change event writes the cell | new, § 2.7 |

**`live { … }` in code.** The form's generated base class (prelude.ts
`formBaseSource`, and the UserControl base) gains one method:

```wren
live(fn) { Signal.computed(fn) }
```

so inside a form `label.text = live { "%(left.value) left" }` is Wren as it
stands today: a bare lowercase name with a block argument is a method call
on `this`. A module with no form writes `Signal.computed { … }`; the two are
the same object. Typing: `live(of R)(fn as Fn() as R) as Computed(of R)`.
`live` joins `RESERVED_NAMES` and `FORM_MEMBER_NAMES`, so no control, tray
item or user method may shadow it (the other base members F16 adds end in
`_` and are reserved already).

**Assigning a reactive value binds it.** A generated property setter given a
`Signal`, a `Computed` or a `Fn` binds instead of setting — the VM side of
the setter dispatches on the value's class to the generated `bind<Prop>`:

```wren
text=(value) { (value is Signal || value is Computed || value is Fn) ? bindText(value) : Host.callJSON("…text=", …) }
```

This is one generic emission rule beside G1.2's three (bind, each, live),
and it is what lets a Properties formula and `label.text = live {…}` compile
to the same thing. Its cost is the setter's declared type: `text=(value as
String or Signal(of String) or Computed(of String) or Fn() as String)` in
hover, SIGNATURES.md and the declarations. `bindText(…)` stays for anyone who
prefers the explicit spelling. *(Open question 2.)*

### 2.2 Evaluation: mark, then pull, then flush

The engine is `sdk/std/signal.wren`, kept. Its shape: a `Signal.set`
notifies its observers; a `Computed` marks itself dirty and notifies its own
observers (it is pull-based: the next read recomputes); an `Effect_` is
queued and run by `Reactive_.schedule`. Effects therefore see a consistent
world *if every stale mark lands before any effect runs*.

**Today that is not guaranteed.** `Reactive_.schedule` starts flushing the
queue the first time it is called while nothing is flushing — which is
inside `Signal.set`'s observer loop, before `set` has notified its remaining
observers. So an effect reached through the signal's *first* observer runs
before the signal's *other* observers have been marked. In the diamond
below, `a`'s observers are `b` then `c`; marking `b` queues the effect and
flushes it at once, and it reads `c`'s **old** value; then `c` is marked
and the effect runs again. That is a glitch, and a double run. F16.1 fixes
it with a two-phase set:

1. **Mark.** `set` walks every observer transitively: a computed marks dirty
   and recurses; an effect is appended to the queue. No effect runs.
2. **Flush.** When the outermost `set` (or `batch`) returns, the queue runs
   once, in order, each effect reading computeds that recompute on demand.

```wren
Signal.batch {
  todo.text.set("Milk")
  todo.done.set(true)
}   // one flush, every effect at most once
```

`batch` is added to `sdk/std/signal.ts` (Solid's `batch`) and to
`signal.wren`; the parity test (`signal.test.ts`) requires both. A set
inside a flush queues for the same flush (the queue is drained to empty).
A set inside a computed's evaluation is an error (`a formula may not
change a cell`), reported by name (§ 2.5).

### 2.3 Glitch-freedom

With two-phase set, the diamond is correct by construction:

```wren
var a = Signal.new(1)
var b = live { a.value * 2 }
var c = live { a.value + 1 }
Signal.effect { System.print("%(b.value) %(c.value)") }   //> 2 2
a.set(5)                                                   //> 10 6   (once)
```

Marking is O(reachable nodes) per change; recomputation is lazy, so a
computed nobody reads this flush is not evaluated. A widget binding is an
effect, so it runs once per flush however many of its inputs changed.

### 2.4 Cycles

**Static, in the designer.** Properties formulas, tray formulas and record
rules form a graph the designer can read without running anything: a node
per bound property, tray item and record rule; an edge from a formula to
every form member it names (the language service's symbol index over the
formula's unit, § 11.3); a two-way link adds the reverse edge. A cycle is a
Problems entry — `Binding cycle: total.Text → subtotal → total.Text` — and
every cord on it is red (§ 8.1). Saving is allowed; Run is not until the
cycle is gone (the same rule as a compile error).

**Dynamic, in the VM.** A computed that is asked for its value while it is
evaluating (re-entry through its own dependencies) aborts the fiber with
`CycleError: left → clearButton.enabled → left`. Computeds and effects take
an optional label (`Signal.computed(fn, label)`, `Signal.effect(fn,
label)`; TypeScript gains the same, parity-tested), and every binding Wrench
generates is labeled `<control>.<Prop>`, so the message names rows, not
anonymous fibers. In an IDE run the error lights the same cords red.

### 2.5 Errors

A formula is Wren, so it can fail (`null` member, a bad index, a `Fiber.abort`
in a method it calls). Rules:

- **The property keeps its last good value.** A binding whose formula fails
  does not write; nothing on screen flickers to a default.
- **Failed is a state, not a log line.** Each binding has a state
  `ready | failed`, and the error's text. Wrench shows a failed binding's
  cord in amber with the message in the label's tooltip, and one Problems
  row per binding while it stays failed; the Output panel logs the
  *transition* (ready → failed, failed → ready), never every evaluation.
- **In a made app** a failed binding logs once to the program's output and
  otherwise stays silent; an app's user never sees a dialog for a formula.
- **A formula may not change a cell.** `set` during evaluation aborts with
  the formula's label. Side effects belong in handlers and effects.

### 2.6 Async

**A formula never waits.** The VM parks its only fiber on a host call that
awaits (`Files.readText`, `Http.get`, a dialog), and a parked flush stalls
every other binding. The checker forbids it: a formula or tray Computed that
calls a member the generator marked `async` (every awaited TypeScript
promise; `program.ts`'s `async: isAsync && !tags.nowait`) gets the
diagnostic `formula-waits` — *`Files.readText` waits on the host; read it in
a handler or a Store.* This is declared, not guessed: the generator knows
which members park.

Asynchrony enters through **sources** whose state is cells:

| Source | Cells | Where |
|---|---|---|
| `Store(of T)` | `items`, `state` (`"loading" | "ready" | "failed"`), `error`, `selection` | § 7 |
| `Timer` | `enabled`, `interval`; event `Tick` | § 4.4 |
| YoreLink `Session` (through a shared Store) | `state`, `canEdit`, `members` as live properties | § 7.5, § 12.3 |

A formula reads `store.state.value == "ready"` and is correct whenever that
changes. `Pending`/`Ready`/`Failed` are therefore ordinary computeds over
`state`, nothing special in the engine.

### 2.7 Two-way: `link<Prop>`

A cell drives a property; the property's own change event writes the cell
back. G1.2 already marks which properties have a change event (the live
rule: `PropIR.sugar.live`). F16 adds the fourth generic rule: every
settable property with a change event gets `link<Prop>(cell as Signal(of
T))`:

```wren
doneBox.linkChecked(todo.done)
// is
doneBox.bindChecked(todo.done)
doneBox.onChange {|e| todo.done.set(doneBox.checked) }
```

with the write guarded against echo (a set to the value the cell already
holds is a no-op, `Signal.set`'s rule). `link` takes a `Signal` only — a
`Computed` has no `set`, so the checker refuses it (`type-mismatch`). In the
Properties pane a binding is two-way when its formula is an **lvalue** (a
chain whose type is `Signal(of T)`: a record field, a tray Signal, `store.
selection`) and the user chose `↔`; a non-lvalue formula offers no `↔`
(§ 5.3).

### 2.8 Worked code

**Code-only flow** — G1.4's Todo (Code), as F16.1 lets it read. The `Todo`
class is the one the Records editor would generate (§ 3.2), written out so
the sample stays a code-only project:

```wren
import "gui/toolkit" for Window, Box, Input, Button, Checkbox, Text, Spacer
import "std/signal" for Signal
import "lib/store" for Store

record TodoData { text as String, done as Bool }

class Todo {
  construct new(text as String) {
    _text = Signal.new(text)
    _done = Signal.new(false)
  }
  static from(data as TodoData) as Todo {
    var t = Todo.new(data["text"])
    t.done.set(data["done"])
    return t
  }
  text as Signal(of String) { _text }
  done as Signal(of Bool) { _done }
  data as TodoData { {"text": _text.value, "done": _done.value} }
}

class Main {
  static run() {
    var todos as Store(of Todo) = Store.new(Todo).persist("/Home/Documents/Todos.json")
    var open = todos.where {|t| !t.done.value }           // a live query
    var left = Signal.computed { open.count }             // Query.count is live

    var entry = Input.new()
    entry.placeholder = "What needs doing? Enter adds it"
    entry.onEnter {|e|
      var text = entry.value.trim()
      if (text == "") return
      todos.add(Todo.new(text))                           // one history step: "Add"
      entry.value = ""
    }

    var list = Box.new().flow("column").gap(4).each(todos.items) {|todo|
      var box = Checkbox.new().linkChecked(todo.done)      // two-way: the cell
      box.text = todo.text                                 // a cell binds (§ 2.1)
      var remove = Button.new("Remove")
      remove.onClick {|e| todos.remove(todo) }
      return Box.new().flow("row").gap(8).children([box, Spacer.new(), remove])
    }

    var status = Text.new()
    status.text = Signal.computed { left.value == 1 ? "1 thing left" : "%(left.value) things left" }
    var clear = Button.new("Clear Done")
    clear.enabled = Signal.computed { left.value < todos.count }
    clear.onClick {|e| todos.transact("Clear done") { todos.removeWhere {|t| t.done.value } } }

    Window.new().title("Todo").setBodySize(380, 300).children([
      Box.new().flow("column").p(12).gap(8).fill().children([
        entry, list.grow().scrollY(), Box.new().flow("row").gap(8).children([status, Spacer.new(), clear])
      ])
    ]).show()
  }
}
```

**Designer flow** — the form-based Todo (§ 14.1). The user designs a form
with an `Input` (`entry`), a `Repeater` (`list`) holding a `Checkbox`
(`doneBox`) and a `Button` (`removeButton`) as its row template, a `Label`
(`status`) and a `Button` (`clearButton`); a tray `Store` (`todos`, of
`Todo`, persisted) and a tray `Computed` (`left`). Properties: `list.Items =
todos`, `doneBox.Checked ↔ item.done`, `doneBox.Text = item.text`,
`status.Text = left.value == 1 ? "1 thing left" : "%(left.value) things left"`,
`clearButton.Enabled = left.value < todos.count`. The user writes **only
handlers**:

```wren
import "gui/form" for Form
import "gui/toolkit" for Button, Input, PressSample, TextControlEnterEvent

class Main is Form {
  entryEnter(e as TextControlEnterEvent) {
    var text = entry.value.trim()
    if (text == "") return
    todos.add(Todo.new(text))
    entry.value = ""
  }
  removeClick(e as PressSample(of Button), item as Todo) {
    todos.remove(item)
  }
  clearClick(e as PressSample(of Button)) {
    todos.transact("Clear done") { todos.removeWhere {|t| t.done.value } }
  }
}
```

What Wrench generates into the form's base class (prelude.ts), beside the
control getters it already emits:

```wren
class Main__Form_ is Form {
  // … fid_, id_, control getters, raise_ as today …
  todos { WrenchTray_.own_(this, "t_todos") }        // Store(of Todo)
  left  { WrenchTray_.own_(this, "t_left") }         // Computed(of Num)
  live(fn) { Signal.computed(fn) }
  tray_() {
    WrenchTray_.make_(this, "t_todos", Fn.new { Store.new(Todo).persist("/Home/Documents/Todos.json") })
    WrenchTray_.make_(this, "t_left",  Fn.new { Signal.computed(Fn.new { todos.where {|t| !t.done.value }.count }, "left") })
  }
  bindings_() {
    status.text = Signal.computed(Fn.new { left.value == 1 ? "1 thing left" : "%(left.value) things left" }, "status.Text")
    clearButton.enabled = Signal.computed(Fn.new { left.value < todos.count }, "clearButton.Enabled")
    WrenchRepeat_.items_(this, "c_list", todos.items)
  }
  rowBindings_(row, item as Todo, index as Num) {
    row.doneBox.linkChecked(item.done)
    row.doneBox.text = item.text
  }
}
```

Load order per form: controls built (host) → `tray_()` → `bindings_()` →
the user's Load handler. Unload disposes bindings, then tray items (a Timer
stops, a Store flushes its file).

## 3. Records

### 3.1 In the project

The Project Explorer gains a **Records** node between UserControls and
Modules: Forms / UserControls / Records / Modules. (F15 decision 1 keeps the
visual kind's name as UserControls; this doc does not rename it.) Add Record
creates `Record1`; selecting a Record shows its Properties: (Name), Fields,
Rules. Fields is a list row whose "…" opens the **Records editor**, a
`DataTable` of `Name | Type | Default | Required` plus the rule rows beneath
(§ 3.4). Every type cell is a `CodeEditor` command line in the type notation
(`List(of String)`, `Num or Null`), checked by the type parser; a default is
a Wren expression evaluated once per `new`.

### 3.2 What a Record generates

For a Record `Todo { text as String; done as Bool = false }`, the prelude
emits — before the project's text, like the form bases — and the language
service declares (read-only Go to Definition, like a generated class):

```wren
record TodoData { text as String, done as Bool }

class Todo {
  construct new(text as String) {
    _text = Signal.new(text)
    _done = Signal.new(false)
    _problems = Signal.computed(Fn.new { Todo.check_(this) }, "Todo.problems")
  }
  static from(data as TodoData) as Todo { … each field from the map, defaults for absent keys … }
  text as Signal(of String) { _text }
  done as Signal(of Bool) { _done }
  data as TodoData { {"text": _text.value, "done": _done.value} }
  problems as Computed(of List(of String)) { _problems }
  valid as Bool { _problems.value.isEmpty }
}
```

- **Constructor parameters are the required fields, in declaration order.**
  Wren has no named arguments, so `Todo.new("Milk")`; fields with a default
  are set after. A record with no required field is `Todo.new()`.
- **Fields are cells** (`Signal(of T)`), the G1 Todo's shape. Code reads
  `todo.done.value` and writes `todo.done.set(true)`; a binding takes the
  cell itself (`linkChecked(item.done)`, `text = item.text`). This keeps one
  notion of "a value that can change" instead of a second, record-only one.
  *(Open question 3 weighs the alternative — value accessors with a hidden
  cell — and recommends cells.)*
- **Identity is the object.** `each`, a Repeater and a Store key rows by
  identity (`mapArray`), so editing a field never rebuilds a row; replacing
  a record does.
- **`<Name>Data` is the plain shape**: what a Store writes to its file, what
  a YoreLink `SharedList` carries, what `JSON.stringify` sees. It is an
  erased T9 record, so `todo.data["text"]` is typed and `Todo.from(parsed)`
  checks its keys. This answers the type-hints plan's open question 5 for
  F16: a Record is **both** — the class carries behaviour and cells, the T9
  record carries the wire shape, and `from`/`data` are the only two places
  they meet. *(Open question 4.)*

### 3.3 Where a Record may be used

Anywhere a type is written: a tray Signal's type (`List(of Todo)`), a Store's
item type, a handler parameter, a UserControl's exposed property type (F15
decision 5's set grows by the project's Records), a field of another Record
(`owner as Contact or Null`), a Repeater's `item`. The language service
learns the class and the T9 record from the provider (`classes()`,
`records`), so hover, completion and `unknown-key` work in formulas and code
alike.

### 3.4 Validation rules (replaces the old `validate` block)

Rules live on the Record, not on a binding, so every view of a record agrees
on what is wrong with it:

| Column | Example |
|---|---|
| Field (optional) | `text` |
| When (a Bool formula in the record's own scope) | `text.value.trim() != ""` |
| Message | `A todo needs text.` |

`problems` is the messages of every rule whose formula is false, in order;
`valid` is `problems.isEmpty`. Both are computeds, so `saveButton.enabled =
contact.valid` and `errorLabel.text = contact.problems.value.join("\n")` are
ordinary bindings, and a Store exposes `valid` over its items (§ 7.3). Rule
formulas are typed like any formula (§ 11), with the record class as
receiver. A rule may not wait (§ 2.6).

## 4. The component tray

### 4.1 The strip

A strip under the design surface, inside the Design tab, outside the form's
frame — a `Toolbar`-height row of chips, horizontally scrolling, one Tab
stop with Left/Right/Home/End over the chips. Each chip: the kind's glyph,
the name, and its type in dim text (`todos  Store(of Todo)`). The strip is
empty-state text until the first item ("Drop a component here, or choose
Add ▸ Component."). It is **not** a dock panel: the tray belongs to the form
it is under, and moving it away would hide which form owns which state.

A chip is selected like a control (click, arrows); Properties then shows the
item's rows; Delete removes it (one history step); F2 renames; double-click
focuses its Value/Formula row; right-click: Rename, Delete, Bind…, Find
Code Uses (the References panel over the member). Dropping a tray kind from
the Toolbox's **Components** group anywhere on the form lands it in the
tray, never on the surface.

### 4.2 Kinds, and where the catalog comes from

| Kind | Class | Properties rows | Events | Lands |
|---|---|---|---|---|
| Signal | `std/signal` `Signal(of T)` | (Name), Type, Value (a Wren expression, evaluated once at load) | — | F16.3 |
| Computed | `std/signal` `Computed(of T)` | (Name), Formula (`=`), Type (optional; else inferred) | — | F16.3 |
| Timer | `std/timers` `Timer` (new, § 4.4) | (Name), Interval, Enabled | Tick | F16.3 |
| Store | `lib/store` `Store(of T)` (§ 7) | (Name), Of (a Record), Persist (a path or none), Share (a session item or none) | Ready, Failed | F16.6 |
| Session | `net/yorelink` `Session` | (Name), Role (host / join at run), Scheme | StatusChange, MembersChange | F16.9 |

**The catalog is one list, read from declarations, never a side table.**

- A TypeScript class tagged `@wren-tray` (Timer, Session; later Http,
  Room) is generated into `sdk/wren/generated/designer/<Class>.ts` with
  `tray: true`, its Properties rows from its settable properties and its
  Events from its `on<Event>` hooks — the same emitter that gives every
  widget its designer metadata (`DesignerControl`), with `size`/`icon`
  replaced by a tray glyph.
- `Signal`, `Computed` and `Store` have no TypeScript class to tag: `Signal`
  and `Computed` are `signal.wren`'s classes mirroring `signal.ts`'s
  *functions*, and `Store` is a Wren library module over existing services
  (§ 7). They carry Wren's own attribute syntax, `#tray` (as `#deprecated`
  is read today), on the class in their source; the library loader, which
  already parses attributes, adds them to the same catalog with rows from
  their annotated public setters. *(Open question 1.)*

Both routes end in one `TrayKind { kind, module, class, icon, rows, events,
typeParams }` list; the Toolbox's Components group and the tray's drop
targets read it. The system `Tray` service (`import "system/tray"`, the
taskbar) is unrelated; UI copy says **component** where it must
disambiguate.

### 4.3 Lifecycle and code access

A tray item is **a member of the form**, like a control: the base class has a
getter per item (§ 2.8), so code says `todos`, `tick.enabled = true`,
`left.value`. Items are made in `tray_()` before `bindings_()` and before
Load, in tray order (so a Computed's formula may name a Signal before it);
one set per form copy; disposed at Unload in reverse (a Timer cancelled, a
Store flushed, a Session left). Item names share the control namespace
(`validateControlName`), so a chip and a control cannot both be `todos`,
and renaming one renames its uses (§ 12.1).

Guideline, shown in the kind's description pane: **the tray holds the form's
own state; code holds shared or complex state.** A list the form shows, a
count it displays, a timer it ticks on: tray. A model two forms share, a
network protocol, anything with methods of its own: a class in a module,
reached from a tray Signal's Value or from Load.

### 4.4 Timer: a constructible class

Today `Timers.every(ms, fn)` returns a `TimerHandle` with a private
constructor — system-made, so not droppable. F16.1 adds to
`sdk/std/timers.ts`:

```ts
/** A timer: ticks every `interval` ms while enabled. @wren-tray */
export class Timer {
  constructor(options: { interval: number; enabled?: boolean })
  get interval(): number; set interval(ms: number)
  get enabled(): boolean; set enabled(on: boolean)
  onTick(fn: () => void): this
  cancel(): void
}
```

`Timers.every`/`after` return a `Timer`; `TimerHandle` is deleted (no
back-compat: the eight samples that hold one are rewritten; the surface is
the same members). The designer wires `Tick` like a control event
(`handlers: { Tick: ticked }`, stub `ticked(e as TimerTickEvent)`).

## 5. Properties formulas

### 5.1 The row

Any Properties row except (Name), Tab Index, the design-only rows (Locked,
Hidden, Rows) and the form's own frame switches can hold a formula: text,
numbers, booleans, enums, colours, fonts, lists, geometry (`width`, `x`),
`visible`, `enabled`. A bound row's value cell shows, in the accent colour:
a direction glyph (`←` one-way, `↔` two-way), then `= ` and the formula's
text, ellipsized; the row's description pane adds the formula's type and
state. The control itself wears a small `=` badge in its corner on the design
surface whenever any of its rows is bound, cords shown or not.

Typing `=` on a selected row, choosing Edit Formula… from its context menu,
or clicking a bound cell opens the **formula popover**. The grid is
`sdk/gui` and the language service is `sdk/wren`, above it, so the grid
does not host the editor: it gains a `bound` presentation per row and an
`onEditFormula(key, typed?)` request, and Wrench owns the popover (§ 16).
Unbind (context menu) returns the row to its default value, one step.

### 5.2 The popover

Anchored to the row (`openPopover`): the target in words (`Text as String`),
a one-line `CodeEditor.commandLine()` in Wren wired to the formula's unit
(`wireCodeLanguage` with `commandLine: true`: completion, hover, F12,
diagnostics inline), a `↔` toggle enabled only when the formula is an lvalue
(§ 2.7), the formula's type and the first diagnostic as a status line, OK
and Cancel. Enter commits as one history step (`Bind Text ← left.value`,
`Rebind …`, `Make Text two-way`); Escape cancels and restores. The
popover's Escape is pushed on the keyboard broker above the designer's, as
`wireCodeLanguage` does for completion.

### 5.3 What a formula may be

| Formula | Binds as |
|---|---|
| a cell — `item.done`, `todos.selection`, a tray Signal | the cell itself; `↔` offered when the row's property has a change event |
| a Computed — `left`, `store.items` | the computed, one-way |
| any other expression — `"%(left.value) left"`, `width - 20` | `Signal.computed { expr }`, one-way |

A cell-typed formula whose cell holds `T` fits a row of type `T` without
`.value`: the designer binds the cell (that is what makes two-way possible).
Any expression that *uses* a value writes `.value`, as code does. The
checker enforces both (§ 11.2).

**Null in a chain.** Master/detail formulas pass through `T or Null`
(`rolodex.selection.value.name`). A formula whose chain's type is `or Null`
at any step binds as a guarded computed: a null step yields the row's
default (an empty text, `false`, the theme colour) instead of aborting.
This is the designer's own rule for *its* formulas, not Wren's: the
generated computed is `var s = rolodex.selection.value; s == null ? "" :
s.name.value`, and the row's description says so. `possibly-null` is not
reported inside a Properties formula for that reason; `unknown-member`
still is.

### 5.4 Other formula homes

The same popover edits a tray Computed's Formula, a tray Signal's Value (a
plain expression, run once; `=` is not written there), a Record rule's When,
and a Repeater's Items. Menu items' `text`, `checked`, `enabled` and
`visible` are rows too, so a menu item's check can follow a cell.

### 5.5 Design time

No code runs in the designer. A bound text-shaped property paints its
formula in muted italics on the surface (`= left.value …`); every other
bound property paints its default. The `=` badge and the cords say the
rest. *(Open question 9.)*

> **2026-10-27 note:** superseded. The canvas now paints a bound property's
> current value, computed by a one-shot sandboxed headless boot of the
> project's module code, components and bindings; the formula stays in
> Properties. Until a first preview lands, or when one fails, the formula
> and defaults above still show. See `2026-10-27-wrench-live-preview.md`.

## 6. Repeater

### 6.1 The control

`Repeater` is a container control (Toolbox ▸ Lists) whose children are a
**row template**. Rows: Items (`=`, required), Direction (`column` / `row`),
Gap, Empty (text shown with no items), Selectable (boolean), Selected
(`=`, a cell of the item type, two-way), Rows (design-only: how many ghost
copies to draw, default 3). Events: ItemActivate (double-click or Enter on a
row when selectable), SelectionChange.

At design time the Repeater's box shows the template once at the top with
`item` placeholders (a Label bound to `item.text` reads `= item.text`) and
`Rows − 1` faded ghost copies below, so the layout is judged with several
rows without a VM. Template controls are ordinary controls of the form with
`parent: <repeater id>`, selected, aligned and bound like any other; they
have names (`doneBox`) for Properties and the Outline, and they are **not**
form members in code — a row's control exists per item, so `doneBox` on the
form class would be ambiguous. Code reaches a row's control only through an
event's `e.source`.

**A UserControl as the row.** Template = a placed UserControl (F15) is
allowed and often right: drop one into the Repeater, bind its exposed
properties to `item.*`, wire its raised events. The Repeater then embeds
one UserControl instance per item (F15's `embedPart`).

### 6.2 Items

`Items` accepts `List(of T)`, `Signal(of List(of T))`, `Computed(of List(of
T))`, `Store(of T)` or `Query(of T)` — anything `each` takes, plus a Store or
Query (whose `items` is read). Rows are keyed by item identity
(`mapArray`), so a toggled field never rebuilds a row, a reordered list
moves rows, a removed item disposes its row's scope (its bindings, its
embedded controls).

### 6.3 Per-row scope

Inside the template, formulas see two more names: `item` (the Repeater's
item type, from `Items`'s element type — `Todo`) and `index` (`Num`). The
language service's provider adds them as `globals(unit)` of every formula
unit under that Repeater (§ 11.1). Wrench generates one `rowBindings_(row,
item, index)` per Repeater (§ 2.8) and the runtime calls it once per row
with that row's control handles.

### 6.4 Events: the item as a parameter (departure)

A template control's event is wired on the host form like any other
(`handlers: { Click: removeClick }`). The runtime raises it with **extra
arguments**: `[e, item, index]`. `formBaseSource`'s `raise_` already passes
the first `arity` arguments a method declares, so `removeClick(e)` gets the
sample alone and `removeClick(e, item)` gets the item too; the typed stub
Wrench writes is `removeClick(e as PressSample(of Button), item as Todo,
index as Num)` (the author deletes what they do not need).
`handler-mismatch`, which refuses more than one parameter today, allows two
or three for a handler wired inside a Repeater and checks their annotations
(`Todo`, `Num`).

The direction asked for `e.item`. The bindings fill `source` on every
sample class the toolkit generates; filling `item`/`index` the same way
would put a Wrench concept on every toolkit event (a shared layer carrying
an app's idea, which CLAUDE.md bans), and type it `Any` or by a
Wrench-only special case in the checker. Parameters are typed by the
existing T3 stub, need no new class, and cost one extra word at the call
site. *(Open question 5.)*

### 6.5 The toolkit widget

A Wrench control is a toolkit widget (G1 ruling 4). Today's `Column` has
`each` but no selection; a Repeater with Selectable needs the one-Tab-stop,
roving-selection, Enter-activates contract `SelectList`, `Tree` and
`DataTable` share, over arbitrary row widgets. F16.5 adds
`sdk/gui/internal/widgets/repeater.ts` — `Repeater`: a flow container with
`direction`, `gap`, `empty(text)`, `selectable`, `selected`/`bindSelected`,
`onActivate`, `onSelectionChange`, keyboard from `list-navigation.ts`,
`each` inherited — with Tasks' list as its first TypeScript consumer (its
`each` + `ListRow` rows move onto it; no visual change, byte-compared). The
template/`item` semantics are Wrench's; the widget knows only rows.

## 7. Store, queries, selection, validation

### 7.1 Where it lives

`sdk/lib/store.wren`, module `lib/store` — a Wren library module (the
standing of `std/signal` and `std/json`): `Store(of T)`, `Query(of T)`,
`Transaction`. The dependency graph must live in the VM, and a Store is a
graph of cells, so the Store is VM-side; its two host needs are a file and a
shared list, and both already have public services — `system/files` and
`net/yorelink`. No new TypeScript class, no mirror on the page.
*(Open question 8.)*

### 7.2 API

```wren
class Store(of T) {
  construct new(type as Class(of T))                 // Store.new(Todo)
  persist(path as FilePath) as Store(of T)           // load now (state "loading" → "ready"/"failed"), save debounced
  share(list as SharedList) as Store(of T)           // mirror a YoreLink list (§ 7.5)

  items as Computed(of List(of T))                   // every record, in order
  count as Num                                        // live
  state as Computed(of "loading" or "ready" or "failed")
  error as Computed(of String or Null)
  valid as Computed(of Bool)                          // every item's valid (§ 3.4)
  selection as Signal(of T or Null)                   // the selection cell

  add(item as T) as T                                 // each a history step named "Add", "Remove", …
  insert(index as Num, item as T) as T
  remove(item as T)
  removeWhere(fn as Fn(T) as Bool)
  move(item as T, index as Num)
  clear()
  transact(label as String, fn as Fn)                 // one history step; nested transacts join the outer
  where(fn as Fn(T) as Bool) as Query(of T)
  sortBy(fn as Fn(T) as Any) as Query(of T)
  find(fn as Fn(T) as Bool) as T or Null              // live when read in a formula

  history as StoreHistory                              // undo/redo/timeline/jumpTo (§ 12.2)
  onReady(fn as Fn)
  onFailed(fn as Fn(String))
}

class Query(of T) {
  items as Computed(of List(of T))
  count as Num
  first as T or Null
  where(fn) as Query(of T)
  sortBy(fn) as Query(of T)
}
```

- **A Store tracks its records' cells.** Editing `todo.done` through a
  linked Checkbox is a store change: the Store observes every item's cells
  (an effect per record, disposed when the record leaves), so `persist`
  saves it, `history` records it (`done → true`, coalesced per burst as
  document editors do) and a shared list mirrors it. Code never calls
  `update`.
- **Live queries are computeds** over `items` and the cells they read, keyed
  by identity, so a Repeater over a Query keeps its rows across a re-sort.
- **One selection per Store**, a cell of `T or Null`: a Repeater's
  `Selected ↔ rolodex.selection`, detail fields `= rolodex.selection.value.
  name` (guarded, § 5.3). A list control with its own selection
  (`SelectList`, `DataTable`) links it the same way.
- **`Class(of T)`** — passing the record class so `from` can rebuild items —
  is a small addition to the type model (§ 11.4); until it lands,
  annotating the tray item's type (`Store(of Todo)`) supplies `T`.
- **Persistence** is the G7 shape: the file is one JSON array of
  `<Name>Data`, written through `Files.write` debounced 400 ms, read on
  `persist`, re-read on `Files.watch` when another program writes it.
  Loading never clears `history`.

### 7.3 Validation

`store.valid` is `items.every {|t| t.valid }`; a Repeater row shows its own
item's `problems`. There is no per-binding `validate` block (old F16 text):
rules on the Record are the one place, so a Store, a Repeater row and a
detail form cannot disagree.

### 7.4 Transactions and history

Every mutating member records one labeled step; `transact(label) { … }`
makes many one. A step is the inverse operations (field writes, insert/
remove with the record kept), so undo re-applies inverses as a new,
unrecorded change — the shape a shared store needs (§ 12.3). `history` is a
`WrenchHistory`-shaped object (`undo`, `redo`, `canUndo`, `timeline`,
`jumpTo`, `subscribe`, `record`) so the run window's History panel can show
it (§ 10.5).

### 7.5 Shared stores

`store.share(session.list("todos"))` mirrors a YoreLink `SharedList` of
`<Name>Data`: the list's `onChange` applies remote changes to the Store's
records in place (by a stable `id` key the Store adds to the data), and
local transactions write to the list while `session.canEdit`. Before the
host is verified the Store is read-only (`state` stays `"loading"` until
`waitForHost`), the F19/YoreLink rule. A Store may `persist` and `share`
both: the host persists, peers hold a copy.

## 8. Cords

### 8.1 What shows, and how

A cord joins a bound property's control to its source: the control a
formula names, or the tray chip. A formula naming several members draws
one cord per member it reads (two sources, two cords, one label each). The
target end sits on the midpoint of the bound control's edge facing the
source; the source end on the source control's facing edge, or the chip's
top centre. The label — `Text ← left`, `Checked ↔ item.done`, `Items ←
todos` — rides the cord's midpoint segment, always horizontal, in a small
tinted chip; its tooltip is the whole formula and the binding's state.

Colour: accent at rest; **red** on a static cycle (§ 2.4) or a dynamic one
reported by an IDE run; **amber** when an IDE run reports the binding
failed (§ 2.5); a brighter **pulse** travels source → target when an IDE
run reports the binding fired. Cords of a hidden (Outline eye) control are
hidden with it.

**When.** Cords show for the selection (every cord touching a selected
control or chip, both directions), for all bindings while **Alt** is held,
and permanently with **View ▸ Show Bindings** (Ctrl+Alt+B; a
`StatusToggle` in the status bar mirrors it). Alt also bypasses snap during
a drag; holding it while dragging shows the cords swinging as the control
moves, which is the right picture to see. *(Open question 6.)* Click a
label to select the binding: Properties jumps to the row and opens its
description; double-click opens the formula popover; Delete unbinds (one
step). Hovering an end shows a grab cursor: dragging it rebinds (§ 8.4).

**Cap.** A form with more than 300 bindings draws all cords only for the
selection and says so in the status bar; Show Bindings then shows the tray's
cords only.

### 8.2 Layer

Cords are not drawn in `DesignSurface.overlay(…)`: that layer is
`absolute().inset(0)` inside the surface, so it is clipped to the form's box
and scrolls with the Artboard's stage, while a tray cord must reach the
strip below the Artboard. The cords layer is instead a `Canvas` of
Wrench's own view, absolutely positioned over the whole Design-tab work
area — the Artboard's viewport **and** the tray strip — above both, with
`noPointer()` (the surface and the strip keep every gesture), painted by
`canvasPainterWorker`: the physics and the paint run in the cords' own
module worker (`apps/wrench/cords-worker.ts`, DOM-free app code, the
Clock-face pattern). Labels and end grips are small positioned widgets on
the main thread (so they are real text: hover, click, accessibility),
moved when the worker posts settled midpoints (every frame while a cord is
awake, coalesced to one message per frame; none while asleep).

The worker receives: anchor points per cord in the layer's coordinates — a
control's rect from `placed()` translated by the surface's offset within
the Artboard and the Artboard's scroll position, a chip's rect measured in
the strip — the show set, states (cycle/failed), pulses, the reduced-motion
flag, and the display scale; it posts settled midpoints and sleep/wake
transitions. Anchors are re-sent on every `DesignChange`, on resize
(`onResize` bubbles) and on the Artboard's scroll, so a dragged control's
cords follow it live and a scrolled form keeps its cords attached. A cord
whose control end is scrolled out of the Artboard's viewport is clipped at
the viewport's edge, as the control is.

### 8.3 Physics

Verlet integration with fixed-length segments, pinned ends.

| Parameter | Value |
|---|---|
| Segments per cord | `clamp(round(L / 14), 8, 24)`, L = chord length (px) |
| Rest length | `L × (1 + slack) / segments`, slack 0.12, extra length ≥ 20 px |
| Gravity | 1200 px/s² down, scaled by the surface's device scale |
| Step | fixed Δt = 1/120 s; 2 substeps per 60 Hz frame; at most 4 on a slow frame, then the frame is clamped (no spiral of death) |
| Constraints | 6 relaxation passes per substep over the distance constraints; ends pinned every pass |
| Damping | velocity × 0.985 per substep |
| Wake | an anchor moved > 0.5 px, a cord created or rebound, a pulse, a hover on an end |
| Sleep | every point moved < 0.02 px for 30 consecutive frames → the cord is asleep: not stepped, painted from its cached polyline, no messages |
| Snap-on bounce | an impulse of 240 px/s along the chord's normal at the moment of attach |
| Recoil | on cancel the free end springs back to the source over 180 ms (ζ = 0.6), then the cord is removed |
| Pulse | a highlight 40 px long travelling source → target at 600 px/s; pulses on one cord coalesce to one per 100 ms |

**Reduced motion** (the canvas's environment's preferences —
`reducedMotion` in `sdk/platform/ui-environment.ts`, reached through
`environmentOf(canvas)`): no simulation. Each cord is a catenary `y = a·cosh(x/a)` fitted to the same
slack between its anchors, recomputed only when an anchor moves; a pulse is
a 150 ms brightness blink; creation attaches without a bounce; cancel
removes without a recoil.

**Budget.** 100 awake cords × 16 points × 6 passes × 2 substeps ≈ 19 k
constraint solves per frame: under 0.5 ms in the worker, measured gate ≤ 2 ms
for 200 awake cords on the dev Mac. Paint ≤ 1.5 ms per frame. Main thread:
0 ms of physics; one `postMessage` per frame while anything is awake, none
asleep. Idle cost of a settled form: zero. Memory: under 100 bytes per
point, under 1 MB at the cap. A `localStorage["yore.wrench.cordsDebug"]="1"`
flag traces wake/sleep, step time and message counts (`[wrench-cords]`).

### 8.4 Creation: Ctrl-drag, right-drag, drop, pick

- **Begin.** Ctrl-drag (or right-button drag) from a control or a tray chip
  past the drag threshold starts a connect drag: `DesignSurface` reports it
  through a new gesture hook, `onConnect({ from, phase: "begin" | "move" |
  "end", x, y, over })` (§ 16); a Ctrl-click without a drag keeps its
  selection meaning, and a right-click without a drag still opens the
  context menu on release.
- **Pull.** A live rope follows the pointer from the source's facing edge
  (the worker pins its free end to the pointer each frame). Every valid
  target — a control or chip with at least one compatible binding (§ 8.5)
  — gets a soft accent ring; the one under the pointer brightens.
- **Drop on a target.** The rope attaches provisionally and a popup
  (`openMenu` at the drop point) lists compatible bindings, most likely
  first, each row a preview of the label it would make (`Checked ↔
  item.done`, `Text ← todos.count`); the last row is *Other formula…*,
  which opens the formula popover prefilled with the source's name. Picking
  one commits the binding as one history step; the cord snaps on with a
  bounce. Escape, or a click away, recoils.
- **Drop on nothing** (or Escape mid-drag) recoils and binds nothing.
- **Rebind.** Dragging a cord's target end to another control, or its source
  end to another source, re-runs the popup for the new pair; the step is
  `Rebind Text ← …`. Dropping on nothing recoils to where it was.

Cords point designer → controls and tray only. A formula may name a form
member defined in code (a method, a field), and the Properties row accepts
it, but no cord is drawn to code and the creation gesture never offers it.

### 8.5 Compatible bindings

For a drop from source S onto target T, the candidates are every settable
row of T (type `TT`) paired with every readable member of S (type `TS`): a
control's live properties, a chip's cells and computeds, a Store's `items`,
`count`, `selection`, `state`. A pair is compatible when `TS` is assignable
to `TT` (`assign.ts`), when `TS` is `Signal(of TT)` or `Computed(of TT)`
(the cell rule), or when `TT` is text and `TS` is `Num`, `Bool` or a list
(offered as `"%(…)"`). Ranking: same name (`text` → `text`) first, then
exact type, then cell-shaped (two-way possible), then conversions; at most
eight rows before *Other formula…*. Dropping a chip on a Repeater ranks
`Items ← todos` first; dropping a Record-typed cell on an input control
ranks the two-way row first.

## 9. Project file format additions

Additions to version 9, as F15's `userControls` was: a file without these
keys reads unchanged, and the writer omits empty lists and absent keys, so
every existing sample stays byte-identical. The forms below are what
`project-model.ts`/`form-model.ts` parse and `serializeProject` writes.

```yaml
version: 9
project:
  name: Todo
records:                                   # project-level (§ 3)
  - id: r_todo
    name: Todo
    fields:
      - { name: text, type: String }                       # required: no default
      - { name: done, type: Bool, default: "false" }       # a Wren expression
    rules:
      - { field: text, when: 'text.value.trim() != ""', message: A todo needs text. }
forms:
  - id: f_1
    form: { name: Main, text: Todo, width: 380, height: 300 }
    tray:                                  # per form (§ 4)
      - id: t_todos
        kind: Store
        name: todos
        of: Todo
        props: { persist: /Home/Documents/Todos.json }
        handlers: { Failed: storeFailed }
      - id: t_left
        kind: Computed
        name: left
        formula: 'todos.where {|t| !t.done.value }.count'
      - id: t_tick
        kind: Timer
        name: tick
        props: { interval: 1000, enabled: false }
        handlers: { Tick: ticked }
    controls:
      - id: c_status
        type: Label
        name: status
        x: 20
        y: 260
        width: 200
        height: 20
        tabIndex: 3
        binds:                             # per control (§ 5); a string is a one-way formula
          text: 'left.value == 1 ? "1 thing left" : "%(left.value) things left"'
      - id: c_list
        type: Repeater
        name: list
        x: 20
        y: 60
        width: 340
        height: 190
        tabIndex: 1
        props: { gap: 4, rows: 3 }
        binds: { items: todos }
      - id: c_done
        type: Checkbox
        name: doneBox
        parent: c_list                     # a template control (§ 6.1)
        x: 0
        y: 0
        width: 240
        height: 24
        tabIndex: 0
        binds:
          checked: { formula: item.done, twoWay: true }    # a map when a flag is set
          text: item.text
      - id: c_remove
        type: Button
        name: removeButton
        parent: c_list
        x: 260
        y: 0
        width: 80
        height: 24
        tabIndex: 1
        handlers: { Click: removeClick }   # gets [e, item, index] (§ 6.4)
        props: { text: Remove }
    menus: []
    code: |
      …
```

Rules:

- `binds` and `props` are disjoint by key: a bound property has no static
  value (Unbind restores the type's default, not a remembered value).
- A formula is stored as written, one line, no leading `=` (the `=` is the
  row's affordance, not syntax).
- `tray[].kind` names a catalog kind (§ 4.2); `of`/`type` hold type text in
  the notation; `formula` is a Computed's; `value` a Signal's initial
  expression; `props` the kind's other rows; `handlers` as a control's.
- A `records[].fields[].type` is type text; `default` a Wren expression;
  `rules[].field` optional.
- A Repeater's template controls are ordinary controls with `parent` set to
  it; `slot` is unused (a Repeater has one container).
- Collab shape (§ 12.1): `binds:<key>` beside `props:<key>` on the control's
  Y.Map; `tray` as `trayOrder` + `tray` (id → Y.Map, one key per field) on
  the form's Y.Map; `records` as `recordOrder` + `records` at the top level
  (fields and rules as JSON arrays — a Record is edited by one person at a
  time in practice, and last-writer-wins on the array is acceptable; noted
  in § 18).

## 10. Runtime architecture

### 10.1 Where things run

| | VM worker (`vm-worker.ts`, one per program) | Main thread |
|---|---|---|
| Cells, computeds, effects, bindings, Stores, Queries, Records, the dependency graph, cycle detection | **here** | — |
| Widgets, the kernel, the run window, the Repeater's rows (built host-side), the History panel, the designer, the tray strip, cords' labels | — | **here** |
| Cords physics and paint | — | its own worker (§ 8.2) |
| File and YoreLink IO for a Store | asks through `Files`/`Session` host calls | performs |

Nothing on the page knows a formula's dependencies; the page sees only
setter calls. That is the same contract G1.2 shipped (`bind_` → the
generated setter → `Host.callJSON`).

### 10.2 Boot and dispatch

`runtime.ts` builds a form's controls (`buildRunView`), then the VM runs the
generated `tray_()` and `bindings_()` (§ 2.8) before the Load handler; the
Edit-and-Continue hot swap re-emits them when a binding, record or tray item
changes, and the runtime re-runs `bindings_()` after disposing the old
effects (a change to a formula while a run is live takes effect without
restarting, F18's contract extended to bindings). A control's events reach
`raise_` as today; a Repeater row's event adds `item` and `index` to the
args before dispatch.

**Repeater rows.** The host owns the row widgets: on `items_(form, id,
source)` the VM effect posts the items' identities (an ordered list of
record ids; a Record gets a hidden stable id at construction) each flush;
the runtime diffs against its rows, builds a template copy per new item
(F15's `embedPart` over a synthetic `FormDoc` of the template controls,
re-based to 0,0 — the UserControl path when the template is one), disposes
removed rows, reorders kept ones, and answers the VM with each new row's
control handles so `rowBindings_(row, item, index)` runs for it. A toggled
field is then one binding push to one existing row control: no rebuild.

### 10.3 The bridge: one flush, one message

Every VM→page call today is `Host.callJSON` → `postMessage({ type: "call",
id })` → the fiber parks (ASYNCIFY) until the reply. A flush of fifty
binding pushes is fifty sequential round trips (G1.2 measured 2–7 ms for
one slider → label push). F16.1 gives `@wren-nowait` a transport meaning it
lacks today (the tag only makes the Wren return type `void`):

- A nowait member posts `{ type: "post", name, arg }` with no id and does not
  park; the page applies posts in order; a failure is reported back as an
  asynchronous `error` message naming the member (the binding's Failed
  state, § 2.5), since there is no reply to carry it.
- Every generated property setter and `bind<Prop>` push is nowait (they
  return nothing a program reads). Readers (`getText()`) still wait.
- The reactive flush brackets its posts: `Reactive_` emits `{ type:
  "flush", phase: "begin" }` and `"end"`; the page queues the posts between
  them and applies them inside one kernel flush, so a form repaints once
  per reactive turn, with every bound property consistent.
- A waited call issued between the markers (an effect that reads a file, a
  dialog opened from an effect) applies the pending posts first — the
  channel is one FIFO, so order is already kept — and the page never holds
  a half-applied batch across a park. Formulas cannot wait (§ 2.6); plain
  effects may, at the cost of ending the batch early.

Budget, measured in F16.1's PR body against G1.2's numbers: one bound push
≤ 1 ms end to end; a flush of 100 pushes ≤ 1 frame; 200 Repeater rows
first paint ≤ 150 ms; one toggle in a 200-row Repeater ≤ 10 ms.

### 10.4 How this maps onto `sdk/gui/reactive.ts`

`reactive.ts` (`bindWidget`, `bindKeyed`) is the TypeScript app's way to
build widgets from signals; it takes a render callback, which a worker VM
cannot hand the page in time, so it is not a Wren service and F16 does not
route through it. The Wren program's equivalents are `std/signal`'s
`effect` + the generated `each` (G1.2), and that is what every F16 binding
compiles to. Where `reactive.ts` *does* appear in F16 is Wrench's own UI:
the tray strip, the bound-row presentation and the cords' labels are built
in `view.ts` with `bindWidget`/`each` over the store's signals like the rest
of the IDE.

### 10.5 History across the boundary

The History panel is main-thread (`setWindowHistory`). G7's document
history stays on the page because `Document.set` is a host call; a Store's
history is VM-side. The run bridge gains a `StoreHistory` mirror: the VM
posts the Store's `timeline()` after each transaction (coalesced per
flush); the runtime wraps it as a `WrenchHistory` whose `undo`/`redo`/
`jumpTo` post an event into the VM; `setWindowHistory(win, mirror)` on the
run form's window the Store belongs to. Ctrl+Z in a running form with a
Store undoes its last transaction (when focus is not in an editor with its
own undo), as it does in a document window. A made app with a Store gets
History in its titlebar menu the same way.

## 11. Type checking of formulas

### 11.1 A formula is a unit

Each formula is a language-service unit: id `formula:<form>/<owner>/<row>`
(`formula:f_1/c_status/text`, `formula:f_1/t_left`, `rule:r_todo/0`), source
the expression text, `scratch: true` (it sees the program, the program does
not see it — Scribe's Console precedent), and from Wrench's provider:
`receiver(unit)` = the form's class (so bare `left`, `todos`, `status`
resolve to the base class's getters through `classMembers`, exactly as
inside a handler) or the Record's class for a rule; `globals(unit)` = `item
as <T>` and `index as Num` for a unit under a Repeater. Every service
feature a code tab has works unchanged: completion, hover, signature help,
Go to Definition (a tray chip or a Record field is a `provider` definition,
selecting the chip or opening the Records editor), references (Find Code
Uses on a chip lists formulas and code alike), rename (§ 12.1).

### 11.2 Rules

| Check | Diagnostic | Where |
|---|---|---|
| the formula's certain type vs the row's type (the widget's setter type, from `DesignRow.setter`) | `type-mismatch` — also when the formula is `Signal(of U)`/`Computed(of U)` and `U` does not fit | T8a, extended with the cell rule (§ 5.3) |
| `↔` on a non-lvalue | `not-linkable` — *`"%(n)"` cannot be written back; link a cell* | new |
| `↔` on a row with no change event | the `↔` toggle is disabled with that reason | designer |
| a member that waits (§ 2.6) | `formula-waits` | new |
| a cycle through formulas (§ 2.4) | `binding-cycle` with the path | new |
| `possibly-null` inside a Properties formula | not reported (§ 5.3); a rule's or a tray Computed's formula is code and keeps it | T8a |
| an untyped formula | no diagnostic (the row still binds; the checker says nothing it cannot prove) | T decision 1 |
| Strict | `type-mismatch` an error; an untyped formula is reported `untyped` — a formula has no place for `as T`, so its fix is a tray Computed with a Type | T8b |

The formula's type is `service.expressionType(unit)` — a small addition
returning the one expression's certain type (today the chain walk exists;
the entry point for "the type of a scratch unit's whole expression" does
not).

### 11.3 The graph for cycles

Edges come from `service.referencesOf` over each formula unit filtered to
form members (controls, chips, the form's own fields and getters): the
designer keeps `Map<bindingId, Set<memberId>>`, rebuilt for a unit when its
formula changes (the symbol index re-indexes one unit per edit). A two-way
link adds `member → binding`. Tarjan over that graph is the static check
(§ 2.4); it is also the data the cords are drawn from.

### 11.4 Additions to the type model

- `Class(of T)`: the type of a class object with its instance type, so
  `Store.new(Todo)` binds `T`. One `kind: "class", static: true` already
  exists; this gives it an argument.
- `Signal`, `Computed`, `Store`, `Query` are annotated in their Wren source
  (T6 did `std/signal`); `lib/store` ships annotated from the start.
- Records generated from the project enter the library as a class plus a
  T9 record (§ 3.2) through the provider, so `records` and `classes()` both
  see them.

## 12. Undo, transactions and collab

### 12.1 Design time

Every binding edit is one labeled store step: `Bind Text ← left.value`,
`Make Checked two-way`, `Rebind Items ← open`, `Unbind Text`, `Add Store
todos`, `Set left formula`, `Add Record Todo`, `Add field done`, `Add rule`.
Creating a binding by cord is the same step as by popover. Renaming a
control, chip or Record field rewrites the formulas that name it, through
the shared rename engine (`refactor.ts`) — the formula units are units of
the symbol index, so a rename plan includes their edits, applied as one
`LinkedSteps` group with the code and the model.

**Collab** (`collab-model.ts`): `binds:<key>` is a key on the control's
Y.Map beside `props:<key>`, so one peer binding `text` while another moves
the control merge; a two-peer edit of the same bind is last-writer-wins,
like a prop. Tray items are `tray` (id → Y.Map, one key per field) +
`trayOrder` on the form's Y.Map; Records are `records` + `recordOrder` at
the top level with `fields` and `rules` as JSON arrays (two peers editing
one Record's fields at once collide; the Records editor shows a peer's
cursor in it, as the Outline shows a peer's selection today).

### 12.2 Run time: Store history

§ 7.4 and § 10.5. Steps are inverse operations, labeled; `transact` groups;
field edits coalesce per burst (`coalesceMs`, as document editors); the
History panel shows them over the run bridge; `jumpTo` replays inverses.
`clear(reason)` when a Store is re-loaded from its file by an outside write.

### 12.3 Run time: shared Store undo

A shared Store undoes **only this peer's own transactions** — Y.UndoManager's
rule, which `y-history.ts` applies to code and documents. The Store achieves
it in the VM without a Y.UndoManager: each own transaction's inverses are
kept on the local stack; undo applies them as a new local transaction
written to the `SharedList`. A remote change to the same field since is
overwritten by the undo (last writer), a remote removal of the record makes
the inverse a no-op for that record, and a remote re-insert is untouched.
The timeline shows own steps only; remote changes appear as the document
changing under it, as in a shared Text window.

## 13. Document view: argued out of F16

The old F16 paragraph gives Document view (a visible control previewing a
VFS path through the Quick Look renderers, double-click opens the
document's app) to this phase because both replaced OLE. They share no
code. Its real work is **layering**: the per-type renderers live in
`shell/file-manager/quick-look.ts`, and nothing may import `shell/`; a
toolkit widget cannot import `sdk/system` for files and type detection
either (gui sits below system). So the renderers must move down to a
system module (`sdk/system/files/preview.ts`, public; Quick Look becomes
its first consumer, unchanged on screen) and be installed into the toolkit
at load — the window-presenter / dock-float-host pattern — behind a closed
`DocumentView` widget (`path(p)`/`bindPath`, `fit`, `onOpen`, `onLoad`,
`onLoadError`). That is a self-contained slice, M, with its own byte-diff
of Quick Look.

**Recommendation:** split it into its own plan after F16.5, so F16 stays
one subject and the Quick Look move gets its own review. The widget's
contract above is recorded here so nothing is lost. *(Open question 7.)*

## 14. Samples

Each is a committed `.wrench` under `apps/wrench/samples/`, an acceptance
fixture in `samples.test.ts` (the Wren the user would run, on the real VM
with the headless twin `test-run.ts`), and a stop in
`scripts/e2e/wrench-samples-smoke.mjs`.

### 14.1 Todo (Form) — ships with F16.5

The designer flow of § 2.8: a Repeater over a persisted Store, a two-way
Checkbox per row, a count label, Clear Done. **No row UI in code**: the form
has three handlers (§ 2.8) and nothing else. Beside G1.4's Todo (Code),
which stays, so the two spellings of the same program sit side by side in
the samples catalog.

### 14.2 Rolodex — F16.6

Master/detail with validation. A Store of `Contact { name as String, phone
as String or Null, email as String }` persisted to a file; a `SelectList`
whose `Items = rolodex.items` and `Selected ↔ rolodex.selection`; detail
`Input`s linked to `rolodex.selection.value.name` / `.phone` / `.email`
(guarded chains, § 5.3); rules `name.value.trim() != ""` and `email.value.
contains("@")`; a `Notice` whose `Text = rolodex.selection.value.problems.
value.join("\n")` and `Visible = !rolodex.selection.value.valid`; Add and
Delete buttons, Delete's `Enabled = rolodex.selection.value != null`;
History in the titlebar menu. Code: two handlers (Add, Delete).

### 14.3 Shopping List (shared) — F16.9

Two people, one list. A tray `Session` (hosted on Run; a peer joins with the
invite from Share…), a Store of `Item { text, bought as Bool, who as String
}` sharing `session.list("items")`, a Repeater with a Checkbox per row whose
`Checked ↔ item.bought`, a `Label` `= item.who`, a status line `=
session.state` and a members count. Undo undoes only your own ticks.
Exercised on a PR preview deploy with two browsers (the sandbox has no
relays).

### 14.4 Habits — F16.6

Timer and queries. A Store of `Habit { name, days as List(of String) }`;
a tray `Timer` (60 s) whose Tick re-reads `Date.today` into a tray Signal
`today`; a Repeater of habits, each row a Checkbox whose `Checked ←
item.days.value.contains(today.value)` is one-way (a computed, not a cell,
so the checker refuses `↔` and the sample shows why) and whose `Change`
handler adds or removes today; a streak label per row `= Habits.streak(item,
today.value)` (a static method in a module, named from a formula); a "done
today" count. Shows a formula naming code (allowed, no cord), a Timer, and
a Computed over a cell and a list.

## 15. Test strategy

- **Engine (`bun test`, headless).** `signal.test.ts` grows the two-phase
  cases: the diamond (one run, consistent), effect-before-computed order,
  `batch`, set-inside-flush, set-inside-computed (abort), the cycle abort
  with labels, and the TS/Wren parity for `batch` and labels. The 200-row
  and slider → label timings are re-measured and stated in the PR body.
- **Generator.** `gen.test.ts`: the setter-accepts-reactive rule, `link<Prop>`
  emitted exactly for settable-with-change-event properties, `@wren-tray`
  designer metadata, `#tray` read from `signal.wren`; `--check` stays green;
  `SIGNATURES.md` diff reviewed for the widened setter types.
- **Model.** `form-model.test.ts` / `project-model.test.ts`: `binds`,
  `tray`, `records` parse and serialize round-trip; absent keys stay
  absent (every existing sample byte-identical); Unbind drops the key;
  rename rewrites formulas. `collab-model.test.ts`: two peers bind
  different rows → both stick; bind vs move merges.
- **Prelude and run (`test-run.ts`).** Todo (Form) runs headless: Load
  order (`tray_` → `bindings_` → Load), a toggle writes the cell and the
  Store, `removeClick(e, item)` receives the item, 200 items build 200
  rows, re-sort keeps row identity, a failed formula keeps the last value
  and reports once, Edit-and-Continue re-binds after a formula change.
  Rolodex: guarded chains, rules, `valid`. Shared: two in-process
  `Session`s over `test-session.ts`, own-only undo.
- **Language service.** `language-provider.test.ts`: formula units resolve
  bare names to controls/chips, `item`/`index` under a Repeater,
  `type-mismatch` against row types, the cell rule, `not-linkable`,
  `formula-waits` on `Files.readText`, `binding-cycle` with its path,
  rename through formulas, `expressionType`. `diagnostics.test.ts`'s
  zero-findings gate runs over every sample's formulas.
- **Cords.** The worker's physics is a pure module: a step test (energy
  decreases, constraints hold within 0.1 px, sleep after settle, wake on
  anchor move), the catenary fit, and a timing gate (200 cords ≤ 2 ms per
  frame, asserted off CI like the other perf checks).
- **Browser (agent-browser, `?user=…&saver=0&welcome=0`).** The smoke
  script opens Todo (Form): bind a row through the popover, Ctrl-drag a
  cord onto a Label and pick a row, Alt shows all, Show Bindings sticks,
  reduced motion draws a catenary (emulated media), Run toggles a row and
  the cord pulses, undo removes the binding. Screenshots before/after per
  CLAUDE.md (the Tasks list byte-diff for the Repeater widget; Quick Look
  untouched here).

## 16. New APIs and shared-layer changes (flagged)

| # | Where | What | Why existing APIs do not cover it |
|---|---|---|---|
| 1 | `sdk/std/signal.ts` + `signal.wren` | two-phase `set`; `batch`; optional labels on `computed`/`effect`; `CycleError` | the engine flushes inside `set` (§ 2.2); no batch exists; no names in errors |
| 2 | generator (`emit-wren.ts`, `program.ts`) | setter accepts a reactive value → binds; `link<Prop>` for settable properties with a change event | the two spellings compile to one thing; two-way today is two hand-written lines |
| 3 | bridge (`dispatch.ts`, `vm-worker.ts`, `runtime.wren`) | one-way `post` for nowait members; flush begin/end markers applied as one kernel flush | every call parks the fiber; a flush of N pushes is N round trips |
| 4 | `sdk/std/timers.ts` | constructible `Timer` (`@wren-tray`); `Timers.every/after` return it; `TimerHandle` deleted | a tray item must be constructible; `TimerHandle` has a private constructor |
| 5 | `sdk/lib/store.wren` (new module `lib/store`) | `Store(of T)`, `Query(of T)`, transactions, history | nothing reactive owns a list of records today |
| 6 | library loader / designer catalog | `#tray` attribute on Wren classes feeding the same `TrayKind` list as `@wren-tray` | `Signal`/`Computed` have no TS class to tag |
| 7 | `sdk/gui` `PropertyGrid` | a row's `bound` presentation (`←`/`↔`, `= text`); `onEditFormula(key, typed)` | the grid cannot host the language service; it can show and ask |
| 8 | `sdk/gui` `DesignSurface` | `onConnect` gesture (Ctrl-drag / right-drag past threshold) and `highlight(ids)` for valid targets | no connect gesture exists; `overlay` already hosts the layer |
| 9 | `sdk/gui` `Repeater` widget | flow container with selection and the list keyboard contract; Tasks as consumer | `Column` has `each` but no selection contract |
| 10 | language service | `expressionType(unit)`; `not-linkable`, `formula-waits`, `binding-cycle`; `handler-mismatch` allows the Repeater's extra parameters; `Class(of T)` | the checks a formula row needs (§ 11.2) |
| 11 | run bridge (`runtime.ts`) | Repeater row diff/build over `embedPart`; `StoreHistory` mirror → `setWindowHistory` | rows are host widgets over VM identities; History is main-thread |
| 12 | `project-model.ts` / `form-model.ts` / `collab-model.ts` | `records`, `tray`, `binds` (version 9 additions) | § 9 |
| 13 | prelude | `live` (reserved in `RESERVED_NAMES`/`FORM_MEMBER_NAMES`), `tray_()`, `bindings_()`, `rowBindings_()`, Record classes, `WrenchTray_`, `WrenchRepeat_` | § 2.8 |

Deleted: `TimerHandle`; the old F16 text's `Table`, `bindItems(list,
"field")`, `bind(prop, source, "path")`, the `validate` block (never built).

## 17. Slice plan

One PR each, against `wrench-integration`; four gates, bindings regenerated
and `--check` clean, samples rewritten in the same PR where an API moves,
a blog post with the substantial ones.

| # | Slice | Size | Depends on | Proof |
|---|---|---|---|---|
| F16.1 | **Reactive core.** Two-phase set, `batch`, labels, cycle abort (§ 2.2–2.5); the bridge's one-way posts and flush markers (§ 10.3); the setter-accepts-reactive and `link<Prop>` rules; `live` on the form base; `Timer` class, `TimerHandle` deleted. Timings in the PR body. | L | — | Todo (Code) rewritten with `live` and `linkChecked`; the diamond test; slider → label and 200-row numbers vs G1.2 |
| F16.2 | **Records.** Project unit, Explorer node, Records editor, generated class + `<Name>Data` + rules → `problems`/`valid`; provider declares them; `Class(of T)`. | M | F16.1 | a Record used from code in a sample; `unknown-key` on `data` |
| F16.3 | **Component tray.** The strip, chips, the `TrayKind` catalog (`@wren-tray` + `#tray`), Signal/Computed/Timer kinds, `tray:` in the file and the Y.Doc, `tray_()`, getters, rename, Find Code Uses. | M | F16.1 | Stopwatch rewritten with a tray Timer; a tray Computed read from a handler |
| F16.4 | **Properties formulas.** `binds:`; the grid's bound presentation and request; the formula popover; formula units in the provider; the § 11.2 rules; static cycles → Problems; `bindings_()` and Edit-and-Continue re-bind; run failures → Problems/Output. | L | F16.1, F16.3 (F16.2 for record-typed formulas) | Bill Splitter's total label bound by formula; a cycle refused to run |
| F16.5 | **Repeater.** The gui widget with Tasks as consumer; the control, template children, ghost rows, `item`/`index` units, row diff/build over `embedPart`, events with extra parameters; **Todo (Form)**. | L | F16.4, F16.2 | Todo (Form) headless + smoke; 200-row timings |
| F16.6 | **Store.** `lib/store`: Store, Query, selection, transactions, `persist`, history mirror → the run window's History panel; Rolodex, Habits. | L | F16.2, F16.3 | the two samples; undo of a toggle through the panel |
| F16.7 | **Cords, static.** Overlay layer, anchors, labels, show rules (selection / Alt / toggle), catenary, red and amber, click-to-row, pulse over the IDE-run channel. | M | F16.4 | screenshots; a cycle shows red; a run pulses |
| F16.8 | **Cords, live.** The physics worker, sleep/wake, bounce and recoil; `onConnect` on DesignSurface, target rings, the compatible-bindings popup, drag-end rebind; reduced motion. | M | F16.7 | the timing gate; a Ctrl-drag binding in the smoke script |
| F16.9 | **Shared stores.** `share(list)`, own-only undo, the `Session` tray kind; Shopping List. | M | F16.6, G6b-3 (merged) | two browsers on a PR preview |
| F16.10 | **Document view** — split to its own plan (§ 13). | (M) | F16.5 (so Repeater and Quick Look's move do not collide in `view.ts`) | Quick Look byte-diff |
| F16.final | `help.md` and Help pages for binding, records, tray, Repeater, Store; the coverage report re-run; the blog post. | S | all | — |

Parallelism: F16.2 and F16.3 can run beside each other after F16.1; F16.6
beside F16.5 after F16.4; F16.7 after F16.4 while F16.5 runs. Everything
else is a chain.

## 18. Open questions for Eric

Each with a recommendation; the design above assumes the recommendation.
**Every one was accepted as recommended (Eric, 2026-10-01) — see § 19.**

1. **How do `Signal` and `Computed` reach the tray catalog?** They have no
   TypeScript class to tag. (a) a `#tray` Wren attribute on their classes in
   `signal.wren`, read by the library loader into the same list as
   `@wren-tray` (§ 4.2); (b) a hand list in Wrench; (c) TypeScript shell
   classes tagged for the designer only. **Recommend (a):** the metadata
   sits on the declaration, as every other tag does; (b) is a side table;
   (c) is bespoke wrapper code.
2. **`live { … }` as a form method, plus "assigning a reactive value binds
   it"?** The setter rule widens every settable property's declared type in
   hover and SIGNATURES.md (§ 2.1). **Recommend yes to both:** `label.text =
   live { … }` is the spelling the direction asked for and it needs the
   setter rule to mean anything; `bindText(…)` stays for explicit code.
   Alternative: `live` only, assigned through `bindText(live {…})`, types
   unchanged.
3. **Record fields as cells (`todo.done.value`) or as values with a hidden
   cell (`todo.done`, two-way through a generated `doneCell`)?**
   **Recommend cells:** one notion of a changing value, matching the Todo
   (Code) sample and `std/signal`; the `.value` cost is the known price of
   explicit signals, and formulas bind a cell without it (§ 5.3).
4. **Type-hints question 5 (erased record vs class).** **Recommend both,
   split by role** (§ 3.2): the generated class holds cells, rules and
   identity; the `<Name>Data` T9 record is the wire shape; `from`/`data`
   convert. Nothing else in the language changes.
5. **Repeater events: extra handler parameters (`removeClick(e, item,
   index)`) or `e.item`?** **Recommend parameters** (§ 6.4): typed by the
   existing stub, no toolkit sample class carries a Wrench field. `e.item`
   would need `item`/`index` on every generated sample class or a
   checker special case.
6. **Show-all cords key.** **Recommend Alt** (hold) plus View ▸ Show Bindings
   (Ctrl+Alt+B). Alt already bypasses snap during a drag; the overlap is
   benign and arguably useful. Alternative: Shift+Alt, or the backquote.
7. **Document view: split out?** **Recommend yes** (§ 13); its own plan
   after F16.5, M, mostly moving Quick Look's renderers to
   `sdk/system/files/preview.ts`.
8. **Store as a Wren library module (`lib/store`) over `Files` and
   `Session`, or a TypeScript class generated as a handle?** **Recommend
   Wren-side:** the graph must be in the VM, and both host needs already
   have public services; a TS handle would put half the graph on the page.
9. **Design-time look of a bound text property:** the formula in muted
   italics (`= left.value …`), or the type's default with only the `=`
   badge? **Recommend the formula for text-shaped rows,** default
   otherwise; it reads like a spreadsheet's formula bar on the form.
10. **Which rows may bind?** **Recommend every row but (Name), Tab Index,
    the design-only flags and the form's frame switches** — geometry and
    `visible`/`enabled` included (`width = sidebar.width`, `visible =
    todos.count > 0` are the common cases).
11. **Default direction in the creation popup for a cell dropped on an input
    control:** rank `↔` first (recommended) or always one-way first? A cell
    onto a Checkbox or Input is almost always meant two-way.
12. **Records in collab:** `fields`/`rules` as JSON arrays on the Record's
    Y.Map (last-writer-wins on concurrent edits of one Record, § 12.1), or
    one Y.Map per field? **Recommend arrays** for F16; a Record is small
    and edited by one person at a time; revisit if it bites.
13. **`Class(of T)` in the type model** (§ 11.4), or require the tray/`var`
    annotation to supply `T`? **Recommend adding it;** `Store.new(Todo)`
    without an annotation is the common code.
14. **History panel on a running form with a Store** (§ 10.5): in the IDE
    run only, or in made apps too? **Recommend both;** a made app's user
    expects Ctrl+Z to undo their own data changes, and the mirror costs one
    message per transaction.
15. **Project Explorer wording:** the direction wrote "Components
    (UserControls)"; F15 decision 1 reserved "component" for tray items.
    **Recommend keeping UserControls** for the visual kind and "component"
    for the tray, as F15 decided.

## 19. Decisions (Eric, 2026-10-01)

Eric accepted every recommendation of § 18 as written and said to build it.
Recorded per question so the slices can cite them:

| # | Question | Decision |
|---|---|---|
| 1 | Signal/Computed in the tray catalog | **Accepted as recommended:** a `#tray` Wren attribute on their classes in `signal.wren`, read by the library loader into the one `TrayKind` list beside `@wren-tray`. |
| 2 | `live` as a form method; a setter given a reactive value binds it | **Accepted as recommended:** both; `bind<Prop>` stays for explicit code; the widened setter types are accepted. |
| 3 | Record fields | **Accepted as recommended:** cells (`Signal(of T)`; `todo.done.value`). |
| 4 | Type-hints question 5 | **Accepted as recommended:** a Record generates both the class (cells, rules, identity) and the erased `<Name>Data` T9 record (wire shape); `from`/`data` convert. |
| 5 | Repeater events | **Accepted as recommended:** the item and index as extra handler parameters (`removeClick(e, item, index)`), not `e.item`. |
| 6 | Show-all cords key | **Accepted as recommended:** Alt held, plus View ▸ Show Bindings (Ctrl+Alt+B) and the status-bar toggle. |
| 7 | Document view | **Accepted as recommended:** split into its own plan after F16.5; the widget contract in § 13 stands. |
| 8 | Where Store lives | **Accepted as recommended:** a Wren library module, `lib/store`, over `Files` and `Session`. |
| 9 | Design-time look of a bound text row | **Accepted as recommended:** the formula in muted italics for text-shaped rows, the default otherwise. |
| 10 | Which rows may bind | **Accepted as recommended:** every row but (Name), Tab Index, the design-only flags and the form's frame switches. |
| 11 | Creation popup default direction | **Accepted as recommended:** `↔` ranks first when a cell lands on an input control. |
| 12 | Records in collab | **Accepted as recommended:** `fields`/`rules` as JSON arrays on the Record's Y.Map, last-writer-wins; revisit if it bites. |
| 13 | `Class(of T)` | **Accepted as recommended:** added to the type model. |
| 14 | History panel on a running form with a Store | **Accepted as recommended:** IDE runs and made apps both. |
| 15 | Project Explorer wording | **Accepted as recommended:** UserControls for the visual kind, component for tray items. |

Build order: § 17 as written. The release PR (`wrench-integration` → `main`, #1384) lands first; the F16 stack is merged bottom-up after it and ships to `main` as its own release.
