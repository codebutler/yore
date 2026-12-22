// Executor uses the common SDL2 software surface, input and PCM host. Its glue
// is a newer Emscripten's, which under Bun starts pthreads that never hear
// from it unless they are Web Workers (emscripten-node-pthreads.ts).
import { installSdlWorkerHost, type SdlWorkerHost } from "./sdl2-software-worker-host.ts";
import { startEmscriptenNodePthreadsAsWebWorkers } from "./emscripten-node-pthreads.ts";

export {
  type SdlCanvasTransfer as ExecutorCanvasTransfer,
  type SdlCanvasCapability as ExecutorCanvasCapability,
  type SdlWorkerHost as ExecutorWorkerHost,
} from "./sdl2-software-worker-host.ts";

export function installExecutorWorkerHost(
  options?: Parameters<typeof installSdlWorkerHost>[0],
): SdlWorkerHost {
  const host = installSdlWorkerHost(options);
  startEmscriptenNodePthreadsAsWebWorkers();
  return host;
}
