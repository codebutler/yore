// FolderAction — folder-action sugar over the script bus (Bus.on("vfs.*")):
// the AppleScript-equivalent of `on adding folder items to`. See
// docs/cross-app-scripting.md §17. A module of its own,
// `import "wren/stdlib/folder-action" for FolderAction` (named after this
// file's path, like every generated module), which imports the bus.
//
//   var fa = FolderAction.watch(Files.folder("documents") + "/Inbox", {
//     "onAdd":    Fn.new {|e| ... },   // vfs.itemAdded
//     "onRemove": Fn.new {|e| ... },   // vfs.itemRemoved
//     "onChange": Fn.new {|e| ... },   // vfs.itemChanged
//   })
//   fa.stop()   // cancels every wrapped Bus.on
//
// Up to three Bus.on subscriptions, each filtered by path prefix before the
// handler fires. Events are the payload maps the bus delivers ({"path": …,
// "id": …}); the watch matches any item at or below the folder. Unknown
// handler keys abort with a clear error rather than being ignored.

import "main" for Ensure
import "system/scripting/bus" for Bus

class FolderAction {
  static watch(path as String, handlers as Map(of String, Fn)) as FolderActionHandle_ {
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
    var subs = []
    for (key in handlers.keys) {
      var fn = handlers[key]
      subs.add(Bus.on(topics[key]) {|e|
        if (e is Map && e["path"] is String && e["path"].startsWith(prefix)) fn.call(e)
      })
    }
    return FolderActionHandle_.new_(subs)
  }
}

// What watch returns — `.stop()` cancels the wrapped subscriptions.
// Trailing underscore: internal, not for direct construction.
class FolderActionHandle_ {
  construct new_(subs) {
    _subs = subs
  }

  stop() as Null {
    if (_subs == null) return
    for (s in _subs) s.cancel()
    _subs = null
  }
}
