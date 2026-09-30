// Reactive values: `import "std/signal" for Signal, Computed`.
//
// The Wren face of sdk/std/signal.ts, name for name (signal.test.ts holds
// the two to the same surface): `Signal.new(v)` is signal(v), then
// Signal.computed, Signal.effect, Signal.untrack, Signal.root,
// Signal.onCleanup and Signal.mapArray; a value's get/set (and value /
// value=). The engine runs in the VM — a computed reads the new value the
// moment its signal changes, and a List or Map keeps its identity — and a
// widget's bind<Prop>(signal) or each(signal) pushes to the page through the
// widget's own setters (plan 2026-09-25-wrench-g1.md § 0, ruling 3).
// Documented in docs/wren/desktop/signal.md.

// The tracking state: which computation is reading, which scope owns what
// is made now, and the effects waiting to run.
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
  // An effect to run once the current change settles.
  static schedule(effect) {
    if (__queue == null) __queue = []
    if (!__queue.any {|e| Object.same(e, effect) }) __queue.add(effect)
    if (__flushing) return
    __flushing = true
    var fiber = Fiber.new {
      while (__queue.count > 0) __queue.removeAt(0).run_()
    }
    fiber.try()
    __flushing = false
    if (fiber.error != null) {
      __queue.clear()
      Fiber.abort(fiber.error)
    }
  }
  static track(node) {
    var o = __observer
    if (o == null) return
    o.depend_(node)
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
  }
  // Who a change notifies: the effect itself, or the computed it tracks for.
  target_=(value) { _target = value }
  target_ { _target == null ? this : _target }
  depend_(node) {
    if (_sources.any {|s| Object.same(s, node) }) return
    _sources.add(node)
    node.observe_(target_)
  }
  untrackAll_() {
    for (s in _sources) s.unobserve_(target_)
    _sources = []
  }
}

class Effect_ is Tracker_ {
  construct new(fn) {
    super(Reactive_.owner)
    _fn = fn
    run_()
  }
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

// A value that can change: read it (tracked) and set it.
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
  // Signal.set(value): change it; what read it runs again.
  set(value as T) as Null {
    if (value == _value) return
    _value = value
    for (o in _observers.toList) o.stale_()
  }
  value=(value as T) as Null { set(value) }
  observe_(o) { _observers.add(o) }
  unobserve_(o) {
    var i = _observers.indexOf(o)
    if (i >= 0) _observers.removeAt(i)
  }
  toString as String { "Signal(%(_value))" }

  // computed(fn): a value derived from others, worked out again when they change.
  static computed(of R)(fn as Fn() as R) as Computed(of R) { Computed.new_(fn) }
  // effect(fn): runs fn now, and again whenever what it read changes. The
  // Fn it returns stops it.
  static effect(fn as Fn) as Fn { Effect_.new(fn).stop }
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
  static bind_(widget, source, apply) {
    effect { apply.call(source is Fn ? source.call() : source.value) }
    return widget
  }

  // One widget's children following a list: `container.each(todos) {|t| … }`.
  static each_(container, source, render) {
    var items = Fn.new { source is Fn ? source.call() : source.value }
    var mapped = mapArray(items, Fn.new {|item|
      var w = render.call(item)
      if (w == null) Fiber.abort("each's block must return a widget: end it with return, or write it on one line.")
      onCleanup { w.dispose() }
      return w
    })
    effect { container.replaceChildren(mapped.call()) }
    return container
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
}

// A read-only value derived from others (the value computed returns).
class Computed(of T) {
  construct new_(fn as Fn() as T) {
    _fn = fn
    _observers = []
    _dirty = true
    _tracker = Tracker_.new(null)
    _tracker.target_ = this
  }
  // ReadSignal.get(): the value, worked out again if what it read changed.
  get as T {
    Reactive_.track(this)
    if (_dirty) {
      _tracker.untrackAll_()
      _tracker.reset_()
      _value = Reactive_.within(this, _tracker, _fn)
      _dirty = false
    }
    return _value
  }
  value as T { get }
  depend_(node) { _tracker.depend_(node) }
  stale_() {
    if (_dirty) return
    _dirty = true
    for (o in _observers.toList) o.stale_()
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
  update_() {
    var next = _list.call()
    if (next == null) next = []
    var items = []
    var mapped = []
    var owners = []
    var index = 0
    for (item in next) {
      var at = -1
      for (i in 0..._items.count) {
        if (_items[i] != null && Object.same(_items[i], item)) {
          at = i
          break
        }
      }
      if (at >= 0) {
        mapped.add(_mapped[at])
        owners.add(_owners[at])
        _items[at] = null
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
    for (i in 0..._items.count) if (_items[i] != null) _owners[i].dispose_()
    _items = items
    _mapped = mapped
    _owners = owners
    return mapped
  }
}
