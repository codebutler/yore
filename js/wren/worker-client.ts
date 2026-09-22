import { createModuleWorker } from "../make-worker.ts";
import { errorMessage, type VMHost, type WrenVM } from "./types.ts";
import { transferableBytes, type Request, type Response } from "./worker-protocol.ts";

// Main-backend IDs are nonnegative C table slots. Worker IDs occupy a
// separate range; their local C slot is always 0 and never crosses the API.
let nextVMId = -1;

export async function createWorkerVM(
  host: VMHost,
  bootstrap: string,
  onDeath: () => void,
): Promise<WrenVM> {
  // GitHub Pages serves the worker script through sw.js. Chromium blocks that
  // reconstructed top-level module worker (ERR_BLOCKED_BY_RESPONSE); the Blob
  // shim in createModuleWorker is the path that actually starts.
  let worker: Worker | null = createModuleWorker(new URL("./vm-worker.ts", import.meta.url));
  let alive = true;
  let nextRequest = 0;
  let death: Error | null = null;
  const pending = new Map<number, { resolve: (n: number) => void; reject: (e: Error) => void }>();

  function die(error: Error) {
    if (!worker) return;
    alive = false;
    death = error;
    worker.terminate();
    worker = null;
    for (const job of pending.values()) job.reject(error);
    pending.clear();
    onDeath();
  }

  function request(message: Request): Promise<number> {
    if (!worker) return Promise.reject(death!);
    return new Promise((resolve, reject) => {
      pending.set(message.id, { resolve, reject });
      try {
        worker!.postMessage(message);
      } catch (error) {
        die(new Error(errorMessage(error)));
      }
    });
  }

  async function call(message: Extract<Response, { type: "call" | "callBin" }>) {
    try {
      const result =
        message.type === "call"
          ? await host.call(message.name, message.arg)
          : transferableBytes(await host.callBin(message.name, message.arg));
      // A promise may outlive disposal. Never reply to a dead worker (or
      // detach the host's result buffer after its consumer has been killed).
      if (!worker) return;
      const reply: Request = { type: "reply", id: message.id, result };
      worker.postMessage(reply, typeof result === "string" ? [] : [result.buffer]);
    } catch (error) {
      if (!worker) return;
      try {
        const reply: Request = { type: "reply", id: message.id, error: errorMessage(error) };
        worker.postMessage(reply);
      } catch (error) {
        die(new Error(errorMessage(error)));
      }
    }
  }

  worker.onmessage = ({ data }: MessageEvent<Response>) => {
    if (!worker) return;
    try {
      switch (data.type) {
        case "write":
          host.write(data.text);
          break;
        case "error":
          host.onError(data.kind, data.module, data.line, data.message);
          break;
        case "call":
        case "callBin":
          void call(data);
          break;
        case "result": {
          const job = pending.get(data.id);
          pending.delete(data.id);
          if ("error" in data) job?.reject(new Error(data.error));
          else job?.resolve(data.result);
          break;
        }
      }
    } catch (error) {
      die(new Error(errorMessage(error)));
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    die(new Error(event.message || "wren: worker failed"));
  };
  worker.onmessageerror = () => die(new Error("wren: worker message could not be decoded"));

  const vm: WrenVM = {
    id: nextVMId--,
    interpret: (source) => request({ type: "interpret", id: nextRequest++, source }),
    alive: () => alive,
    dispose: () => die(new Error("wren: VM disposed")),
  };
  try {
    await request({ type: "init", id: nextRequest++, bootstrap });
    return vm;
  } catch (error) {
    vm.dispose();
    throw error;
  }
}
