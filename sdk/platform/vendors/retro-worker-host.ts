import { promiseFrom } from "../../std/promise.ts";
import {
  eventSurface,
  installWorkerGlobal,
  workerGlobal,
  workerText,
  workerRecord,
  isWorkerNativeWebGLSurface,
  workerDrawingCanvas,
  type WorkerDrawingCanvas,
} from "./worker-host-values.ts";
import type { WorkerWebGL } from "../renderer/worker-surface-contract.ts";
// Retro's worker-only browser compatibility host: runs one EmulatorJS
// libretro core (the RetroArch Emscripten build EmulatorJS ships) without
// EmulatorJS's page. The core's glue wants `window`/`document` for its canvas
// lookups and listeners, a ResizeObserver on its canvas, an AudioContext for
// OpenAL and IndexedDB for its saves. Here WebGL comes from the transferred
// canvas (an OffscreenCanvas in a browser, the ANGLE bridge on native), audio
// leaves as PCM (scheduled-audio-context.ts), saves live in a snapshot
// IndexedDB the session seeds from the desktop's files, and the controls the
// session sends become libretro `simulate_input` calls — the core never sees
// a DOM key event, so RetroArch's own keyboard hotkeys stay off.
//
// What EmulatorJS's GameManager does at boot (retroarch.cfg, the save mount,
// the ROM, callMain) and per command (restart, quick save/load, pause) is
// done here on the core's own exports.

import fceumm from "../../../vendor/emulatorjs/cores/fceumm/core.mjs";
import snes9x from "../../../vendor/emulatorjs/cores/snes9x/core.mjs";
import gambatte from "../../../vendor/emulatorjs/cores/gambatte/core.mjs";
import mgba from "../../../vendor/emulatorjs/cores/mgba/core.mjs";
import genesis from "../../../vendor/emulatorjs/cores/genesis_plus_gx/core.mjs";
import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import { createSnapshotIndexedDB, type SnapshotRecord } from "./snapshot-indexeddb.ts";
import { createScheduledAudioContextClass } from "./scheduled-audio-context.ts";

/** What the session asks of the running core. */
export type RetroCommand =
  | { readonly cmd: "pause" }
  | { readonly cmd: "resume" }
  | { readonly cmd: "reset" }
  | { readonly cmd: "save-state"; readonly slot: number }
  | { readonly cmd: "load-state"; readonly slot: number }
  /** RetroPad `index` of `player` (0–3) pressed (value 1) or released (0). */
  | {
      readonly cmd: "input";
      readonly player: number;
      readonly index: number;
      readonly value: number;
    };

