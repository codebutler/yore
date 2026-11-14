// This worker imports no app/host services. Its wasm instance, callback bridge,
// and VMs cannot share state or an ASYNCIFY stack with a running program.
import createWrenModule from "../../vendor/wren/wren.mjs";
import type { CheckRequest, CheckResponse, WrenDiagnostic } from "./compile-check.ts";
import { USER_MODULE, lineCount, userLine, withoutShebang } from "./source-lines.ts";

type Engine = {
  ccall(name: string, result: string | null, types: string[], args: unknown[]): unknown;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  lengthBytesUTF8(source: string): number;
  stringToUTF8(source: string, ptr: number, bytes: number): void;
};
const scope = self as unknown as {
  postMessage(message: CheckResponse): void;
  onmessage: (event: MessageEvent<CheckRequest>) => void;
};
const guardMessage = "Error at 'break': Cannot use 'break' outside of a loop.";
let errors: { line: number; message: string }[] = [];
(globalThis as { __wrenHosts?: unknown }).__wrenHosts = {
  error(_id: number, type: number, module: string, line: number, message: string) {
    if (type !== 0 || module !== USER_MODULE) throw new Error("Wren checker reached runtime");
    errors.push({ line, message });
  },
  write() {
    throw new Error("Wren checker attempted output");
  },
  call() {
    throw new Error("Wren checker attempted a host call");
  },
  callBin() {
    throw new Error("Wren checker attempted a binary host call");
  },
};
const engine = createWrenModule() as Promise<Engine>;

function check(module: Engine, request: CheckRequest): WrenDiagnostic[] {
  const prefix = "break\n" + (request.prelude ? withoutShebang(request.prelude) + "\n" : "");
  // The prefix ends in a newline, so user line 1 is its last (empty) line.
  const offset = lineCount(prefix) - 1;
  const source = prefix + withoutShebang(request.source);
  const id = module.ccall("wren_vm_new", "number", [], []) as number;
  if (id < 0) throw new Error("Wren checker VM table full");
  let ptr = 0;
  errors = [];
  try {
    const bytes = module.lengthBytesUTF8(source) + 1;
    ptr = module._malloc(bytes);
    if (!ptr) throw new Error("Wren checker allocation failed");
    module.stringToUTF8(source, ptr, bytes);
    const result = module.ccall("wren_vm_interpret", "number", ["number", "number"], [id, ptr]);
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
    if (ptr) module._free(ptr);
    module.ccall("wren_vm_free", null, ["number"], [id]);
    errors = [];
  }
}

let validatedPrelude: string | null = null;

scope.onmessage = ({ data }) => {
  void engine.then(
    (module) => {
      try {
        if (data.prelude && data.prelude !== validatedPrelude) {
          if (check(module, { id: data.id, source: data.prelude, prelude: "" }).length) {
            throw new Error("Wren check prelude has compile errors");
          }
          validatedPrelude = data.prelude;
        }
        scope.postMessage({ id: data.id, diagnostics: check(module, data) });
      } catch (error) {
        scope.postMessage({ id: data.id, error: String(error) });
      }
    },
    (error: unknown) => {
      scope.postMessage({ id: data.id, error: String(error) });
    },
  );
};
