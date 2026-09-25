// Wren prelude adopted into every script VM after the pc stdlib and
// before user source runs. Defines the Chat / Sys namespaces (the old
// Win.flash moved to Chat.flash — the stdlib reserves Win for its
// window-snapshot class);
// Buzz-specific host methods use the stdlib's Host.callJSON convention
// (dotted "chat.*" names, JSON-encoded args/results — see
// sdk/wren/stdlib.js for the envelope).
//
// Chat.on(event) is sugar over Bus.on("buzz.<event>") — chat events are
// emitted onto the system bus by rooms.js (buzz.text / buzz.join /
// buzz.part, declared in manifest.js). The bus delivers the payload
// straight to the handler closure, so the prelude stashes it in a
// class-level field for the duration of the call and the classic
// Chat.chan / Chat.nick / Chat.text identifier-style getters read from
// there — no host round-trips, no JS-side current-event slot.
//
// Aliases have no Bus analogue: Chat.alias stores blocks in a class-level
// map and the host runs one via Chat.runAlias_(name, payloadJson), with
// the chan + parsed args carried in the payload.

export const PRELUDE = `
import "system/scripting/bus" for Bus as ChatBus_
import "std/json" for JSON

class Chat {
  static msg(chan, text) { Host.callJSON("chat.msg", {"chan": chan, "text": text}) }
  static action(chan, text) { Host.callJSON("chat.action", {"chan": chan, "text": text}) }
  static echo(chan, text) { Host.callJSON("chat.echo", {"chan": chan, "text": text}) }
  static flash(chan) { Host.callJSON("chat.flash", chan) }

  static on(event, fn) { Chat.on(event, "*", fn) }
  static on(event, pattern, fn) {
    ChatBus_.on("buzz.%(event)") {|e|
      if (pattern == "*" || pattern == e["chan"]) {
        __e = e
        fn.call()
        __e = null
      }
    }
  }

  // Rewrite the local user's outgoing text before it's sent. The block
  // receives the current text and returns the replacement; returning null
  // cancels the send (mIRC /halt). Transforms from all scripts chain in
  // load order. Does NOT apply to alias output or Chat.msg from scripts.
  static transform(fn) {
    if (__x == null) __x = []
    __x.add(fn)
    Host.callJSON("chat.registerTransform")
  }
  static runTransform_(payloadJson) {
    var p = JSON.parse(payloadJson)
    __tx = p
    var t = p["text"]
    if (__x != null) {
      for (fn in __x) {
        if (t == null) break
        t = fn.call(t)
      }
    }
    __tx = null
    Host.callJSON("chat.transformResult", {"text": t})
  }

  static topic { Host.callJSON("chat.topic", Chat.chan) }
  static setTopic(text) { Host.callJSON("chat.setTopic", {"chan": Chat.chan, "text": text}) }
  static query(nick) { Host.callJSON("chat.query", nick) }

  static alias(name, fn) {
    if (__a == null) __a = {}
    __a[name] = fn
    Host.callJSON("chat.registerAlias", name)
  }

  static me { Host.callJSON("chat.me") }
  static chan {
    if (__e != null) return __e["chan"]
    if (__alias != null) return __alias["chan"]
    if (__tx != null) return __tx["chan"]
    return ""
  }
  static nick { __e == null ? "" : __e["nick"] }
  static text { __e == null ? "" : __e["text"] }
  static buddy {
    if (__e == null) return ""
    var b = __e["buddy"]
    return b == null ? "" : b
  }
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

  static now { Host.callJSON("sys.now") }
  static time { Host.callJSON("sys.time") }
  static date { Host.callJSON("sys.date") }

  static sha256(s) { Host.callJSON("sys.sha256", s) }
  static hmac(key, msg) { Host.callJSON("sys.hmac", {"key": key, "msg": msg}) }

  // Timers. timer() fires once after ms; repeat() fires every ms until
  // cancel(id). The block is stashed class-side and the host re-enters via
  // runTimer_ when the JS timer fires. id 0 means the host refused (limit).
  static timer(ms, fn) {
    if (__t == null) __t = {}
    var id = Host.callJSON("sys.setTimer", {"ms": ms, "repeat": false})
    if (id != 0) __t[id] = fn
    return id
  }
  static repeat(ms, fn) {
    if (__t == null) __t = {}
    var id = Host.callJSON("sys.setTimer", {"ms": ms, "repeat": true})
    if (id != 0) __t[id] = fn
    return id
  }
  static everyMinute(fn) {
    return Sys.repeat(60000, fn)
  }
  static cancel(id) {
    Host.callJSON("sys.clearTimer", id)
    if (__t != null) __t[id] = null
  }
  static runTimer_(id, repeat) {
    if (__t == null) return
    var fn = __t[id]
    if (fn == null) return
    if (!repeat) __t[id] = null
    fn.call()
  }
}

// Per-script persistent key/value store (survives reloads + restarts).
// Values are anything JSON can carry; get() returns null for a missing key.
class Storage {
  static get(key) { Host.callJSON("storage.get", {"key": key}) }
  static set(key, value) { Host.callJSON("storage.set", {"key": key, "value": value}) }
  static del(key) { Host.callJSON("storage.del", {"key": key}) }
  static keys { Host.callJSON("storage.keys") }
}
`;
