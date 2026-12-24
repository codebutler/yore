// Buzz's Wren module, "buzz": what a Buzz script imports (`import "buzz"
// for Chat, Sys, Storage`). Every script VM gets it beside the pc stdlib
// (createVM's `modules`), and the manifest's `wrenModule` hands the same
// source to the Wren editors, so Scribe completes and types a Buzz script.
// Its `Chat` is Buzz's, not net/chat's: the import says which. The runtime
// gives the module the stdlib's Host bridge (`import "main" for Host`,
// runtime.ts), as the stdlib does for its own Wren modules. Defines the
// Chat / Sys namespaces (the old
// Win.flash moved to Chat.flash — the stdlib's AppWindow is the
// window-snapshot class);
// Buzz-specific host methods use the stdlib's Host.callJSON convention
// (dotted "chat.*" names, JSON-encoded args/results — see
// sdk/wren/stdlib.js for the envelope).
//
// Chat.on(event) is sugar over Bus.on("buzz.<event>") — chat events are
// emitted onto the system bus by rooms.js (buzz.text / buzz.join /
// buzz.part, declared in manifest.js). The bus delivers the payload
// straight to the handler closure, so the prelude keeps it for the duration
// of the call (Chat.during_) and the classic Chat.chan / Chat.nick /
// Chat.text identifier-style getters read from there — no host round-trips,
// no JS-side current-event slot.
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
      if (pattern == "*" || pattern == e["chan"]) Chat.during_(e, fn)
    }
  }

  // What runs now, the last begun at the end: each its fiber, and what is known
  // of it. While one waits another may run. One whose fiber is done is over,
  // also when an error or the user ended it.
  static during_(known, fn) {
    var others = __now == null ? [] : __now.where {|run| !run[0].isDone }.toList
    var run = [Fiber.current, known]
    __now = others + [run]
    fn.call()
    __now.remove(run)
  }
  // What the one that asks was begun with; it may ask from a fiber of its own.
  static known_(name) {
    if (__now == null) return null
    var asks = null
    for (run in __now) {
      if (run[0] == Fiber.current) return run[1][name]
      if (!run[0].isDone) asks = run
    }
    return asks == null ? null : asks[1][name]
  }
  static said_(name) {
    var said = known_(name)
    return said == null ? "" : said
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
    var t = p["text"]
    Chat.during_({"chan": p["chan"]}) {
      if (__x != null) {
        for (fn in __x) {
          if (t == null) break
          t = fn.call(t)
        }
      }
    }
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
  static chan as String { said_("chan") }
  static nick as String { said_("nick") }
  static text as String { said_("text") }
  static buddy as String { said_("buddy") }
  static arg(i as Num) as String { i < Chat.argCount ? known_("args")[i] : "" }
  static argCount as Num {
    var args = known_("args")
    return args == null ? 0 : args.count
  }

  static runAlias_(name, payloadJson) {
    if (__a == null) return
    var fn = __a[name]
    if (fn == null) return
    Chat.during_(JSON.parse(payloadJson), fn)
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
    // No channel is a timer's.
    Chat.during_({}, fn)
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

/** The module's name: Buzz's app id. */
export const BUZZ_MODULE = "buzz";

/** The classes the module gives a script. */
const BUZZ_CLASSES = ["Chat", "Sys", "Storage"] as const;

/** The import a script needs and lacks, as a message naming the line to
 *  add, or null. Reads the source's tokens roughly: a class used as
 *  `Chat.` that no `import "buzz" for …` brings in. */
export function missingBuzzImport(source: string): string | null {
  const code = source.replace(/\/\/[^\n]*/g, "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const imported = new Set<string>();
  for (const m of source.matchAll(/^\s*import\s+"buzz"\s+for\s+([^\n]*)/gm)) {
    const names = m[1];
    if (names === undefined) continue;
    for (const n of names.split(",")) {
      const name = n.trim().split(/\s+/)[0];
      if (name !== undefined) imported.add(name);
    }
  }
  const used = BUZZ_CLASSES.filter((c) => new RegExp(`\\b${c}\\s*\\.`).test(code));
  const lacking = used.filter((c) => !imported.has(c));
  if (!lacking.length) return null;
  return `This script uses ${lacking.join(", ")} without importing it. Add this line at the top:\n  import "buzz" for ${used.join(", ")}`;
}
