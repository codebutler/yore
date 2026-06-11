// Wren prelude adopted into every script VM before user source runs.
// Defines the Chat / Sys namespaces that scripts call into; each method
// here is a thin wrapper around Host.call("name", arg) which routes to a
// host-side dispatcher in runtime.js. Multi-field args are passed as
// "\n"-separated strings (the bridge is one-string-in / one-string-out;
// see js/wren/index.js).
//
// Event handlers (Chat.on) store blocks in a class-level list — JS has
// no way to invoke a Wren closure directly, so dispatch stays Wren-side.
// The host fires events by interpreting a snippet that calls
// Chat.__fire("text"); the prelude walks its handler list and invokes
// any block whose pattern matches the current channel (read via Host.call
// from inside the block — mIRC's $chan / $nick / $text identifier style).

export const PRELUDE = `
class Chat {
  static msg(chan, text) { Host.call("msg", "%(chan)\n%(text)") }
  static action(chan, text) { Host.call("action", "%(chan)\n%(text)") }
  static echo(chan, text) { Host.call("echo", "%(chan)\n%(text)") }

  static on(event, fn) {
    if (__h == null) __h = []
    __h.add([event, "*", fn])
  }
  static on(event, pattern, fn) {
    if (__h == null) __h = []
    __h.add([event, pattern, fn])
  }

  static alias(name, fn) {
    if (__a == null) __a = {}
    __a[name] = fn
    Host.call("registerAlias", name)
  }

  static me { Host.call("me", "") }
  static chan { Host.call("chan", "") }
  static nick { Host.call("nick", "") }
  static text { Host.call("text", "") }
  static arg(i) { Host.call("arg", i.toString) }
  static argCount { Num.fromString(Host.call("argCount", "")) }

  static dispatch_(event) {
    if (__h == null) return
    var here = Chat.chan
    for (h in __h) {
      if (h[0] == event && (h[1] == "*" || h[1] == here)) {
        h[2].call()
      }
    }
  }

  static runAlias_(name) {
    if (__a == null) return
    var fn = __a[name]
    if (fn != null) fn.call()
  }
}

class Sys {
  static print(s) { Host.call("print", s.toString) }
  static random(lo, hi) { Num.fromString(Host.call("random", "%(lo)\n%(hi)")) }
  static beep() { Host.call("beep", "") }
}

class Win {
  static flash(chan) { Host.call("flash", chan) }
}
`;
