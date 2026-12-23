// A program's records, kept live: `import "lib/store" for Store, Query`.
//
// A Store(of T) holds the T records a program works with — a project's
// Record class, whose fields are std/signal cells — in order, as a reactive
// list (plan 2026-10-01-f16-reactive-binding-design.md § 7). Everything a
// formula reads of it follows it: `items`, `count`, a `where` query, the
// `selection` cell. The Store tracks its records' cells too, so a Checkbox
// linked to `todo.done` changes the Store: `persist` saves it, `history`
// records the change as a step, and (F16.9) a shared list mirrors it. The
// engine is the VM's own std/signal; the two host needs — a file, a shared
// list — are system/files and net/yorelink. Documented in
// docs/wren/desktop/store.md, query.md and storehistory.md.
//
// A change is one history step (`Add`, `Remove`, `done → true`), undone by
// re-applying its inverse as a new, unrecorded change (§ 7.4, § 12.2);
// `transact(label) { … }` makes many changes one step, and a field's edits
// coalesce per burst as a document editor's do. `persist(path)` reads the
// file now (a JSON array of the records' plain shape, `<Name>Data`, each
// with a stable `id` the Store gives it; a relative path is in the
// program's own data folder), saves 400 ms after the last change, and reads
// it again when another program writes it (the history
// then starts over, saying so). `share(link, name)` (F16.9, § 7.5) mirrors
// the records through a Share's shared list by that id: a remote change
// lands in the records in place, and a local one is written to the list
// once the host is there (last writer wins per record); undo stays this
// peer's own transactions (§ 12.3).

import "main" for Ensure
import "random" for Random
import "std/signal" for Signal, Computed
import "std/json" for JSON
import "system/files" for Files
import "system/program" for Program
import "std/timers" for Timer

// One record the Store holds: the effect that tracks its cells (disposed
// when it leaves) and the plain shape it had the last time it looked.
class Tracked_ {
  construct new(record, dispose, snapshot, id) {
    _record = record
    _dispose = dispose
    _snapshot = snapshot
    _id = id
  }
  record { _record }
  dispose { _dispose }
  snapshot { _snapshot }
  snapshot=(v) { _snapshot = v }
  // The record's stable id on the wire (a file, a shared list).
  id { _id }
}

// A Store's undo history: steps of inverse operations, a position, and the
// timeline the History panel shows (sdk/lib/history.ts's shape).
class StoreHistory {
  construct new_(store) {
    _store = store
    _undo = []
    _redo = []
    _next = 1
    _reset = null
    _subscribers = []
    _clock = 0
  }
  // Whether a step can be undone.
  canUndo as Bool { !_undo.isEmpty }
  // Whether an undone step can be redone.
  canRedo as Bool { !_redo.isEmpty }
  // Undoes the last step: its changes are put back, as a new, unrecorded
  // change (what a shared Store needs). False when there is none.
  undo() as Bool {
    if (_undo.isEmpty) return false
    var step = _undo.removeAt(-1)
    _store.revert_(step["ops"])
    _redo.add(step)
    changed_()
    return true
  }
  // Redoes the last undone step. False when there is none.
  redo() as Bool {
    if (_redo.isEmpty) return false
    var step = _redo.removeAt(-1)
    _store.replay_(step["ops"])
    _undo.add(step)
    changed_()
    return true
  }
  // Applies exactly `position` steps: undoes or redoes however many it takes.
  jumpTo(position as Num) as Null {
    Ensure.int(position, "position")
    while (_undo.count > position && canUndo) undo()
    while (_undo.count < position && canRedo) redo()
  }
  // Starts the history over, saying why (a reload from the file).
  clear(reason as String) as Null {
    Ensure.string(reason, "reason")
    _undo.clear()
    _redo.clear()
    _reset = {"id": _next, "label": reason}
    _next = _next + 1
    changed_()
  }
  // The steps, oldest first — the applied ones, then the undone ones — with
  // how many are applied, as the History panel reads them.
  timeline as Map {
    var steps = []
    for (s in _undo) steps.add({"id": s["id"], "label": s["label"]})
    for (i in (_redo.count - 1)..0) if (i >= 0 && i < _redo.count) steps.add({"id": _redo[i]["id"], "label": _redo[i]["label"]})
    return {
      "steps": steps,
      "position": _undo.count,
      "enabled": true,
      "reset": _reset,
      "dropped": 0,
    }
  }
  // Hears every change to the history: a step recorded, undone or redone,
  // the history cleared. The Fn it returns stops it.
  subscribe(fn as Fn) as Fn {
    Ensure.fn(fn, 0, "fn")
    _subscribers.add(fn)
    return Fn.new {
      var i = _subscribers.indexOf(fn)
      if (i >= 0) _subscribers.removeAt(i)
    }
  }
  // A step: its label and the operations that made it (store-private).
  record_(label, ops) {
    _undo.add({"id": _next, "label": label, "ops": ops, "at": System.clock})
    _next = _next + 1
    _redo.clear()
    changed_()
  }
  // A field's edits within a burst extend the last step instead of adding
  // one: the step keeps its first `before` and takes the new `after`.
  coalesce_(label, op) {
    if (_undo.isEmpty || !_redo.isEmpty) return false
    var last = _undo[-1]
    if (last["ops"].count != 1) return false
    var was = last["ops"][0]
    if (was[0] != "set" || !Object.same(was[1], op[1]) || was[2] != op[2]) return false
    if (System.clock - last["at"] > 0.5) return false
    was[4] = op[4]
    last["label"] = label
    last["at"] = System.clock
    changed_()
    return true
  }
  changed_() {
    for (fn in _subscribers.toList) fn.call()
  }
}

