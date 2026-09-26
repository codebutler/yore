// Bus — pub/sub for system events. See docs/cross-app-scripting.md §5.
//
//   Bus.on(topic, fn)        → id (use to unsubscribe)
//   Bus.off(id)
//   Bus.offAll()             // clears every sub from this VM
//   Bus.emit(topic, payload) // public-but-app-owned topics rejected
//   Bus.onAny(fn)            → id (receives every public topic;
//                                  fn is called with (topic, payload))
//
// Public topics scripts can subscribe to:
//   window.opened / window.closed / window.minimized
//   app.changed
//   vfs.itemAdded / vfs.itemChanged / vfs.itemRemoved
//
// (Manifest-declared app events extend this list in PR C.)
//
// Handlers do NOT fire synchronously inside Bus.emit. They tail-queue
// onto the same interpret chain the VM uses for everything else, so:
//
//   Bus.on("script.hi", Fn.new {|p| System.print("got " + p) })
//   Bus.emit("script.hi", "yo")
//   System.print("after")
//
// prints "after" THEN "got yo", because the handler interpret is
// scheduled after the current one returns. This is intentional
// (ASYNCIFY has one suspended-stack slot per VM, so re-entry from
// inside an interpret would deadlock).

class Bus {
  static on(topic, fn) {
    Ensure.string(topic, "topic")
    var id = BusDispatch_.register(fn)
    var r = Host.callJSON("bus.on", {"topic": topic, "id": id})
    if (r is Map && r.containsKey("__appErr")) {
      BusDispatch_.unregister(id)
      var e = r["__appErr"]
      Fiber.abort("%(e["code"]): %(e["message"])")
    }
    return id
  }

  static off(id) {
    BusDispatch_.unregister(id)
    Host.callJSON("bus.off", id)
  }

  static offAll() {
    BusDispatch_.clear()
    Host.callJSON("bus.offAll")
  }

  static emit(topic, payload) {
    Ensure.string(topic, "topic")
    var r = Host.callJSON("bus.emit", {"topic": topic, "payload": payload})
    if (r is Map && r.containsKey("__appErr")) {
      var e = r["__appErr"]
      Fiber.abort("%(e["code"]): %(e["message"])")
    }
  }

  static onAny(fn) {
    var id = BusDispatch_.registerAny(fn)
    var r = Host.callJSON("bus.onAny", {"id": id})
    if (r is Map && r.containsKey("__appErr")) {
      BusDispatch_.unregister(id)
      var e = r["__appErr"]
      Fiber.abort("%(e["code"]): %(e["message"])")
    }
    return id
  }
}

// Wren-side registry of script-supplied closures. The JS bridge wakes
// the VM with BusDispatch_.fire / fireAny once per emit; the names
// have trailing underscores because leading-__ identifiers trip Wren's
// static-field parser (same trap as App.invoke_).
class BusDispatch_ {
  static register(fn) {
    if (__h == null) __h = {}
    if (__n == null) __n = 0
    __n = __n + 1
    __h[__n] = fn
    return __n
  }

  static registerAny(fn) {
    if (__ha == null) __ha = {}
    if (__n == null) __n = 0
    __n = __n + 1
    __ha[__n] = fn
    return __n
  }

  static unregister(id) {
    if (__h != null && __h.containsKey(id)) __h.remove(id)
    if (__ha != null && __ha.containsKey(id)) __ha.remove(id)
  }

  static clear() {
    __h = null
    __ha = null
  }

  static fire(id, payloadJson) {
    if (__h == null) return
    var fn = __h[id]
    if (fn != null) fn.call(JSON.parse(payloadJson))
  }

  static fireAny(id, topic, payloadJson) {
    if (__ha == null) return
    var fn = __ha[id]
    if (fn != null) fn.call(topic, JSON.parse(payloadJson))
  }
}
