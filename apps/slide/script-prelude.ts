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
  static goTo(n) { Host.call("goTo", n.toString) }
  static count { Num.fromString(Host.call("count", "")) }
  static index { Num.fromString(Host.call("index", "")) }
  static answer(message) { Host.call("answer", message.toString) }
  static beep() { Host.call("beep", "") }
  static wait(seconds) { Host.call("wait", seconds.toString) }
  static openUrl(url) { Host.call("openUrl", url.toString) }
  static openFile(path) { Host.call("openFile", path.toString) }

  static current { index + 1 }
  static go(n) { goTo(n - 1) }
  static next() { goTo(index + 1) }
  static previous() { goTo(index - 1) }
  static prev() { previous() }
  static first() { goTo(0) }
  static last() { goTo(count - 1) }
}
var G = {}
`;
