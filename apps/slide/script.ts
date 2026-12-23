// Button scripts are Wren programs. The Wren VM is compiled to WebAssembly
// (vendor/wren/) and driven by sdk/wren/index.js; here we map the generic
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
// The VM is a worker's: a script that loops holds up nothing but its own
// stack's buttons. Its stack asks whether to end it (End / Wait), and End
// stops that script and the clicks that waited behind it; `G` stays.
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
//   Slide.openFile(path)  — shows the file in Filer
// Plus the whole Wren language: variables, if/for/while, classes, System.print.
//
// The host (play.js / present.js / link.js) supplies `go`, the card `count`,
// and `current` so the same script behaves correctly from the author window,
// windowed Play, and fullscreen Present without re-rendering the wrong view.

import { createVM } from "../../sdk/wren/index.ts";
import { notRespondingSheet } from "../../sdk/wren/not-responding.ts";
import { beep } from "../../sdk/system/audio.ts";
import type { DialogParent } from "../../sdk/system/dialog.ts";
import { SLIDE_PRELUDE } from "./script-prelude.ts";

export type ScriptSessionVm = Pick<
  Awaited<ReturnType<typeof createVM>>,
  "id" | "interpret" | "dispose" | "watchdog"
>;
export type ScriptVmFactory = (options: Parameters<typeof createVM>[0]) => Promise<ScriptSessionVm>;
export interface ScriptSession {
  run(src: string): Promise<void>;
  dispose(): Promise<void> | undefined;
}

/**
 * A persistent script session for one Play / Present run. The VM is built
 * lazily on the first run() so decks without script buttons pay nothing.
 * Clicks are serialized through `pending` so two rapid clicks can't
 * interleave their interprets, and dispose() chains after the last run so
 * a script suspended in Slide.wait isn't torn down mid-fiber. One that only
 * computes is ended then: nobody is left to ask about it.
 *
 * @returns The session and its idempotent native disposal receipt.
 */
export function createScriptSession(
  api: {
    go: (i: number) => unknown;
    count: number;
    current: () => number;
    /** The stack's window, asked on whether a script is ended; null, or left
     *  out, while the stack fills the screen and has none. */
    parent?: () => DialogParent;
  },
  makeVM: ScriptVmFactory = createVM,
): ScriptSession {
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
    beep: () => {
      beep();
    },
    wait: (seconds: string) => sleep(Number(seconds) * 1000),
    answer: async (message: string) => {
      // Screen modal, deliberately: a script's Slide.answer() usually runs
      // during a presentation, where the deck is a body-mounted full-screen
      // overlay rather than a window a sheet could attach to.
      const { alertDialog } = await import("../../sdk/system/dialog.ts");
      await alertDialog(message);
    },
    openUrl: async (url: string) => {
      const { openLinkUrl } = await import("../../sdk/system/urls.ts");
      await openLinkUrl(url.trim());
    },
    openFile: async (path: string) => {
      // As a file link does (link.ts): shown in Filer, for the user to open.
      const { dispatchUrl, fileUrlForPath } = await import("../../sdk/system/urls.ts");
      await dispatchUrl(fileUrlForPath(path.trim()));
    },
  };

  let vmPromise: Promise<ScriptSessionVm> | null = null;
  let pending = Promise.resolve();
  let disposed = false;
  const isDisposed = () => disposed;
  let live: ScriptSessionVm | null = null;
  /** Grows when the user ends a script: the clicks made before that are not run. */
  let ended = 0;
  const sheet = notRespondingSheet({
    parent: () => api.parent?.() ?? null,
    title: "Slide",
    name: () => "The button's script",
    onEnd: () => {
      ended++;
    },
  });
  /** Ends a script nobody waits for any more, in the middle of its loop. */
  const abandon = () => {
    live?.dispose().catch((error: unknown) => {
      console.warn("[slide] a script could not be ended:", error);
    });
  };
  let disposal: Promise<void> | undefined;

  function boot() {
    return (vmPromise ||= (async () => {
      const vm = await makeVM({
        thread: "worker",
        watchdog: {
          ...sheet,
          onNotResponding(control) {
            if (disposed) abandon();
            else sheet.onNotResponding(control);
          },
        },
        onDeath: () => {
          // The next click starts anew.
          live = null;
          vmPromise = null;
        },
        write: flush,
        methods,
        onError: (type, module, line, message) => {
          const kind = type === 0 ? "compile" : type === 1 ? "runtime" : "trace";
          const where = line >= 0 ? `${module || "main"}:${String(line)}` : module || "main";
          console.warn(`[slide:wren] ${kind} error at ${where} — ${message}`);
        },
      });
      try {
        await vm.interpret(SLIDE_PRELUDE);
        live = vm;
        return vm;
      } catch (primary) {
        try {
          await vm.dispose();
        } catch (cleanup) {
          if (cleanup !== primary)
            throw new AggregateError([primary, cleanup], "Slide script boot and disposal failed");
          throw cleanup;
        }
        throw primary;
      }
    })());
  }

  function run(src: string) {
    if (disposed) return Promise.resolve();
    const clicked = ended;
    const job = pending.then(async () => {
      if (disposed || clicked !== ended) return;
      try {
        const vm = await boot();
        if (isDisposed()) return;
        // Handler-body wrap: per-click vars stay local, G persists.
        await vm.interpret(`Fn.new {\n${src}\n}.call()`);
      } catch (err) {
        if (!isDisposed()) console.warn("[slide] wren run failed:", err);
      }
    });
    pending = job;
    return job;
  }

  function dispose(): Promise<void> | undefined {
    if (disposed) return disposal;
    disposed = true;
    const vp = vmPromise;
    if (!vp) return;
    if (live?.watchdog?.notResponding()) abandon();
    const release = () => vp.then((vm) => vm.dispose());
    disposal = pending.then(release, async (primary: unknown) => {
      try {
        await release();
      } catch (cleanup) {
        if (cleanup !== primary)
          throw new AggregateError([primary, cleanup], "Slide script handler and disposal failed");
        throw cleanup;
      }
      throw primary;
    });
    return disposal;
  }

  return { run, dispose };
}

// One-shot convenience for author-mode test clicks: single-use session.
export async function runScript(
  src: string,
  api: Parameters<typeof createScriptSession>[0],
) {
  const session = createScriptSession(api);
  try {
    await session.run(src);
  } finally {
    await session.dispose();
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}
