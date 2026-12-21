// Module worker entrypoint for Gecko: one engine per worker. Its page-shaped
// environment is the platform host's (gecko-worker-host.ts); this file wires
// the gecko.js wrapper's options and methods to the session protocol, and
// turns the wrapper's page callbacks (prompts, pickers, saves, sockets, the
// clipboard) into requests the page answers.
import { Gecko as VendoredGecko } from "../../../../vendor/gecko/gecko.mjs";
import {
  installGeckoWorkerHost,
  type GeckoWorkerHost,
} from "../../../platform/vendors/gecko-worker-host.ts";
import {
  createTcpTransport,
  type GeckoHostSocket,
} from "../../../platform/vendors/gecko-transport.ts";
import { workerBitmapForwarder, workerFramePublisher } from "../../worker-frame-publisher.ts";
import { WORKER_FRAME_PORTS } from "../../../std/worker-frame-protocol.ts";
import { isNativeWebGLWorkerSurface } from "../../../platform/renderer/worker-surface-contract.ts";
import {
  installGeckoAudioWorker,
  exposeGeckoAudioWindow,
} from "../../../platform/vendors/gecko-audio-worker.ts";
import { createScopeIndexLookup } from "../scope-catalogue.ts";
import { clampGeckoDpr } from "./dpr.ts";
import {
  createGeckoEngineAdapter,
  type GeckoEngineAdapter,
  type GeckoEngineInstance,
} from "./engine-adapter.ts";
import { normalizeGeckoImeState } from "./ime-input.ts";
import { installGeckoThreadDebug } from "./thread-debug.ts";
import type {
  GeckoWorkerMessage,
  GeckoSessionMessage,
  GeckoBoot,
  GeckoCallMethod,
  GeckoCommand,
  GeckoEvent,
  GeckoRemoteSource,
} from "./protocol.ts";

type GeckoConstructor = new (options: Record<string, unknown>) => GeckoEngineInstance;

let host: GeckoWorkerHost | undefined;
let engine: GeckoEngineInstance | undefined;
let adapter: GeckoEngineAdapter | undefined;
let stopped = false;
const isStopped = (): boolean => stopped;
let debug = false;
let threadDebug = false;
let scopes: readonly { name: string; index: number }[] = [];
const pendingCommands = new Map<number, { op: string; started: number }>();
const commandWatch = setInterval(() => {
  if (!pendingCommands.size) return;
  if (debug) {
    const wrapper = engine as unknown as { queue?: unknown[]; running?: boolean } | undefined;
    log(
      `commands pending=${String(pendingCommands.size)} wrapperQueue=${String(wrapper?.queue?.length ?? "?")} wrapperRunning=${String(wrapper?.running ?? "?")} oldest=${String(Math.round(performance.now() - Math.min(...[...pendingCommands.values()].map((v) => v.started))))}ms`,
    );
  }
  if (threadDebug) {
    const state = engine?.diagnostics?.();
    if (state)
      post({
        type: "thread-log",
        text: `[gecko-thread] state ${JSON.stringify(state)}`,
      });
  }
}, 2000);

const post = (message: GeckoSessionMessage) => {
  self.postMessage(message);
};

const log = (text: string) => {
  if (debug) post({ type: "log", text });
};

function pageConsoleLevel(text: string): "log" | "error" | null {
  if (/^console\.(?:error|warn):/.test(text)) return "error";
  if (/^console\.(?:log|info|debug):/.test(text)) return "log";
  // Gecko also prints chrome errors here. Only surface errors with a page URL.
  if (/^JavaScript error: (?:https?:\/\/|file:\/\/)/.test(text)) return "error";
  return null;
}
// Debug: frames reaching the canvas each second (changed software frames, or
// GPU presents), logged while any arrive.
let framesThisSecond = 0;
let frameSecond = 0;
const countFrame = () => {
  const second = Math.floor(performance.now() / 1000);
  if (second !== frameSecond) {
    if (framesThisSecond) log(`frames ${String(framesThisSecond)}/s`);
    frameSecond = second;
    framesThisSecond = 0;
  }
  framesThisSecond++;
};
const emit = (event: GeckoEvent) => {
  post({ type: "event", event });
};

