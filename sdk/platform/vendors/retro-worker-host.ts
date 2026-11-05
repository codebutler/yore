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

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored libretro cores.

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
  onStore(key: string, record: SnapshotRecord | null): void;
  onPcm(sampleRate: number, channels: Float32Array[]): void;
  log?(text: string): void;
}

export interface RetroGame {
  /** The statically vendored libretro factory to start. */
  readonly core: string;
  readonly wasm: Uint8Array;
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

function eventSurface(extra) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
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

export async function installRetroWorkerHost(options: RetroHostOptions): Promise<RetroWorkerHost> {
  const log = options.log ?? noop;
  let surface = null;
  let webglView = null;
  let module = null;
  let saveTimer = 0;
  const resizeObservers = new Set();
  const scale = options.scale && options.scale > 0 ? options.scale : 1;
  const css = (pixels) => pixels / scale;

  if (!self.location)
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
  self.document = eventSurface({
    getElementById: (id) => (id === "canvas" ? surface : null),
    querySelector: (selector) => (selector === "#canvas" || selector === "canvas" ? surface : null),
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
  });
  self.window = self;
  for (const [name, value] of Object.entries({
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: scale,
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
    indexedDB: createSnapshotIndexedDB({ records: options.records, onChange: options.onStore }),
    AudioContext: createScheduledAudioContextClass({ onPcm: options.onPcm }),
    webkitAudioContext: undefined,
    prompt: () => null,
    alert: (text) => log(`alert: ${text}`),
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    // The core watches its canvas's size; the session reports it.
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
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
        const size = [{ inlineSize: this.target.width, blockSize: this.target.height }];
        this.callback([
          {
            target: this.target,
            contentBoxSize: size,
            devicePixelContentBoxSize: size,
            contentRect: { width: this.target.width, height: this.target.height },
          },
        ]);
      }
    },
  }))
    Object.defineProperty(self, name, { value, configurable: true, writable: true });
  if (!self.navigator.getGamepads)
    Object.defineProperty(self.navigator, "getGamepads", { value: () => [], configurable: true });
  if (typeof self.requestAnimationFrame !== "function") {
    self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);
    self.cancelAnimationFrame = clearTimeout;
  }

  const fs = () => module.FS;
  const mkdirs = (path) => {
    let current = "";
    for (const part of path.split("/").filter(Boolean)) {
      current += "/" + part;
      try {
        fs().mkdir(current);
      } catch {}
    }
  };
  const writeFile = (path, data) => {
    mkdirs(path.slice(0, path.lastIndexOf("/")));
    fs().writeFile(path, data);
  };

  return {
    async canvas(value, onCommit) {
      if (value.type === "native-webgl-surface") {
        const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
        webglView = await openPlatformWorkerWebGL(value, {
          alpha: false,
          antialias: false,
          preserveDrawingBuffer: false,
        });
        if (!webglView) throw new Error("Retro requires a WebGL worker surface");
        self.WebGLRenderingContext = webglView.gl.constructor;
        surface = new NativeWorkerWebGLCanvas(webglView);
        watchCanvasCommits(surface, () => {
          if (webglView?.commit()) onCommit();
        });
      } else {
        surface = value;
        watchCanvasCommits(surface, onCommit);
      }
      surface.id = "canvas";
      if (!surface.style) surface.style = {};
      surface.getBoundingClientRect = () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: css(surface.width),
        height: css(surface.height),
        right: css(surface.width),
        bottom: css(surface.height),
      });
      for (const [name, dimension] of [
        ["clientWidth", "width"],
        ["clientHeight", "height"],
      ])
        Object.defineProperty(surface, name, {
          get: () => css(surface[dimension]),
          configurable: true,
        });
      surface.focus = noop;
      surface.addEventListener ??= noop;
      surface.removeEventListener ??= noop;
      return surface;
    },
    async start(game) {
      const factory = { fceumm, snes9x, gambatte, mgba, genesis_plus_gx: genesis }[game.core];
      if (!factory) throw new Error(`Unknown Retro core: ${game.core}`);
      const wasmUrl = URL.createObjectURL(new Blob([game.wasm], { type: "application/wasm" }));
      try {
        module = await factory({
          noInitialRun: true,
          arguments: [],
          preRun: [],
          postRun: [],
          canvas: surface,
          callbacks: { setupCoreSettingFile: (path) => writeFile(path, "") },
          print: (text) => log(String(text)),
          printErr: (text) => log(String(text)),
          totalDependencies: 0,
          locateFile: (name) => (name.endsWith(".wasm") ? wasmUrl : name),
          getSavExt: () => "." + game.saveExt,
        });
      } finally {
        URL.revokeObjectURL(wasmUrl);
      }
      writeFile("/home/web_user/.config/retroarch/retroarch.cfg", RETROARCH_CFG);
      mkdirs("/data/saves");
      fs().mount(fs().filesystems.IDBFS, { autoPersist: true }, "/data/saves");
      await new Promise((resolve, reject) =>
        fs().syncfs(true, (error) => (error ? reject(error) : resolve())),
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
          const list = (dir) =>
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
          if (info[2] !== "1") throw new Error(`save state failed: ${info[0]}`);
          const size = parseInt(info[0]);
          const start = parseInt(info[1]);
          const name = `/${command.slot}-quick.state`;
          try {
            fs().unlink(name);
          } catch {}
          fs().writeFile(name, module.HEAPU8.slice(start, start + size));
          break;
        }
        case "load-state":
          module.cwrap("load_state", "number", ["string", "number"])(
            `${command.slot}-quick.state`,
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
        module?._toggleMainLoop?.(0);
      } catch {}
      webglView?.dispose();
      webglView = null;
    },
  };
}
