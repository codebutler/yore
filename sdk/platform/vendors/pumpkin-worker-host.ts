// Only the vendored glue's module loading and SDL2 worker host live here.
// System PRC seeding, persistence, and lifecycle belong to sdk/lib/pumpkin.ts.
import type { SdlCanvasCapability } from "./sdl2-software-worker-host.ts";
import createPumpkinModule from "../../../vendor/pumpkin/pumpkin.mjs";
export {
  installSdlWorkerHost,
  type SdlCanvasCapability,
  type SdlCanvasTransfer,
  type SdlWorkerHost,
} from "./sdl2-software-worker-host.ts";

/** The runtime the Emscripten glue resolves to. `FS` is Emscripten's
 *  filesystem object; the worker mounts `/vfs/app_storage` and `/vfs/app_card`
 *  onto Yore's VFS and seeds `/vfs/pumpkin.lua` + PRCs inside `preRun`. */
export interface PumpkinModule<FS> {
  FS: FS;
  PThread?: { terminateAllThreads?: () => void };
  _pumpkin_send_deploy?: () => void;
  _pumpkin_request_finish?: () => void;
}

export interface PumpkinModuleConfig<FS> {
  canvas: SdlCanvasCapability;
  preRun(module: PumpkinModule<FS>): void;
  print(text: string): void;
  printErr(text: string): void;
  onAbort(what: unknown): void;
  onExit(code: number): void;
}

type Factory = <FS>(
  config: PumpkinModuleConfig<FS> & Record<string, unknown>,
) => Promise<PumpkinModule<FS>>;

export async function loadPumpkinModule<FS>(
  base: string,
  config: PumpkinModuleConfig<FS>,
): Promise<PumpkinModule<FS>> {
  const factory = createPumpkinModule as unknown as Factory;
  return factory({
    ...config,
    locateFile: (path: string) => new URL(`vendor/pumpkin/${path}`, base).href,
    setStatus() {},
    monitorRunDependencies() {},
  });
}
