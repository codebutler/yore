// Only the vendored glue's environment detection and classic-script loading
// live here. WAD selection, configuration and persistence belong to the app.
import type { createVfsFs } from "../../lib/emscripten-vfs-fs.ts";
import type { SdlCanvasCapability } from "./sdl2-software-worker-host.ts";
export { installSdlWorkerHost } from "./sdl2-software-worker-host.ts";

type VfsFileSystem = Parameters<typeof createVfsFs>[0];
export interface DoomFileSystem extends VfsFileSystem {
  mkdirTree(path: string): void;
  mount(type: unknown, options: object, path: string): void;
  analyzePath(path: string): { exists: boolean };
  writeFile(path: string, data: string | Uint8Array): void;
}
export interface DoomModule {
  FS: DoomFileSystem;
  PThread: { terminateAllThreads(): void };
}
export interface DoomModuleConfig {
  canvas: SdlCanvasCapability;
  arguments: string[];
  preRun(module: DoomModule): void;
  print(text: string): void;
  printErr(text: string): void;
  onAbort(text: string): void;
  onExit(code: number): void;
}
type Factory = (config: DoomModuleConfig & Record<string, unknown>) => Promise<DoomModule>;

export async function loadDoomModule(base: string, config: DoomModuleConfig): Promise<DoomModule> {
  const url = new URL("vendor/doom/doom.js", base);
  let factory: Factory;
  if (url.protocol === "file:") {
    const moduleName = "node:module";
    const { createRequire } = await import(moduleName);
    factory = createRequire(import.meta.url)(decodeURIComponent(url.pathname)) as Factory;
  } else {
    (globalThis as unknown as { importScripts(url: string): void }).importScripts(url.href);
    factory = (globalThis as unknown as { createDoomModule: Factory }).createDoomModule;
  }
  return factory({
    ...config,
    mainScriptUrlOrBlob:
      url.protocol === "file:"
        ? decodeURIComponent(url.pathname)
        : new URL("sdk/platform/vendors/doom-pthread.js", base).href,
    locateFile: () => new URL("vendor/doom/doom.wasm", base).href,
    // SDL's worker proxy initializes before main() and reads this environment.
    ENV: { TEXTSCREEN_FONT: "normal" },
    setStatus() {},
    monitorRunDependencies() {},
  });
}
