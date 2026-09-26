// One module instance per worker/VM: a suspended dialog cannot stall another
// VM, and even a tight wasm loop is killable by terminating this worker.
import { createMainVM } from "./main.ts";
import { errorMessage, type WrenEngine } from "./types.ts";
import { wallMs } from "./watchdog-debug.ts";
import { transferableBytes, type Request, type Response } from "./worker-protocol.ts";

const scope = self as unknown as {
  postMessage(message: Response, transfer?: Transferable[]): void;
  onmessage: (event: MessageEvent<Request>) => void;
};
let vm: WrenEngine | null = null;
let nextCall = 0;
let traceRuns = false;
const pending = new Map<
  number,
  {
    resolve: (value: string | Uint8Array) => void;
    reject: (error: Error) => void;
  }
>();

function call(name: string, arg: string | Uint8Array): Promise<string | Uint8Array> {
  const id = nextCall++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    if (typeof arg === "string") scope.postMessage({ type: "call", id, name, arg });
    else {
      const bytes = transferableBytes(arg);
      scope.postMessage({ type: "callBin", id, name, arg: bytes }, [bytes.buffer]);
    }
  });
}

scope.onmessage = ({ data }) => {
  if (data.type === "reply") {
    const job = pending.get(data.id);
    pending.delete(data.id);
    if ("error" in data) job?.reject(new Error(data.error));
    else job?.resolve(data.result);
    return;
  }
  const started = wallMs();
  void (async () => {
    try {
      let result = 0;
      if (data.type === "replace") {
        if (!vm) throw new Error("wren: worker not initialized");
        const replaced = await vm.replaceMethods(data.target, data.source);
        scope.postMessage({
          type: "result",
          id: data.id,
          result: replaced.code,
          detail: replaced.detail,
        });
        return;
      }
      if (data.type === "init") {
        traceRuns = data.watchdogTrace === true;
        vm = await createMainVM(
          {
            write: (text) => scope.postMessage({ type: "write", text }),
            onError: (kind, module, line, message) =>
              scope.postMessage({ type: "error", kind, module, line, message }),
            call: async (name, arg) => (await call(name, arg)) as string,
            callBin: async (name, arg) => (await call(name, arg)) as Uint8Array,
          },
          data.bootstrap,
          data.debug &&
            data.control &&
            data.mailbox && {
              control: data.control,
              mailbox: data.mailbox,
              offset: data.debug.offset,
              send: (message) => scope.postMessage(message),
              stopOnErrors: data.debug.stopOnErrors === true,
              trace: data.debug.trace === true,
            },
          data.watchdog && data.control ? { control: data.control } : undefined,
          data.modules ?? {},
        );
      } else {
        if (!vm) throw new Error("wren: worker not initialized");
        result = await vm.interpret(data.source, {
          debug: data.debug,
          debugOffset: data.debugOffset,
          stepInto: data.stepInto,
          watchTag: data.id + 1,
        });
      }
      scope.postMessage({
        type: "result",
        id: data.id,
        result,
        ...(traceRuns ? { ran: [started, wallMs()] as [number, number] } : {}),
      });
    } catch (error) {
      scope.postMessage({ type: "result", id: data.id, error: errorMessage(error) });
    }
  })();
};
