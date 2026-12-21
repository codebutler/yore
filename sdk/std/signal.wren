// Reactive values: `import "std/signal" for Signal, Computed`.
//
// The Wren face of sdk/std/signal.ts, name for name (signal.test.ts holds
// the two to the same surface): `Signal.new(v)` is signal(v), then
// Signal.computed, Signal.effect, Signal.batch, Signal.untrack, Signal.root,
// Signal.onCleanup and Signal.mapArray; a value's get/set (and value /
// value=). The engine runs in the VM — a computed reads the new value the
// moment its signal changes, and a List or Map keeps its identity — and a
// widget's bind<Prop>(signal) or each(signal) pushes to the page through the
// widget's own setters (plan 2026-09-25-wrench-g1.md § 0, ruling 3).
//
// A change is two-phase (plan 2026-10-01-f16-reactive-binding-design.md
// § 2.2): a set MARKS every observer first — a computed goes dirty and marks
// its own, an effect is queued — and the queued effects run once, when the
// outermost set (or Signal.batch) is done. So an effect never reads a
// computed that has not yet heard of the change, and runs once per change
// however many of its inputs moved. A set inside a flush joins that flush;
// a set inside a formula (a computed working itself out) is an error; a
// formula that reaches itself is a CycleError naming the formulas (their
// labels, when they have one).
// Documented in docs/wren/desktop/signal.md.

// The tracking state: which computation is reading, which scope owns what
// is made now, the effects waiting to run, and how deep the change is.
class Reactive_ {
  static observer { __observer }
  static observer=(value) { __observer = value }
  static owner { __owner }
  static owner=(value) { __owner = value }
  // Run `fn` with this observer and owner, restoring both after.
  static within(observer, owner, fn) {
    var o = __observer
    var w = __owner
    __observer = observer
    __owner = owner
    var fiber = Fiber.new { fn.call() }
    var result = fiber.try()
    __observer = o
    __owner = w
    if (fiber.error != null) Fiber.abort(fiber.error)
    return result
  }
  // A change begins: marks nest, and the flush waits for the outermost end.
  static begin_() { __depth = (__depth == null ? 0 : __depth) + 1 }
  static end_() {
    __depth = __depth - 1
    if (__depth == 0) flush_()
  }
  // An effect to run once the change settles. Never runs it here.
  static schedule(effect) {
    if (__queue == null) __queue = []
    if (!__queue.any {|e| Object.same(e, effect) }) __queue.add(effect)
  }
  // Run the queued effects, in order, until none are left. A set made by
  // one of them queues into this same flush. The host hears where a flush
  // begins and ends, so what the effects push arrives as one batch.
  static flush_() {
    if (__flushing || __queue == null || __queue.isEmpty) return
    __flushing = true
    if (__hostFlush != null) __hostFlush.call("begin")
    var fiber = Fiber.new {
      while (__queue.count > 0) __queue.removeAt(0).run_()
    }
    fiber.try()
    __flushing = false
    if (__hostFlush != null) __hostFlush.call("end")
    if (fiber.error != null) {
      __queue.clear()
      Fiber.abort(fiber.error)
    }
  }
  static hostFlush_=(fn) { __hostFlush = fn }
  static track(node) {
    var o = __observer
    if (o == null) return
    o.depend_(node)
  }
  // The computeds being worked out now, outermost first: a cycle names them.
  static evaluating_ {
    if (__evaluating == null) __evaluating = []
    return __evaluating
  }
}

// What an effect and a root share: the things made inside it, disposed with it.
class Owner_ {
  construct new(parent) {
    _cleanups = []
    _children = []
    _disposed = false
    if (parent != null) parent.adopt_(this)
  }
  adopt_(child) { _children.add(child) }
  onCleanup_(fn) { _cleanups.add(fn) }
  disposed { _disposed }
  // Runs the cleanups and disposes the children, keeping the owner usable.
  reset_() {
    var children = _children
    _children = []
    for (c in children) c.dispose_()
    var cleanups = _cleanups
    _cleanups = []
    for (fn in cleanups) fn.call()
  }
  dispose_() {
    if (_disposed) return
    _disposed = true
    reset_()
  }
}

