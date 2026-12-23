// The thread that runs the scripts of one page of the user's web site, for
// one request (pages.ts ends it). It reaches nothing of the computer: a page's
// script can only ask the page's own methods (sdk/system/web/render.ts). Any
// visitor can have it run, so it is given little memory and little to say.
import { engineWasmHost } from "../../../sdk/platform/engine-wasm.ts";
import type { SurfaceMessage } from "../../../sdk/platform/drawing/surface-host-contract.ts";
import { bindWasmHost, isWasmMemory } from "../../../sdk/platform/wasm.ts";
import { serveWrenWorker } from "../../../sdk/wren/vm-worker-runtime.ts";
import type { Request, Response } from "../../../sdk/wren/worker-protocol.ts";
import { nodeWorkerScope } from "../../../scripts/native/node-worker.ts";

const MEMORY = 64 * 1024 * 1024;
/** Far more than a page may have (`MAX_BYTES`), in characters. */
const OUTPUT = 4 * 1024 * 1024;

bindWasmHost({
  async instantiate(url, imports) {
    let memory: unknown;
    const grown = imports["env"]?.["emscripten_notify_memory_growth"];
    if (typeof grown !== "function")
      throw new Error("The script machine does not say when it grows");
    const instance = await engineWasmHost.instantiate(url, {
      ...imports,
      env: {
        ...imports["env"],
        emscripten_notify_memory_growth(index: number) {
          (grown as (index: number) => void)(index);
          if (isWasmMemory(memory) && memory.buffer.byteLength > MEMORY)
            throw new Error("It needs too much memory");
        },
      },
    });
    memory = Object.values(instance.exports).find(isWasmMemory);
    return instance;
  },
});

const scope = nodeWorkerScope<Exclude<Request, { type: "surface" }> | SurfaceMessage, Response>();
let said = 0;
serveWrenWorker<SurfaceMessage>(
  {
    ...scope,
    postMessage(message, transfer) {
      if (message.type === "write" && (said += message.text.length) > OUTPUT)
        throw new Error("It writes too much");
      scope.postMessage(message, transfer);
    },
  },
  ({ failed }) => ({
    handle() {
      failed("A page draws nothing");
    },
    ready: () => Promise.resolve(),
    flush: () => Promise.resolve([]),
  }),
);