// A live view of some of a Store's records: what `where` and `sortBy` give.
// Its rows are its `items` (#items: a Repeater's Items reads them).
#items = "items"
class Query(of T) {
  construct new_(source, label) {
    _items = Signal.computed(source, label)
  }
  // The records the query holds now, in order: a Computed, so a Repeater's
  // Items or a formula follows it.
  items as Computed(of List(of T)) { _items }
  // How many it holds (live when read in a formula).
  count as Num { _items.value.count }
  // Its first record, or null when it holds none.
  first as T or Null {
    var l = _items.value
    return l.isEmpty ? null : l[0]
  }
  // The records fn is true for, as a live query of their own.
  where(fn as Fn(T) as Bool) as Query(of T) {
    Ensure.fn(fn, 1, "fn")
    var source = _items
    return Query.new_(Fn.new { source.value.where(fn).toList }, "Query.where")
  }
  // The records ordered by what fn gives for each (a Num, a String, a Bool).
  sortBy(fn as Fn(T) as Any) as Query(of T) {
    Ensure.fn(fn, 1, "fn")
    var source = _items
    return Query.new_(Fn.new { Store.sorted_(source.value, fn) }, "Query.sortBy")
  }
  // The first record fn is true for, or null (live when read in a formula).
  find(fn as Fn(T) as Bool) as T or Null {
    Ensure.fn(fn, 1, "fn")
    for (item in _items.value) if (fn.call(item)) return item
    return null
  }
  toString as String { "Query(%(_items.value.count) items)" }
}