// A computation's dependencies: the signals and computeds it read.
class Tracker_ is Owner_ {
  construct new(parent) {
    super(parent)
    _sources = []
    _run = 0
  }
  // Who a change notifies: the effect itself, or the computed it tracks for.
  target_=(value) { _target = value }
  target_ { _target == null ? this : _target }
  // Each node read is noted once per run. A node remembers the last
  // tracker that read it and in which of its runs, so a computation over
  // thousands of cells stays linear; only a node another tracker read since
  // is looked for in the list.
  depend_(node) {
    var by = node.seenBy_
    if (Object.same(by, this)) {
      if (node.seenRun_ == _run) return
    } else if (by != null && _sources.any {|s| Object.same(s, node) }) {
      node.seen_(this, _run)
      return
    }
    node.seen_(this, _run)
    _sources.add(node)
    node.observe_(target_)
  }
  untrackAll_() {
    for (s in _sources) s.unobserve_(target_)
    _sources = []
    _run = _run + 1
  }
}

class Effect_ is Tracker_ {
  construct new(fn, label) {
    super(Reactive_.owner)
    _fn = fn
    _label = label
    run_()
  }
  label_ { _label == null ? "an effect" : _label }
  stale_() { Reactive_.schedule(this) }
  run_() {
    if (disposed) return
    untrackAll_()
    reset_()
    Reactive_.within(this, this, _fn)
  }
  dispose_() {
    untrackAll_()
    super.dispose_()
  }
  stop { Fn.new { dispose_() } }
}

// A value that can change: read it (tracked) and set it. In Wrench it is a
// component-tray kind (the #tray attributes, read by the bindings build).
#tray(
  label = "Signal",
  icon = "cellular-signal-3",
  description = "A cell: a value the form's code reads with .value and sets with .set(v), and that a property can follow (and, two ways, write back to).",
  make = "tray_"
)
#trayRow(
  key = "type",
  label = "Type",
  role = "type",
  description = "What it holds, in the type notation (Num, String, List(of Todo)); empty: anything."
)
#trayRow(
  key = "value",
  label = "Value",
  role = "expression",
  description = "What it starts at when the form loads: a Wren expression (0, [], \"Ada\")."
)
#connect
class Signal(of T) {
  // signal(initial): a value that can change.
  construct new(initial as T) {
    _value = initial
    _observers = []
  }
  // ReadSignal.get(): the value, tracked by a computed or effect reading it.
  get as T {
    Reactive_.track(this)
    return _value
  }
  value as T { get }
  // Signal.set(value): change it; what read it runs again, once, when the
  // change is done. A formula may not change a cell.
  set(value as T) as Null {
    if (value == _value) return
    var reader = Reactive_.observer
    if (reader is Computed) Fiber.abort("%(reader.label_) is a formula: it may not change a cell. Set it from a handler or an effect.")
    _value = value
    Reactive_.begin_()
    for (o in _observers.toList) o.stale_()
    Reactive_.end_()
  }
  value=(value as T) as Null { set(value) }
  seenBy_ { _seenBy }
  seenRun_ { _seenRun }
  seen_(tracker, run) {
    _seenBy = tracker
    _seenRun = run
  }
  observe_(o) { _observers.add(o) }
  unobserve_(o) {
    var i = _observers.indexOf(o)
    if (i >= 0) _observers.removeAt(i)
  }
  toString as String { "Signal(%(_value))" }

  // computed(fn): a value derived from others, worked out again when they change.
  static computed(of R)(fn as Fn() as R) as Computed(of R) { Computed.new_(fn, null) }
  // computed(fn, label): the same, named — a CycleError says which formulas
  // reached each other.
  static computed(of R)(fn as Fn() as R, label as String) as Computed(of R) { Computed.new_(fn, label) }
  // effect(fn): runs fn now, and again whenever what it read changes. The
  // Fn it returns stops it.
  static effect(fn as Fn) as Fn { Effect_.new(fn, null).stop }
  // effect(fn, label): the same, named.
  static effect(fn as Fn, label as String) as Fn { Effect_.new(fn, label).stop }
  // batch(fn): runs fn; the effects its changes queue run once, after it.
  static batch(fn as Fn) as Null {
    Reactive_.begin_()
    var fiber = Fiber.new { fn.call() }
    fiber.try()
    Reactive_.end_()
    if (fiber.error != null) Fiber.abort(fiber.error)
  }
  // untrack(fn): reads inside fn do not make the computation around it depend on them.
  static untrack(of R)(fn as Fn() as R) as R { Reactive_.within(null, Reactive_.owner, fn) }
  // root(fn): an ownership scope; fn gets the Fn that disposes everything made in it.
  static root(of R)(fn as Fn(Fn) as R) as R {
    var owner = Owner_.new(null)
    var dispose = Fn.new { owner.dispose_() }
    return Reactive_.within(null, owner, Fn.new { fn.arity == 0 ? fn.call() : fn.call(dispose) })
  }
  // onCleanup(fn): runs fn when the scope around it (an effect, a root) is disposed or runs again.
  static onCleanup(fn as Fn) as Null {
    var owner = Reactive_.owner
    if (owner != null) owner.onCleanup_(fn)
  }
  // mapArray(list, map): a keyed list map; an item kept by identity keeps
  // what map made of it, a new one runs map, a removed one's scope is disposed.
  static mapArray(of I, O)(list as Fn() as List(of I), map as Fn(I, Num) as O) as Fn() as List(of O) {
    return MapArray_.new(list, map).fn
  }

