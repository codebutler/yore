// The seams a program uses to run a vendored engine in a worker of its own:
// hand the worker a transferred Canvas, play the PCM it produces, and type the
// worker-side host each engine's compatibility environment installs. The
// implementations stay private in sdk/platform; this file is what a program
// may name. Policy (content, persistence, input mapping) stays in the app.

export { postCanvasToWorker } from "../platform/canvas.ts";
export { createPcmPlayer, createPcmStream, type PcmStream } from "../platform/audio.ts";

export type { DoomModule, DoomModuleConfig } from "../platform/vendors/doom-worker-host.ts";
export type {
  SdlCanvasCapability,
  SdlCanvasTransfer,
  SdlWorkerHost,
} from "../platform/vendors/sdl2-software-worker-host.ts";
export type {
  DosboxCanvasTransfer,
  DosboxCommandInterface,
  DosboxFileSystem,
  DosboxWorkerHost,
} from "../platform/vendors/dosbox-worker-host.ts";
export type {
  ScummCanvasTransfer,
  ScummInput,
  ScummModuleConfig,
  ScummRuntime,
  ScummWorkerHost,
} from "../platform/vendors/scummvm-worker-host.ts";
export type {
  Tic80CanvasTransfer,
  Tic80FileSystem,
  Tic80Input,
  Tic80ModuleConfig,
  Tic80WorkerHost,
} from "../platform/vendors/tic80-worker-host.ts";