// In Wrench a Store is a component-tray kind (the #tray attributes, read by
// the bindings build): its rows are its `items`, a connect drag offers its
// live members, its default data is edited with the record-data editor, and
// a form's first Store's history is its window's.
#tray(
  label = "Store",
  icon = "archive",
  description = "The form's records, kept live: a list of one of the project's Records that a Repeater's Items, a count label and a selection follow, saved to a file, with undo in the window's History.",
  make = "tray_"
)
#trayRow(
  key = "of",
  label = "Of",
  role = "record",
  description = "The Record it holds (Todo): one of the project's Records."
)
#trayRow(
  key = "persist",
  label = "Persist",
  kind = "path",
  description = "The file it keeps its records in, as a JSON list: a name (Todos.json) is a file in the program's own data folder, a path from / is that file; empty: kept in memory for the run only."
)
#trayRow(
  key = "share",
  label = "Share",
  role = "component",
  description = "A Share component of this form (its name) to mirror the records through, so everyone in its session holds them: the list is named after this Store. Empty: not shared."
)
#trayEvent(name = "Ready", description = "The Store has read its file (or has no file) and can be changed.")
#trayEvent(name = "Failed", sample = "String", description = "The Store could not read its file; e is why.")
// Its pending save written, its file watch let go.
#trayDispose = "dispose"
// Its default data, edited with Wrench's record-data editor, is kept in its
// "initial" prop: tray_ reads rows["initial"].
#trayEditor(id = "record-data", data = "initial")
#trayHistory = "history"
#connect(items, count, selection, state, valid)
#items = "items"
class Store(of T) {
  // A Store of records of `type`: `Store.new(Todo)` holds Todo records.
  // The class is what `persist` and a shared list rebuild records with
  // (its `from`).
  construct new(type as Class(of T)) {
    if (!(type is Class)) Fiber.abort("Store.new takes the record class (Store.new(Todo)), not %(type).")
    _type = type
    _items = Signal.new([])
    _list = Signal.computed(Fn.new { _items.value }, "Store.items")
    _selection = Signal.new(null)
    _state = Signal.new("ready")
    _error = Signal.new(null)
    _history = StoreHistory.new_(this)
    _tracked = []
    _seed = []
    _applying = false
    _transaction = null
    _path = null
    _saveTimer = null
    _lastWritten = null
    _watch = null
    _readyFns = []
    _failedFns = []
    _shared = null
    _link = null
    _pulling = false
  }

  // Every record, in order: a Computed, so a Repeater's Items or a formula
  // follows adds, removes and moves.
  items as Computed(of List(of T)) { _list }
  // How many records it holds (live when read in a formula).
  count as Num { _items.value.count }
  // "loading" while `persist` reads the file (or a shared list waits for
  // its host), "ready" once it can be changed, "failed" when the file
  // could not be read (`error` says why).
  state as Computed(of "loading" or "ready" or "failed") { stateComputed_ }
  stateComputed_ {
    if (_stateComputed == null) _stateComputed = Signal.computed(Fn.new { _state.value }, "Store.state")
    return _stateComputed
  }
  // Why loading failed, or null.
  error as Computed(of String or Null) {
    if (_errorComputed == null) _errorComputed = Signal.computed(Fn.new { _error.value }, "Store.error")
    return _errorComputed
  }
  // Whether every record's rules hold (each one's `valid`).
  valid as Computed(of Bool) {
    if (_valid == null) _valid = Signal.computed(Fn.new { _items.value.all {|r| r.valid } }, "Store.valid")
    return _valid
  }
  // The selected record, or null: a cell a list control's Selected links to
  // and a detail field's formula reads (`store.selection.value.name`).
  selection as Signal(of T or Null) { _selection }
  // The Store's undo history: each change is a step (undo, redo, timeline).
  history as StoreHistory { _history }

  // Starting rows designed with the form. A persisted file, when present,
  // takes precedence; a missing file starts from these rows.
  seed(data as List) as Store(of T) {
    _seed = data
    var items = []
    for (d in data) items.add(_type.from(d))
    replaceAll_(items)
    return this
  }