export interface RetroHostOptions {
  readonly root: string;
  /** Device pixels per CSS pixel: the canvas's backing is its CSS size times this. */
  readonly scale?: number;
  /** Battery saves, keyed by the core's paths ("/data/saves/x.srm"). */
  readonly records: Map<string, SnapshotRecord>;
  onStore(this: void, key: string, record: SnapshotRecord | null): void;
  onPcm(this: void, sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void;
  log?(this: void, text: string): void;
}

export interface RetroGame {
  /** The statically vendored libretro factory to start. */
  readonly core: string;
  readonly wasm: Uint8Array<ArrayBuffer>;
  /** The ROM, written at the FS root under `fileName`. */
  readonly rom: Uint8Array;
  readonly fileName: string;
  /** The core's battery-save extension ("srm"). */
  readonly saveExt: string;
}

export interface RetroWorkerHost {
  /** `onCommit` fires once per turn in which the core drew. */
  canvas(value: unknown, onCommit: () => void): Promise<unknown>;
  start(game: RetroGame): Promise<void>;
  command(command: RetroCommand): void;
  /** The canvas's new CSS size. */
  resize(width: number, height: number): void;
  stop(): void;
}

const noop = () => {};
interface RetroFileSystem {
  mkdir(path: string): unknown;
  writeFile(path: string, data: string | Uint8Array): unknown;
  mount(driver: unknown, options: { autoPersist: boolean }, path: string): unknown;
  syncfs(populate: boolean, callback: (error: unknown) => void): unknown;
  readdir(path: string): string[];
  isDir(mode: number): boolean;
  stat(path: string): { mode: number };
  unlink(path: string): unknown;
  readonly filesystems: { readonly IDBFS: unknown };
}
/** The consumed Emscripten/libretro exports from the pinned core archives. */
interface RetroRuntime {
  readonly FS: RetroFileSystem;
  readonly HEAPU8: Uint8Array;
  callMain(args: string[]): unknown;
  resumeMainLoop(): void;
  _toggleMainLoop(on: number): unknown;
  _system_restart(): unknown;
  _simulate_input(player: number, index: number, value: number): unknown;
  _cmd_savefiles?(): unknown;
  _ejs_set_keyboard_enabled?(on: number): unknown;
  cwrap(name: "save_state_info", result: "string", args: readonly []): () => string;
  cwrap(
    name: "load_state",
    result: "number",
    args: readonly ["string", "number"],
  ): (path: string, mode: number) => number;
}
function isRetroRuntime(value: unknown): value is RetroRuntime {
  if (!workerRecord(value) || !workerRecord(value.FS) || !(value.HEAPU8 instanceof Uint8Array))
    return false;
  const fs = value.FS;
  return (
    workerRecord(fs.filesystems) &&
    "IDBFS" in fs.filesystems &&
    ["mkdir", "writeFile", "mount", "syncfs", "readdir", "isDir", "stat", "unlink"].every(
      (key) => typeof fs[key] === "function",
    ) &&
    [
      "callMain",
      "resumeMainLoop",
      "_toggleMainLoop",
      "_system_restart",
      "_simulate_input",
      "cwrap",
    ].every((key) => typeof value[key] === "function") &&
    ["_cmd_savefiles", "_ejs_set_keyboard_enabled"].every(
      (key) => value[key] === undefined || typeof value[key] === "function",
    )
  );
}
interface CoreResizeTarget {
  readonly width: number;
  readonly height: number;
}
interface CoreResizeEntry {
  readonly target: CoreResizeTarget;
  readonly contentBoxSize: readonly { inlineSize: number; blockSize: number }[];
  readonly devicePixelContentBoxSize: readonly { inlineSize: number; blockSize: number }[];
  readonly contentRect: { width: number; height: number };
}

function element() {
  return {
    style: {},
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    appendChild: noop,
    removeChild: noop,
    focus: noop,
  };
}

/** RetroArch's own settings, as EmulatorJS writes them. */
const RETROARCH_CFG = [
  "autosave_interval = 60",
  'screenshot_directory = "/"',
  "block_sram_overwrite = false",
  "video_gpu_screenshot = false",
  "audio_latency = 64",
  "video_top_portrait_viewport = true",
  "video_vsync = true",
  "video_smooth = false",
  "fastforward_ratio = 3.0",
  "slowmotion_ratio = 3.0",
  'savefile_directory = "/data/saves"',
  "",
].join("\n");

export function installRetroWorkerHost(options: RetroHostOptions): Promise<RetroWorkerHost> {
  return promiseFrom(() => {
    const log = options.log ?? noop;
    let surface: WorkerDrawingCanvas | null = null;
    const activeSurface = (): WorkerDrawingCanvas => {
      if (!surface) throw new Error("Retro has no canvas");
      return surface;
    };
    let webglView: WorkerWebGL | null = null;
    let module: RetroRuntime | null = null;
    const runtime = (): RetroRuntime => {
      if (!module) throw new Error("Retro core is not loaded");
      return module;
    };
    let saveTimer: ReturnType<typeof setInterval> | 0 = 0;
    const resizeObservers = new Set<{ notify(): void }>();
    const scale = options.scale && options.scale > 0 ? options.scale : 1;
    const css = (pixels: number) => pixels / scale;

    if (!workerGlobal("location"))
      Object.defineProperty(self, "location", {
        configurable: true,
        value: {
          href: options.root,
          protocol: new URL(options.root).protocol,
          hash: "",
          search: "",
          pathname: "/",
        },
      });
    installWorkerGlobal(
      "document",
      eventSurface({
        getElementById: (id: unknown) => (id === "canvas" ? surface : null),
        querySelector: (selector: unknown) =>
          selector === "#canvas" || selector === "canvas" ? surface : null,
        querySelectorAll: () => [],
        createElement: () => element(),
        documentElement: { style: {} },
        body: { ...element(), scroll: "" },
        hidden: false,
        visibilityState: "visible",
        hasFocus: () => true,
        fullscreenElement: null,
        pointerLockElement: null,
        exitPointerLock: noop,
        exitFullscreen: noop,
        currentScript: null,
      }),
    );
    installWorkerGlobal("window", self);
    for (const [name, value] of Object.entries({
      innerWidth: 1920,
      innerHeight: 1080,
      devicePixelRatio: scale,
      screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
      indexedDB: createSnapshotIndexedDB({ records: options.records, onChange: options.onStore }),
      AudioContext: createScheduledAudioContextClass({ onPcm: options.onPcm }),
      webkitAudioContext: undefined,
      prompt: () => null,
      alert: (text: unknown) => {
        log(`alert: ${workerText(text)}`);
      },
      matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      // The core watches its canvas's size; the session reports it.
      ResizeObserver: class {
        declare readonly callback: (entries: readonly CoreResizeEntry[]) => void;
        constructor(callback: (entries: readonly CoreResizeEntry[]) => void) {
          this.callback = callback;
        }
        declare target?: CoreResizeTarget;
        observe(target: CoreResizeTarget) {
          this.target = target;
          resizeObservers.add(this);
          this.notify();
        }
        unobserve() {
          resizeObservers.delete(this);
        }
        disconnect() {
          resizeObservers.delete(this);
        }
        notify() {
          const target = this.target;
          if (!target) throw new Error("ResizeObserver has no observed target");
          const size = [{ inlineSize: target.width, blockSize: target.height }];
          this.callback([
            {
              target,
              contentBoxSize: size,
              devicePixelContentBoxSize: size,
              contentRect: { width: target.width, height: target.height },
            },
          ]);
        }
      },
    }))
      Object.defineProperty(self, name, { value, configurable: true, writable: true });
    if (typeof Reflect.get(self.navigator, "getGamepads") !== "function")
      Object.defineProperty(self.navigator, "getGamepads", { value: () => [], configurable: true });
    if (typeof self.requestAnimationFrame !== "function") {
      installWorkerGlobal("requestAnimationFrame", (callback: (time: number) => void) =>
        setTimeout(() => {
          callback(performance.now());
        }, 16),
      );
      installWorkerGlobal("cancelAnimationFrame", clearTimeout);
    }

    const fs = () => runtime().FS;
    const mkdirs = (path: string) => {
      let current = "";
      for (const part of path.split("/").filter(Boolean)) {
        current += "/" + part;
        try {
          fs().mkdir(current);
        } catch {}
      }
    };
    const writeFile = (path: string, data: string | Uint8Array) => {
      mkdirs(path.slice(0, path.lastIndexOf("/")));
      fs().writeFile(path, data);
    };

    return {
      async canvas(value, onCommit) {
        if (isWorkerNativeWebGLSurface(value)) {
          const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
          webglView = await openPlatformWorkerWebGL(value, {
            alpha: false,
            antialias: false,
            preserveDrawingBuffer: false,
          });
          if (!webglView) throw new Error("Retro requires a WebGL worker surface");
          installWorkerGlobal("WebGLRenderingContext", webglView.gl.constructor);
          surface = new NativeWorkerWebGLCanvas(webglView);
          watchCanvasCommits(surface, () => {
            if (webglView?.commit()) onCommit();
          });
        } else {
          surface = workerDrawingCanvas(value);
          watchCanvasCommits(surface, onCommit);
        }
        const target = activeSurface();
        const style: unknown = Reflect.get(target, "style");
        Object.assign(target, {
          id: "canvas",
          style: style || {},
          getBoundingClientRect: () => ({
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            width: css(activeSurface().width),
            height: css(activeSurface().height),
            right: css(activeSurface().width),
            bottom: css(activeSurface().height),
          }),
        });
        for (const [name, dimension] of [
          ["clientWidth", "width"],
          ["clientHeight", "height"],
        ] as const)
          Object.defineProperty(target, name, {
            get: () => css(activeSurface()[dimension]),
            configurable: true,
          });
        Object.assign(target, { focus: noop });
        const add: unknown = Reflect.get(target, "addEventListener"),
          remove: unknown = Reflect.get(target, "removeEventListener");
        if (add == null) Reflect.set(target, "addEventListener", noop);
        if (remove == null) Reflect.set(target, "removeEventListener", noop);
        return target;
      },
      async start(game) {
        const factories: Record<string, unknown> = {
          fceumm,
          snes9x,
          gambatte,
          mgba,
          genesis_plus_gx: genesis,
        };
        const factory = factories[game.core];
        if (typeof factory !== "function") throw new Error(`Unknown Retro core: ${game.core}`);
        const wasmUrl = URL.createObjectURL(new Blob([game.wasm], { type: "application/wasm" }));
        try {
          const loaded: unknown = await Reflect.apply(factory, undefined, [
            {
              noInitialRun: true,
              arguments: [],
              preRun: [],
              postRun: [],
              canvas: surface,
              callbacks: {
                setupCoreSettingFile: (path: string) => {
                  writeFile(path, "");
                },
              },
              print: (text: unknown) => {
                log(workerText(text));
              },
              printErr: (text: unknown) => {
                log(workerText(text));
              },
              totalDependencies: 0,
              locateFile: (name: string) => (name.endsWith(".wasm") ? wasmUrl : name),
              getSavExt: () => "." + game.saveExt,
            },
          ]);
          if (!isRetroRuntime(loaded))
            throw new TypeError("Retro core returned an invalid runtime");
          module = loaded;
        } finally {
          URL.revokeObjectURL(wasmUrl);
        }
        writeFile("/home/web_user/.config/retroarch/retroarch.cfg", RETROARCH_CFG);
        mkdirs("/data/saves");
        fs().mount(fs().filesystems.IDBFS, { autoPersist: true }, "/data/saves");
        await new Promise<void>((resolve, reject) =>
          fs().syncfs(true, (error) => {
            if (error) {
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the exact failure supplied by the core filesystem callback.
              reject(error);
            } else resolve();
          }),
        );
        writeFile("/" + game.fileName, game.rom);
        module.callMain(["/" + game.fileName]);
        module.resumeMainLoop();
        // EmulatorJS's "Direct Keyboard Input" is off unless chosen: the
        // controls arrive as RetroPad input, never as keys.
        module._ejs_set_keyboard_enabled?.(0);
        // Battery saves reach the snapshot store when RetroArch writes them;
        // ask it to, as EmulatorJS's autosave does.
        saveTimer = setInterval(() => {
          module?._cmd_savefiles?.();
          try {
            const list = (dir: string): string[] =>
              fs()
                .readdir(dir)
                .filter((name) => name !== "." && name !== "..")
                .flatMap((name) =>
                  fs().isDir(fs().stat(`${dir}/${name}`).mode)
                    ? list(`${dir}/${name}`)
                    : [`${dir}/${name}`],
                );
            log(`saves: ${list("/data/saves").join(", ")}`);
          } catch {}
        }, 10_000);
      },
      command(command) {
        if (!module) return;
        switch (command.cmd) {
          case "pause":
            module._toggleMainLoop(0);
            break;
          case "resume":
            module._toggleMainLoop(1);
            break;
          case "reset":
            module._system_restart();
            break;
          case "save-state": {
            const info = module.cwrap("save_state_info", "string", [])().split("|");
            if (info[2] !== "1") throw new Error(`save state failed: ${workerText(info.at(0))}`);
            const length = info.at(0),
              pointer = info.at(1);
            if (length === undefined || pointer === undefined)
              throw new Error("Retro save-state info has no size or pointer");
            const size = parseInt(length);
            const start = parseInt(pointer);
            const name = `/${String(command.slot)}-quick.state`;
            try {
              fs().unlink(name);
            } catch {}
            fs().writeFile(name, module.HEAPU8.slice(start, start + size));
            break;
          }
          case "load-state":
            module.cwrap("load_state", "number", ["string", "number"])(
              `${String(command.slot)}-quick.state`,
              0,
            );
            break;
          case "input":
            module._simulate_input(command.player, command.index, command.value);
            break;
        }
      },
      resize(cssWidth, cssHeight) {
        const width = Math.round(cssWidth * scale);
        const height = Math.round(cssHeight * scale);
        if (!surface || width < 1 || height < 1) return;
        if (surface.width === width && surface.height === height) return;
        surface.width = width;
        surface.height = height;
        for (const observer of resizeObservers) observer.notify();
      },
      stop() {
        clearInterval(saveTimer);
        try {
          module?._cmd_savefiles?.();
        } catch {}
        try {
          const toggle: unknown = module && Reflect.get(module, "_toggleMainLoop");
          if (typeof toggle === "function") Reflect.apply(toggle, module, [0]);
        } catch {}
        webglView?.dispose();
        webglView = null;
      },
    };
  });
}
