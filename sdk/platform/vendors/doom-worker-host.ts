// Only the vendored glue's environment detection and classic-script loading
// live here. WAD selection, configuration and persistence belong to the app.
import type { SdlCanvasCapability } from "./sdl2-software-worker-host.ts";
export { installSdlWorkerHost } from "./sdl2-software-worker-host.ts";

/** The runtime the glue resolves to. `FS` is Emscripten's filesystem object;
 *  the app names its shape (it is the app that mounts and seeds it). */
export interface DoomModule<FS> {
  FS: FS;
  PThread: { terminateAllThreads(): void };
}
export interface DoomModuleConfig<FS> {
  canvas: SdlCanvasCapability;
  arguments: string[];
  preRun(module: DoomModule<FS>): void;
  print(text: string): void;
  printErr(text: string): void;
  onAbort(text: string): void;
  onExit(code: number): void;
}
type Factory = <FS>(
  config: DoomModuleConfig<FS> & Record<string, unknown>,
) => Promise<DoomModule<FS>>;

export async function loadDoomModule<FS>(
  base: string,
  config: DoomModuleConfig<FS>,
): Promise<DoomModule<FS>> {
  const url = new URL("vendor/doom/doom.js", base);
  let factory: Factory;
  if (url.protocol === "file:") {
    const moduleName = "node:module";
    // Native-only Node core ABI; this browser project has no ambient Node types.
    const { createRequire } = (await import(moduleName)) as {
      createRequire: (this: void, filename: string) => (filename: string) => unknown;
    };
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
