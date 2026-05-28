// Button scripts are Wren programs. The Wren VM is compiled to WebAssembly
// (vendor/wren/) and driven by js/wren/index.js; here we map the generic
// host contract that wren_host.c expects onto this stack's navigation +
// system actions. The `import "slide" for Slide` line is prepended for the
// author, so the shortest useful script is just `Slide.next()`.
//
// The `Slide` API available to scripts:
//   Slide.next()   Slide.previous()   Slide.first()   Slide.last()
//   Slide.go(n)        — jump to card n (1-based)
//   Slide.count        — number of cards
//   Slide.current      — current card number (1-based)  / Slide.index (0-based)
//   Slide.answer(msg)  — alert dialog, blocks until dismissed
//   Slide.beep()
//   Slide.wait(secs)   — blocks the script
//   Slide.openUrl(url)
//   Slide.openFile(path)
// Plus the whole Wren language: variables, if/for/while, classes, System.print.
//
// The host (play.js / present.js / link.js) supplies `go`, the card `count`,
// and `current` so the same script behaves correctly from the author window,
// windowed Play, and fullscreen Present without re-rendering the wrong view.

import { createVM } from "../../wren/index.js";

// The `Slide` API authors write against, defined as pure Wren over the VM's
// generic Host.call(name, arg) bridge — no C, no foreign declarations beyond
// the one Host primitive the runtime provides. Args/returns cross as strings;
// count/index parse back to numbers. Interpreted into the VM before the script.
const SLIDE_PRELUDE = `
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
`;

export async function runScript(src, api) {
  const count = Math.max(1, api.count | 0);
  const clamp = (i) => Math.max(0, Math.min(i | 0, count - 1));

  let lineBuf = "";
  const flush = (text) => {
    lineBuf += text;
    let nl;
    while ((nl = lineBuf.indexOf("\n")) >= 0) {
      console.log("[slide:wren]", lineBuf.slice(0, nl));
      lineBuf = lineBuf.slice(nl + 1);
    }
  };

  // Host methods, dispatched by name from Slide.* (arg arrives as a string).
  const methods = {
    goTo: (i) => api.go(clamp(Number(i))),
    count: () => count,
    index: () => api.current(),
    beep: () => beep(),
    wait: (seconds) => sleep(Number(seconds) * 1000),
    answer: async (message) => {
      const { alertDialog } = await import("../../dialog.js");
      await alertDialog(String(message));
    },
    openUrl: async (url) => {
      const { dispatchUrl } = await import("../../url-schemes.js");
      dispatchUrl(String(url).trim());
    },
    openFile: async (path) => {
      const { stat } = await import("../../vfs/index.js");
      const { openEntry } = await import("../../file-opener.js");
      const entry = await stat(String(path).trim()).catch(() => null);
      if (entry) openEntry(entry);
    },
  };

  let vm;
  try {
    vm = await createVM({
      write: flush,
      methods,
      onError: (type, module, line, message) => {
        const kind = type === 0 ? "compile" : type === 1 ? "runtime" : "trace";
        const where = line >= 0 ? `${module || "main"}:${line}` : module || "main";
        console.warn(`[slide:wren] ${kind} error at ${where} — ${message}`);
      },
    });
    await vm.interpret(SLIDE_PRELUDE);
    await vm.interpret(src);
  } catch (err) {
    console.warn("[slide] wren run failed:", err);
  } finally {
    if (vm) vm.dispose();
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function beep() {
  try {
    const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = 880;
    gain.gain.value = 0.05;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => ctx.close();
  } catch {
    /* no audio — ignore */
  }
}
