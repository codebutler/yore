// projectM's worker host: binds the vendored engine (vendor/projectm, WebGL2
// wasm) to a worker surface. In a browser the surface is the transferred
// OffscreenCanvas; on the native desktop it is the ANGLE bridge, which this
// host wraps so emscripten's GL layer finds the `gl.canvas` it expects. The
// engine never creates a context of its own: the context `openWorkerWebGL`
// opened is registered with emscripten's GL and made current.
//
// Only plain values cross: preset text, texture bytes, PCM. What to load and
// when is the caller's policy.
import { openPlatformWorkerWebGL } from "../webgl-worker.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import {
  isNativeWebGLWorkerSurface,
  type WorkerSurfaceValue,
  type WorkerWebGL,
  type WorkerWebGLOptions,
} from "../renderer/worker-surface-contract.ts";

/** What emscripten's GL layer reads off a registered context. */
interface ProjectMContextAttributes {
  readonly majorVersion: 2;
  readonly minorVersion: 0;
}

/** The parts of the emscripten module (projectm.mjs) the host uses. */
export interface ProjectMModule {
  readonly GL: {
    registerContext(gl: WebGLRenderingContext, attributes: ProjectMContextAttributes): number;
    makeContextCurrent(handle: number): boolean;
    deleteContext(handle: number): void;
  };
  /** The heap; re-read after anything that may allocate (memory grows). */
  readonly HEAPU8: Uint8Array;
  readonly FS: {
    mkdir(path: string): void;
    writeFile(path: string, data: Uint8Array): void;
  };
  _malloc(size: number): number;
  _free(pointer: number): void;
  lengthBytesUTF8(text: string): number;
  stringToUTF8(text: string, pointer: number, maxBytes: number): void;
  _pm_create(width: number, height: number): number;
  _pm_destroy(): void;
  _pm_resize(width: number, height: number): void;
  _pm_load_preset(text: number, smooth: number): number;
  _pm_pcm_u8_mono(samples: number, count: number): void;
  _pm_render(): void;
  _pm_set_soft_cut(seconds: number): void;
  _pm_set_texture_path(path: number): void;
}