  // A widget property following a signal (or a Fn): `label.bindText(s)`.
  // One bind per (widget, property): binding again moves the property to the
  // new source and stops following the old one. (TypeScript widgets stack
  // their binds; a script's bind replaces, and so does Command's in both.)
  // The entry lives as long as the scope making the bind: when that scope
  // is disposed the entry goes, so rows built and dropped by each() or a
  // re-run effect leave nothing behind.
  static bind_(widget, key, source, apply) {
    if (__binds == null) __binds = {}
    var id = "%(widget.id_)/%(key)"
    var earlier = __binds[id]
    if (earlier != null) earlier.call()
    var stop = effect { apply.call(source is Fn ? source.call() : source.value) }
    __binds[id] = stop
    onCleanup {
      if (Object.same(__binds[id], stop)) __binds.remove(id)
    }
    return widget
  }
  // The binds held now (a test reads it to see that scopes release theirs).
  static bindCount_ { __binds == null ? 0 : __binds.count }

  // A widget property linked two ways to a cell: `box.linkChecked(todo.done)`.
  // The cell drives the property; the property's own change event writes
  // the cell (a set to the value it holds is a no-op, so nothing echoes).
  // One link per (widget, property): linking again — a detail field whose
  // record changed — moves the link to the new cell, and the event, wired
  // once, writes to whichever cell the link holds now. The bind effect is
  // owned by the scope making the link, so a re-run of that scope drops it.
  static link_(widget, key, cell, apply, read, subscribe) {
    if (!(cell is Signal)) Fiber.abort("link takes a Signal (a cell that can be set); a Computed or a Fn cannot be written back.")
    if (__links == null) __links = {}
    var id = "%(widget.id_)/%(key)"
    var state = __links[id]
    if (state == null) {
      state = {"cell": null, "stop": null, "typed": null}
      __links[id] = state
      // The widget's own change writes the cell; the effect below hears
      // that write and must not push the same value back (a field the
      // user is typing into would be reset to what the cell heard last).
      subscribe.call(Fn.new {|e|
        var target = state["cell"]
        if (target == null) return
        state["typed"] = [read.call()]
        target.set(state["typed"][0])
        state["typed"] = null
      })
    } else if (state["stop"] != null) {
      state["stop"].call()
    }
    state["cell"] = cell
    state["stop"] = effect {
      var v = cell.value
      var typed = state["typed"]
      if (typed == null || typed[0] != v) apply.call(v)
    }
    return widget
  }

  // Ends a property's link: the widget keeps its value, and its event
  // writes nothing until it is linked again.
  static unlink_(widget, key) {
    if (__links == null) return
    var state = __links["%(widget.id_)/%(key)"]
    if (state == null) return
    if (state["stop"] != null) state["stop"].call()
    state["stop"] = null
    state["cell"] = null
  }

  // One widget's children following a list: `container.each(todos) {|t| … }`.
  static each_(container, source, render) { each_(container, source, render, null) }
  // `after` hears each update's row count once the rows are the children.
  static each_(container, source, render, after) {
    var items = Fn.new { source is Fn ? source.call() : source.value }
    // A render that takes two gets the item's place when its widget is made.
    var mapped = mapArray(items, Fn.new {|item, index|
      var w = render.arity >= 2 ? render.call(item, index) : render.call(item)
      if (w == null) Fiber.abort("each's block must return a widget: end it with return, or write it on one line.")
      onCleanup { w.dispose() }
      return w
    })
    effect {
      var rows = mapped.call()
      container.replaceChildren(rows)
      if (after != null) after.call(rows.count)
    }
    return container
  }

  // The items a list source gives now: a List, or a Signal, Computed or Fn
  // holding one (read where it is called, so a computation follows it).
  static list_(v, label) {
    if (v is Signal || v is Computed) return list_(v.value, label)
    if (v is Fn) return list_(v.call(), label)
    if (v == null) return []
    if (v is List) return v
    if (v is Sequence) return v.toList
    Fiber.abort("%(label): items must be a List (or a Signal, Computed or Fn holding one), not %(v.type).")
  }