// Requests the page answers.
let nextCall = 1;
const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
function call(method: "connect", args: unknown[], signal?: AbortSignal): Promise<number>;
function call(method: "clipboard-read", args: unknown[], signal?: AbortSignal): Promise<string>;
function call(method: "picker-read", args: unknown[], signal?: AbortSignal): Promise<Uint8Array>;
function call(
  method: "save",
  args: unknown[],
  signal?: AbortSignal,
): Promise<{ id: number; name: string } | null>;
function call(
  method: "picker-close" | "clipboard-write" | "save-write" | "save-error",
  args: unknown[],
  signal?: AbortSignal,
): Promise<void>;
function call(method: GeckoCallMethod, args: unknown[], signal?: AbortSignal): Promise<unknown>;
function call(method: GeckoCallMethod, args: unknown[], signal?: AbortSignal): Promise<unknown> {
  const id = nextCall++;
  return new Promise<unknown>((resolve, reject) => {
    calls.set(id, { resolve, reject });
    signal?.addEventListener(
      "abort",
      () => {
        post({ type: "abort", id });
      },
      {
        once: true,
      },
    );
    post({ type: "call", id, method, args });
  });
}

// Sockets the page opened on the desktop's network.
const sockets = new Map<number, GeckoHostSocket & { early: Uint8Array[] }>();
async function connect(host: string, port: number, scope?: number): Promise<GeckoHostSocket> {
  const sid = await call("connect", [host, port, scope]);
  const early: Uint8Array[] = [];
  let onData: ((bytes: Uint8Array) => void) | null = null;
  const socket: GeckoHostSocket & { early: Uint8Array[] } = {
    early,
    send: (bytes) => {
      post({ type: "sock", sid, op: "send", bytes });
    },
    close: () => {
      sockets.delete(sid);
      post({ type: "sock", sid, op: "close" });
    },
    get onData() {
      return onData;
    },
    set onData(handler) {
      onData = handler;
      if (handler) for (const bytes of early.splice(0)) handler(bytes);
    },
    onClose: null,
  };
  sockets.set(sid, socket);
  return socket;
}

/** A picker reply's remote sources become readers the engine can pull. */
function revivePickerReply(reply: unknown): unknown {
  const revive = (source: unknown) => {
    if (!source || typeof source !== "object" || !("remote" in source)) return source;
    const { remote, size } = source as GeckoRemoteSource;
    return {
      size,
      read: (offset: number, length: number) => call("picker-read", [remote, offset, length]),
      close: () => call("picker-close", [remote]),
    };
  };
  if (!reply || typeof reply !== "object") return reply;
  const value = reply as Record<string, unknown>;
  if (Array.isArray(value.files))
    return {
      files: value.files.map((file: Record<string, unknown>) => ({
        ...file,
        source: revive(file.source),
      })),
    };
  if (value.directory && typeof value.directory === "object") {
    const directory = value.directory as { name: string; files: Record<string, unknown>[] };
    return {
      directory: {
        name: directory.name,
        files: directory.files.map((file) => ({ ...file, source: revive(file.source) })),
      },
    };
  }
  return reply;
}

/** The profile in the desktop's files, where the worker has no OPFS. */
function hostProfile() {
  const op =
    (name: string) =>
    (...args: unknown[]) =>
      call("profile", [name, ...args]);
  return {
    stat: op("stat"),
    readdir: op("readdir"),
    readFile: op("readFile"),
    writeFile: op("writeFile"),
    unlink: op("unlink"),
    mkdir: op("mkdir"),
    rename: op("rename"),
  };
}

/** WebRender on WebGL 2, the engine's GPU path (the wrapper's GECKO_GPU set),
 *  with every present reported so a compositing renderer can show it. */
const GPU_ENV: Record<string, string> = {
  GECKO_GPU: "1",
  GECKO_GL_PASSTHROUGH: "1",
  GECKO_WR_DIRECT: "1",
  GECKO_APZ: "1",
  GECKO_FRAME_COMMITS: "1",
};

/** Whether the canvas can carry the GPU path: a browser OffscreenCanvas,
 *  which the renderer either shows itself (a placeholder's) or takes frames
 *  of over a port (the render thread then exports each one), or a native
 *  WebGL surface the render thread opens and commits. */