  // Adds a record at the end, and returns it. One step, "Add".
  add(item as T) as T { insert(_items.value.count, item) }
  // Adds a record at index, and returns it. One step, "Add".
  insert(index as Num, item as T) as T {
    Ensure.int(index, "index")
    if (item == null) Fiber.abort("insert takes a record, not null.")
    if (indexOf_(item) >= 0) Fiber.abort("The Store already holds this record.")
    var at = index.clamp(0, _items.value.count)
    change_("Add", [["insert", at, item]])
    return item
  }
  // Removes a record. One step, "Remove". A record it does not hold is left alone.
  remove(item as T) as Null {
    var at = indexOf_(item)
    if (at < 0) return
    change_("Remove", [["remove", at, item]])
  }
  // Removes every record fn is true for, as one step, "Remove".
  removeWhere(fn as Fn(T) as Bool) as Null {
    Ensure.fn(fn, 1, "fn")
    var ops = []
    var list = _items.value
    for (i in (list.count - 1)..0) if (i >= 0 && i < list.count && fn.call(list[i])) ops.add(["remove", i, list[i]])
    if (!ops.isEmpty) change_("Remove", ops)
  }
  // Moves a record to index. One step, "Move".
  move(item as T, index as Num) as Null {
    Ensure.int(index, "index")
    var from = indexOf_(item)
    if (from < 0) Fiber.abort("The Store does not hold this record.")
    var to = index.clamp(0, _items.value.count - 1)
    if (from == to) return
    change_("Move", [["move", from, to]])
  }
  // Removes every record. One step, "Clear".
  clear() as Null {
    var ops = []
    var list = _items.value
    for (i in (list.count - 1)..0) if (i >= 0 && i < list.count) ops.add(["remove", i, list[i]])
    if (!ops.isEmpty) change_("Clear", ops)
  }
  // Runs fn; every change it makes is one step named label. A transact
  // inside another joins the outer one.
  transact(label as String, fn as Fn) as Null {
    Ensure.string(label, "label")
    Ensure.fn(fn, 0, "fn")
    if (_transaction != null) {
      Signal.batch(fn)
      return
    }
    _transaction = {"label": label, "ops": []}
    var fiber = Fiber.new { Signal.batch(fn) }
    fiber.try()
    var t = _transaction
    _transaction = null
    if (!t["ops"].isEmpty) {
      _history.record_(label, t["ops"])
      dirty_()
    }
    if (fiber.error != null) Fiber.abort(fiber.error)
  }
  // The records fn is true for, as a live query.
  where(fn as Fn(T) as Bool) as Query(of T) {
    Ensure.fn(fn, 1, "fn")
    var list = _list
    return Query.new_(Fn.new { list.value.where(fn).toList }, "Store.where")
  }
  // The records ordered by what fn gives for each, as a live query.
  sortBy(fn as Fn(T) as Any) as Query(of T) {
    Ensure.fn(fn, 1, "fn")
    var list = _list
    return Query.new_(Fn.new { Store.sorted_(list.value, fn) }, "Store.sortBy")
  }
  // The first record fn is true for, or null (live when read in a formula).
  find(fn as Fn(T) as Bool) as T or Null {
    Ensure.fn(fn, 1, "fn")
    for (item in _list.value) if (fn.call(item)) return item
    return null
  }

  // Keeps the Store in the file at path: read now (state "loading", then
  // "ready" or "failed"), saved 400 ms after each change as a JSON array of
  // the records' plain shape, and read again when another program writes
  // it. A relative path (no leading "/") is in the program's own data
  // folder: an app's `Files.appDataFolder(<its app id>)`, and for a program
  // that is no app (a script, a run in Wrench, a test) the folder named after
  // it in `Files.appDataFolder("scripts") + "/Data"`. Returns the Store, so
  // `Store.new(Todo).persist("Todos.json")` reads as one.
  persist(path as FilePath) as Store(of T) {
    Ensure.string(path, "path")
    path = Store.resolve_(path)
    if (_watch != null) _watch.cancel()
    _path = path
    // A session that somebody else hosts has the records, not the file.
    if (guest_) return this
    _state.set("loading")
    _error.set(null)
    var loaded = load_(path)
    if (loaded == null) {
      var self = this
      _watch = Files.watch(Store.folderOf_(path)) {|e| self.changedOnDisk_(e) }
    }
    return this
  }
  // The path `persist` keeps it in, or null.
  path as FilePath or Null { _path }
  // Mirrors the records through the shared list called name of a Share
  // (lib/share): everyone in its session holds the same records, by each
  // one's id. A change someone else makes lands in the records in place;
  // a change made here is written to the list once the host is there
  // (`state` is "loading" until then, and nothing can be added or removed).
  // A Store may persist and share both: the host keeps the file, and one
  // that joins somebody else's session leaves its own file as it is. Returns
  // the Store, so `Store.new(Item).share(link, "items")` reads as one.
  share(link, name as String) as Store(of T) {
    Ensure.string(name, "name")
    if (_shared != null) Fiber.abort("The Store is already shared.")
    // What was changed here before belongs in the file still.
    if (_saveTimer != null) {
      _saveTimer.cancel()
      save_()
    }
    _link = link
    _shared = link.list(name)
    var self = this
    _shared.onChange {|e|
      if (!e.local) self.pullShared_()
    }
    // The host is there (or is us): the records are the list's, and ready.
    // A host whose list is still empty seeds it from its records instead
    // (a session it has just made, a Store it has already loaded). Only
    // canEdit is followed: the records the push reads are not.
    Signal.effect(Fn.new {
      var can = link.canEdit.value
      if (can) {
        Signal.untrack {
          if (self.seeds_) {
            self.pushShared_()
          } else {
            self.pullShared_()
          }
        }
        if (self.stateCell_.value == "loading") Signal.untrack { self.ready_() }
      } else if (self.stateCell_.value == "ready") {
        self.stateCell_.set("loading")
      }
    }, "Store.share")
    return this
  }
  stateCell_ { _state }
  // Whether the records are those of a session somebody else hosts.
  guest_ { _shared != null && _link.role != "host" }
  // Whether this program hosts the session and its list is still empty.
  seeds_ { _link.role == "host" && _shared.count == 0 }
  // The records' ids, in order (what a shared list keys them by).
  ids as List(of String) { _items.value.map {|r| idOf_(r) }.toList }
  // Runs fn once the Store is ready (now, when it already is).
  onReady(fn as Fn) as Store(of T) {
    if (_state.value == "ready") {
      call_(fn, null)
    } else {
      _readyFns.add(fn)
    }
    return this
  }
  // Runs fn with the error when loading fails (now, when it already has).
  onFailed(fn as Fn(String)) as Store(of T) {
    if (_state.value == "failed") {
      call_(fn, _error.value)
    } else {
      _failedFns.add(fn)
    }
    return this
  }
  // Lets go of the file watch and the pending save (a form unloading).
  dispose() as Null {
    if (_watch != null) _watch.cancel()
    _watch = null
    if (_saveTimer != null) {
      _saveTimer.cancel()
      _saveTimer = null
      save_()
    }
  }
  toString as String { "Store(%(_items.value.count) items)" }