/** A texture file of a preset pack, by its pack path (`textures/<name>`). */
export interface ProjectMTexture {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface ProjectMHostOptions {
  /** The engine's ES module; its wasm is `projectm.wasm` beside it. */
  readonly moduleUrl: string;
  /** The surface's size in device pixels. */
  readonly width: number;
  readonly height: number;
  /** A trace line (the session's debug flag). */
  log?(text: string): void;
  /** A frame was drawn and committed. */
  onFrame(): void;
  /** Preset `index` is showing (again, after a restored context). */
  onPresetLoaded(index: number): void;
  onPresetFailed(index: number, reason: string): void;
  /** The engine stopped and cannot go on. */
  onFatal(text: string): void;
  /** Opens the surface's context (a test replaces it). */
  readonly openWebGL?: (
    surface: WorkerSurfaceValue,
    attributes: WebGLContextAttributes,
    options: WorkerWebGLOptions,
  ) => Promise<WorkerWebGL | null>;
  /** Instantiates the engine (a test replaces it). */
  readonly createModule?: (
    moduleUrl: string,
    log: (text: string) => void,
  ) => Promise<ProjectMModule>;
}

/** projectM on a surface. */
export interface ProjectMWorkerHost {
  /** Puts the pack's textures where presets find them. The bytes are copied. */
  setTextures(textures: readonly ProjectMTexture[]): void;
  /** Loads preset `index` from its .milk text, blending when `smooth`. */
  load(index: number, text: string, smooth: boolean): void;
  /** New mono 8-bit samples for the next frames. */
  addAudio(pcm: Uint8Array): void;
  /** Draws and commits one frame; false when nothing was shown. */
  render(): boolean;
  /** The surface's new size in device pixels. */
  resize(width: number, height: number): void;
  dispose(): void;
}

const TEXTURE_DIR = "/textures";
const GL_CHECK_FRAMES = 300;
/** How long a soft preset change blends (Winamp's MilkDrop blends 2–3 s). */
const SOFT_CUT_SECONDS = 3;

export async function installProjectMWorkerHost(
  surface: WorkerSurfaceValue,
  options: ProjectMHostOptions,
): Promise<ProjectMWorkerHost> {
  const log = (text: string) => {
    if (options.log) options.log(text);
  };
  const openWebGL = options.openWebGL ?? openPlatformWorkerWebGL;
  const createModule = options.createModule ?? loadProjectM;
  const [openedResult, moduleResult] = await Promise.allSettled([
    openWebGL(surface, { alpha: false, antialias: false }, { version: 2 }),
    createModule(options.moduleUrl, log),
  ]);
  const opened = openedResult.status === "fulfilled" ? openedResult.value : null;
  if (openedResult.status === "rejected") throw openedResult.reason;
  if (moduleResult.status === "rejected") {
    opened?.dispose();
    throw moduleResult.reason;
  }
  const pm = moduleResult.value;
  if (!opened || opened.version !== 2) {
    opened?.dispose();
    throw new Error("MilkDrop needs WebGL2");
  }
  const view: WorkerWebGL = opened;
  // Native: the ANGLE bridge keeps no canvas, and emscripten's GL links the
  // context to `gl.canvas`; the facade supplies it and owns the buffer size.
  const nativeCanvas = isNativeWebGLWorkerSurface(surface)
    ? new NativeWorkerWebGLCanvas(view)
    : null;
  let width = Math.max(1, options.width | 0);
  let height = Math.max(1, options.height | 0);
  const sizeSurface = () => {
    if (nativeCanvas) {
      nativeCanvas.width = width;
      nativeCanvas.height = height;
    } else view.resize(width, height);
  };

  let handle = 0;
  let stopped = false;
  let lost = false;
  let texturesSet = false;
  let current: { index: number; text: string } | null = null;
  let frames = 0;
  let pcmPointer = 0;
  let pcmCapacity = 0;

  const withString = <T>(text: string, use: (pointer: number) => T): T => {
    const size = pm.lengthBytesUTF8(text) + 1;
    const pointer = pm._malloc(size);
    try {
      pm.stringToUTF8(text, pointer, size);
      return use(pointer);
    } finally {
      pm._free(pointer);
    }
  };
  const bind = () => {
    if (handle) pm.GL.deleteContext(handle);
    handle = pm.GL.registerContext(view.gl, { majorVersion: 2, minorVersion: 0 });
    if (!pm.GL.makeContextCurrent(handle))
      throw new Error("MilkDrop could not use its WebGL2 context");
    const failed = pm._pm_create(width, height);
    if (failed) throw new Error(`projectM failed to start (${String(failed)})`);
    pm._pm_set_soft_cut(SOFT_CUT_SECONDS);
  };
  const pointTextures = () => {
    withString(TEXTURE_DIR, (pointer) => {
      pm._pm_set_texture_path(pointer);
    });
  };

  sizeSurface();
  bind();
  log(`projectM bound to a ${String(width)}x${String(height)} WebGL2 surface`);

  view.onContextLost(() => {
    lost = true;
    log("context lost");
  });
  view.onContextRestored(() => {
    if (stopped) return;
    lost = false;
    log("context restored");
    try {
      // Every GL object died with the old context: start projectM afresh.
      // The old instance is destroyed first, while the lost context is still
      // current (its deletes are no-ops there); after bind() they would hit
      // the new context.
      pm._pm_destroy();
      bind();
      if (texturesSet) pointTextures();
      if (current) {
        const { index, text } = current;
        current = null;
        loadPreset(index, text, false);
      }
      render();
    } catch (error) {
      stopped = true;
      options.onFatal(error instanceof Error ? error.message : String(error));
    }
  });

  function loadPreset(index: number, text: string, smooth: boolean): void {
    if (stopped) return;
    if (lost) {
      // projectM cannot load without its context: the restore loads this one.
      current = { index, text };
      return;
    }
    const failed = withString(text, (pointer) => pm._pm_load_preset(pointer, smooth ? 1 : 0));
    if (failed) {
      log(`preset ${String(index)} rejected`);
      options.onPresetFailed(index, "projectM could not read the preset");
      return;
    }
    current = { index, text };
    options.onPresetLoaded(index);
  }

  function render(): boolean {
    if (stopped || lost) return false;
    pm._pm_render();
    if (++frames % GL_CHECK_FRAMES === 1) {
      const error = view.gl.getError();
      log(
        `frame ${String(frames)} (${String(width)}x${String(height)})${error ? `, GL error 0x${error.toString(16)}` : ""}`,
      );
    }
    if (!view.commit()) return false;
    options.onFrame();
    return true;
  }

  return {
    setTextures(textures) {
      if (stopped) return;
      try {
        pm.FS.mkdir(TEXTURE_DIR);
      } catch {
        // Already there.
      }
      for (const texture of textures) {
        const name = texture.path.slice(texture.path.lastIndexOf("/") + 1);
        // A copy: the pack's bytes are views into one big buffer.
        pm.FS.writeFile(`${TEXTURE_DIR}/${name}`, texture.bytes.slice());
      }
      texturesSet = true;
      pointTextures();
      log(`${String(textures.length)} textures`);
    },
    load: loadPreset,
    addAudio(pcm) {
      if (stopped || lost || !pcm.length) return;
      if (pcm.length > pcmCapacity) {
        if (pcmPointer) pm._free(pcmPointer);
        pcmCapacity = Math.max(2048, pcm.length);
        pcmPointer = pm._malloc(pcmCapacity);
      }
      pm.HEAPU8.set(pcm, pcmPointer);
      pm._pm_pcm_u8_mono(pcmPointer, pcm.length);
    },
    render,
    resize(nextWidth, nextHeight) {
      width = Math.max(1, nextWidth | 0);
      height = Math.max(1, nextHeight | 0);
      sizeSurface();
      if (!stopped && !lost) pm._pm_resize(width, height);
    },
    dispose() {
      if (stopped) return;
      stopped = true;
      if (!lost) pm._pm_destroy();
      view.dispose();
    },
  };
}

/** The real engine: the module from `moduleUrl`, its wasm fetched here. The
 *  glue's own streaming load never settles in a Bun worker (the native
 *  desktop's), so the bytes come through `instantiateWasm`. */
async function loadProjectM(
  moduleUrl: string,
  log: (text: string) => void,
): Promise<ProjectMModule> {
  const wasmUrl = new URL("projectm.wasm", moduleUrl);
  const [glue, bytes] = await Promise.all([
    import(moduleUrl) as Promise<{ default: ProjectMFactory }>,
    fetch(wasmUrl).then((response) => {
      if (!response.ok)
        throw new Error(`MilkDrop's engine did not load (${String(response.status)})`);
      return response.arrayBuffer();
    }),
  ]);
  let rejectInstance!: (error: unknown) => void;
  const failed = new Promise<never>((_, reject) => (rejectInstance = reject));
  return Promise.race([
    glue.default({
      print: (text) => {
        log(text);
      },
      printErr: (text) => {
        log(text);
      },
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(bytes, imports).then((result) => {
          done(result.instance);
        }, rejectInstance);
        return {};
      },
    }),
    failed,
  ]);
}

type ProjectMFactory = (moduleArg: {
  print(text: string): void;
  printErr(text: string): void;
  instantiateWasm(
    imports: WebAssembly.Imports,
    done: (instance: WebAssembly.Instance) => void,
  ): object;
}) => Promise<ProjectMModule>;
