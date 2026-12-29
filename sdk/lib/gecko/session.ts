// A Gecko session on a retained Canvas: the engine runs in its own module
// worker (internal/gecko-worker.ts), paints its pages into the transferred
// canvas, and asks the page for what only the desktop has — the disc, the
// virtual network, dialogs, the context menu, the clipboard and (where the
// worker has no OPFS) the profile's files. The same session runs on every
// renderer and host; EngineSurface("gecko") is its one user (Surf's tabs).
//
// Navigation keeps the behaviour of the page-hosted engine it replaces: the
// location poll and the engine's own location reports classify each change,
// a first load that lands on a network error page is retried once after the
// gateway is warmed, and the uncovering waits for the first paint.
//
// localStorage["yore.gecko.sessionDebug"]="1" traces the worker's log and
// every command; the engine's own traces keep their flags
// (yore.gecko.presentDebug, chromeDebug, saveDebug, lifecycleDebug).
// localStorage["yore.gecko.threadDebug"]="1" traces pthread runs and deaths.
// socketDebug="1" traces each engine socket as `[gecko-sock]`: the connect
// (host, port, how long it took, or why it failed) and the close (error or ok,
// bytes received, lifetime). Pages are TLS, so this names hosts, not URLs.
// threadFullDebug="1" also traces wasm compiles and stack calibration, and
// captures unlimited death stacks. Use the lightweight mode for A/B controls.
// yore.gecko.engineEnv accepts
// a JSON object of engine env overrides; GECKO_NOWASMJIT is ignored there
// because yore.gecko.wasmJit alone controls the JIT.
import { errorText } from "../../std/errors.ts";
import type { Canvas } from "../../gui/toolkit.ts";
import {
  transferCanvasToWorker,
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  setCanvasTextInputArea,
} from "../../gui/canvas-surface.ts";
import { mountedEnvironmentOf } from "../../gui/environment.ts";
import { displayScale } from "../../gui/internal/display-scale.ts";
import { postCanvasToWorker } from "../engine-worker.ts";
import { bindLegacyWorkerInput } from "../legacy-worker-input.ts";
import { byDesktop } from "../../system/program/internal/calling.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import { connectGeckoTheme, type GeckoTheme } from "../../platform/vendors/gecko-theme.ts";
import type {
  GeckoPickerReply,
  GeckoSaveTarget,
  GeckoSocket,
  GeckoSurfaceController,
} from "../../platform/vendors/gecko-contract.ts";
import type {
  EngineSurfaceLoad,
  EngineSurfaceLocationChange,
} from "../../platform/renderer/types.ts";
import {
  classifyLocationChange,
  classifyLocationSample,
  createPollState,
  EVAL_LOCATION,
  EVAL_TITLE,
  noteLoadSettled,
  noteLoadStarted,
  noteTitle,
} from "./poller.ts";
import { fromEngineUrl, toEngineUrl } from "./url.ts";
import { requiredItem } from "../../std/array.ts";
import {
  displayUrlFromEngine,
  reverseContextMenuInfo,
  type GeckoContextMenuInfo,
} from "./chrome.ts";
import type {
  GeckoBoot,
  GeckoCall,
  GeckoCapabilities,
  GeckoEvent,
  GeckoImeState,
  GeckoSessionMessage,
  GeckoWorkerMessage,
  GeckoCommandOp,
} from "./internal/protocol.ts";
import { clampGeckoDpr, computeGeckoBackingSize } from "./internal/dpr.ts";
import { applyGeckoEngineEnvOverrides } from "./internal/engine-env.ts";
import { createGeckoImeBridge } from "./internal/ime-input.ts";
import { rejectPendingCommands } from "./internal/pending-commands.ts";
import { routeEngineFailure } from "./internal/engine-failure.ts";
import { GeckoAudioOutput } from "./audio.ts";

const debug = () => readLocalStorage("yore.gecko.sessionDebug") === "1";
const dbg = (...args: unknown[]) => {
  if (debug()) console.debug("[gecko-session]", ...args);
};

const sockDbg = (...args: unknown[]) => {
  if (readLocalStorage("yore.gecko.socketDebug") === "1") console.log("[gecko-sock]", ...args);
};

const POLL_MS = 500;
const EVAL_TIMEOUT_MS = 20_000;
const LOAD_TIMEOUT_MS = 60_000;

