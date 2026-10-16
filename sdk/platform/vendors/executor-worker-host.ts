// Executor uses the common SDL2 software surface, input and PCM host.
export {
  installSdlWorkerHost as installExecutorWorkerHost,
  type SdlCanvasTransfer as ExecutorCanvasTransfer,
  type SdlCanvasCapability as ExecutorCanvasCapability,
  type SdlWorkerHost as ExecutorWorkerHost,
} from "./sdl2-software-worker-host.ts";