  // A tray Store (#tray's make): a Store of its Of row's Record, starting
  // from its default data (the "initial" prop #trayEditor declares: a JSON
  // list of records the record-data editor keeps), kept in its Persist
  // file and shared through the Share component its Share row names.
  static tray_(rows) {
    var name = rows["name"]
    if (rows["of"] == null) Fiber.abort("%(name): a Store needs one of the project's Records in its Of row.")
    var initial = []
    if (rows["initial"] is String) {
      var fiber = Fiber.new { JSON.parse(rows["initial"]) }
      var data = fiber.try()
      if (fiber.error != null || !(data is List) || data.any {|row| !(row is Map) }) {
        Fiber.abort("%(name): default data must be a list of records.")
      }
      initial = data
    }
    var store = Store.new(rows["of"])
    if (!initial.isEmpty) store.seed(initial)
    var path = rows["persist"] is String ? rows["persist"].trim() : ""
    if (path != "") store.persist(path)
    if (rows["share"] != null) store.share(rows["share"], name)
    return store
  }

  // ── Private ──────────────────────────────────────────────────────────

  call_(fn, arg) { fn.arity == 0 ? fn.call() : fn.call(arg) }

  // Reads the file into the Store (nothing recorded). The error text, or
  // null when it loaded (a missing file is an empty Store).
  load_(path) {
    var fiber = Fiber.new {
      var items = []
      var ids = []
      var data = _seed
      if (Files.exists(path)) {
        var text = Files.readText(path)
        _lastWritten = text
        data = JSON.parse(text)
        if (!(data is List)) Fiber.abort("%(path) is not a list of records.")
      }
      for (d in data) {
        items.add(_type.from(d))
        ids.add(Store.idIn_(d))
      }
      replaceAll_(items, ids)
      // A host that loads after sharing: the session takes the file.
      if (_shared != null && _link.role == "host") pushShared_()
    }
    fiber.try()
    if (fiber.error != null) {
      var message = fiber.error.toString
      _error.set(message)
      _state.set("failed")
      var fns = _failedFns
      _failedFns = []
      for (fn in fns) call_(fn, message)
      return message
    }
    ready_()
    return null
  }
  ready_() {
    _state.set("ready")
    var fns = _readyFns
    _readyFns = []
    for (fn in fns) call_(fn, null)
  }
  // Another program wrote the file: read it again, and start the history over.
  changedOnDisk_(e) {
    if (_path == null || guest_ || e.path != _path || e.kind != null) return
    var text = Files.exists(_path) ? Files.readText(_path) : null
    if (text == _lastWritten) return
    var error = load_(_path)
    if (error == null) _history.clear("Reloaded from %(Store.nameOf_(_path))")
  }
  // Something changed: the shared list hears it now, and the file is
  // saved soon (a burst of changes is one write).
  dirty_() {
    if (!_pulling) pushShared_()
    if (_path == null || guest_) return
    if (_saveTimer != null) _saveTimer.cancel()
    var self = this
    _saveTimer = Timer.new({"interval": 400, "once": true}).onTick { self.save_() }
  }
  save_() {
    _saveTimer = null
    if (_path == null || guest_) return
    var text = JSON.stringify(_items.value.map {|r| plain_(r) }.toList)
    if (text == _lastWritten) return
    _lastWritten = text
    // The file's folder may not be there yet (a Store kept under the
    // user's Library): make it, and any folder above it that is missing.
    Store.ensureFolder_(Store.folderOf_(_path))
    Files.writeText(_path, text)
  }
  // A record's plain shape with its id: what a file and a shared list hold.
  plain_(record) {
    var d = {}
    for (entry in record.data) d[entry.key] = entry.value
    d["id"] = idOf_(record)
    return d
  }
  idOf_(record) {
    var t = trackedOf_(record)
    return t == null ? null : t.id
  }
  static idIn_(d) {
    var id = (d is Map && d.containsKey("id")) ? d["id"] : null
    return id is String && id != "" ? id : Store.newId_()
  }
  // A new id: the clock (ms, base 36) and six random characters. Random's
  // default seed is the same in every VM, so it is seeded from the clock
  // here, and the clock part keeps two programs' ids apart.
  static newId_() {
    var digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    if (__random == null) __random = Random.new((System.clock * 1000000).floor)
    var ms = (System.clock * 1000).floor
    var out = ""
    while (ms > 0) {
      out = digits[ms % 36] + out
      ms = (ms / 36).floor
    }
    for (i in 1..6) out = out + digits[__random.int(digits.count)]
    return out
  }
  static sameShape_(a, b) {
    if (!(a is Map) || !(b is Map) || a.count != b.count) return false
    for (entry in a) {
      if (!b.containsKey(entry.key) || b[entry.key] != entry.value) return false
    }
    return true
  }

