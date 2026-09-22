// In-thread engine. Also runs inside each worker, without stdlib/DOM imports.
import createWrenModule from "../../vendor/wren/wren.mjs";
import { TAKE_ERROR } from "./host-source.ts";
import { errorMessage, type VMHost, type WrenVM } from "./types.ts";

// The slice of the Emscripten factory output this module uses. The vendored
// glue ships untyped; `ccall` genuinely returns whatever the C signature
// says (number here, or a Promise under ASYNCIFY), hence unknown + casts at
// each call site.
type WrenModule = {
  ccall: (
    name: string,
    returnType: string | null,
    argTypes: string[],
    args: unknown[],
    opts?: { async?: boolean },
  ) => unknown;
  _malloc: (bytes: number) => number;
  _free: (ptr: number) => void;
  lengthBytesUTF8: (str: string) => number;
  stringToUTF8: (str: string, ptr: number, maxBytes: number) => void;
};

let modulePromise: Promise<WrenModule> | null = null;
function loadModule(): Promise<WrenModule> {
  if (!modulePromise) modulePromise = createWrenModule() as Promise<WrenModule>;
  return modulePromise;
}

const hosts = new Map<number, Host>();
const noop = () => {};

type Host = VMHost & { error: string; disposed: boolean };

// Rejections MUST NOT escape EM_ASYNC_JS: handleSleep never resumes them.
// Return to Wren normally, then Host's wrapper consumes the local error and
// aborts the fiber. The C shim binds by signature, so RawHost_ needs no rebuild.
(globalThis as { __wrenHosts?: unknown }).__wrenHosts = {
  write(id: number, text: string) {
    const h = hosts.get(id);
    if (h && !h.disposed) h.write(text);
  },
  error(id: number, type: number, module: string, line: number, message: string) {
    const h = hosts.get(id);
    if (h && !h.disposed) h.onError(type, module, line, message);
  },
  async call(id: number, name: string, arg: string) {
    const h = hosts.get(id)!;
    if (name === TAKE_ERROR) {
      const error = h.error;
      h.error = "";
      return error;
    }
    try {
      if (h.disposed) throw new Error("wren: VM disposed");
      const result = await h.call(name, arg);
      if (h.disposed) throw new Error("wren: VM disposed");
      return result;
    } catch (error) {
      h.error = errorMessage(error);
      return "";
    }
  },
  async callBin(id: number, name: string, bytes: Uint8Array) {
    const h = hosts.get(id)!;
    try {
      if (h.disposed) throw new Error("wren: VM disposed");
      const result = await h.callBin(name, bytes);
      if (h.disposed) throw new Error("wren: VM disposed");
      return result;
    } catch (error) {
      h.error = errorMessage(error);
      return new Uint8Array(0);
    }
  },
};

// One suspended stack per Emscripten module. In the main backend this queue
// spans all VMs; a worker has one module and one VM, so only that VM waits.
let tail = Promise.resolve();
function enqueue<T>(job: () => T | Promise<T>): Promise<T> {
  const p = tail.then(job, job);
  tail = p.then(noop, noop);
  return p;
}

async function interpret(Module: WrenModule, id: number, source: string) {
  const ptr = allocUtf8(Module, String(source ?? ""));
  try {
    return (await Module.ccall("wren_vm_interpret", "number", ["number", "number"], [id, ptr], {
      async: true,
    })) as number;
  } finally {
    Module._free(ptr);
  }
}

export async function createMainVM(host: VMHost, bootstrap: string): Promise<WrenVM> {
  const Module = await loadModule();
  const id = await enqueue(() => Module.ccall("wren_vm_new", "number", [], []) as number);
  if (id < 0) throw new Error("wren: VM table full");
  const h: Host = { ...host, error: "", disposed: false };
  hosts.set(id, h);
  const pending = new Set<(error: Error) => void>();
  const vm: WrenVM = {
    id,
    alive: () => !h.disposed,
    interpret(source) {
      if (h.disposed) return Promise.reject(new Error("wren: VM disposed"));
      return new Promise<number>((resolve, reject) => {
        pending.add(reject);
        void enqueue(() => {
          if (h.disposed) throw new Error("wren: VM disposed");
          return interpret(Module, id, source);
        })
          .then(resolve, reject)
          .finally(() => pending.delete(reject));
      });
    },
    dispose() {
      if (h.disposed) return;
      h.disposed = true;
      for (const reject of pending) reject(new Error("wren: VM disposed"));
      pending.clear();
      // Never free a VM under a suspended ASYNCIFY stack. Main-thread VMs
      // cannot interrupt compute or cancel an already-started host promise.
      void enqueue(() => {
        Module.ccall("wren_vm_free", null, ["number"], [id]);
        hosts.delete(id);
      });
    },
  };
  try {
    if (await vm.interpret(bootstrap)) throw new Error("wren: bootstrap failed");
    return vm;
  } catch (error) {
    vm.dispose();
    throw error;
  }
}

function allocUtf8(Module: WrenModule, str: string) {
  const bytes = Module.lengthBytesUTF8(str) + 1;
  const ptr = Module._malloc(bytes);
  Module.stringToUTF8(str, ptr, bytes);
  return ptr;
}
