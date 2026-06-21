// Wren prelude adopted into every script VM after the pc stdlib and
// before user source runs. Defines the Chat / Sys namespaces (the old
// Win.flash moved to Chat.flash — the stdlib reserves Win for its
// window-snapshot class);
// Pager-specific host methods use the stdlib's Host.callJSON convention
// (dotted "chat.*" names, JSON-encoded args/results — see
// js/wren/stdlib.js for the envelope).
//
// Chat.on(event) is sugar over Bus.on("pager.<event>") — chat events are
// emitted onto the system bus by rooms.js (pager.text / pager.join /
// pager.part, declared in manifest.js). The bus delivers the payload
// straight to the handler closure, so the prelude stashes it in a
// class-level field for the duration of the call and the classic
// Chat.chan / Chat.nick / Chat.text identifier-style getters read from
// there — no host round-trips, no JS-side current-event slot.
//
// Aliases have no Bus analogue: Chat.alias stores blocks in a class-level
// map and the host runs one via Chat.runAlias_(name, payloadJson), with
// the chan + parsed args carried in the payload.

export const PRELUDE = `
class Chat {
  static msg(chan, text) { Host.callJSON("chat.msg", {"chan": chan, "text": text}) }
  static action(chan, text) { Host.callJSON("chat.action", {"chan": chan, "text": text}) }
  static echo(chan, text) { Host.callJSON("chat.echo", {"chan": chan, "text": text}) }
  static flash(chan) { Host.callJSON("chat.flash", chan) }

  static on(event, fn) { Chat.on(event, "*", fn) }
  static on(event, pattern, fn) {
    Bus.on("pager.%(event)") {|e|
      if (pattern == "*" || pattern == e["chan"]) {
        __e = e
        fn.call()
        __e = null
      }
    }
  }

  static alias(name, fn) {
    if (__a == null) __a = {}
    __a[name] = fn
    Host.callJSON("chat.registerAlias", name)
  }

  static me { Host.callJSON("chat.me") }
  static chan {
    if (__e != null) return __e["chan"]
    if (__alias != null) return __alias["chan"]
    return ""
  }
  static nick { __e == null ? "" : __e["nick"] }
  static text { __e == null ? "" : __e["text"] }
  static arg(i) {
    if (__alias == null) return ""
    var args = __alias["args"]
    return i < args.count ? args[i] : ""
  }
  static argCount { __alias == null ? 0 : __alias["args"].count }

  static runAlias_(name, payloadJson) {
    if (__a == null) return
    var fn = __a[name]
    if (fn == null) return
    __e = null
    __alias = JSON.parse(payloadJson)
    fn.call()
    __alias = null
  }
}

class Sys {
  static print(s) { System.print(s) }
  static random(lo, hi) { Host.callJSON("chat.random", {"lo": lo, "hi": hi}) }
  static beep() { Host.callJSON("chat.beep") }
}
`;
