// The scripts in the pages of the user's web site, as `yore-netd` runs them:
// each request in a thread of its own (page-worker.ts), which has ended when
// the page took too long, so no visitor can hold up the others.
import { Worker } from "node:worker_threads";
import { registerPageVmFactory } from "../../../sdk/system/web/render.ts";
import { timedPageVm } from "../../../sdk/wren/page-vm.ts";
import { wrenWorkers } from "../../../sdk/wren/worker-factory.ts";
import type { Request, Response } from "../../../sdk/wren/worker-protocol.ts";
import { nodeWorker } from "../../../scripts/native/node-worker.ts";

/** Lets this process make pages with scripts, until released. */
export function runPages(): () => Promise<void> {
  registerPageVmFactory(timedPageVm());
  return wrenWorkers.bind(() =>
    nodeWorker<Request, Response>(new Worker(new URL("./page-worker.ts", import.meta.url))),
  );
}
