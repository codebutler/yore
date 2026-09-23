// Cross-app automation — see docs/cross-app-scripting.md; the user-facing
// reference is Help ▸ Wren ▸ Desktop Library ▸ App (docs/wren/desktop/app.md).
//
//   App.list()              → [{ id, label, kind, category, icon, isRunning }, …]
//   App.exists(id)          → Bool
//   App.isRunning(id)       → Bool
//   App.launch(id)          → null      (windowed: show; wallpaper/saver/game: start)
//   App.activate(id)        → null      (launch + bring a window to front)
//   App.quit(id)            → null      (graceful — runs close prompts)
//   App.kill(id)            → null      (forceful)
//   App.show(id)            → null      (windowed only; others: KIND_MISMATCH)
//   App.hide(id)            → null      (windowed only; others: KIND_MISMATCH)
//   App.isVisible(id)       → Bool      (a wallpaper/saver/game: while it runs)
//   App.windows(id)         → [Win, …]  (a wallpaper/saver/game has none: [])
//   App.windowCount(id)     → Num
//
//   App.tell(id, verb)              — call a verb the app declares in its
//   App.tell(id, verb, args)          manifest (args validated against the
//   App.tell(id, verb, args, opts)    declaration), any Standard Suite verb
//                                     above, or an undeclared method on the
//                                     app's instance (intent methods like
//                                     Mail.openCompose).
//     opts: {"timeout": ms}  races the verb against a timer; aborts the
//                            fiber with TIMEOUT on expiry. No JS-side
//                            cancellation — the call still runs to
//                            completion; the fiber wakes early.
//           {"window": id-or-title}  raise that window first so the verb
//                            acts on it (not for Standard Suite verbs).
//
// Mutating calls ask the user for permission the first time (Always /
// Once / Never); read-only queries never ask.
//
// Errors abort the fiber via Fiber.abort with the JS-side error code
// embedded in the message ("UNKNOWN_APP: no app \"x\""). Wrap with
// Fiber.new {…}.try to catch programmatically.

class App {
  // Every host call goes through invoke_ so the JS-side error envelope
  // ({__appErr: {code, message}}) is uniformly translated to Fiber.abort.
  // Keeps each public method one line. Not named `__call` because Wren's
  // parser reads `__name` as a static-field reference even in method-
  // definition position (same trap as HOST_CLASS in wren/index.js).
  static invoke_(name, arg) {
    var r = Host.callJSON(name, arg)
    if (r is Map && r.containsKey("__appErr")) {
      var e = r["__appErr"]
      Fiber.abort("%(e["code"]): %(e["message"])")
    }
    return r
  }
  static invoke_(name) { App.invoke_(name, null) }

  static list() { App.invoke_("app.list") }
  static exists(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.exists", id)
  }
  static isRunning(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.isRunning", id)
  }

  static launch(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.launch", id)
  }
  static activate(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.activate", id)
  }
  static quit(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.quit", id)
  }
  static kill(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.kill", id)
  }

  static show(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.show", id)
  }
  static hide(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.hide", id)
  }
  static isVisible(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.isVisible", id)
  }

  static windows(id) {
    Ensure.string(id, "id")
    var raw = App.invoke_("app.windows", id)
    var out = []
    for (r in raw) out.add(Win.new(r))
    return out
  }
  static windowCount(id) {
    Ensure.string(id, "id")
    return App.invoke_("app.windowCount", id)
  }

  static tell(id, verb) {
    Ensure.string(id, "id")
    Ensure.string(verb, "verb")
    return App.invoke_("app.tell", {"app": id, "verb": verb, "args": null})
  }
  static tell(id, verb, args) {
    Ensure.string(id, "id")
    Ensure.string(verb, "verb")
    return App.invoke_("app.tell", {"app": id, "verb": verb, "args": args})
  }
  static tell(id, verb, args, opts) {
    Ensure.string(id, "id")
    Ensure.string(verb, "verb")
    return App.invoke_("app.tell", {"app": id, "verb": verb, "args": args, "opts": opts})
  }
}

// Window proxy — returned by App.windows. A Win wraps a snapshot record
// {app, id, label, group, minimized, focused, bounds} and exposes:
//   * cached getters (read from the snapshot — fast, may be stale)
//   * .refresh() — re-fetch a live snapshot from the host
//   * .close() / .focus() / .minimize() / .restore() — actions
//   * setters — .title = "…", .bounds = [x, y, w, h] (group is read-only)
//
// Map-style subscript (w["app"]) is preserved so scripts written
// against App.windows-as-records (PR A) keep working.
class Win {
  construct new(ref) { _ref = ref }

  // Map-style access — back-compat with the pre-PR-E shape.
  [key] { _ref[key] }

  // Cached getters (last-known values from the snapshot)
  app { _ref["app"] }
  id  { _ref["id"] }
  label { _ref["label"] }
  title { _ref["label"] }
  group { _ref["group"] }
  minimized { _ref["minimized"] }
  focused { _ref["focused"] }
  bounds { _ref["bounds"] }

  // Refetch the snapshot from the host; window props may have changed
  // since this Win was vended (minimize state, focus, bounds).
  refresh() {
    var r = App.invoke_("window.get", _ref)
    if (r != null) _ref = r
    return this
  }

  // Setters — round-trip through window.set on the host (issue #63).
  // The host returns a fresh snapshot, so cached getters stay current.
  // `group` is read-only and aborts with WINDOW_PROP_READ_ONLY; assigning
  // any other snapshot prop is rejected host-side too.
  title=(v) { setProp_("title", v) }
  bounds=(v) { setProp_("bounds", v) }
  group=(v) { setProp_("group", v) }
  setProp_(prop, v) {
    var r = App.invoke_("window.set", {"ref": _ref, "prop": prop, "value": v})
    if (r != null) _ref = r
  }

  // Actions — fiber-suspend through the host bridge.
  close() { App.invoke_("window.act", {"ref": _ref, "method": "close"}) }
  focus() { App.invoke_("window.act", {"ref": _ref, "method": "focus"}) }
  minimize() { App.invoke_("window.act", {"ref": _ref, "method": "minimize"}) }
  restore() { App.invoke_("window.act", {"ref": _ref, "method": "restore"}) }

  toString { "<Win " + _ref["app"] + "#" + _ref["id"] + ">" }
}
