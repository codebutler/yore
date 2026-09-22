// Button scripts are Wren programs. The Wren VM is compiled to WebAssembly
// (vendor/wren/) and driven by js/wren/index.js; here we map the generic
// host contract that wren_host.c expects onto this stack's navigation +
// system actions. The prelude is interpreted for the author, so the
// shortest useful script is just `Slide.next()`.
//
// Lifecycle (HyperCard-style): a *session* owns one persistent VM for the
// life of a Play / Present run, created lazily on the first script click
// and disposed when the run stops. Each click executes as a handler body —
// the script is wrapped in `Fn.new { … }.call()` so its `var`s are local
// to that click — while the session prelude declares a module-level map
// `G` that survives across clicks: the "globals" of the deck.
//
//   G["n"] = (G["n"] || 0) + 1     // a counter that actually counts
//
// Author-mode test clicks (link.js) still run one-shot via runScript(),
// which is just a single-use session.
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

import { createVM } from "../../wren/index.ts";
import { beep } from "../../audio.ts";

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
var G = {}
`;

/**
 * A persistent script session for one Play / Present run. The VM is built
 * lazily on the first run() so decks without script buttons pay nothing.
 * Clicks are serialized through `pending` so two rapid clicks can't
 * interleave their interprets, and dispose() chains after the last run so
 * a script suspended in Slide.wait isn't torn down mid-fiber.
 *
 * @param {{ go: (i: number) => void, count: number, current: () => number }} api
 * @returns {{ run: (src: string) => Promise<void>, dispose: () => void }}
 */
export function createScriptSession(api: {
  go: (i: number) => void;
  count: number;
  current: () => number;
}): { run: (src: string) => Promise<void>; dispose: () => void } {
  const count = Math.max(1, api.count | 0);
  const clamp = (i: number) => Math.max(0, Math.min(i | 0, count - 1));

  let lineBuf = "";
  const flush = (text: string) => {
    lineBuf += text;
    let nl;
    while ((nl = lineBuf.indexOf("\n")) >= 0) {
      console.log("[slide:wren]", lineBuf.slice(0, nl));
      lineBuf = lineBuf.slice(nl + 1);
    }
  };

  // Host methods, dispatched by name from Slide.* (arg arrives as a string).
  const methods: Record<string, (arg: string) => unknown> = {
    goTo: (i: string) => api.go(clamp(Number(i))),
    count: () => count,
    index: () => api.current(),
    beep: () => beep(),
    wait: (seconds: string) => sleep(Number(seconds) * 1000),
    answer: async (message: string) => {
      // Screen modal, deliberately: a script's Slide.answer() usually runs
      // during a presentation, where the deck is a body-mounted full-screen
      // overlay rather than a window a sheet could attach to.
      const { alertDialog } = await import("../../dialog.ts");
      await alertDialog(String(message));
    },
    openUrl: async (url: string) => {
      const { dispatchUrl } = await import("../../url-schemes.ts");
      dispatchUrl(String(url).trim());
    },
    openFile: async (path: string) => {
      const { stat } = await import("../../vfs/index.ts");
      const { openEntry } = await import("../../file-opener.ts");
      const entry = await stat(String(path).trim()).catch(() => null);
      if (entry) openEntry(entry);
    },
  };

  let vmPromise: Promise<{
    id: number;
    interpret: (source: string) => Promise<number>;
    dispose: () => void;
  }> | null = null;
  let pending = Promise.resolve();
  let disposed = false;

  function boot() {
    return (vmPromise ||= (async () => {
      const vm = await createVM({
        write: flush,
        methods,
        onError: (type, module, line, message) => {
          const kind = type === 0 ? "compile" : type === 1 ? "runtime" : "trace";
          const where = line >= 0 ? `${module || "main"}:${line}` : module || "main";
          console.warn(`[slide:wren] ${kind} error at ${where} — ${message}`);
        },
      });
      await vm.interpret(SLIDE_PRELUDE);
      return vm;
    })());
  }

  function run(src: string) {
    if (disposed) return Promise.resolve();
    const job = pending.then(async () => {
      if (disposed) return;
      try {
        const vm = await boot();
        // Handler-body wrap: per-click vars stay local, G persists.
        await vm.interpret(`Fn.new {\n${src}\n}.call()`);
      } catch (err) {
        console.warn("[slide] wren run failed:", err);
      }
    });
    pending = job;
    return job;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const vp = vmPromise;
    if (!vp) return;
    pending
      .then(() => vp)
      .then((vm) => vm.dispose())
      .catch(() => {});
  }

  return { run, dispose };
}

// One-shot convenience for author-mode test clicks: single-use session.
export async function runScript(
  src: string,
  api: { go: (i: number) => void; count: number; current: () => number },
) {
  const session = createScriptSession(api);
  try {
    await session.run(src);
  } finally {
    session.dispose();
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}