function gpuCapable(message: GeckoBoot): boolean {
  if (message.software) return false;
  if (isNativeWebGLWorkerSurface(message.canvas)) return true;
  return typeof OffscreenCanvas !== "undefined" && message.canvas instanceof OffscreenCanvas;
}

/** Whether the renderer takes the canvas's frames over a port. */
function framesOverPort(message: GeckoBoot, binding: string): boolean {
  const ports = (message as unknown as Record<string, Record<string, unknown> | undefined>)[
    WORKER_FRAME_PORTS
  ];
  return !!ports?.[binding];
}

async function boot(message: GeckoBoot): Promise<void> {
  debug = message.debug;
  threadDebug = message.threadDebug;
  installGeckoThreadDebug(
    message.threadDebug,
    message.threadFullDebug,
    () => engine?.diagnostics?.() ?? null,
    message.debug,
  );
  installGeckoAudioWorker((data) => {
    self.postMessage(data);
  });
  const gpu = gpuCapable(message);
  const exported =
    gpu && !isNativeWebGLWorkerSurface(message.canvas) && framesOverPort(message, "canvas");
  log(
    `rendering: ${gpu ? `GPU (WebRender on WebGL 2${exported ? ", frames exported" : ""})` : "software"}`,
  );
  const forward = exported ? workerBitmapForwarder(message, "canvas") : null;
  let publishOverlay: (() => void) | null = null;
  host = installGeckoWorkerHost({
    engineUrl: import.meta.url,
    displayPaced: message.displayPaced,
    gpu,
    onCursor: (cursor) => {
      emit({ name: "cursor", cursor });
    },
    onOverlayCommit: () => {
      publishOverlay?.();
      if (message.displayPaced) post({ type: "overlay-frame" });
    },
    onRenderFrame: forward ?? undefined,
    onCommit: () => {
      if (debug) countFrame();
      publish?.();
      if (message.displayPaced) post({ type: "frame" });
    },
    clipboard: {
      readText: () => call("clipboard-read", []),
      writeText: (text) => call("clipboard-write", [text]),
    },
    glTrace: message.glTrace,
    threadFullDebug: message.threadDebug && message.threadFullDebug,
    nativeWebGL: isNativeWebGLWorkerSurface(message.canvas) ? message.canvas.module : undefined,
    log: message.debug ? log : undefined,
  });
  const { element: canvas, surface, overlay } = host.canvas(message.canvas, message.overlay);
  const logicalWidth = Math.max(1, Math.round(message.width));
  const logicalHeight = Math.max(1, Math.round(message.height));
  const bootDpr = clampGeckoDpr(message.dpr);
  host.setLogicalSize(logicalWidth, logicalHeight);
  // Software frames are published from the 2D canvas; GPU frames come from
  // the render thread (or need nothing where the renderer shows the canvas).
  const publish = gpu ? null : workerFramePublisher(message, "canvas", surface);
  if (gpu && overlay) publishOverlay = workerFramePublisher(message, "overlay", overlay);
  const Gecko = VendoredGecko as unknown as GeckoConstructor;
  if (isStopped()) return;
  const lookupScope = createScopeIndexLookup(() => scopes);
  const wasmUrl = URL.createObjectURL(message.wasm);
  const dataUrl = URL.createObjectURL(message.data);
  engine = new Gecko({
    canvas,
    width: logicalWidth,
    height: logicalHeight,
    dpr: bootDpr,
    wasm: { url: wasmUrl, compressed: true },
    dataUrl,
    env: gpu ? { ...message.env, ...GPU_ENV } : message.env,
    forwardInput: true,
    ...(message.profile === "host" ? { profile: hostProfile() } : {}),
    tcpTransport: createTcpTransport(connect),
    scopeIndex: (name: string) => lookupScope(name),
    onFrame: gpu ? () => host?.presented() : () => {},
    onLocationChange: (href: string) => {
      emit({ name: "location", href });
    },
    onContextMenu: (info: unknown) => {
      emit({ name: "context-menu", info });
    },
    onNewWindow: (info: { url: string }) => {
      emit({ name: "new-window", url: info.url });
    },
    onImeState: (raw: unknown) => {
      const state = normalizeGeckoImeState(raw);
      if (state) emit({ name: "ime-state", state });
    },
    onPrompt: (request: unknown) => call("prompt", [request]),
    onPicker: async (request: unknown, { signal }: { signal: AbortSignal }) =>
      revivePickerReply(await call("picker", [request], signal)),
    onSave: async (request: unknown, { signal }: { signal: AbortSignal }) => {
      const target = await call("save", [request], signal);
      if (!target) return null;
      return {
        name: target.name,
        write: (data: Blob) => call("save-write", [target.id, data]),
        error: (text: string) => call("save-error", [target.id, text]),
      };
    },
    print: (text: string) => {
      log(text);
      const level = pageConsoleLevel(text);
      if (level) emit({ name: "console", level, text });
    },
    printErr: (text: string) => {
      log(`err: ${text}`);
      const level = pageConsoleLevel(text);
      if (level) emit({ name: "console", level, text });
    },
  });
  adapter = createGeckoEngineAdapter(engine, host, {
    width: logicalWidth,
    height: logicalHeight,
    dpr: bootDpr,
  });
  try {
    await engine.init();
  } finally {
    URL.revokeObjectURL(dataUrl);
    URL.revokeObjectURL(wasmUrl);
  }
  if (isStopped()) return;
  exposeGeckoAudioWindow();
  const themeAssetBase = typeof engine.themeAssetBase === "string" ? engine.themeAssetBase : null;
  post({ type: "ready", themeAssetBase, capabilities: adapter.capabilities });
}

