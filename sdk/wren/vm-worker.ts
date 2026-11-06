// Browser/Bun worker composition. The portable runtime receives its typed
// message scope; each realm also binds its own wasm implementation.
import { engineWasmHost } from "../platform/engine-wasm.ts";
import { bindWasmHost } from "../platform/wasm.ts";
import { webWorkerScope } from "../platform/web-worker.ts";
import { serveWrenWorker } from "./vm-worker-runtime.ts";
import type { Request, Response } from "./worker-protocol.ts";

bindWasmHost(engineWasmHost);
serveWrenWorker(webWorkerScope<Request, Response>());
