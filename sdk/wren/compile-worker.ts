// This worker imports no app/host services. Its wasm instance, callback bridge,
// and VMs cannot share state or an ASYNCIFY stack with a running program.
import { engineWasmHost } from "../platform/engine-wasm.ts";
import { bindWasmHost, wasmHost } from "../platform/wasm.ts";
import { loadWren, type WrenCallbacks, type WrenWasm } from "./wasm.ts";
import type { CheckRequest, CheckResponse, WrenDiagnostic } from "./compile-check.ts";
import { USER_MODULE, lineCount, userLine, withoutShebang } from "./source-lines.ts";

// A worker is a realm of its own; the browser and Bun spawn this one.
bindWasmHost(engineWasmHost);
const scope = self as unknown as {
  postMessage(message: CheckResponse): void;
  onmessage: (event: MessageEvent<CheckRequest>) => void;
};
const guardMessage = "Error at 'break': Cannot use 'break' outside of a loop.";
let errors: { line: number; message: string }[] = [];
const refuse = (what: string) => (): never => {
  throw new Error(`Wren checker attempted ${what}`);
};
const callbacks: WrenCallbacks = {
  error(_id: number, type: number, module: string, line: number, message: string) {
    if (type !== 0 || module !== USER_MODULE) throw new Error("Wren checker reached runtime");
    errors.push({ line, message });
  },
  write: refuse("output"),
  call: refuse("a host call"),
  callBin: refuse("a binary host call"),
  callSync: refuse("a host call"),
  callBinSync: refuse("a binary host call"),
  loadModule: refuse("an import"),
  resolveModule: refuse("an import"),
  callLocal: refuse("a local call"),
  localBinary: refuse("a local call"),
  releaseLocal: refuse("a local call"),
  debugPoll: refuse("a debugger poll"),
  debugPause: refuse("a debugger stop"),
  watchdogPoll: refuse("a watchdog poll"),
};
const engine = loadWren(wasmHost(), callbacks);

async function check(module: WrenWasm, request: CheckRequest): Promise<WrenDiagnostic[]> {
  const prefix = "break\n" + (request.prelude ? withoutShebang(request.prelude) + "\n" : "");
  // The prefix ends in a newline, so user line 1 is its last (empty) line.
  const offset = lineCount(prefix) - 1;
  const source = prefix + withoutShebang(request.source);
  const id = module.wren_vm_new(0);
  if (id < 0) throw new Error("Wren checker VM table full");
  let ptr = 0;
  errors = [];
  try {
    const bytes = module.utf8Length(source) + 1;
    ptr = module.malloc(bytes);
    if (!ptr) throw new Error("Wren checker allocation failed");
    module.writeUtf8(source, ptr, bytes);
    const result = await module.interpret(id, ptr);
    if (result !== 1 || !errors.some((e) => e.line === 1 && e.message === guardMessage)) {
      throw new Error("Wren compile-only guard failed");
    }
    const inPrefix = (e: { line: number }) => userLine(e.line, offset) === null;
    if (errors.some((e) => inPrefix(e) && !(e.line === 1 && e.message === guardMessage))) {
      throw new Error("Wren check prelude has compile errors");
    }
    return errors.flatMap((e) => {
      const line = userLine(e.line, offset);
      return line === null ? [] : [{ ...e, line }];
    });
  } finally {
    if (ptr) module.free(ptr);
    module.wren_vm_free(id);
    errors = [];
  }
}

let validatedPrelude: string | null = null;
// Checks run one at a time: `errors` belongs to the check running now.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = ({ data }) => {
  queue = queue.then(() =>
    engine.then(
      async (module) => {
        try {
          if (data.prelude && data.prelude !== validatedPrelude) {
            if ((await check(module, { id: data.id, source: data.prelude, prelude: "" })).length) {
              throw new Error("Wren check prelude has compile errors");
            }
            validatedPrelude = data.prelude;
          }
          scope.postMessage({ id: data.id, diagnostics: await check(module, data) });
        } catch (error) {
          scope.postMessage({ id: data.id, error: String(error) });
        }
      },
      (error: unknown) => {
        scope.postMessage({ id: data.id, error: String(error) });
      },
    ),
  );
};