/** A running Gecko. */
export interface GeckoSession {
  /** Opens an address (a display URL: http(s)://, yore://, file://). */
  load(options: EngineSurfaceLoad): void;
  reload(): void;
  back(): void;
  forward(): void;
  park(parked: boolean): void;
  /** Runs `js` in the page and resolves with its result as text ("" when it
   *  failed or the page had none). */
  evaluate(js: string): Promise<string>;
  /** Queries Gecko's current editable state and caret rect (CSS logical px),
   *  or null on older engines without `OP_IME`. */
  queryImeState(): Promise<GeckoImeState | null>;
  dispose(): Promise<void>;
  readonly ownsStatus: true;
}

/** What a Gecko session reports and needs besides its canvas. */
export interface GeckoLaunch {
  readonly signal: AbortSignal;
  readonly controller: GeckoSurfaceController;
  status(message: string): void;
  overlay(message: string | null): void;
  stopped?(): void;
  title(title: string): void;
  location(location: ReturnType<typeof fromEngineUrl>, change: EngineSurfaceLocationChange): void;
  newWindow(url: string): void;
  console?(level: "log" | "error", text: string): void;
  /** A load finished (not an error page). */
  loaded?(): void;
  /** Optional observer for Gecko's live IME editable/composing/caret-rect state. */
  onImeState?(state: GeckoImeState): void;
  /** A transparent canvas over the page, for popups when the GPU draws it. */
  readonly popupLayer?: Canvas;
}

function readHostDpr(canvas: Canvas): number {
  const env = mountedEnvironmentOf(canvas);
  if (env) return clampGeckoDpr(displayScale(canvas));
  const hostDpr = (globalThis as { devicePixelRatio?: number }).devicePixelRatio;
  return clampGeckoDpr(hostDpr);
}

/** Engine environment: the software renderer, plus the opt-in traces. */
function engineEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const flag = (key: string) => readLocalStorage(key) === "1";
  if (flag("yore.gecko.presentDebug")) env.GECKO_PRESENT_DEBUG = "1";
  if (flag("yore.gecko.chromeDebug")) env.GECKO_SELECT_DEBUG = "1";
  if (flag("yore.gecko.saveDebug")) env.GECKO_SAVE_DEBUG = "1";
  if (flag("yore.gecko.lifecycleDebug")) env.GECKO_LIFECYCLE_DEBUG = "1";
  if (flag("yore.gecko.threadDebug")) env.GECKO_THREAD_DEBUG = "1";
  env.GECKO_CONTENT_CONSOLE = "1";
  // The fork's JS→Wasm JIT is experimental and can kill the engine thread
  // on script-heavy pages. The portable baseline is the stable default;
  // the JIT remains opt-in for profiling and fork development.
  if (!flag("yore.gecko.wasmJit")) env.GECKO_NOWASMJIT = "1";
  if (!applyGeckoEngineEnvOverrides(env, readLocalStorage("yore.gecko.engineEnv")))
    dbg("invalid engineEnv JSON");
  return env;
}

/** The toolkit's cursor for one of Gecko's CSS cursor keywords. */
type CanvasCursor = Parameters<Canvas["cursor"]>[0];
const CURSORS: Partial<Record<string, CanvasCursor>> = {
  auto: "default",
  default: "default",
  pointer: "pointer",
  text: "text",
  "vertical-text": "text",
  crosshair: "crosshair",
  cell: "cell",
  copy: "copy",
  alias: "copy",
  move: "move",
  "all-scroll": "move",
  grab: "grab",
  grabbing: "grabbing",
  "not-allowed": "not-allowed",
  "no-drop": "not-allowed",
  none: "none",
  "zoom-in": "zoom-in",
  "col-resize": "col-resize",
  "row-resize": "row-resize",
  "e-resize": "ew-resize",
  "w-resize": "ew-resize",
  "ew-resize": "ew-resize",
  "n-resize": "ns-resize",
  "s-resize": "ns-resize",
  "ns-resize": "ns-resize",
  "ne-resize": "nesw-resize",
  "sw-resize": "nesw-resize",
  "nesw-resize": "nesw-resize",
  "nw-resize": "nwse-resize",
  "se-resize": "nwse-resize",
  "nwse-resize": "nwse-resize",
};

