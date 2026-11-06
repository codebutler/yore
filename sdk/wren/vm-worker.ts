// Browser/Bun worker composition. The drawing runtime receives its concrete
// message scope; each realm also binds its own wasm implementation.
import { engineWasmHost } from "../platform/engine-wasm.ts";
import { bindWasmHost } from "../platform/wasm.ts";
import { webWorkerScope } from "../platform/web-worker.ts";
import { createSurfaceHost } from "../platform/drawing/surface-host.ts";
import { serveWrenWorker } from "./vm-worker-runtime.ts";
import type { Response } from "./worker-protocol.ts";

import type { WrenWorkerWireRequest } from "./worker-wire.ts";

bindWasmHost(engineWasmHost);
serveWrenWorker(webWorkerScope<WrenWorkerWireRequest, Response>(), createSurfaceHost);