  // ── Sharing (F16 § 7.5, § 12.3) ───────────────────────────────────────

  // The list changed elsewhere: its entries are the records now, by id —
  // a new id is a record made from its shape, a missing one is gone, a
  // changed field is set through the record's cell, and the order is the
  // list's. Nothing is recorded: a remote change is the document changing
  // under this peer, as in a shared text.
  pullShared_() {
    if (_shared == null) return
    var entries = _shared.toList()
    var byId = {}
    var order = []
    for (d in entries) {
      if (!(d is Map)) continue
      var id = Store.idIn_(d)
      byId[id] = d
      order.add(id)
    }
    _pulling = true
    _applying = true
    var fiber = Fiber.new {
      Signal.batch {
        var kept = {}
        for (t in _tracked.toList) {
          if (byId.containsKey(t.id)) {
            kept[t.id] = t.record
          } else {
            if (Object.same(_selection.value, t.record)) _selection.set(null)
            untrack_(t.record)
          }
        }
        var list = []
        for (id in order) {
          var d = byId[id]
          var record = kept[id]
          if (record == null) {
            record = _type.from(d)
            track_(record, id)
          } else {
            for (entry in d) {
              if (entry.key == "id") continue
              var cell = record.cell_(entry.key)
              if (cell is Signal && cell.value != entry.value) cell.set(entry.value)
            }
            var t = trackedOf_(record)
            if (t != null) t.snapshot = record.data
          }
          list.add(record)
        }
        _items.set(list)
      }
    }
    fiber.try()
    _applying = false
    _pulling = false
    // The host keeps the file: a peer's change is saved here too.
    if (_path != null) dirty_()
    if (fiber.error != null) Fiber.abort(fiber.error)
  }
  // The records changed here: the list gets what differs, record by record
  // (last writer wins), once the host is there to take it.
  pushShared_() {
    if (_shared == null || !_link.canEdit.value) return
    var want = _items.value.map {|r| plain_(r) }.toList
    var have = _shared.toList()
    for (i in 0...want.count) {
      if (i >= have.count) {
        _shared.add(want[i])
      } else if (!Store.sameShape_(have[i], want[i])) {
        _shared.set(i, want[i])
      }
    }
    var extra = have.count - want.count
    if (extra > 0) for (i in 0...extra) _shared.removeAt(want.count)
  }

