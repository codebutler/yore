// Wren prelude adopted into every script VM after the pc stdlib and
// before user source runs. Defines the Chat / Sys namespaces (the old
// Win.flash moved to Chat.flash — the stdlib's AppWindow is the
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
  static msg(chan as String, text as Printable) { Host.callJSON("chat.msg", {"chan": chan, "text": text}) }
  static action(chan as String, text as Printable) { Host.callJSON("chat.action", {"chan": chan, "text": text}) }
  static echo(chan as String, text as Printable) { Host.callJSON("chat.echo", {"chan": chan, "text": text}) }
  static flash(chan as String) { Host.callJSON("chat.flash", chan) }

  static on(event as String, fn as Fn) { Chat.on(event, "*", fn) }
  static on(event as String, pattern as String, fn as Fn) {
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
  static transform(fn as Fn(String) as String or Null) {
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

  static topic as String or Null { Host.callJSON("chat.topic", Chat.chan) }
  static setTopic(text as String) { Host.callJSON("chat.setTopic", {"chan": Chat.chan, "text": text}) }
  static query(nick as String) { Host.callJSON("chat.query", nick) }

  static alias(name as String, fn as Fn) {
    if (__a == null) __a = {}
    __a[name] = fn
    Host.callJSON("chat.registerAlias", name)
  }

  static me as String { Host.callJSON("chat.me") }
  static chan as String {
    if (__e != null) return __e["chan"]
    if (__alias != null) return __alias["chan"]
    if (__tx != null) return __tx["chan"]
    return ""
  }
  static nick as String { __e == null ? "" : __e["nick"] }
  static text as String { __e == null ? "" : __e["text"] }
  static buddy as String {
    if (__e == null) return ""
    var b = __e["buddy"]
    return b == null ? "" : b
  }
  static arg(i as Num) as String {
    if (__alias == null) return ""
    var args = __alias["args"]
    return i < args.count ? args[i] : ""
  }
  static argCount as Num { __alias == null ? 0 : __alias["args"].count }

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
  static print(s as Any) { System.print(s) }
  static random(lo as Num, hi as Num) as Num { Host.callJSON("chat.random", {"lo": lo, "hi": hi}) }
  static beep() { Host.callJSON("chat.beep") }

  static now as String { Host.callJSON("sys.now") }
  static time as String { Host.callJSON("sys.time") }
  static date as String { Host.callJSON("sys.date") }

  static sha256(s as String) as String { Host.callJSON("sys.sha256", s) }
  static hmac(key as String, msg as String) as String { Host.callJSON("sys.hmac", {"key": key, "msg": msg}) }

  // Timers. timer() fires once after ms; repeat() fires every ms until
  // cancel(id). The block is stashed class-side and the host re-enters via
  // runTimer_ when the JS timer fires. id 0 means the host refused (limit).
  static timer(ms as Num, fn as Fn) as Num {
    if (__t == null) __t = {}
    var id = Host.callJSON("sys.setTimer", {"ms": ms, "repeat": false})
    if (id != 0) __t[id] = fn
    return id
  }
  static repeat(ms as Num, fn as Fn) as Num {
    if (__t == null) __t = {}
    var id = Host.callJSON("sys.setTimer", {"ms": ms, "repeat": true})
    if (id != 0) __t[id] = fn
    return id
  }
  static everyMinute(fn as Fn) as Num {
    return Sys.repeat(60000, fn)
  }
  static cancel(id as Num) {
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
  static get(key as String) as Any { Host.callJSON("storage.get", {"key": key}) }
  static set(key as String, value as Any) { Host.callJSON("storage.set", {"key": key, "value": value}) }
  static del(key as String) { Host.callJSON("storage.del", {"key": key}) }
  static keys as List(of String) { Host.callJSON("storage.keys") }
}
`;