  // A list's rows on request, one per item: `list.items(todos) {|t, i| … }`
  // on a widget with the on-request rows API (rowKeys, onRowNeeded,
  // onRowReleased). Each item gets a key that follows it by identity, so a
  // row moves with its item and is built once, while the list shows it; a
  // row whose item left goes back and its scope is disposed. Two equal
  // values (two "Ada" strings) are two rows, matched in order.
  static rows_(widget, source, render) {
    Rows_.of(widget).follow_(source, render)
    return widget
  }
  // A list's rows as values, one per item: `table.items(people) {|p, i|
  // {"cells": [p.name]} }` on a widget whose rows are values it takes whole
  // (`@wren-rows`). Each item keeps a key by identity as rows_ does (a
  // String here, the row's id); render runs for every item when the list
  // or anything it read changes, and `put` gets every row with its id.
  static valueRows_(widget, source, render, put) {
    Rows_.of(widget).followValues_(source, render, put)
    return widget
  }
  // A table's cells of one column (`table.cells("name") {|item, i| … }` on a
  // widget whose rows are values and that asks for cells: onCellNeeded,
  // onCellReleased): the widget each item's cell shows, built when the
  // table asks for the cell (its row is shown) and disposed with its scope
  // when the table gives the cell back. Keyed by the rows valueRows_ keeps,
  // so give it before the rows come.
  static cells_(widget, column, render) {
    Rows_.of(widget).followCells_(column, render)
    return widget
  }
  // The live index of the row `render` is building now (a Signal of its
  // place, kept up to date while the row lives): read during render.
  static rowIndex_ { Rows_.building }
  // The row `render` is building now (the widget's own row the result goes
  // in): read during render.
  static row_ { Rows_.buildingRow }
  // How many lists follow a source with rows_ now (a test reads it to see
  // that scopes release theirs).
  static rowsCount_ { Rows_.live_ }
  // The item whose row is picked (null: none), of the rows rows_ keeps.
  static pick_(widget) { Rows_.of(widget).picked }
  // Picks the row holding an item (none when the list does not hold it).
  static pick_(widget, item) { Rows_.of(widget).pick_(item) }
  // A pick made in code (selectedKey, selectedIndex), after the host has
  // it: the VM's pick follows it as a user's does, unreported. Only a list
  // that follows items keeps a pick in the VM.
  static codePick_(widget, key) {
    var rows = widget.rowsState_
    if (rows != null) rows.codePicked_(key)
  }
  static codePickAt_(widget, index) {
    var rows = widget.rowsState_
    if (rows != null) rows.codePickedAt_(index)
  }
  // Keys set in code (rowKeys, spliceRowKeys, rowCount, entries), after
  // the host has them: a list that follows items owns its keys, so the
  // next change of items sends them whole rather than splicing keys the
  // host no longer holds.
  static keysSet_(widget) {
    var rows = widget.rowsState_
    if (rows != null) rows.keysSet_()
  }
  // The picked item linked two ways to a cell: the cell picks, a pick
  // writes the cell, and an item that leaves the list clears it.
  static pickLink_(widget, cell) {
    if (!(cell is Signal)) Fiber.abort("linkSelectedItem takes a Signal (a cell that can be set); a Computed or a Fn cannot be written back.")
    Rows_.of(widget).link_(cell)
    return widget
  }
  // The picked item following a Signal, Computed or Fn.
  static pickBind_(widget, source) {
    Rows_.of(widget).bind_(source)
    return widget
  }

  // A widget property's value, tracked: `subscribe` wires the widget's own
  // event the first time a computation reads it.
  static live_(widget, key, subscribe) {
    if (Reactive_.observer == null) return
    if (__live == null) __live = {}
    var id = "%(widget.id_)/%(key)"
    var s = __live[id]
    if (s == null) {
      s = Signal.new(0)
      __live[id] = s
      subscribe.call(Fn.new {|e| s.set(s.untracked_ + 1) })
    }
    s.get
  }
  untracked_ { _value }

  // Where the host hears a flush begin and end (a generated module sets it:
  // what the effects push to the page then arrives as one batch).
  static hostFlush_=(fn) { Reactive_.hostFlush_ = fn }
  // A tray Signal (#tray's make): its Value row's value.
  static tray_(rows) { Signal.new(rows["value"]) }
}

