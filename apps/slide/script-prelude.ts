// The Wren every Slide button script runs on top of — pure, no VM. The
// script runtime (script.ts) interprets it into each session; the script
// editor's language provider (script-language.ts) reads the same text for
// the `Slide` class's members, so what completion offers is what exists.

// The `Slide` API authors write against, defined as pure Wren over the VM's
// generic Host.call(name, arg) bridge — no C, no foreign declarations beyond
// the one Host primitive the runtime provides. Args/returns cross as strings;
// count/index parse back to numbers. Interpreted into the VM before the script.
export const SLIDE_PRELUDE = `
class Slide {
  static goTo(n as Num) { Host.call("goTo", n.toString) }
  static count as Num { Num.fromString(Host.call("count", "")) }
  static index as Num { Num.fromString(Host.call("index", "")) }
  static answer(message as Printable) { Host.call("answer", message.toString) }
  static beep() { Host.call("beep", "") }
  static wait(seconds as Num) { Host.call("wait", seconds.toString) }
  static openUrl(url as String) { Host.call("openUrl", url.toString) }
  static openFile(path as FilePath) { Host.call("openFile", path.toString) }

  static current as Num { index + 1 }
  static go(n as Num) { goTo(n - 1) }
  static next() { goTo(index + 1) }
  static previous() { goTo(index - 1) }
  static prev() { previous() }
  static first() { goTo(0) }
  static last() { goTo(count - 1) }
}
var G as Map(of String, Any) = {}
`;