async function command(message: GeckoCommand): Promise<unknown> {
  const g = engine;
  const a0 = adapter;
  if (!g || !a0) throw new Error("Gecko has not started");
  const [a, b, c] = message.args;
  switch (message.op) {
    case "load":
      return g.load(String(a));
    case "eval":
      return g.evalChrome(String(a));
    case "save":
      return g.save(String(a), b as { document?: boolean } | undefined);
    case "theme":
      return g.setTheme?.(a);
    case "resize":
      return a0.resize(Number(a), Number(b), c === undefined ? undefined : Number(c));
    case "dpr":
      return a0.setDevicePixelRatio(Number(a));
    case "ime-query":
      return a0.queryImeState();
    case "first-paint":
      return g.firstPaint;
  }
}

self.onmessage = ({ data }: MessageEvent<GeckoWorkerMessage | null | undefined>) => {
  switch (data?.type) {
    case "boot":
      void boot(data).catch((error: unknown) => {
        post({
          type: "fatal",
          text: error instanceof Error ? error.message : String(error),
        });
      });
      break;
    case "cmd":
      pendingCommands.set(data.id, { op: data.op, started: performance.now() });
      log(`cmd ${String(data.id)} ${data.op} pending=${String(pendingCommands.size)}`);
      void command(data).then(
        (value) => {
          const started = pendingCommands.get(data.id)?.started ?? performance.now();
          pendingCommands.delete(data.id);
          log(
            `done ${String(data.id)} ${data.op} ${String(Math.round(performance.now() - started))}ms`,
          );
          post({ type: "done", id: data.id, value });
        },
        (error: unknown) => {
          pendingCommands.delete(data.id);
          post({
            type: "done",
            id: data.id,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
      break;
    case "reply": {
      const pending = calls.get(data.id);
      calls.delete(data.id);
      if (data.error !== undefined) pending?.reject(new Error(data.error));
      else pending?.resolve(data.value);
      break;
    }
    case "sock": {
      const socket = sockets.get(data.sid);
      if (!socket) break;
      if (data.op === "data") {
        if (socket.onData) socket.onData(data.bytes);
        else socket.early.push(data.bytes);
      } else {
        sockets.delete(data.sid);
        socket.onClose?.(!!data.error);
      }
      break;
    }
    case "scopes":
      scopes = data.scopes;
      break;
    case "input":
      host?.dispatchInput(data);
      break;
    case "ime":
      void adapter?.dispatchIme(data).catch((error: unknown) => {
        log(`ime ${data.action} failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      break;
    case "frame-due":
      host?.frameDue();
      break;
    case "park":
      host?.park(data.parked);
      break;
    case "quit":
      stopped = true;
      adapter = undefined;
      clearInterval(commandWatch);
      host?.stop();
      try {
        engine?.destroy();
      } catch {
        // Teardown of a half-started engine.
      }
      post({ type: "quit-done" });
      break;
  }
};