/** The profile's files in the desktop's VFS, for a worker without OPFS. */
async function profileOp(op: string, args: unknown[]): Promise<unknown> {
  const { appDataFolder, ...own } = await import("../../system/files.ts");
  // The engine's own files, whichever program shows the page.
  const files = {
    stat: byDesktop(own.stat),
    list: byDesktop(own.list),
    readBlob: byDesktop(own.readBlob),
    mkdir: byDesktop(own.mkdir),
    write: byDesktop(own.write),
    remove: byDesktop(own.remove),
    move: byDesktop(own.move),
  };
  // Where a profile lives when the worker has no OPFS of its own.
  const profileDir = `${appDataFolder("gecko")}/Profile`;
  // Paths are relative to the profile; one that would leave it is refused.
  const at = (path: unknown) => {
    const parts = String(path).split("/").filter(Boolean);
    if (parts.some((part) => part === "." || part === ".." || part.includes("\\")))
      throw new Error(`profile: refused path ${String(path)}`);
    return parts.length ? `${profileDir}/${parts.join("/")}` : profileDir;
  };
  const ensureDir = async (path: string) => {
    let current = "";
    for (const part of path.split("/").filter(Boolean)) {
      current += `/${part}`;
      if (!(await files.stat(current))) await files.mkdir(current);
    }
  };
  switch (op) {
    case "stat": {
      const entry = await files.stat(at(args[0]));
      if (!entry) return null;
      const isDir = entry.type === "folder";
      return { size: isDir ? 0 : (entry.size ?? 0), isDir, mtime: entry.modifiedAt };
    }
    case "readdir":
      return (await files.list(at(args[0]))).map((entry) => entry.name);
    case "readFile":
      return new Uint8Array(await (await files.readBlob(at(args[0]))).arrayBuffer());
    case "writeFile": {
      const path = at(args[0]);
      await ensureDir(path.slice(0, path.lastIndexOf("/")));
      const bytes = args[1] as Uint8Array;
      // A profile is the engine's databases: no version history.
      await files.write(path, {
        type: "file",
        blob: new Blob([bytes as Uint8Array<ArrayBuffer>]),
        mime: "application/octet-stream",
        size: bytes.byteLength,
        origName: path.slice(path.lastIndexOf("/") + 1),
        versioning: false,
      });
      return undefined;
    }
    case "unlink":
      await files.remove(at(args[0]));
      return undefined;
    case "mkdir":
      await ensureDir(at(args[0]));
      return undefined;
    case "rename": {
      await files.move(at(args[0]), at(args[1]), { overwrite: true });
      return undefined;
    }
  }
  throw new Error(`profile: unknown operation ${op}`);
}

/** Starts Gecko in `canvas`; resolves once the engine is up. The first
 *  address loads after that, reporting its own progress. */
