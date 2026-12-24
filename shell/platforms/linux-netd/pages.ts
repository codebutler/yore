// The scripts in the pages of the user's web site, as `yore-netd` runs them:
// each request in a thread of its own (page-worker.ts), which has ended when
// the page took too long, so no visitor can hold up the others.
import { Worker } from "node:worker_threads";
import { registerPageVmFactory, type WrenPageVmFactory } from "../../../sdk/system/web/render.ts";
import { createVM } from "../../../sdk/wren/index.ts";
import { wrenWorkers } from "../../../sdk/wren/worker-factory.ts";
import type { Request, Response } from "../../../sdk/wren/worker-protocol.ts";
import { nodeWorker } from "../../../scripts/native/node-worker.ts";

/** How long the scripts of a page may take together. */
const PAGE_MS = 3000;

export const timedPageVm =
  (create: typeof createVM, limit = PAGE_MS): WrenPageVmFactory =>
  async (options) => {
    // With a watchdog, `dispose()` ends a script in the middle of a loop too.
    const vm = await create({
      ...options,
      thread: "worker",
      watchdog: { onNotResponding() {} },
    });
    let late = false;
    const end = () => {
      clearTimeout(timer);
      return vm.dispose();
    };
    const timer = setTimeout(() => {
      late = true;
      end().catch((error: unknown) => {
        console.warn("[yore-netd] a page's scripts could not be ended:", error);
      });
    }, limit);
    return {
      async interpret(source) {
        try {
          const code = await vm.interpret(source);
          if (!late) return code;
        } catch (error) {
          if (!late) throw error;
        }
        throw new Error(`It took longer than ${String(limit / 1000)} seconds`);
      },
      dispose: end,
    };
  };

/** Lets this process make pages with scripts, until released. */
export function runPages(): () => Promise<void> {
  registerPageVmFactory(timedPageVm(createVM));
  return wrenWorkers.bind(() =>
    nodeWorker<Request, Response>(new Worker(new URL("./page-worker.ts", import.meta.url))),
  );
}