// A read-only value derived from others (the value computed returns). In
// Wrench a tray kind too: a formula the form's code and rows follow. (Its
// icon is not "calculator": the Toolbox's Sheet wears that, and a
// palette's glyphs may not repeat.)
#tray(
  label = "Computed",
  icon = "chart-line",
  description = "A formula: a value worked out from cells and other formulas, and again whenever they change. The form's code reads it with .value.",
  make = "tray_"
)
#trayRow(
  key = "formula",
  label = "Formula",
  role = "formula",
  description = "A Wren expression in the form's scope (todos.value.count {|t| !t.done.value }); the form's controls, cells and formulas are in reach by name."
)
#trayRow(
  key = "type",
  label = "Type",
  role = "type",
  description = "What the formula gives, in the type notation; empty: whatever it returns."
)
#connect
class Computed(of T) {
  construct new_(fn as Fn() as T, label) {
    _fn = fn
    _label = label
    _observers = []
    _dirty = true
    _evaluating = false
    _tracker = Tracker_.new(null)
    _tracker.target_ = this
  }
  label_ { _label == null ? "a formula" : _label }
  // A tray Computed (#tray's make): its Formula row, named after the item.
  static tray_(rows) { Computed.new_(rows["formula"], rows["name"]) }
  // ReadSignal.get(): the value, worked out again if what it read changed.
  get as T {
    Reactive_.track(this)
    if (_dirty) {
      if (_evaluating) Fiber.abort(cycle_())
      _evaluating = true
      Reactive_.evaluating_.add(this)
      _tracker.untrackAll_()
      _tracker.reset_()
      var fiber = Fiber.new { _value = Reactive_.within(this, _tracker, _fn) }
      fiber.try()
      Reactive_.evaluating_.removeAt(-1)
      _evaluating = false
      if (fiber.error != null) Fiber.abort(fiber.error)
      _dirty = false
    }
    return _value
  }
  // The formulas from this one back round to itself, by label.
  cycle_() {
    var names = []
    var from = false
    for (c in Reactive_.evaluating_) {
      if (Object.same(c, this)) from = true
      if (from) names.add(c.label_)
    }
    names.add(label_)
    return "CycleError: %(names.join(" → "))"
  }
  value as T { get }
  depend_(node) { _tracker.depend_(node) }
  stale_() {
    if (_dirty) return
    _dirty = true
    for (o in _observers.toList) o.stale_()
  }
  seenBy_ { _seenBy }
  seenRun_ { _seenRun }
  seen_(tracker, run) {
    _seenBy = tracker
    _seenRun = run
  }
  observe_(o) { _observers.add(o) }
  unobserve_(o) {
    var i = _observers.indexOf(o)
    if (i >= 0) _observers.removeAt(i)
  }
  toString as String { "Computed(%(get))" }
}

class MapArray_ {
  construct new(list, map) {
    _list = list
    _map = map
    _items = []
    _mapped = []
    _owners = []
  }
  fn { Fn.new { update_() } }
  // Each new item finds the old one it is (by identity) in a map keyed by
  // Object.hash, which agrees with Object.same: the same place first (an
  // unchanged list, an edit in place), then the old places with its hash,
  // in order. Linear in the two lists whatever changed.
  update_() {
    var next = _list.call()
    if (next == null) next = []
    var old = _items
    var count = old.count
    var taken = List.filled(count, false)
    var places = null
    var items = []
    var mapped = []
    var owners = []
    var index = 0
    for (item in next) {
      var at = -1
      if (index < count && !taken[index] && Object.same(old[index], item)) {
        at = index
      } else if (count > 0) {
        if (places == null) places = MapArray_.places_(old)
        var candidates = places[Object.hash(item)]
        if (candidates != null) {
          for (i in candidates) {
            if (!taken[i] && Object.same(old[i], item)) {
              at = i
              break
            }
          }
        }
      }
      if (at >= 0) {
        taken[at] = true
        mapped.add(_mapped[at])
        owners.add(_owners[at])
      } else {
        var owner = Owner_.new(null)
        var i = index
        mapped.add(Reactive_.within(null, owner, Fn.new {
          return _map.arity >= 2 ? _map.call(item, i) : _map.call(item)
        }))
        owners.add(owner)
      }
      items.add(item)
      index = index + 1
    }
    for (i in 0...count) if (!taken[i]) _owners[i].dispose_()
    _items = items
    _mapped = mapped
    _owners = owners
    return mapped
  }

  // Every place in the old list, by its item's Object.hash, in order.
  static places_(list) {
    var index = {}
    var i = 0
    for (item in list) {
      var key = Object.hash(item)
      var at = index[key]
      if (at == null) {
        at = []
        index[key] = at
      }
      at.add(i)
      i = i + 1
    }
    return index
  }
}