export async function startGecko(
  canvas: Canvas,
  first: EngineSurfaceLoad,
  launch: GeckoLaunch,
): Promise<GeckoSession> {
  const { signal, controller } = launch;
  signal.throwIfAborted();
  const progress = (message: string) => {
    launch.status(message);
    launch.overlay(message);
  };

  progress("Preparing engine…");
  const disc = await controller.resources();
  signal.throwIfAborted();
  progress("Loading engine…");
  const box = canvas.measureLayout();
  let width = Math.max(1, Math.round(box.width));
  let height = Math.max(1, Math.round(box.height));
  let dpr = readHostDpr(canvas);
  const backing = computeGeckoBackingSize(width, height, dpr);
  // GPU WebRender asks for a WebGL 2 surface: a browser gives an
  // OffscreenCanvas either way; the native desktop opens an ANGLE surface the
  // render thread draws into. Software rendering needs a pixel surface.
  // Size transferred backing buffers in physical device pixels while keeping
  // CSS/widget layout and pointer coordinates in logical pixels.
  const software = readLocalStorage("yore.gecko.software") === "1";
  const transfer = transferCanvasToWorker(canvas, backing.physicalWidth, backing.physicalHeight, {
    context: software ? "offscreen" : "webgl2",
  });
  // Popups (menus, <select> lists) when the GPU path draws the page.
  const popups = launch.popupLayer
    ? transferCanvasToWorker(launch.popupLayer, backing.physicalWidth, backing.physicalHeight)
    : null;
  const worker = new Worker(new URL("./internal/gecko-worker.ts", import.meta.url), {
    type: "module",
    name: "gecko-session",
  });
  const audio = new GeckoAudioOutput();
  const post = (message: GeckoWorkerMessage, transfer: Transferable[] = []) => {
    worker.postMessage(message, transfer);
  };

  let disposed = false;
  let engineStopped: Error | null = null;
  const stoppedError = (): Error | null => engineStopped;
  const isDisposed = (): boolean => disposed;
  const isEvalStalled = (): boolean => evalStalled;
  // The engine's theme asset URL base (`themeAssetBase`), once it is up.
  let themeAssetBase: string | null = null;
  let capabilities: GeckoCapabilities = { dpr: false, ime: false };
  let ready!: () => void;
  let failed!: (error: Error) => void;
  const started = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });

  // Engine commands.
  let nextCommand = 1;
  const commands = new Map<
    number,
    { resolve(value: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }
  >();
  const timedOutEvals = new Set<number>();
  let evalStalled = false;
  function command(op: "eval", ...args: unknown[]): Promise<string>;
  function command(op: "theme", ...args: unknown[]): Promise<void>;
  function command(op: GeckoCommandOp, ...args: unknown[]): Promise<unknown>;
  function command(op: GeckoCommandOp, ...args: unknown[]): Promise<unknown> {
    const stopped = stoppedError();
    if (stopped) return Promise.reject(stopped);
    if (isDisposed()) return Promise.reject(new Error("Gecko is closed"));
    const id = nextCommand++;
    const startedAt = performance.now();
    const timeout = op === "eval" ? EVAL_TIMEOUT_MS : op === "load" ? LOAD_TIMEOUT_MS : 120_000;
    dbg("cmd", id, op, typeof args[0] === "string" ? args[0].slice(0, 80) : "", {
      pending: commands.size,
    });
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!commands.delete(id)) return;
        if (op === "eval") {
          timedOutEvals.add(id);
          evalStalled = true;
        }
        dbg("timeout", id, op, { elapsed: Math.round(performance.now() - startedAt) });
        reject(
          new Error(
            `Gecko ${op} did not respond within ${String(Math.round(timeout / 1000))} seconds`,
          ),
        );
      }, timeout);
      commands.set(id, { resolve, reject, timer });
      post({ type: "cmd", id, op, args });
    });
  }
  const evalChrome = (js: string) =>
    command("eval", js).catch((error: unknown) => {
      if (stoppedError()) throw error;
      return "";
    });

  // Page-side resources the worker borrows.
  const sockets = new Map<number, GeckoSocket>();
  let nextSocket = 1;
  const sources = new Map<
    number,
    { read(o: number, l: number): Promise<Uint8Array>; close(): Promise<void> }
  >();
  let nextSource = 1;
  const targets = new Map<number, GeckoSaveTarget>();
  let nextTarget = 1;
  const calls = new Map<number, AbortController>();

  const exportPickerReply = (reply: GeckoPickerReply): unknown => {
    const exportSource = (source: unknown) => {
      if (source instanceof Blob || !source || typeof source !== "object") return source;
      const remote = nextSource++;
      sources.set(remote, source as never);
      return { remote, size: (source as { size: number }).size };
    };
    if (!reply || typeof reply !== "object") return reply;
    if ("files" in reply)
      return { files: reply.files.map((file) => ({ ...file, source: exportSource(file.source) })) };
    if ("directory" in reply)
      return {
        directory: {
          name: reply.directory.name,
          files: reply.directory.files.map((file) => ({
            ...file,
            source: exportSource(file.source),
          })),
        },
      };
    return reply;
  };

  const answer = async (request: GeckoCall, abort: AbortSignal): Promise<unknown> => {
    const [a, b, c] = request.args;
    switch (request.method) {
      case "clipboard-read":
        // Only a paste the user just asked for reads the desktop's clipboard
        // (the engine pastes on Ctrl/Cmd+V, as the page-hosted engine did).
        if (performance.now() > pasteArmedUntil) return "";
        pasteArmedUntil = 0;
        return (await (await import("../../system/clipboard.ts")).readSystemClipboard()) ?? "";
      case "clipboard-write":
        return (await import("../../system/clipboard.ts")).writeSystemClipboardRaw(String(a));
      case "connect": {
        const target = `${String(a)}:${String(b)}`;
        const connectAt = performance.now();
        let socket: GeckoSocket;
        try {
          socket = await controller.connect(
            String(a),
            Number(b),
            c === undefined || c === null ? undefined : Number(c),
          );
        } catch (error) {
          sockDbg(
            "fail",
            target,
            `${String(Math.round(performance.now() - connectAt))}ms`,
            error instanceof Error ? error.message : String(error),
          );
          throw error;
        }
        const sid = nextSocket++;
        const openedAt = performance.now();
        let received = 0;
        sockDbg("open", sid, target, `${String(Math.round(openedAt - connectAt))}ms`);
        sockets.set(sid, socket);
        socket.onData = (bytes) => {
          received += bytes.byteLength;
          if (!isDisposed()) post({ type: "sock", sid, op: "data", bytes }, [bytes.buffer]);
        };
        socket.onClose = (error) => {
          sockets.delete(sid);
          sockDbg("close", sid, target, error ? "error" : "ok", {
            received,
            lifetimeMs: Math.round(performance.now() - openedAt),
          });
          if (!isDisposed()) post({ type: "sock", sid, op: "close", error });
        };
        return sid;
      }
      case "prompt":
        return controller.onPrompt?.(a as never, abort) ?? { ok: false };
      case "picker":
        return exportPickerReply((await controller.onPicker?.(a as never, abort)) ?? null);
      case "picker-read":
        return sources.get(Number(a))?.read(Number(b), Number(c)) ?? new Uint8Array(0);
      case "picker-close": {
        const source = sources.get(Number(a));
        sources.delete(Number(a));
        return source?.close();
      }
      case "save": {
        const target = await controller.onSave?.(a as never, abort);
        if (!target) return null;
        const id = nextTarget++;
        targets.set(id, target);
        return { id, name: target.name };
      }
      case "save-write": {
        const target = targets.get(Number(a));
        targets.delete(Number(a));
        return target?.write(b as Blob);
      }
      case "save-error": {
        const target = targets.get(Number(a));
        targets.delete(Number(a));
        return target?.error(String(b));
      }
      case "profile":
        return profileOp(String(a), request.args.slice(1));
    }
  };

  // Location and title, as the page-hosted engine tracked them.
  const poll = createPollState();
  const zones = () => {
    const z = [...controller.zones()];
    return z.length ? z : ["yore.internal"];
  };
  let lastEngineUrl: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let polling = false;
  let parked = false;
  const reportLocation = (href: string, kind: EngineSurfaceLocationChange) => {
    if (kind === "redirect" || kind === "navigate" || kind === "seed")
      launch.location(fromEngineUrl(href, zones()), kind);
  };
  const tickPoll = async () => {
    if (isDisposed() || stoppedError() || !engineUp || polling || isEvalStalled()) return;
    polling = true;
    try {
      const revision = poll.revision;
      const href = await evalChrome(EVAL_LOCATION);
      if (isDisposed() || stoppedError() || isEvalStalled()) return;
      reportLocation(
        href,
        classifyLocationSample(poll, href, revision) as EngineSurfaceLocationChange,
      );
      const titleRevision = poll.revision;
      const title = await evalChrome(EVAL_TITLE);
      if (
        !isDisposed() &&
        !stoppedError() &&
        !isEvalStalled() &&
        titleRevision === poll.revision &&
        noteTitle(poll, title)
      )
        launch.title(title);
    } catch (error) {
      if (!stoppedError()) dbg("poll failed", error);
    } finally {
      polling = false;
    }
  };
  const stopPoll = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };
  const stopEngine = (detail: string) => {
    if (isDisposed() || stoppedError()) return;
    engineStopped = new Error(`Gecko engine stopped (${detail})`);
    dbg("engine stopped", detail, { pending: commands.size });
    setCanvasTextInputArea(canvas, null);
    failed(engineStopped);
    stopPoll();
    clearInterval(scopeTimer);
    rejectPendingCommands(commands, engineStopped);
    timedOutEvals.clear();
    for (const abort of calls.values()) abort.abort();
    calls.clear();
    launch.status("Error: Gecko engine stopped");
    launch.overlay("Gecko engine stopped. Reload the tab to restart it.");
    launch.stopped?.();
  };
  const startPoll = () => {
    stopPoll();
    if (!parked && !isDisposed() && !stoppedError())
      pollTimer = setInterval(() => void tickPoll(), POLL_MS);
  };

  // The live L3 scope catalogue the engine looks scoped addresses up in.
  const pushScopes = async () => {
    try {
      const { getHostScopes } = await import("../../system/vnet.ts");
      if (!isDisposed()) post({ type: "scopes", scopes: getHostScopes() });
    } catch {
      // The network stack is optional; without it no scope resolves.
    }
  };
  const scopeTimer = setInterval(() => {
    if (!parked) void pushScopes();
  }, 2000);

  /** Until when a clipboard read is the user's paste. */
  let pasteArmedUntil = 0;
  // Where the last right-press was, for the context menu Gecko asks for.
  let menuPoint = { x: 0, y: 0 };
  const owned: Array<() => void> = [];

  const onEvent = (event: GeckoEvent) => {
    switch (event.name) {
      case "location": {
        const kind = classifyLocationChange(poll, event.href) as EngineSurfaceLocationChange;
        dbg("location", event.href, kind);
        reportLocation(event.href, kind);
        break;
      }
      case "new-window":
        launch.newWindow(displayUrlFromEngine(event.url, zones()));
        break;
      case "console":
        launch.console?.(event.level, event.text);
        break;
      case "cursor":
        canvas.cursor(CURSORS[event.cursor] ?? "default");
        break;
      case "ime-state":
        if (event.state.request) ime.handleEngineRequest(event.state.request);
        setCanvasTextInputArea(canvas, {
          editable: event.state.editable,
          composing: event.state.composing,
          caret: event.state.rect
            ? {
                left: event.state.rect.x,
                top: event.state.rect.y,
                width: event.state.rect.width,
                height: event.state.rect.height,
              }
            : null,
        });
        launch.onImeState?.(event.state);
        break;
      case "context-menu": {
        const info = reverseContextMenuInfo(event.info as GeckoContextMenuInfo, zones());
        const engineUrl = (displayUrl: string) =>
          (displayUrl === info.linkUrl ? info.linkEngineUrl : undefined) ||
          (displayUrl === info.imageUrl ? info.imageEngineUrl : undefined) ||
          (displayUrl === info.mediaUrl ? info.mediaEngineUrl : undefined) ||
          (displayUrl === info.pageUrl ? info.pageEngineUrl : undefined) ||
          displayUrl;
        const clipboard = () => import("../../system/clipboard.ts");
        controller.onContextMenu?.(
          { info: info as never, point: menuPoint },
          {
            back: () => {
              session.back();
            },
            forward: () => {
              session.forward();
            },
            reload: () => {
              session.reload();
            },
            selectAll: () => void evalChrome('document.execCommand("selectAll"); ""'),
            copyText: (text) => void clipboard().then((c) => c.writeSystemClipboardRaw(text)),
            cut: () => void evalChrome('document.execCommand("cut"); ""'),
            paste: () =>
              void (async () => {
                const text = (await (await clipboard()).readSystemClipboard()) ?? "";
                if (!text) return;
                const q = JSON.stringify(text);
                await evalChrome(
                  `(function(){var t=${q};var s=document.getSelection();if(!s||!s.rangeCount)return"";var r=s.getRangeAt(0);r.deleteContents();r.insertNode(document.createTextNode(t));return""})()`,
                );
              })(),
            navigate: (displayUrl) => void navigate(engineUrl(displayUrl), "Loading…"),
            newWindow: (displayUrl) => {
              launch.newWindow(displayUrl);
            },
            saveUrl: (displayUrl, options) =>
              void command("save", engineUrl(displayUrl), options).catch((error: unknown) => {
                if (!isDisposed()) void controller.onSaveError?.(errorText(error), signal);
              }),
          },
        );
        break;
      }
    }
  };

  let engineUp = false;
  let quitDone: (() => void) | undefined;
  worker.onmessage = ({ data }: MessageEvent<GeckoSessionMessage>) => {
    if (data.type === "quit-done") return quitDone?.();
    if (isDisposed() || stoppedError()) return;
    if (
      data.type === "audio-resume" ||
      data.type === "audio-close" ||
      data.type === "audio-node" ||
      data.type === "audio-port"
    ) {
      audio.message(data);
      return;
    }
    switch (data.type) {
      case "frame":
        commitCanvasWorkerFrame(canvas);
        break;
      case "overlay-frame":
        if (launch.popupLayer) commitCanvasWorkerFrame(launch.popupLayer);
        break;
      case "ready":
        engineUp = true;
        themeAssetBase = typeof data.themeAssetBase === "string" ? data.themeAssetBase : null;
        capabilities = data.capabilities ?? { dpr: false, ime: false };
        if (capabilities.dpr) syncDpr();
        ready();
        break;
      case "fatal":
        dbg("fatal message", data.text);
        // A boot failure belongs to the start promise: EngineSurface shows
        // its actual cause and disposes this worker in the rejection path.
        routeEngineFailure(engineUp, data.text || "worker failure", failed, stopEngine);
        break;
      case "log":
        console.debug("[gecko]", data.text);
        break;
      case "thread-log":
        console.debug(data.text);
        break;
      case "event":
        onEvent(data.event);
        break;
      case "done": {
        if (timedOutEvals.delete(data.id)) {
          evalStalled = timedOutEvals.size > 0;
          dbg("late eval reply", data.id, { stalled: isEvalStalled() });
        }
        const pending = commands.get(data.id);
        commands.delete(data.id);
        if (pending) clearTimeout(pending.timer);
        dbg("done", data.id, { error: data.error, pending: commands.size });
        if (data.error !== undefined) pending?.reject(new Error(data.error));
        else pending?.resolve(data.value);
        break;
      }
      case "abort":
        calls.get(data.id)?.abort();
        break;
      case "call": {
        const request = data;
        const abort = new AbortController();
        calls.set(request.id, abort);
        answer(request, abort.signal).then(
          (value) => {
            calls.delete(request.id);
            if (!isDisposed()) post({ type: "reply", id: request.id, value });
          },
          (error: unknown) => {
            calls.delete(request.id);
            if (!isDisposed())
              post({
                type: "reply",
                id: request.id,
                error: error instanceof Error ? error.message : String(error),
              });
          },
        );
        break;
      }
      case "sock": {
        const socket = sockets.get(data.sid);
        if (data.op === "send") socket?.send(data.bytes);
        else {
          sockets.delete(data.sid);
          socket?.close();
        }
        break;
      }
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    dbg("session worker error", event.message);
    routeEngineFailure(engineUp, event.message || "worker failure", failed, stopEngine);
  };

  let navigationSeq = 0;
  async function navigate(engineUrl: string, label: string): Promise<void> {
    if (stoppedError()) return;
    const seq = ++navigationSeq;
    lastEngineUrl = engineUrl;
    try {
      await controller.warmGateway?.();
      if (isDisposed() || stoppedError() || seq !== navigationSeq) return;
      noteLoadStarted(poll);
      progress(label);
      await command("load", engineUrl);
      if (isDisposed() || stoppedError() || seq !== navigationSeq) return;
      // An initial Necko load can land on an error page even though a retry
      // succeeds; warm the gateway and reload once.
      const href = await command("eval", EVAL_LOCATION);
      if (isDisposed() || stoppedError() || seq !== navigationSeq) return;
      if (/about:neterror|about:certerror/i.test(href)) {
        dbg("neterror after load, retrying once", href.slice(0, 80));
        await controller.warmGateway?.();
        if (isDisposed() || stoppedError() || seq !== navigationSeq) return;
        await command("load", engineUrl);
      }
      if (isDisposed() || stoppedError() || seq !== navigationSeq) return;
      noteLoadSettled(poll);
      classifyLocationChange(poll, engineUrl);
      launch.status("Done");
      launch.overlay(null);
      if (poll.title) launch.title(poll.title);
      launch.loaded?.();
    } catch (error) {
      if (isDisposed() || stoppedError() || seq !== navigationSeq) return;
      noteLoadSettled(poll);
      const message = error instanceof Error ? error.message : String(error);
      launch.status(`Error: ${message}`);
      launch.overlay(`Error: ${message}`);
    }
  }

  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> =>
    (disposal ??= (async () => {
      disposed = true;
      setCanvasTextInputArea(canvas, null);
      signal.removeEventListener("abort", abortListener);
      stopPoll();
      clearInterval(scopeTimer);
      for (const stop of owned.splice(0)) stop();
      for (const abort of calls.values()) abort.abort();
      calls.clear();
      for (const pending of commands.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Gecko is closed"));
      }
      commands.clear();
      timedOutEvals.clear();
      audio.close();
      for (const socket of sockets.values()) socket.close();
      sockets.clear();
      for (const source of sources.values()) void source.close().catch(() => {});
      sources.clear();
      targets.clear();
      failed(new Error("Gecko session closed"));
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 1000);
        quitDone = () => {
          clearTimeout(deadline);
          resolve();
        };
        post({ type: "quit" });
      });
      worker.terminate();
    })());
  const abortListener = () => void dispose();
  signal.addEventListener("abort", abortListener, { once: true });

  const session: GeckoSession = {
    ownsStatus: true,
    load(options) {
      if (stoppedError()) return;
      const zone = options.zone || requiredItem(zones(), 0);
      void navigate(toEngineUrl(options.url, { zone, pubkey: options.pubkey }), "Loading…");
    },
    reload() {
      if (stoppedError()) return;
      if (lastEngineUrl) void navigate(lastEngineUrl, "Reloading…");
    },
    evaluate: (js) => evalChrome(js),
    queryImeState: () =>
      command("ime-query")
        .then((value) => (value && typeof value === "object" ? (value as GeckoImeState) : null))
        .catch(() => null),
    back() {
      if (stoppedError()) return;
      void evalChrome('history.back(); ""')
        .then(() => tickPoll())
        .catch(() => {});
    },
    forward() {
      if (stoppedError()) return;
      void evalChrome('history.forward(); ""')
        .then(() => tickPoll())
        .catch(() => {});
    },
    park(value) {
      if (stoppedError()) return;
      if (parked === value) return;
      parked = value;
      post({ type: "park", parked });
      if (parked) stopPoll();
      else if (engineUp) {
        startPoll();
        void tickPoll();
      }
    },
    dispose,
  };

  // Input: the canvas's pointer, wheel, keys and inline IME composition reach
  // the engine across the worker boundary; a right press also places the
  // context menu Gecko then asks for. A paste chord arms one clipboard read.
  const ime = createGeckoImeBridge({
    start: () => {
      if (!isDisposed()) post({ type: "ime", action: "start" });
    },
    update: (text, options) => {
      if (!isDisposed()) post({ type: "ime", action: "update", text, options });
    },
    commit: (text) => {
      if (!isDisposed()) post({ type: "ime", action: "commit", text });
    },
    commitAsIs: () => {
      if (!isDisposed()) post({ type: "ime", action: "commit-as-is" });
    },
    cancel: () => {
      if (!isDisposed()) post({ type: "ime", action: "cancel" });
    },
  });
  const syncDpr = () => {
    if (isDisposed() || stoppedError() || !engineUp || !capabilities.dpr) return;
    const nextDpr = readHostDpr(canvas);
    if (nextDpr === dpr) return;
    dpr = nextDpr;
    void command("dpr", nextDpr).catch(() => {});
  };
  const mountedEnv = mountedEnvironmentOf(canvas);
  if (mountedEnv) owned.push(mountedEnv.services.geometry.subscribe(syncDpr));
  canvas.onKeyStroke((key) => {
    ime.noteKey(key);
    if (key.kind === "down") audio.resume();
    if (key.kind === "down" && (key.ctrl || key.meta) && !key.alt && key.key.toLowerCase() === "v")
      pasteArmedUntil = performance.now() + 2000;
  });
  canvas.onTextInput((input) => {
    if (input.type === "text") audio.resume();
    ime.onTextInput(input);
  });
  canvas.onBlur(() => {
    ime.onBlur();
  });
  canvas.onPointer((point) => {
    if (point.phase === "down") audio.resume();
  });
  const stopInput = bindLegacyWorkerInput(canvas, worker, {
    release: "capture",
    wheelDeltaMode: true,
    clickDetail: true,
  });
  owned.push(stopInput);
  canvas.onRightClick((sample) => {
    menuPoint = { x: sample.x, y: sample.y };
    return { type: "prevent-default" };
  });
  canvas.onResize((sample) => {
    if (isDisposed() || sample.id !== canvas.id || !engineUp) return;
    const w = Math.max(1, Math.round(sample.width));
    const h = Math.max(1, Math.round(sample.height));
    const nextDpr = readHostDpr(canvas);
    if (w === width && h === height && (!capabilities.dpr || nextDpr === dpr)) return;
    width = w;
    height = h;
    if (capabilities.dpr) {
      dpr = nextDpr;
      void command("resize", w, h, nextDpr).catch(() => {});
    } else {
      void command("resize", w, h).catch(() => {});
    }
  });
  if (transfer.displayPaced)
    onCanvasWorkerFrameDue(canvas, () => {
      if (!isDisposed()) post({ type: "frame-due" });
    });

  try {
    await pushScopes();
    const boot: Omit<GeckoBoot, "canvas"> = {
      type: "boot",
      width,
      height,
      dpr: backing.dpr,
      displayPaced: transfer.displayPaced,
      wasm: disc.wasm,
      data: disc.data,
      env: engineEnv(),
      software,
      glTrace: readLocalStorage("yore.gecko.glTrace") === "1",
      profile: typeof navigator !== "undefined" && "storage" in navigator ? "opfs" : "host",
      debug: debug(),
      threadDebug: readLocalStorage("yore.gecko.threadDebug") === "1",
      threadFullDebug: readLocalStorage("yore.gecko.threadFullDebug") === "1",
    };
    progress("Starting engine…");
    postCanvasToWorker(worker, transfer, boot, [], popups ? { overlay: popups } : {});
    await started;
    signal.throwIfAborted();
    // The page's form controls, scrollbars and popups in the desktop's look.
    const theme = connectGeckoTheme(
      (value: GeckoTheme) => command("theme", value).catch(() => {}),
      themeAssetBase,
    );
    owned.push(() => {
      theme.dispose();
    });
    await theme.ready.catch(() => {});
    const stopped = stoppedError();
    if (stopped) throw stopped;
    signal.throwIfAborted();
    startPoll();
    canvas.focus();
    void navigate(
      toEngineUrl(first.url, {
        zone: first.zone || requiredItem(zones(), 0),
        pubkey: first.pubkey,
      }),
      "Loading…",
    );
    return session;
  } catch (error) {
    await dispose();
    throw error;
  }
}
