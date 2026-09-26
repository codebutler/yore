// FolderAction — folder-action sugar over Bus.on("vfs.*"). The
// AppleScript-equivalent ergonomic of `on adding folder items to`.
// See docs/cross-app-scripting.md §17.
//
//   var fa = FolderAction.watch("/Home/Inbox", {
//     "onAdd":    Fn.new {|e| ... },   // vfs.itemAdded
//     "onRemove": Fn.new {|e| ... },   // vfs.itemRemoved
//     "onChange": Fn.new {|e| ... },   // vfs.itemChanged
//   })
//   fa.stop()   // unsubscribes every wrapped Bus.on
//
// Pure-Wren sugar — internally up to three Bus.on calls, each filtered
// by path prefix before the handler fires. Events are the same payload
// maps Bus delivers ({"path": ..., "id": ...}); the watch matches any
// item at or below the folder (prefix match, trailing slash normalized).
// All handler keys are optional; unknown keys abort with a clear error
// rather than being silently ignored.

class FolderAction {
  static watch(path, handlers) {
    Ensure.string(path, "path")
    Ensure.map(handlers, "handlers")
    var topics = {
      "onAdd": "vfs.itemAdded",
      "onRemove": "vfs.itemRemoved",
      "onChange": "vfs.itemChanged",
    }
    for (key in handlers.keys) {
      if (!topics.containsKey(key)) {
        Ensure.argumentError("Unknown FolderAction handler '%(key)' (expected onAdd / onRemove / onChange)")
      }
      Ensure.fn(handlers[key], 1, key)
    }
    var prefix = path.endsWith("/") ? path : path + "/"
    var ids = []
    for (key in handlers.keys) {
      var fn = handlers[key]
      ids.add(Bus.on(topics[key], Fn.new {|e|
        if (e is Map && e["path"] is String && e["path"].startsWith(prefix)) fn.call(e)
      }))
    }
    return FolderActionHandle_.new_(ids)
  }
}

// Subscription handle — `.stop()` unsubscribes the wrapped Bus.on ids.
// Trailing underscore: internal, not for direct construction.
class FolderActionHandle_ {
  construct new_(ids) {
    _ids = ids
  }

  stop() {
    if (_ids == null) return
    for (id in _ids) Bus.off(id)
    _ids = null
  }
}