// One widget's rows on request (Signal.rows_) and its pick by item
// (Signal.pick_): the items, the key each one has, and the rows built now.
// The state lives on the widget itself (`rowsState_`, a field of the
// generated class), so it goes when the widget does: nothing here holds a
// widget.
class Rows_ {
  static of(widget) {
    var state = widget.rowsState_
    if (state == null) {
      state = Rows_.new_(widget)
      widget.rowsState_ = state
    }
    return state
  }
  static building { __building }
  static building=(cell) { __building = cell }
  static buildingRow { __buildingRow }
  static buildingRow=(row) { __buildingRow = row }
  // How many lists follow a source now (a test reads it to see that
  // scopes release theirs).
  static live_ { __live == null ? 0 : __live }
  static live_=(n) { __live = n }
  // A render that failed left the tracking state of the row it was
  // building (it is called on the caller's own fiber, so the error keeps
  // the render's line): the next build puts the state back first.
  static settle_() {
    if (__pending == null) return
    Reactive_.observer = __pending[0]
    Reactive_.owner = __pending[1]
    __building = __pending[2]
    __buildingRow = __pending[3]
    __pending = null
  }
  static pending_=(state) { __pending = state }
  construct new_(widget) {
    _widget = widget
    _items = []
    _keys = []
    _byKey = {}
    _places = {}
    _byHash = {}
    _rows = {}
    _serial = 0
    _version = Signal.new(0)
    _picked = Signal.new(null)
  }
  // Keys of the items, by identity: an item already shown keeps its key
  // (the same place first, then the old places with its hash, in order);
  // anything else gets a new one. Linear in the two lists.
  key_(next) {
    if (splice_(next)) return
    _delta = null
    var old = _items
    var count = old.count
    var oldKeys = _keys
    var taken = List.filled(count, false)
    var items = []
    var keys = []
    var index = 0
    for (item in next) {
      var at = -1
      if (index < count && !taken[index] && Object.same(old[index], item)) {
        at = index
      } else if (count > 0) {
        var candidates = _byHash[Object.hash(item)]
        if (candidates != null) {
          for (key in candidates) {
            var i = _places[key]
            if (!taken[i] && Object.same(old[i], item)) {
              at = i
              break
            }
          }
        }
      }
      var key = null
      if (at >= 0) {
        taken[at] = true
        key = oldKeys[at]
      } else {
        key = newKey_()
      }
      items.add(item)
      keys.add(key)
      index = index + 1
    }
    _items = items
    _keys = keys
    _byKey = {}
    _places = {}
    _byHash = {}
    for (i in 0...items.count) index_(keys[i], items[i], i)
  }
  // The common changes, items inserted in one place or removed from one
  // place (an append, a removal, an insert above): the items before and
  // after keep their keys, and only the ones that came or went are
  // indexed again. Anything else is false (key_ matches every item).
  splice_(next) {
    var old = _items
    var oc = old.count
    var nc = next.count
    var least = oc < nc ? oc : nc
    var head = 0
    while (head < least && Object.same(old[head], next[head])) head = head + 1
    var tail = 0
    while (tail < least - head && Object.same(old[oc - 1 - tail], next[nc - 1 - tail])) tail = tail + 1
    // Only one side may have a middle: an insertion or a removal.
    if (head + tail != least) return false
    var keys = _keys[0...head]
    var added = []
    if (oc > nc) {
      for (i in head...(oc - tail)) unindex_(_keys[i], old[i])
    } else {
      for (i in head...(nc - tail)) {
        var key = newKey_()
        index_(key, next[i], i)
        keys.add(key)
        added.add(key)
      }
    }
    // What changed, for the widget: the keys that went at `head`, and those
    // that came (the rest kept their keys).
    _delta = [head, oc > nc ? oc - nc : 0, added]
    var shift = nc - oc
    for (i in (oc - tail)...oc) {
      var key = _keys[i]
      if (shift != 0) _places[key] = i + shift
      keys.add(key)
    }
    // A copy (the program may change its list in place), made natively:
    // toList walks it in Wren (half a millisecond at 5,000 items).
    _items = nc == 0 ? [] : next[0...nc]
    _keys = keys
    return true
  }
  // A new item's key: a number, or its text for rows that are values (a
  // row id is a String).
  newKey_() {
    _serial = _serial + 1
    return _values ? _serial.toString : _serial
  }
  unindex_(key, item) {
    _byKey.remove(key)
    _places.remove(key)
    var bucket = _byHash[Object.hash(item)]
    if (bucket == null) return
    var at = bucket.indexOf(key)
    if (at >= 0) bucket.removeAt(at)
  }
  index_(key, item, place) {
    _byKey[key] = item
    _places[key] = place
    var h = Object.hash(item)
    var bucket = _byHash[h]
    if (bucket == null) {
      bucket = []
      _byHash[h] = bucket
    }
    bucket.add(key)
  }
  // The key of the first row that holds an item (null: none does).
  keyOf_(item) {
    if (item == null) return null
    var candidates = _byHash[Object.hash(item)]
    if (candidates == null) return null
    for (key in candidates) if (Object.same(_byKey[key], item)) return key
    return null
  }
  // The item of the row the widget has picked now. The cell is read, so a
  // computation follows every pick: the user's (SelectionChange) and one
  // made in code (codePicked_, after selectedKey or selectedIndex).
  picked {
    listen_()
    _picked.value
    var key = _widget.getSelectedKey()
    return key != null && _byKey.containsKey(key) ? _byKey[key] : null
  }
  // The widget's hooks are wired once, whatever follows it later: rows_
  // again on the same widget (its bindings made again) follows the new
  // source, and its rows are built by the new render.
  follow_(source, render) {
    var widget = _widget
    listen_()
    if (!_wired) {
      _wired = true
      widget.onRowNeeded {|e| build_(e.key, e.row) }
      widget.onRowReleased {|e|
        release_(e.key, e.row)
        e.row.dispose()
      }
    }
    if (_stopFollow != null) {
      _stopFollow.call()
    } else {
      Rows_.live_ = Rows_.live_ + 1
    }
    _render = render
    var stop = Signal.effect {
      var list = Signal.list_(source, "items")
      Signal.untrack { update_(list) }
    }
    _stopFollow = stop
    // The rows built when the scope that asked for them goes go with it.
    Signal.onCleanup {
      if (!Object.same(_stopFollow, stop)) return
      stop.call()
      _stopFollow = null
      Rows_.live_ = Rows_.live_ - 1
      _render = null
      for (key in _rows.keys.toList) {
        for (entry in _rows.remove(key)) entry[1].call()
      }
      // Only the wired shell is kept (on the widget): the items go, and the
      // next follow sends its keys whole.
      _posted = false
      _items = []
      _keys = []
      _byKey = {}
      _places = {}
      _byHash = {}
    }
  }
  update_(list) {
    var pickedKey = _pickedKey
    key_(list)
    Signal.batch {
      for (key in _rows.keys) {
        var place = _places[key]
        if (place != null) {
          for (entry in _rows[key]) entry[2].set(place)
        }
      }
      // The picked item left: the pick and its cell let go of it (never
      // moved to the item now in its place).
      if (pickedKey != null && !_byKey.containsKey(pickedKey)) {
        _pickedKey = null
        _picked.set(null)
        if (_cell != null) _cell.set(null)
      }
      _version.set(_version.value + 1)
    }
    if (_values) return
    // The widget has these keys but for one place: only the keys that came
    // or went cross (a whole list is 5,000 keys to send and read again),
    // with the count the widget had from us, so it refuses a blind splice.
    // Keys the program gave the widget itself since (keysSet_) clear
    // _posted: they go whole instead. The widget's refusal is a one-way
    // post's error, which the program would see and Rows_ never could, so
    // drift is caught here, before the post, not by the widget.
    if (_posted && _delta != null) {
      if (_delta[1] > 0 || _delta[2].count > 0) {
        _widget.spliceRowKeys(_delta[0], _delta[1], _delta[2], _keys.count - _delta[2].count + _delta[1])
      }
    } else {
      _widget.rowKeys(_keys)
    }
    // After the post: its own keysSet_ cleared it.
    _posted = true
  }
  // The program set the widget's keys itself: ours are not the widget's.
  keysSet_() { _posted = false }
  // Rows that are values (valueRows_): keyed and picked as follow_'s are,
  // but every row is a value made by render and handed to `put` whole.
  followValues_(source, render, put) {
    listen_()
    _values = true
    if (_stopFollow != null) {
      _stopFollow.call()
    } else {
      Rows_.live_ = Rows_.live_ + 1
    }
    var stop = Signal.effect {
      var list = Signal.list_(source, "items")
      Signal.untrack { update_(list) }
      var items = _items
      var keys = _keys
      var rows = []
      for (i in 0...items.count) {
        var value = render.arity >= 2 ? render.call(items[i], i) : render.call(items[i])
        if (!(value is Map)) Fiber.abort("items' block must give each row as a Map of its fields, not %(value.type).")
        var row = {}
        for (entry in value) row[entry.key] = entry.value
        row["id"] = keys[i]
        rows.add(row)
      }
      Signal.untrack { put.call(rows) }
    }
    _stopFollow = stop
    Signal.onCleanup {
      if (!Object.same(_stopFollow, stop)) return
      stop.call()
      _stopFollow = null
      Rows_.live_ = Rows_.live_ - 1
      // The cells built for the rows go with them (cells_).
      for (key in _rows.keys.toList) {
        for (entry in _rows.remove(key)) entry[1].call()
      }
      _items = []
      _keys = []
      _byKey = {}
      _places = {}
      _byHash = {}
    }
  }
  // A row's built content goes (its row was given back): its scope ends.
  release_(key, row) {
    var entries = _rows[key]
    if (entries == null) return
    for (i in 0...entries.count) {
      if (Object.same(entries[i][0], row)) {
        entries.removeAt(i)[1].call()
        break
      }
    }
    if (entries.isEmpty) _rows.remove(key)
  }
  // A column's cells (cells_): its render, and the table's hooks wired once.
  followCells_(column, render) {
    if (_cellRenders == null) _cellRenders = {}
    _cellRenders[column] = render
    if (_cellsWired) return
    _cellsWired = true
    _widget.onCellNeeded {|e|
      var renders = _cellRenders
      build_(e.key, e.cell, renders == null ? null : renders[e.column])
    }
    _widget.onCellReleased {|e|
      release_(e.key, e.cell)
      e.cell.dispose()
    }
  }
  // A row's content is built in a scope of its own (a root), with render
  // called on the caller's fiber: an error in it is reported at its line.
  build_(key, row) { build_(key, row, _render) }
  // The same with a render of its own (a table's cell, cells_): `row` is
  // the box the widget goes in, kept with the rows' by key.
  build_(key, row, render) {
    Rows_.settle_()
    if (render == null) return
    var item = _byKey[key]
    if (item == null && !_byKey.containsKey(key)) return
    var index = _places[key]
    var cell = Signal.new(index)
    var owner = Owner_.new(null)
    var outer = [Reactive_.observer, Reactive_.owner, Rows_.building, Rows_.buildingRow]
    Rows_.pending_ = outer
    Reactive_.observer = null
    Reactive_.owner = owner
    Rows_.building = cell
    Rows_.buildingRow = row
    var w = render.arity >= 2 ? render.call(item, index) : render.call(item)
    Rows_.settle_()
    if (w == null) {
      owner.dispose_()
      Fiber.abort("items' block must return a widget: end it with return, or write it on one line.")
    }
    owner.onCleanup_(Fn.new { w.dispose() })
    row.child(w)
    // A key may have more than one row live at once (a drop-down's face
    // and its open popup both show the picked item): each keeps its own.
    if (!_rows.containsKey(key)) _rows[key] = []
    _rows[key].add([row, Fn.new { owner.dispose_() }, cell])
  }
  // The widget's own pick writes the item (by the key the widget holds now,
  // never by an index that may name another row by the time it arrives).
  listen_() {
    if (_listening) return
    _listening = true
    _widget.onSelectionChange {|e|
      var key = _widget.getSelectedKey()
      if (key != null && !_byKey.containsKey(key)) key = null
      _pickedKey = key
      var item = key == null ? null : _byKey[key]
      _picked.set(item)
      if (_cell != null) _cell.set(item)
    }
  }
  // A pick made in code, by key, once the host has it: written as a
  // user's pick is (the item, a linked cell), never reported. A key no row
  // has (one the host keeps waiting) is no item. Not while pick_ itself
  // picks: a cell holding an item the list lacks keeps it.
  codePicked_(key) {
    if (_picking) return
    if (key != null && !_byKey.containsKey(key)) key = null
    _pickedKey = key
    var item = key == null ? null : _byKey[key]
    _picked.set(item)
    if (_cell != null) _cell.set(item)
  }
  // By place: the key at it. A place the rows lack the host refuses, and
  // the pick here stays where it was.
  codePickedAt_(index) {
    if (index == null) return codePicked_(null)
    if (!(index is Num) || !index.isInteger || index < 0 || index >= _keys.count) return
    codePicked_(_keys[index])
  }
  // Picks the row holding an item. The row picked now stays picked while it
  // holds that item: of two equal items ("Ada" twice), the one the user
  // picked is kept, never moved to the first.
  pick_(item) {
    listen_()
    if (item != null && _pickedKey != null && _byKey.containsKey(_pickedKey) && Object.same(_byKey[_pickedKey], item)) return
    var key = keyOf_(item)
    _pickedKey = key
    _picking = true
    _widget.selectedKey(key)
    _picking = false
    _picked.set(key == null ? null : item)
  }
  link_(cell) {
    listen_()
    if (_stop != null) _stop.call()
    _cell = cell
    _stop = Signal.effect {
      var item = cell.value
      _version.value
      Signal.untrack { pick_(item) }
    }
  }
  bind_(source) {
    listen_()
    if (_stop != null) _stop.call()
    _cell = null
    _stop = Signal.effect {
      var item = source is Fn ? source.call() : source.value
      _version.value
      Signal.untrack { pick_(item) }
    }
  }
}