  indexOf_(item) {
    var list = _items.value
    for (i in 0...list.count) if (Object.same(list[i], item)) return i
    return -1
  }
  trackedOf_(record) {
    for (t in _tracked) if (Object.same(t.record, record)) return t
    return null
  }
  // Replaces every record (a load): what is gone stops being tracked.
  replaceAll_(items) { replaceAll_(items, null) }
  replaceAll_(items, ids) {
    _applying = true
    for (t in _tracked) t.dispose.call()
    _tracked = []
    _items.set(items)
    var i = 0
    for (r in items) {
      track_(r, ids == null ? null : ids[i])
      i = i + 1
    }
    _selection.set(null)
    _applying = false
  }
  // Follows a record's cells: a change to one is a "field → value" step
  // (coalesced per burst) and makes the Store dirty. `id` is the record's
  // on the wire; null gives it a new one.
  track_(record) { track_(record, null) }
  track_(record, id) {
    var self = this
    var tracked = null
    var dispose = Signal.root {|dispose|
      Signal.effect(Fn.new {
        var data = record.data
        if (tracked == null) return
        self.recordChanged_(tracked, data)
      }, "Store.track")
      return dispose
    }
    tracked = Tracked_.new(record, dispose, record.data, id == null ? Store.newId_() : id)
    _tracked.add(tracked)
  }
  untrack_(record) {
    for (i in 0..._tracked.count) {
      if (Object.same(_tracked[i].record, record)) {
        _tracked[i].dispose.call()
        _tracked.removeAt(i)
        return
      }
    }
  }
  recordChanged_(tracked, data) {
    var was = tracked.snapshot
    tracked.snapshot = data
    if (_applying) return
    var ops = []
    for (entry in data) {
      var before = was.containsKey(entry.key) ? was[entry.key] : null
      if (before != entry.value) ops.add(["set", tracked.record, entry.key, before, entry.value])
    }
    if (ops.isEmpty) return
    if (_transaction != null) {
      for (op in ops) _transaction["ops"].add(op)
      return
    }
    if (ops.count == 1) {
      var op = ops[0]
      var label = "%(op[2]) → %(op[4])"
      if (!_history.coalesce_(label, op)) _history.record_(label, [op])
    } else {
      _history.record_("Edit", ops)
    }
    dirty_()
  }
  // A change the program made: applied, then recorded (or joined to the
  // open transaction) and saved soon. A shared Store takes none until the
  // host is there.
  change_(label, ops) {
    if (_shared != null && !_link.canEdit.value) Fiber.abort("The Store is shared and its host is not here yet; it cannot be changed.")
    Signal.batch {
      for (op in ops) apply_(op)
    }
    if (_transaction != null) {
      for (op in ops) _transaction["ops"].add(op)
      return
    }
    _history.record_(label, ops)
    dirty_()
  }
  // One operation, forward.
  apply_(op) {
    var kind = op[0]
    if (kind == "insert") {
      var list = _items.value.toList
      list.insert(op[1].clamp(0, list.count), op[2])
      // The op keeps the record's id (op[3]), so an undo or redo that puts
      // it back gives it the same one.
      track_(op[2], Store.opId_(op))
      Store.keepId_(op, idOf_(op[2]))
      _items.set(list)
    } else if (kind == "remove") {
      var list = _items.value.toList
      var at = indexOf_(op[2])
      if (at < 0) return
      list.removeAt(at)
      Store.keepId_(op, idOf_(op[2]))
      untrack_(op[2])
      _items.set(list)
      if (Object.same(_selection.value, op[2])) _selection.set(null)
    } else if (kind == "move") {
      var list = _items.value.toList
      if (op[1] < 0 || op[1] >= list.count) return
      var item = list.removeAt(op[1])
      list.insert(op[2].clamp(0, list.count), item)
      _items.set(list)
    } else if (kind == "set") {
      var record = op[1]
      var t = trackedOf_(record)
      // A record that has left the Store keeps its field as it is.
      if (t == null) return
      setField_(record, op[2], op[4])
    }
  }
  // The record id an insert or remove carries (op[3]), or null before it
  // has been applied.
  static opId_(op) { op.count > 3 ? op[3] : null }
  static keepId_(op, id) {
    if (op.count == 3) {
      op.add(id)
    } else if (op[3] == null) {
      op[3] = id
    }
  }
  // The inverse of one operation.
  static inverse_(op) {
    var kind = op[0]
    if (kind == "insert") return ["remove", op[1], op[2], Store.opId_(op)]
    if (kind == "remove") return ["insert", op[1], op[2], Store.opId_(op)]
    if (kind == "move") return ["move", op[2], op[1]]
    return ["set", op[1], op[2], op[4], op[3]]
  }
  // A record's cell by field name: a Record's generated cell_(name).
  setField_(record, field, value) {
    var cell = record.cell_(field)
    if (cell is Signal) cell.set(value)
  }
  // Undo: the step's inverses, last first, as one unrecorded change.
  revert_(ops) {
    _applying = true
    var fiber = Fiber.new {
      Signal.batch {
        for (i in (ops.count - 1)..0) if (i >= 0 && i < ops.count) apply_(Store.inverse_(ops[i]))
      }
    }
    fiber.try()
    _applying = false
    dirty_()
    if (fiber.error != null) Fiber.abort(fiber.error)
  }
  // Redo: the step's operations again, unrecorded.
  replay_(ops) {
    _applying = true
    var fiber = Fiber.new {
      Signal.batch {
        for (op in ops) apply_(op)
      }
    }
    fiber.try()
    _applying = false
    dirty_()
    if (fiber.error != null) Fiber.abort(fiber.error)
  }

