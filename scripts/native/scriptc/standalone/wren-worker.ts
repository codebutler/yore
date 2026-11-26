// The VM owns its wasm instance. Only protocol messages cross the worker boundary.
import { bindWasmHost } from "../../../../sdk/platform/wasm.ts";
import { WREN_WASM_URL } from "../../../../sdk/wren/wasm.ts";
import { serveWrenWorker } from "../../../../sdk/wren/vm-worker-runtime.ts";
import type { Request, Response } from "../../../../sdk/wren/worker-protocol.ts";
import { nodeWorkerScope } from "../../node-worker.ts";
import type { NativeSurfaceRequest } from "../../command-surface-request.ts";
import { createNativeSurfaceHost } from "../../skia-surface-host.ts";
import { createStaticNativeSkia } from "../skia/bindings.ts";
import { readEmbeddedBytes } from "../fonts/embedded.ts";
import { Instance, Module } from "../probes/wasmtime/wasm-api.ts";

bindWasmHost({
  instantiate(url, imports) {
    if (url.href !== WREN_WASM_URL.href)
      return Promise.reject(new Error("Unknown packaged wasm module: " + url.href));
    return Promise.resolve(
      new Instance(new Module(readEmbeddedBytes("vendor/wren/wren.wasm")), imports),
    );
  },
});
serveWrenWorker(
  nodeWorkerScope<Exclude<Request, { type: "surface" }> | NativeSurfaceRequest, Response>(),
  (events) => createNativeSurfaceHost(events, () => createStaticNativeSkia(), readEmbeddedBytes),
);
