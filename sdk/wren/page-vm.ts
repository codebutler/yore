// The VM that runs the scripts of one page of a YoreNet site, for one request
// (sdk/system/web/render.ts): in a worker, with a limit on its time and on what
// it prints, logs and stores. Any visitor can have a page's scripts run and
// nobody sits in front of them, so a page over a limit is ended, not asked
// about. Whoever serves pages registers this
// (`registerPageVmFactory(timedPageVm())`).
import type { WrenPageVmFactory } from "../system/web/render.ts";
import { createVM } from "./index.ts";

/** How long the scripts of a page may take together. */
const PAGE_MS = 3000;
/** Far more than a page may have (`MAX_BYTES`), in characters. */
const OUTPUT = 4 * 1024 * 1024;

export function timedPageVm(
  create: typeof createVM = createVM,
  limit = PAGE_MS,
): WrenPageVmFactory {
  return async (options) => {
    let why = "";
    let said = 0;
    const stop = (reason: string) => {
      if (why) return;
      why = reason;
      end().catch((error: unknown) => {
        console.warn("[net-web] a page's scripts could not be ended:", error);
      });
    };
    /** Whether the page may say this much more. */
    const may = (text: string) => {
      said += text.length;
      if (said > OUTPUT) stop("It writes too much");
      return !why;
    };
    const vm = await create({
      ...options,
      write(text) {
        if (may(text)) options.write(text);
      },
      methods: Object.fromEntries(
        Object.entries(options.methods).map(([name, method]) => [
          name,
          (arg: string, oneWay?: boolean) => (may(arg) ? method(arg, oneWay) : null),
        ]),
      ),
      thread: "worker",
      // With a watchdog, `dispose()` ends a script in the middle of a loop too.
      watchdog: { onNotResponding() {} },
    });
    const timer = setTimeout(() => {
      stop(`It took longer than ${String(limit / 1000)} seconds`);
    }, limit);
    const end = () => {
      clearTimeout(timer);
      return vm.dispose();
    };
    return {
      async interpret(source) {
        try {
          const code = await vm.interpret(source);
          if (!why) return code;
        } catch (error) {
          if (!why) throw error;
        }
        throw new Error(why);
      },
      dispose: end,
    };
  };
}