  // A persist path as the absolute path it names: relative ones are in the
  // program's data folder (see persist).
  static resolve_(path) {
    if (path.startsWith("/")) return path
    return "%(Store.dataFolder_())/%(path)"
  }
  // The running program's own data folder: its app's, else one named after
  // the program in the scripting service's (never a real app's: a script
  // titled "text" must not write into Text's folder).
  static dataFolder_() {
    var app = Program.app()
    if (app != null) return Files.appDataFolder(app)
    var name = Program.title().trim().replace("/", "-")
    if (name == "" || name == "." || name == "..") name = "Untitled"
    return "%(Files.appDataFolder("scripts"))/Data/%(name)"
  }

  // The folder a path is in ("/" for a bare name) and the name at its end.
  static ensureFolder_(folder) {
    if (folder == "/" || Files.exists(folder)) return
    Store.ensureFolder_(Store.folderOf_(folder))
    Files.mkdir(folder)
  }
  static folderOf_(path) {
    var cut = Store.lastSlash_(path)
    return cut <= 0 ? "/" : path[0...cut]
  }
  static nameOf_(path) { path[(Store.lastSlash_(path) + 1)..-1] }
  static lastSlash_(path) {
    var at = -1
    var i = 0
    for (c in path) {
      if (c == "/") at = i
      i = i + 1
    }
    return at
  }

  // A list sorted by what fn gives for each item (Nums, Strings, Bools).
  static sorted_(list, fn) {
    var keyed = list.map {|item| [fn.call(item), item] }.toList
    keyed.sort {|a, b| Store.less_(a[0], b[0]) }
    return keyed.map {|pair| pair[1] }.toList
  }
  static less_(a, b) {
    if (a is Num && b is Num) return a < b
    if (a is Bool && b is Bool) return !a && b
    if (a == null) return b != null
    if (b == null) return false
    var x = a is String ? a : a.toString
    var y = b is String ? b : b.toString
    var xs = x.codePoints
    var ys = y.codePoints
    var n = xs.count < ys.count ? xs.count : ys.count
    for (i in 0...n) {
      if (xs[i] != ys[i]) return xs[i] < ys[i]
    }
    return xs.count < ys.count
  }
}
