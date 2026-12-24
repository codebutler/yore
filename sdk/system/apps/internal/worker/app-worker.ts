import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
import { propertyAt } from "../../../../std/record.ts";
import { bindAudioAssets } from "../../../../platform/audio-assets.ts";
import { fetchAudioAssets } from "../../../../platform/fetch-audio-assets.ts";
import { bindCompressionHost, hasCompressionHost } from "../../../../platform/compression.ts";
import { streamCompressionHost } from "../../../../platform/stream-compression.ts";
import { bindWasmHost, hasWasmHost } from "../../../../platform/wasm.ts";
import { engineWasmHost } from "../../../../platform/engine-wasm.ts";
import {
  bindModuleWorkerFactory,
  hasModuleWorkerFactory,
} from "../../../../platform/make-worker.ts";
import { setFlagLogSink } from "../../../../platform/perf-debug.ts";
import type { DrawingTarget } from "../../../../platform/drawing/thread.ts";
import { registerCanvasWorkerBinding } from "../../../../platform/canvas-worker-bridge.ts";
import { WORKER_FRAME_PORTS } from "../../../../std/worker-frame-protocol.ts";
import { bindRemoteDrawingClaimer } from "../../../../gui/internal/remote-canvas-targets.ts";
import { shellViewport } from "../../../../platform/viewport.ts";
import { bindAppWorkers } from "./worker-factories.ts";
import { loadAppEntry } from "./app-entry-loader.ts";
import { keysForGrab } from "./keyboard-grab.ts";
import type { KeyboardRegistrationOptions } from "../../../../platform/keyboard.ts";
import { closeAllMenus, menuIsOpen } from "../../../../gui/internal/menu-engine.ts";
// app-worker.ts — the module worker an app's program runs in (#1973 § 2.1).
//
// The page spawns one per worker app (app-worker-client.ts), posts `init`,
// and this module binds the worker-side host seams, imports the app's entry,
// calls `create()` with a proxied `AppFactoryContext` and answers the
// lifecycle RPCs. Every window the app mounts is a `RemoteRoot` here and a
// `ShadowTree` on main; the kernel, the toolkit and `toolkitApp` run
// unchanged on this side.
//
// Liveness is the event loop's (§ 7.5): a `ping` is answered from the
// message handler itself, so a handler, a continuation or a timer that spins
// all fail it alike and an `await` on a slow read never does.

import type { WidgetEventResponse } from "../../../../platform/renderer/types.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../../platform/storage-host.ts";
import { bindMobileHost } from "../../../../platform/mobile.ts";
import { bindLifecycleHost } from "../../../../platform/lifecycle.ts";
import { bindPortableLinkBase } from "../../../../platform/portable-link-base.ts";
import { Box } from "../../../../gui/internal/widgets/box.ts";
import { TOPIC_BEFORE_CLOSE } from "../../../windows/internal/window-system-events.ts";
import { getPreviewRenderer } from "../../../mail/previews.ts";
import { installDesktopArea } from "../../../../platform/desktop-area.ts";
import { UiEnvironment, type UiScheduler } from "../../../../platform/ui-environment.ts";
import { UiKeyboard } from "../../../../platform/ui-keyboard.ts";
import { themePalette } from "../../../../platform/theme-palette.ts";
import { setShortcutPlatform } from "../../../../gui/shortcuts.ts";
import {
  APP_WORKER_DEBUG,
  APP_WORKER_TRACE_DEBUG,
  wallMs,
  type FrameMirror,
  type InitEnvironment,
  type InputRoundTrace,
  type MainMessage,
  type RemoteWidgetCommand,
  type Unsequenced,
  type WindowRef,
  type WorkerMessage,
  type WorkerViewport,
  type WorkerWorkArea,
} from "../../../../gui/internal/app-worker-protocol.ts";
import { RemoteRoot } from "../../../../gui/internal/remote-root.ts";
import {
  attachHostServices,
  type DockFloatHost,
  type UiHostServices,
  type WindowHost,
} from "../../../../gui/internal/host-services.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { WindowDocument } from "../../../../gui/internal/document.ts";
import { windowFrameNode } from "../../../../gui/internal/window-frame/frame-node.ts";
import { YoreError } from "../../../../std/errors.ts";
import {
  getWindowHistory,
  getWindowRevert,
} from "../../../windows/internal/window-policy-state.ts";
import { windowsWorkerTransport } from "../../../windows/internal/transport.ts";
import {
  createSyncBoolRead,
  createSyncRectRead,
  createSyncValueRead,
  decodeSyncRenderResult,
  waitForSyncBoolRead,
  waitForSyncRectRead,
  waitForSyncValueRead,
} from "../../../../gui/internal/app-worker-sync-read.ts";
import { onWindowKeymap, windowKeymap } from "../../../../gui/internal/window-keymap.ts";
import type { Dispose, Rect, RenderResult, WidgetNode } from "../../../../gui/widget-kernel.ts";
import {
  bindFileSystem,
  boundFileSystem,
  type FileSystemHost,
} from "../../../files/internal/files-binding.ts";
import {
  bindCallingContext,
  callContextUntilWait,
  onStranger,
} from "../../../program/internal/calling.ts";
import type { JsonValue } from "../../../../std/json-value.ts";
import { bindAppRuntime } from "../../../apps.ts";
import { setScriptingTellTransport } from "../../../scripting/internal/tell-transport.ts";
import { deliverBridgedProperty, deliverBridgedSignal, installBusBridge } from "../../../bus.ts";
import { installDesktopEnvironment } from "../../../environment/internal/ui-environment.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type {
  AppCatalogMetadata,
  AppFactoryContext,
  AppInstance,
  AppManifest,
  AppModule,
  AppWindowContext,
} from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import { bindWindowMounts } from "../../../windows/mount.ts";
import { createMountedWindowHost } from "../../../windows/internal/mounted-window-host.ts";
import { documentWindowConfig } from "../../../documents/internal/document-window-config.ts";
import { appFolder } from "../app-categories.ts";
import { noteSaving } from "../../../documents/internal/last-save.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import type { AppVfs } from "../../../files/internal/vfs-instance.ts";
import { makeProgram } from "../../../program/internal/program.ts";
import type { FolderName } from "../../../files.ts";
import { deliverWorkerInput } from "./app-worker-input.ts";
import { workerFolders } from "./worker-folders.ts";
import {
  installWorkerServiceProxies,
  type WorkerServiceProxyController,
} from "./worker-service-proxies.ts";
import {
  attachFramePatchMailbox,
  encodeFrameMessage,
  encodeFramePatchBundle,
  publishFramePatch,
  type FramePatchMailbox,
} from "./frame-patch-mailbox.ts";

const scope = self as unknown as {
  postMessage(message: WorkerMessage, transfer?: ArrayBuffer[]): void;
  onmessage: ((event: MessageEvent<MainMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onunhandledrejection: ((event: PromiseRejectionEvent) => void) | null;
};

let seq = 0;
let debug = false;
let traceEnabled = false;
let currentTrace: Omit<InputRoundTrace, "flushAt"> | null = null;
let currentInputRound: number | null = null;
let framePatchMailbox: FramePatchMailbox | null = null;
let frameMailboxDebug = false;
let currentFastWindow: WindowRef | null = null;
let currentFastMessages: Array<{
  seq: number;
  kind: WorkerMessage["kind"];
  bytes: Uint8Array;
}> | null = null;
const FAST_MESSAGE_KINDS = new Set<WorkerMessage["kind"]>([
  "patches",
  "frame",
  "frame-state",
  "keymap",
  "window-chrome",
  "window-intent",
  "command",
]);
const post = (message: Unsequenced<WorkerMessage>, transfer?: ArrayBuffer[]): number => {
  const next = seq + 1;
  const full =
    message.kind === "patches"
      ? {
          ...message,
          seq: next,
          ...(currentTrace ? { trace: { ...currentTrace, flushAt: wallMs() } } : {}),
          ...(currentInputRound !== null ? { inputRound: currentInputRound } : {}),
        }
      : { ...message, seq: next };
  const fastSource =
    currentInputRound !== null &&
    framePatchMailbox &&
    currentFastMessages !== null &&
    FAST_MESSAGE_KINDS.has(full.kind) &&
    "window" in full &&
    full.window === currentFastWindow
      ? full.kind === "patches"
        ? {
            ...full,
            batch: full.batch.map((patch) =>
              patch.type === "dispose-many" ? { ...patch, ids: patch.ids.slice() } : patch,
            ),
          }
        : full
      : null;
  scope.postMessage(full as WorkerMessage, transfer);
  seq = next;
  if (currentInputRound !== null && framePatchMailbox && currentFastMessages !== null) {
    // The normal port gets the patch first. Only transferred disposal arrays
    // needed a copy before the post detached their buffers.
    const encoded = fastSource ? encodeFrameMessage(fastSource as WorkerMessage) : null;
    if (encoded) currentFastMessages.push({ seq: next, kind: full.kind, bytes: encoded });
    else currentFastMessages = null; // a nonvisual or unsafe message intervened
  }
  return next;
};
const publishCompletedInputRound = (round: number, windowRef: WindowRef): void => {
  const messages = currentFastMessages;
  currentFastMessages = null;
  currentFastWindow = null;
  if (!messages?.some((message) => message.kind === "patches") || !framePatchMailbox) return;
  const encoded = encodeFramePatchBundle(messages.map((message) => message.bytes));
  if (!encoded) return;
  const first = checkedInvariant(messages[0], "required messages[0]").seq;
  const lastMessage = messages.at(-1);
  if (!lastMessage) return;
  const last = lastMessage.seq;
  const published = publishFramePatch(framePatchMailbox, first, last, round, windowRef, encoded);
  if (frameMailboxDebug)
    console.log(
      "[apps-mailbox] worker bundle",
      round,
      first,
      last,
      messages.map((m) => m.kind),
      published,
    );
};
const dbg = (...values: unknown[]): void => {
  if (debug) console.log("[apps-worker]", wallMs().toFixed(1), ...values);
};

// ── Service calls to main ─────────────────────────────────────────────

const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let nextDrawingClaimId = 0;
const pendingDrawingClaims = new Map<
  number,
  { resolve(target: DrawingTarget): void; reject(error: Error): void }
>();

function call<T = unknown>(service: string, method: string, args: readonly unknown[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = post({ kind: "call", service, method, args });
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
  });
}

// ── Windows ───────────────────────────────────────────────────────────

interface RemoteWindow {
  readonly ref: WindowRef;
  readonly window: Window;
  readonly root: RemoteRoot;
  readonly beforeClose: Set<() => void>;
  readonly singleton: boolean;
  readonly instanceKey: string | number | null;
  onClose: ((win: Window) => void | Promise<void>) | null;
  mounted: boolean;
}

const windows = new Map<WindowRef, RemoteWindow>();
const overlays = new Map<WindowRef, RemoteRoot>();
let nextOverlayRef = 0;
let frontmost: WindowRef | null = null;
/** What this worker's windows give their widgets (`bindSeams` builds it):
 *  widget state over the mirrored storage map. */
let hostServices: UiHostServices = Object.freeze({});
let workerEnvironment: UiEnvironment | null = null;
let workerKeyboard: UiKeyboard | null = null;
let workerViewport: WorkerViewport = { width: 1280, height: 800, scale: 1 };
let workerWorkArea: WorkerWorkArea | null = null;
/** Whether a canvas drawn in a worker keeps its own frame clock (main's
 *  `selfPacedCanvases`, sent with the viewport). */
let workerSelfPacedCanvases = false;
let workerColorScheme: "light" | "dark" = "light";
let workerReducedMotion = false;
const viewportListeners = new Set<() => void>();
const preferencesListeners = new Set<() => void>();
let nextVfsWatchId = 0;
const vfsWatches = new Map<number, (event: unknown) => void>();
let serviceProxies: WorkerServiceProxyController | null = null;
let mirroredStorage: Map<string, string> | null = null;
let releaseDesktopEnv: (() => void) | null = null;
let releaseDesktopArea: (() => void) | null = null;
let releaseShellViewport: (() => void) | null = null;
let releaseBusBridge: (() => void) | null = null;
let releaseLifecycleHost: (() => void) | null = null;
let releaseLinkBase: (() => void) | null = null;
let pageHidden = false;
const pageHideListeners = new Set<() => void>();
const visibilityListeners = new Set<(hidden: boolean) => void>();
let releaseWindowMounts: (() => void) | null = null;
let releaseWasmHost: (() => void) | null = null;
let releaseModuleWorkerFactory: (() => Promise<void>) | null = null;
let releaseWrenBindings: (() => void | Promise<void>) | null = null;
let procAbort = new AbortController();
const procTeardowns = new Set<() => unknown>();
const procIntervals = new Set<ReturnType<typeof setInterval>>();
const procTimeouts = new Set<ReturnType<typeof setTimeout>>();

function syncCommand(
  windowRef: WindowRef,
  command: RemoteWidgetCommand,
  initialBytes = 64 * 1024,
): RenderResult {
  if (typeof SharedArrayBuffer !== "function") return { type: "none" };
  let sync = createSyncValueRead(initialBytes);
  post({ kind: "command", window: windowRef, command, sync });
  let outcome = waitForSyncValueRead(sync);
  if (outcome.status === "retry") {
    sync = createSyncValueRead(outcome.requiredBytes);
    post({ kind: "sync-read-retry", retryId: outcome.retryId, sync });
    outcome = waitForSyncValueRead(sync);
  }
  return decodeSyncRenderResult(outcome);
}

function syncFrameRead(windowRef: WindowRef): Rect | null {
  if (typeof SharedArrayBuffer !== "function") return null;
  const sync = createSyncRectRead();
  post({ kind: "frame", window: windowRef, command: { type: "read-frame" }, sync });
  const result = waitForSyncRectRead(sync);
  return result.type === "rect" ? result.rect : null;
}

function createNestedWorkerFactory(useBlobShim: boolean): (url: string | URL) => Worker {
  return (url) => {
    if (!useBlobShim) return new Worker(url, { type: "module" });
    const boot = `import ${JSON.stringify(String(url))};`;
    const blobUrl = URL.createObjectURL(new Blob([boot], { type: "text/javascript" }));
    const worker = new Worker(blobUrl, { type: "module" });
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
    }, 10000);
    return worker;
  };
}

const EMPTY_FRAME_MIRROR: FrameMirror = Object.freeze({
  state: Object.freeze({
    visible: true,
    minimized: false,
    active: false,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    notResponding: false,
    offDesktop: false,
    carried: null,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
  }),
  revision: 0,
  frame: null,
});

function windowRefOf(win: Window | null | undefined): WindowRef | null {
  if (!win) return null;
  for (const remote of windows.values()) if (remote.window === win) return remote.ref;
  return null;
}

function remoteRootFor(ref: WindowRef): RemoteRoot | undefined {
  return windows.get(ref)?.root ?? overlays.get(ref);
}

function createWorkerScheduler(): UiScheduler {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const raf =
    typeof (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame === "function"
      ? (globalThis as unknown as {
          requestAnimationFrame(cb: (t: number) => void): number;
          cancelAnimationFrame(id: number): void;
        })
      : null;
  return {
    now: () => performance.now(),
    microtask(callback) {
      let active = true;
      queueMicrotask(() => {
        if (active) callback();
      });
      return () => {
        active = false;
      };
    },
    frame(callback) {
      if (raf) {
        let active = true;
        const id = raf.requestAnimationFrame((time) => {
          if (active) callback(time);
        });
        return () => {
          if (!active) return;
          active = false;
          raf.cancelAnimationFrame(id);
        };
      }
      let active = true;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (active) callback(performance.now());
      }, 16);
      timers.add(timer);
      return () => {
        if (!active) return;
        active = false;
        timers.delete(timer);
        clearTimeout(timer);
      };
    },
    delay(milliseconds, callback) {
      let active = true;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (active) callback();
      }, milliseconds);
      timers.add(timer);
      return () => {
        if (!active) return;
        active = false;
        timers.delete(timer);
        clearTimeout(timer);
      };
    },
  };
}

function createWorkerEnvironment(
  environment: InitEnvironment,
  context: AppFactoryContext,
): UiEnvironment {
  workerViewport = { ...environment.viewport };
  workerWorkArea = environment.workArea ? { ...environment.workArea } : null;
  workerColorScheme = environment.colorScheme;
  workerReducedMotion = environment.reducedMotion;
  const kb = new UiKeyboard();
  workerKeyboard = kb;
  let nextGrabId = 0;
  const activeGrabs: Array<{
    readonly id: number;
    readonly name: string;
    readonly keys?: KeyboardRegistrationOptions["keys"];
  }> = [];
  let lastGrabSignature = "";
  const syncGrab = (): void => {
    if (activeGrabs.length === 0) {
      if (lastGrabSignature !== "") {
        lastGrabSignature = "";
        post({ kind: "keyboard-grab", active: false });
      }
      return;
    }
    const claims = activeGrabs.map((grab) => keysForGrab(grab.name, grab.keys));
    const keys = claims.includes("all") ? "all" : [...new Set(claims.flat())].sort();
    const signature = keys === "all" ? keys : keys.join("\0");
    if (signature === lastGrabSignature) return;
    lastGrabSignature = signature;
    post({ kind: "keyboard-grab", active: true, keys });
  };
  const trackGrab = (
    name: string,
    dispose: () => void,
    keys?: KeyboardRegistrationOptions["keys"],
  ): (() => void) => {
    const id = ++nextGrabId;
    activeGrabs.push({ id, name, ...(keys ? { keys } : {}) });
    syncGrab();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const idx = activeGrabs.findIndex((entry) => entry.id === id);
      if (idx >= 0) activeGrabs.splice(idx, 1);
      syncGrab();
      dispose();
    };
  };
  const keyboardPort = Object.freeze({
    push: (
      name: string,
      handler: Parameters<UiKeyboard["push"]>[1],
      opts?: Parameters<UiKeyboard["push"]>[2],
    ) => trackGrab(name, kb.push(name, handler, opts), opts?.keys),
    pushRoute: (
      name: string,
      factory: Parameters<UiKeyboard["pushRoute"]>[1],
      opts?: Parameters<UiKeyboard["pushRoute"]>[2],
    ) => trackGrab(name, kb.pushRoute(name, factory, opts), opts?.keys),
  });
  const env = new UiEnvironment(
    {
      geometry: {
        read: () => ({ ...workerViewport }),
        subscribe: (listener) => {
          viewportListeners.add(listener);
          return () => {
            viewportListeners.delete(listener);
          };
        },
      },
      preferences: {
        read: () => ({
          palette: themePalette(workerColorScheme),
          colorScheme: workerColorScheme,
          reducedMotion: workerReducedMotion,
        }),
        subscribe: (listener) => {
          preferencesListeners.add(listener);
          return () => {
            preferencesListeners.delete(listener);
          };
        },
      },
      scheduler: createWorkerScheduler(),
      selfPacedCanvases: () => workerSelfPacedCanvases,
      longLines: environment.longLines,
      keyboard: keyboardPort,
      assets: {
        read: async (path: string, signal?: AbortSignal): Promise<Uint8Array> => {
          signal?.throwIfAborted();
          const result = await call<Uint8Array>("assets", "read", [path]);
          signal?.throwIfAborted();
          return result instanceof Uint8Array ? result : new Uint8Array(result as ArrayBufferLike);
        },
      },
      fonts: { ready: async () => {} },
      links: {
        open: (href: string) => {
          void context.urls.openHttp(href);
        },
      },
    },
    (rootNode: WidgetNode, owner: UiEnvironment) => {
      const ref = -++nextOverlayRef;
      post({
        kind: "overlay-mount",
        overlay: ref,
        rootKind: rootNode.kind,
        contentId: rootNode.id,
      });
      const root = new RemoteRoot(rootNode, {
        overlay: true,
        window: ref,
        environment: owner,
        hostServices,
        post,
        mirror: EMPTY_FRAME_MIRROR,
        measure: (command) => {
          const sync = createSyncRectRead();
          post({ kind: "command", window: ref, command, sync });
          return waitForSyncRectRead(sync);
        },
        syncCommand: (command, initialBytes) => syncCommand(ref, command, initialBytes),
      });
      overlays.set(ref, root);
      root.attach();
      root.flush();
      let closed = false;
      const teardown = (): void => {
        if (closed) return;
        closed = true;
        overlays.delete(ref);
        root.dispose();
        post({ kind: "overlay-dispose", overlay: ref });
      };
      return {
        flush: () => {
          if (!closed) root.flush();
        },
        unmount: teardown,
        // The widget's own cleanups release what it took (a popover's Escape),
        // and unmounting is one of them.
        dispose: () => {
          try {
            rootNode.dispose();
          } finally {
            teardown();
          }
        },
      };
    },
    () => {
      kb.dispose();
      if (workerKeyboard === kb) workerKeyboard = null;
      viewportListeners.clear();
      preferencesListeners.clear();
    },
  );
  attachHostServices(env, hostServices);
  return env;
}

async function mountWorkerWindow(
  appId: string,
  manifest: WindowManifest,
  existingWin?: Window,
): Promise<Window> {
  if (!existingWin && manifest.app !== appId)
    throw new Error(`Window app ${manifest.app} does not match ${appId}`);
  // Only values cross: the callables and the toolkit objects stay here.
  const windowDoc = manifest.document instanceof WindowDocument ? manifest.document : null;
  const docCfgInput: DocumentCfg | null =
    manifest.document && !(manifest.document instanceof WindowDocument) ? manifest.document : null;
  const prebuiltWin =
    existingWin ??
    (windowDoc
      ? new Window({
          frame: {
            name: manifest.title,
            label: manifest.label,
            noResize: manifest.noResize,
            noMaximize: manifest.noMaximize,
            noMinimize: manifest.noMinimize,
            noClose: manifest.noClose,
            utility: manifest.utility,
            compact: manifest.compact,
            minimized: manifest.minimized,
          },
          document: windowDoc,
        })
      : null);
  const shownDoc = windowDoc && prebuiltWin ? documentWindowConfig(prebuiltWin) : {};
  const chromeCfg: DocumentCfg | null = docCfgInput ?? shownDoc.document ?? null;
  const effectiveInstanceKey = manifest.instanceKey ?? shownDoc.instanceKey;
  const plain: Record<string, unknown> = { ...manifest };
  if (existingWin) plain.app = appId;
  for (const key of ["setup", "onClose", "body", "sheet", "document"])
    Reflect.deleteProperty(plain, key);
  if (effectiveInstanceKey !== undefined) plain.instanceKey = effectiveInstanceKey;
  if (windowDoc && prebuiltWin && manifest.label === undefined) plain.label = prebuiltWin.label();
  if (manifest.sheet instanceof Window) {
    const sheetRef = windowRefOf(manifest.sheet);
    if (sheetRef !== null) plain.sheetRef = sheetRef;
  }
  if (chromeCfg != null) {
    if (!serviceProxies)
      throw new Error(`Document windows are not supported in an app worker yet (${appId})`);
    plain.document = serviceProxies.serializeDocumentCfg(chromeCfg);
  }
  const { setup, onClose } = manifest;
  const reply = await call<{ ref: WindowRef; mirror: FrameMirror; fresh: boolean }>(
    "windows",
    "mount",
    [plain, { hadOnClose: typeof onClose === "function", hasDocument: chromeCfg != null }],
  );
  const existing = windows.get(reply.ref);
  if (existing && !reply.fresh && !existingWin) {
    if (prebuiltWin && prebuiltWin !== existing.window) prebuiltWin.dispose();
    return existing.window;
  }
  const win =
    prebuiltWin ??
    new Window({
      frame: {
        name: manifest.title,
        label: manifest.label,
        noResize: manifest.noResize,
        noMaximize: manifest.noMaximize,
        noMinimize: manifest.noMinimize,
        noClose: manifest.noClose,
        utility: manifest.utility,
        compact: manifest.compact,
        minimized: manifest.minimized,
      },
    });
  const root = new RemoteRoot(win, {
    window: reply.ref,
    environment: workerEnvironment ?? undefined,
    hostServices,
    post,
    mirror: reply.mirror,
    measure: (command) => {
      const sync = createSyncRectRead();
      post({ kind: "command", window: reply.ref, command, sync });
      return waitForSyncRectRead(sync);
    },
    syncCommand: (command, initialBytes) => syncCommand(reply.ref, command, initialBytes),
    syncFrameRead: () => syncFrameRead(reply.ref),
  });
  const remote: RemoteWindow = {
    ref: reply.ref,
    window: win,
    root,
    beforeClose: new Set(),
    singleton: manifest.singleton === true,
    instanceKey: effectiveInstanceKey ?? null,
    onClose: onClose ?? null,
    mounted: true,
  };
  windows.set(reply.ref, remote);
  if (chromeCfg) noteSaving(win, chromeCfg);
  root.attach();
  windowSystem(win).configure({
    app: appId,
    ...(effectiveInstanceKey !== undefined ? { instanceKey: effectiveInstanceKey } : {}),
  });
  // Sync history/revert installed on a WindowDocument window before its ref existed.
  const preHistory = getWindowHistory(win);
  if (preHistory) windowsWorkerTransport()?.setWindowHistory(win, preHistory);
  const preRevert = getWindowRevert(win);
  if (preRevert) windowsWorkerTransport()?.setWindowRevert(win, preRevert);
  const declare = (chords: readonly string[]) =>
    post({ kind: "keymap", window: reply.ref, chords });
  onWindowKeymap(win, declare);
  if (windowKeymap(win).length) declare(windowKeymap(win));
  win.own(() => {
    windows.delete(reply.ref);
    root.dispose();
  });
  await setup?.(win);
  const explicitInitialFocus = existingWin ? windowSystem(existingWin).initialFocusTarget() : null;
  if (explicitInitialFocus) explicitInitialFocus.focus();
  root.flush();
  return win;
}

function remoteWindowContext(appId: string): AppWindowContext {
  const byWindow = (win: Window): RemoteWindow => {
    for (const remote of windows.values()) if (remote.window === win) return remote;
    throw new Error(`Window is not one of ${appId}'s`);
  };
  const context: AppWindowContext = {
    mount: (manifest: WindowManifest) => mountWorkerWindow(appId, manifest),
    windows: () => [...windows.values()].filter((w) => w.mounted).map((w) => w.window),
    frontmost: () => (frontmost === null ? null : (windows.get(frontmost)?.window ?? null)),
    show: (win) => {
      const remote = byWindow(win);
      remote.root.flush();
      void call("windows", "show", [remote.ref]);
    },
    hide: (win) => void call("windows", "hide", [byWindow(win).ref]),
    close: (win) => call<boolean>("windows", "close", [byWindow(win).ref]),
    onBeforeClose: (win, callback): Dispose => {
      const remote = byWindow(win);
      remote.beforeClose.add(callback);
      if (remote.beforeClose.size === 1) void call("windows", "onBeforeClose", [remote.ref]);
      return () => {
        remote.beforeClose.delete(callback);
        if (remote.beforeClose.size === 0) void call("windows", "offBeforeClose", [remote.ref]);
      };
    },
  };
  return Object.freeze(context);
}

// ── The factory context ───────────────────────────────────────────────

/** A capability this cut has not proxied fails naming itself, never silently
 *  (the host contract; #1973 § 13 lists what is left). */
function unavailable(what: string): Error {
  return new Error(`${what} is not available in an app worker yet (#1973)`);
}

function serializeVfsArgs(args: readonly unknown[]): unknown[] {
  return args.map((arg) => {
    if (!arg || typeof arg !== "object" || Array.isArray(arg) || !("window" in arg)) return arg;
    const candidate = (arg as { window?: unknown }).window;
    if (!(candidate instanceof Window)) return arg;
    let ref: WindowRef | null = null;
    for (const remote of windows.values()) {
      if (remote.window === candidate) {
        ref = remote.ref;
        break;
      }
    }
    const copy: Record<string, unknown> = { ...(arg as Record<string, unknown>) };
    Reflect.deleteProperty(copy, "window");
    if (ref !== null) copy.__yoreWindowRef = ref;
    return copy;
  });
}

function remoteContext(appId: string, environment: InitEnvironment): AppFactoryContext {
  const vfs = Object.create(null) as Record<string, (...args: unknown[]) => unknown>;
  for (const method of environment.vfsMethods) {
    vfs[method] =
      method === "watch"
        ? (path: unknown, handler: unknown) => {
            const watchId = ++nextVfsWatchId;
            if (typeof handler === "function") {
              vfsWatches.set(watchId, handler as (event: unknown) => void);
            }
            void call("vfs", "watch", [watchId, path]).catch(() => undefined);
            return {
              cancel: () => {
                if (!vfsWatches.delete(watchId)) return;
                void call("vfs", "unwatch", [watchId]).catch(() => undefined);
              },
            };
          }
        : (...args: unknown[]) => call("vfs", method, serializeVfsArgs(args));
  }
  // The named folders and mount-writability predicates are synchronous:
  // answered here without returning a truthy Promise for a boolean/path.
  const folders = workerFolders(environment);
  vfs.folder = (name) => folders.folder(name as FolderName);
  vfs.appDataFolder = (id) => folders.appDataFolder(id as string);
  vfs.appDataRoot = () => folders.appDataRoot();
  const syncVfsBool = (
    method: "isWritablePath" | "isSharedPath" | "isEjectable",
    rawPath: unknown,
  ): boolean => {
    const path = typeof rawPath === "string" ? rawPath : "";
    if (!path) return false;
    if (typeof SharedArrayBuffer === "function") {
      try {
        const sync = createSyncBoolRead();
        post({ kind: "sync-vfs-bool", method, path, sync });
        return waitForSyncBoolRead(sync);
      } catch {
        /* Fall back to local prefix policy if SAB wait is unavailable. */
      }
    }
    if (method === "isSharedPath" || method === "isEjectable") return false;
    try {
      const homeDir = folders.folder("home");
      const trashDir = folders.folder("trash");
      return (
        path === homeDir ||
        path.startsWith(`${homeDir}/`) ||
        path === trashDir ||
        path.startsWith(`${trashDir}/`)
      );
    } catch {
      return false;
    }
  };
  vfs.isWritablePath = (path) => syncVfsBool("isWritablePath", path);
  vfs.isSharedPath = (path) => syncVfsBool("isSharedPath", path);
  vfs.isEjectable = (path) => syncVfsBool("isEjectable", path);
  return Object.freeze({
    appId,
    // The app as a program; its end is the page's quit of this app. The
    // worker has no manifest label, so its title is the app id.
    program: makeProgram({
      title: appId,
      path: "",
      app: appId,
      end: () => {
        void call("apps", "quitApp", [appId]).catch((error: unknown) => {
          console.error("[app-worker] Program.end quit failed:", appId, error);
        });
      },
    }),
    windows: remoteWindowContext(appId),
    vfs: Object.freeze(vfs) as unknown as AppVfs,
    catalog: Object.freeze({
      list: (): readonly AppCatalogMetadata[] => environment.appsCatalog,
    }),
    content: Object.freeze({
      readText: (path: string) => call<string>("content", "readText", [path]),
    }),
    urls: Object.freeze({
      openHttp: (url: string) =>
        call<Awaited<ReturnType<AppFactoryContext["urls"]["openHttp"]>>>("urls", "openHttp", [url]),
    }),
    lifecycle: Object.freeze({
      onSuspend: (callback: () => void): (() => void) => {
        const onVis = (hidden: boolean) => {
          if (hidden) callback();
        };
        pageHideListeners.add(callback);
        visibilityListeners.add(onVis);
        return () => {
          pageHideListeners.delete(callback);
          visibilityListeners.delete(onVis);
        };
      },
    }),
  });
}

// ── Host seams the app's imports reach ────────────────────────────────

function bindSeams(environment: InitEnvironment, context: AppFactoryContext): void {
  const local = new Map<string, string>(environment.storage);
  mirroredStorage = local;
  const memory = (store: Map<string, string>, mirror: boolean): KeyValueStorage => ({
    get: (key) => store.get(key) ?? null,
    set: (key, value) => {
      store.set(key, value);
      if (mirror) void call("storage", "set", [key, value]);
    },
    delete: (key) => {
      store.delete(key);
      if (mirror) void call("storage", "delete", [key]);
    },
    clear: () => {
      store.clear();
      if (mirror) void call("storage", "clear", []);
    },
    entries: (prefix) =>
      [...store].filter(([key]) => prefix === undefined || key.startsWith(prefix)),
  });
  const mirrored = memory(local, true);
  bindStorageHost({
    local: mirrored,
    session: memory(new Map(), false),
    onLocalChange: () => {
      throw unavailable("storage.onLocalChange");
    },
  });
  // Bridge the system bus across main ↔ worker BEFORE installing service
  // proxies or importing the app so top-level `property()` declarations
  // inherit main's live values and all signal/property traffic crosses transparently.
  releaseBusBridge = installBusBridge({
    initialProperties: environment.busProperties,
    emit: (topic, payload) => {
      post({ kind: "bus-emit", topic, payload });
    },
    setProperty: (topic, value) => {
      post({ kind: "bus-set-property", topic, value });
    },
    subscribeSignal: (topic) => {
      post({ kind: "bus-sub", kindOf: "signal", topic, active: true });
    },
    unsubscribeSignal: (topic) => {
      post({ kind: "bus-sub", kindOf: "signal", topic, active: false });
    },
    subscribeProperty: (topic) => {
      post({ kind: "bus-sub", kindOf: "property", topic, active: true });
    },
    unsubscribeProperty: (topic) => {
      post({ kind: "bus-sub", kindOf: "property", topic, active: false });
    },
    trackProperty: (topic) => {
      post({ kind: "bus-sub", kindOf: "property", topic, active: true });
    },
  });
  if (environment.linkBase !== null) releaseLinkBase = bindPortableLinkBase(environment.linkBase);
  releaseLifecycleHost = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    isPageHidden: () => pageHidden,
    onPageHide: (cb) => {
      pageHideListeners.add(cb);
      return () => {
        pageHideListeners.delete(cb);
      };
    },
    onVisibilityChange: (cb) => {
      visibilityListeners.add(cb);
      return () => {
        visibilityListeners.delete(cb);
      };
    },
  });
  const windowRefForNode = (node: WidgetNode): { ref: WindowRef; flush: () => void } | null => {
    const root = node._root;
    if (!(root instanceof RemoteRoot)) return null;
    return {
      ref: root.window,
      flush: () => {
        root.flush();
      },
    };
  };
  const syncAudioRead = (
    method: "now" | "spectrum" | "waveform",
    capacity: number,
  ): Uint8Array | null => {
    if (typeof SharedArrayBuffer !== "function") return null;
    try {
      const sync = createSyncValueRead(capacity);
      post({ kind: "sync-audio", method, sync });
      const outcome = waitForSyncValueRead(sync);
      return outcome.status === "ok" ? outcome.bytes : null;
    } catch {
      return null;
    }
  };
  const syncAudio = {
    now: (): number => {
      const bytes = syncAudioRead("now", 64);
      if (!bytes || bytes.byteLength < 8) return 0;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return view.getFloat64(0, true);
    },
    spectrum: (): number[] => {
      const bytes = syncAudioRead("spectrum", 128);
      return bytes ? [...bytes] : Array.from({ length: 64 }, () => 0);
    },
    waveform: (): number[] => {
      const bytes = syncAudioRead("waveform", 2048);
      return bytes ? [...bytes] : Array.from({ length: 2048 }, () => 128);
    },
  };
  serviceProxies = installWorkerServiceProxies({
    environment,
    call,
    windowRefOf,
    windowByRef: (ref) => windows.get(ref)?.window ?? null,
    frontmostWindow: () => context.windows.frontmost(),
    windowRefForNode,
    syncAudio,
    unavailable,
  });
  bindRemoteDrawingClaimer(
    (info) =>
      new Promise<DrawingTarget>((resolve, reject) => {
        const claimId = ++nextDrawingClaimId;
        pendingDrawingClaims.set(claimId, { resolve, reject });
        // Ensure any queued patches creating the Canvas shadow node reach main first.
        for (const remote of windows.values()) remote.root.flush();
        post({
          kind: "claim-drawing-target",
          claimId,
          window: info.window,
          id: info.id,
          width: info.width,
          height: info.height,
        });
      }),
  );
  setFlagLogSink((flag, prefix, values) => {
    if (flag === "yore.wrench.frameDebug") {
      post({ kind: "debug-log", prefix, values: values.map((v) => String(v)) });
    }
  });
  // Widgets keep their state (a split's width, a dock's arrangement) in the
  // same mirrored map, under the keys they use on the desktop, read files
  // (`Image.file`, `FileList`, `FolderList`) through the process VFS, and open
  // PDF sessions through main's PDF engine when bound.
  const pdf = serviceProxies.pdfEngine;
  const workerBaseWindowHost = createMountedWindowHost({
    defaultApp: context.appId,
    logPrefix: "[app-worker]",
  });
  const workerWindowHost: WindowHost = {
    ...workerBaseWindowHost,
    async customizeToolbar(win) {
      await (
        await import("../../../windows/internal/toolbar-customize-sheet.ts")
      ).customizeToolbar(win);
    },
    async showAbout(win) {
      await (await import("../../../windows/internal/about-sheet.ts")).showAbout(win);
    },
    async prompt(win, request) {
      return (await import("../../../dialog.ts")).promptDialog(request.message, {
        title: request.title,
        defaultValue: request.defaultValue,
        okLabel: request.okLabel,
        parent: win,
      });
    },
  };
  let floatHostPromise: Promise<Pick<DockFloatHost, "open" | "close">> | null = null;
  const loadFloatHost = () =>
    (floatHostPromise ??= import("../../../windows/toolkit-app.ts").then((m) => m.floatDockPanel));
  const workerDockFloat: DockFloatHost = {
    available: () => true,
    async open(request) {
      return (await loadFloatHost()).open(request);
    },
    close(win) {
      void loadFloatHost()
        .then((host) => {
          host.close(win);
        })
        .catch(() => undefined);
    },
  };
  hostServices = Object.freeze({
    windows: workerWindowHost,
    dockFloat: workerDockFloat,
    widgetState: Object.freeze({
      read: (key: string) => mirrored.get(key),
      write: (key: string, value: string | null) => {
        if (value === null) mirrored.delete(key);
        else mirrored.set(key, value);
      },
    }),
    files: Object.freeze({
      // By the bound file system, which knows what is closed to a program.
      fileUrl: (path: string) => boundFileSystem().readURL(path),
      listFolder: async (path: string) => {
        const rows = (await boundFileSystem().list(path)) as ReadonlyArray<{
          readonly name: string;
          readonly type?: string;
        }>;
        return rows.map((entry) => ({
          name: entry.name,
          ...(entry.type !== undefined ? { type: entry.type } : {}),
        }));
      },
      folder: (name: string) => context.vfs.folder(name as FolderName),
    }),
    // A Preview's views cross to main like Mail's own (mail/previews.ts).
    previews: Object.freeze({
      mount: async (slot: Box, letter: string) =>
        (await import("../../../mail/previews.ts")).mountLetterPreview(slot, letter),
    }),
    ...(pdf
      ? {
          sessions: Object.freeze({
            engine: () => null,
            webContent: () => null,
            pdf: () => pdf,
          }),
        }
      : {}),
  });
  workerEnvironment = createWorkerEnvironment(environment, context);
  releaseDesktopEnv = installDesktopEnvironment(workerEnvironment);
  releaseShellViewport?.();
  releaseShellViewport = shellViewport.install({
    read: () => ({ width: workerViewport.width, height: workerViewport.height }),
    scrollY: () => 0,
    subscribe: (listener) => {
      viewportListeners.add(listener);
      return () => {
        viewportListeners.delete(listener);
      };
    },
  });
  releaseWindowMounts = bindWindowMounts({
    mountWindow: (manifest) => context.windows.mount(manifest),
    mountExistingWindow: (built, manifest) => mountWorkerWindow(context.appId, manifest, built),
    getInstanceWindow: (id, key) => {
      if (id !== context.appId) return null;
      for (const remote of windows.values()) {
        if (remote.mounted && remote.instanceKey === (key ?? null)) return remote.window;
      }
      return null;
    },
    getSingletonWindow: (id) => {
      if (id !== context.appId) return null;
      for (const remote of windows.values()) {
        if (remote.mounted && remote.singleton) return remote.window;
      }
      return null;
    },
    clearInstanceCache: () => {},
    getAllInstanceWindows: (id) => {
      if (id !== context.appId) return [];
      return [...windows.values()]
        .filter((remote) => remote.mounted && remote.instanceKey !== null)
        .map((remote) => remote.window);
    },
    dispose: () => {},
  });
  bindMobileHost({
    initializeShell: () => environment.mobile,
    coarsePointer: () => environment.touch,
  });
  setShortcutPlatform(environment.shortcutPlatform, environment.browserTab);
  const vfs = context.vfs as unknown as Record<string, unknown>;
  // A program that runs here is known here alone: main sees the app, and is
  // told of the first one from elsewhere.
  bindCallingContext(callContextUntilWait());
  onStranger(() => {
    post({ kind: "stranger" });
  });
  bindFileSystem(
    new Proxy({} as FileSystemHost, {
      get: (_target, name) => {
        if (typeof name !== "string") return undefined;
        if (name === "invalidate") return () => {};
        return vfs[name];
      },
    }),
  );
  bindAppRuntime(remoteAppRuntime(context, environment));
  setScriptingTellTransport((id, verb, args, opts) =>
    call<JsonValue>("scripting", "tell", [id, verb, args, opts]),
  );
}

/** The methods of the app runtime a worker reaches as calls to main. */
const APP_RUNTIME_CALLS: ReadonlySet<string> = new Set([
  "quitApp",
  "killApp",
  "retireApp",
  "openApp",
  "toggleAppVisibility",
  "startApp",
  "stopApp",
]);

/** `sdk/system/apps.ts`'s runtime, for a program in a worker: the calls above
 *  are RPCs; the synchronous reads about the app's OWN windows are answered
 *  from the window mirror (their public types are kept); every other member
 *  throws, naming itself, instead of handing back a Promise where a value is
 *  expected. */
function remoteAppRuntime(context: AppFactoryContext, environment: InitEnvironment): AppRuntime {
  const own = (id: unknown, member: string): void => {
    if (id !== context.appId)
      throw new Error(`${member}(${String(id)}) is not available in an app worker: only its own`);
  };
  const appsRecord = Object.create(null) as Record<string, AppManifest>;
  for (const meta of environment.appsCatalog) {
    appsRecord[meta.id] = Object.freeze({
      label: meta.label,
      kind: meta.kind,
      ...(meta.category !== undefined ? { category: meta.category } : {}),
      ...(meta.icon !== undefined ? { icon: meta.icon } : {}),
      ...(meta.description !== undefined ? { description: meta.description } : {}),
      ...(meta.help !== undefined ? { help: meta.help } : {}),
      ...(meta.scheme !== undefined ? { scheme: meta.scheme } : {}),
      ...(meta.schemes !== undefined ? { schemes: meta.schemes } : {}),
      ...(meta.installedPath !== undefined ? { installedPath: meta.installedPath } : {}),
      ...(meta.scriptClass !== undefined ? { scriptClass: meta.scriptClass } : {}),
      ...(meta.mailKinds !== undefined ? { mailKinds: meta.mailKinds } : {}),
      ...(meta.verbs !== undefined ? { verbs: meta.verbs } : {}),
      ...(meta.events !== undefined ? { events: meta.events } : {}),
      ...(meta.dynamic ? { _dynamic: true } : {}),
      ...(meta.shipped ? { shipped: true } : {}),
      module: () => Promise.reject(unavailable(`APPS.${meta.id}.module`)),
    }) as AppManifest;
  }
  const apps = Object.freeze(appsRecord);
  const mirrored: Record<string, (...args: unknown[]) => unknown> = {
    captureProcessScope: () => null,
    appFolder: (category) => appFolder(typeof category === "string" ? category : ""),
    getProc: (id) => {
      const procId = typeof id === "string" && id ? id : context.appId;
      return {
        id: procId,
        get signal() {
          return procAbort.signal;
        },
        setInterval(fn: () => void, ms: number) {
          const tid = setInterval(() => {
            if (!procAbort.signal.aborted) fn();
          }, ms);
          procIntervals.add(tid);
          return tid;
        },
        clearInterval(tid: ReturnType<typeof setInterval>) {
          clearInterval(tid);
          procIntervals.delete(tid);
        },
        setTimeout(fn: () => void, ms: number) {
          const tid = setTimeout(() => {
            procTimeouts.delete(tid);
            if (!procAbort.signal.aborted) fn();
          }, ms);
          procTimeouts.add(tid);
          return tid;
        },
        clearTimeout(tid: ReturnType<typeof setTimeout>) {
          clearTimeout(tid);
          procTimeouts.delete(tid);
        },
        scheduleFrame(fn: (now: number) => void) {
          const sched = workerEnvironment?.services.scheduler;
          if (sched) return sched.frame(fn);
          const tid = setTimeout(() => {
            procTimeouts.delete(tid);
            if (!procAbort.signal.aborted) fn(performance.now());
          }, 16);
          procTimeouts.add(tid);
          return () => {
            clearTimeout(tid);
            procTimeouts.delete(tid);
          };
        },
        registerTeardown(fn: () => unknown) {
          procTeardowns.add(fn);
          return () => procTeardowns.delete(fn);
        },
        keepAlive() {
          return () => {};
        },
        isKept: () => false,
        ending: () => null,
      };
    },
    appWindows: (id) => {
      own(id, "appWindows");
      return context.windows.windows();
    },
    isAppWindowVisible: (id) => {
      own(id, "isAppWindowVisible");
      return context.windows.windows().some((w) => !w.isMinimized());
    },
    isAppActive: (id) => {
      own(id, "isAppActive");
      return context.windows.windows().some((w) => !w.isMinimized());
    },
    eligibleSaverIds: () => [...environment.eligibleSavers],
    appsByKind: (kind) =>
      environment.appsCatalog.filter((entry) => entry.kind === kind).map((entry) => entry.id),
    appsByCategory: (category) =>
      environment.appsCatalog
        .filter((entry) => entry.category === category)
        .map((entry) => entry.id),
  };
  const refuse = (name: string) => {
    throw unavailable(`apps.${name}`);
  };
  return new Proxy({} as AppRuntime, {
    get: (_target, name) => {
      if (typeof name !== "string") return undefined;
      if (name === "APPS") return apps;
      if (APP_RUNTIME_CALLS.has(name)) return (...args: unknown[]) => call("apps", name, args);
      const read = propertyAt(mirrored, name);
      if (read) return read;
      return () => refuse(name);
    },
  });
}

// ── Messages ──────────────────────────────────────────────────────────

let instance: AppInstance | null = null;
const activeRpcAborts = new Map<number, AbortController>();
let releaseAppWorkers: (() => Promise<void>) | null = null;
let releaseAppAudioAssets: (() => void) | null = null;
let releaseAppCompression: (() => void) | null = null;

async function releaseAppServices(): Promise<void> {
  try {
    procAbort.abort();
    for (const controller of activeRpcAborts.values()) controller.abort();
    activeRpcAborts.clear();
    for (const tid of procIntervals) clearInterval(tid);
    procIntervals.clear();
    for (const tid of procTimeouts) clearTimeout(tid);
    procTimeouts.clear();
    const teardowns = [...procTeardowns];
    procTeardowns.clear();
    await Promise.allSettled(teardowns.map((fn) => Promise.resolve().then(() => fn())));
    if (workerEnvironment) await workerEnvironment.retirement.settled().catch(() => undefined);
    await releaseWrenBindings?.();
    releaseWrenBindings = null;
    await releaseAppWorkers?.();
    await releaseModuleWorkerFactory?.();
    releaseModuleWorkerFactory = null;
  } finally {
    procAbort = new AbortController();
    for (const overlay of overlays.values()) overlay.dispose();
    overlays.clear();
    releaseWasmHost?.();
    releaseWasmHost = null;
    releaseShellViewport?.();
    releaseShellViewport = null;
    releaseDesktopEnv?.();
    releaseDesktopEnv = null;
    releaseWindowMounts?.();
    releaseWindowMounts = null;
    releaseDesktopArea?.();
    releaseDesktopArea = null;
    vfsWatches.clear();
    workerEnvironment?.dispose();
    workerEnvironment = null;
    serviceProxies?.release();
    serviceProxies = null;
    releaseBusBridge?.();
    releaseBusBridge = null;
    releaseLifecycleHost?.();
    releaseLifecycleHost = null;
    releaseLinkBase?.();
    releaseLinkBase = null;
    pageHideListeners.clear();
    visibilityListeners.clear();
    mirroredStorage = null;
    releaseAppAudioAssets?.();
    releaseAppCompression?.();
  }
}

async function releaseServicesAfterFailure(error: unknown): Promise<never> {
  try {
    await releaseAppServices();
  } catch (retirement) {
    throw new AggregateError([error, retirement], "App and nested worker teardown failed");
  }
  throw error;
}

function resolveAbortArgs(args: readonly unknown[]): {
  readonly resolved: unknown[];
  readonly cleanup: () => void;
} {
  const ownedIds: number[] = [];
  const resolved = args.map((arg) => {
    if (
      arg &&
      typeof arg === "object" &&
      !Array.isArray(arg) &&
      "__yoreAbortId" in arg &&
      typeof (arg as { __yoreAbortId?: unknown }).__yoreAbortId === "number"
    ) {
      const abortId = (arg as { __yoreAbortId: number }).__yoreAbortId;
      const controller = new AbortController();
      activeRpcAborts.set(abortId, controller);
      ownedIds.push(abortId);
      return controller.signal;
    }
    return arg;
  });
  return {
    resolved,
    cleanup: () => {
      for (const id of ownedIds) activeRpcAborts.delete(id);
    },
  };
}

/** A failure's message, and the code that says what kind it is. */
function failureParts(error: unknown): { error: string; errorCode?: string } {
  const { message, code } = (error ?? {}) as { message?: unknown; code?: unknown };
  return {
    error: String(message ?? error),
    ...(typeof code === "string" ? { errorCode: code } : {}),
  };
}

// A failure crosses to main as its parts, so main rebuilds an error that
// still tells a cancel (`code: "CANCELLED"`, an `AbortError`) from a failure
// and shows the user its message, not its stack (launch-failure.ts).
function postRpcError(to: number, error: unknown): void {
  const errorName =
    error instanceof Error && error.name !== "Error" && error.name !== "YoreError"
      ? error.name
      : undefined;
  const errorStack = error instanceof Error ? error.stack : undefined;
  post({
    kind: "reply",
    to,
    ...failureParts(error),
    ...(errorName !== undefined ? { errorName } : {}),
    ...(errorStack !== undefined ? { errorStack } : {}),
  });
}

async function handleWrenService(method: string, args: readonly unknown[]): Promise<unknown> {
  if (!instance) throw new Error("app worker has no instance yet");
  const service = (instance as { wrenService?: unknown }).wrenService;
  if (!service || typeof service !== "object")
    throw new YoreError("app instance publishes no wrenService", "UNKNOWN_APP");
  const target = (service as Record<string, unknown>)[method];
  if (typeof target !== "function")
    throw new YoreError(`app wrenService has no ${method}`, "UNKNOWN_APP");
  const { resolved, cleanup } = resolveAbortArgs(args);
  try {
    return await (target as (...a: unknown[]) => unknown).apply(service, resolved);
  } finally {
    cleanup();
    for (const remote of windows.values()) remote.root.flush();
    for (const overlay of overlays.values()) overlay.flush();
  }
}

async function handleRpc(method: string, args: readonly unknown[]): Promise<unknown> {
  if (!instance) throw new Error("app worker has no instance yet");
  let result: unknown;
  try {
    const target = (instance as unknown as Record<string, unknown>)[method];
    if (typeof target !== "function") throw new Error(`app instance has no ${method}`);
    const resolvedArgs = [...args];
    if (
      method === "openUrl" &&
      resolvedArgs[0] &&
      typeof resolvedArgs[0] === "object" &&
      "__yoreUrl" in resolvedArgs[0] &&
      typeof (resolvedArgs[0] as { __yoreUrl?: unknown }).__yoreUrl === "string"
    ) {
      resolvedArgs[0] = new URL((resolvedArgs[0] as { __yoreUrl: string }).__yoreUrl);
    }
    result = await (target as (...a: unknown[]) => unknown).apply(instance, resolvedArgs);
  } catch (error) {
    if (method === "onQuit") return releaseServicesAfterFailure(error);
    throw error;
  }
  // App teardown owns every nested service thread, including work which a
  // view failed to retire. The outer host awaits this RPC before termination.
  if (method === "onQuit") await releaseAppServices();
  return result;
}

async function handleInit(message: Extract<MainMessage, { kind: "init" }>): Promise<void> {
  frameMailboxDebug = message.environment.storage.some(
    ([key, value]) => key === "yore.apps.frameMailboxDebug" && value === "1",
  );
  debug = message.environment.storage.some(
    ([key, value]) => key === APP_WORKER_DEBUG && value === "1",
  );
  traceEnabled = message.environment.storage.some(
    ([key, value]) => key === APP_WORKER_TRACE_DEBUG && value === "1",
  );
  const context = remoteContext(message.app, message.environment);
  bindSeams(message.environment, context);
  if (!hasCompressionHost()) releaseAppCompression = bindCompressionHost(streamCompressionHost);
  if (!hasWasmHost()) releaseWasmHost = bindWasmHost(engineWasmHost);
  releaseAppAudioAssets = bindAudioAssets(fetchAudioAssets);
  const createWorker = createNestedWorkerFactory(
    message.environment.useBlobModuleWorkerShim === true,
  );
  if (!hasModuleWorkerFactory()) {
    releaseModuleWorkerFactory = bindModuleWorkerFactory(createWorker);
  }
  releaseAppWorkers = bindAppWorkers(createWorker);
  if (message.environment.wrenBootstrapUrl) {
    const wrenBoot = (await loadAppEntry(message.environment.wrenBootstrapUrl)) as {
      bootstrap?: (createWorker: (url: string | URL) => Worker) => () => void | Promise<void>;
    };
    if (typeof wrenBoot.bootstrap === "function") {
      releaseWrenBindings = wrenBoot.bootstrap(createWorker);
    }
  }
  const started = performance.now();
  const module = (await loadAppEntry(message.entry)) as AppModule;
  // Install the mirrored DesktopArea AFTER importing the app module so it
  // supersedes any module-load registration (such as windows/internal/index.ts,
  // whose local workingArea() is 0×0 in an isolated worker).
  releaseDesktopArea?.();
  releaseDesktopArea = installDesktopArea({
    workArea: () =>
      workerWorkArea ?? {
        left: 0,
        top: 0,
        width: workerViewport.width,
        height: workerViewport.height,
      },
    normalFrame: () => null,
  });
  dbg("imported", message.entry, `${(performance.now() - started).toFixed(1)}ms`);
  if (typeof module.create !== "function")
    throw new Error(`${message.app}'s entry exports no create()`);
  instance = module.create(context);
  const methods = Object.keys(instance).filter(
    (name) => typeof (instance as Record<string, unknown>)[name] === "function",
  );
  const rawWrenService = (instance as { wrenService?: unknown }).wrenService;
  const wrenServiceMethods =
    rawWrenService && typeof rawWrenService === "object"
      ? Object.keys(rawWrenService).filter(
          (name) => typeof (rawWrenService as Record<string, unknown>)[name] === "function",
        )
      : [];
  post({
    kind: "created",
    to: message.seq,
    methods,
    ...(wrenServiceMethods.length ? { wrenServiceMethods } : {}),
  });
}

function handleMessage(message: MainMessage): void {
  switch (message.kind) {
    case "ping":
      post({ kind: "pong", to: message.seq });
      return;
    case "init":
      void handleInit(message)
        .catch((error: unknown) => releaseServicesAfterFailure(error))
        .catch((error: unknown) => {
          postRpcError(message.seq, error);
        });
      return;
    case "frame-mailbox":
      framePatchMailbox = attachFramePatchMailbox(message.buffer);
      return;
    case "rpc": {
      const started = wallMs();
      void Promise.resolve()
        .then(() => handleRpc(message.method, message.args))
        .then(
          (result) => {
            // A lifecycle method's value stays here when it cannot cross (a
            // show() resolves to the built view, closures included).
            try {
              post({ kind: "reply", to: message.seq, result });
            } catch {
              post({ kind: "reply", to: message.seq });
            }
            post({ kind: "ack", handled: message.seq, ran: [started, wallMs()] });
          },
          (error: unknown) => {
            postRpcError(message.seq, error);
          },
        );
      return;
    }
    case "wren-service": {
      const started = wallMs();
      void Promise.resolve()
        .then(() => handleWrenService(message.method, message.args))
        .then(
          (result) => {
            post({ kind: "reply", to: message.seq, result });
            post({ kind: "ack", handled: message.seq, ran: [started, wallMs()] });
          },
          (error: unknown) => {
            postRpcError(message.seq, error);
          },
        );
      return;
    }
    case "describe-widget":
      post({
        kind: "reply",
        to: message.seq,
        result: remoteRootFor(message.window)?.describeWidget(message.id) ?? null,
      });
      return;
    case "rpc-abort": {
      const controller = activeRpcAborts.get(message.abortId);
      activeRpcAborts.delete(message.abortId);
      controller?.abort();
      return;
    }
    case "window-disposed": {
      const remote = windows.get(message.window);
      if (!remote) return;
      remote.mounted = false;
      if (remote.window.lifecycle !== "disposed") remote.window.dispose();
      else {
        windows.delete(message.window);
        remote.root.dispose();
      }
      return;
    }
    case "reply": {
      const waiting = pending.get(message.to);
      if (!waiting) return;
      pending.delete(message.to);
      if (message.error !== undefined)
        waiting.reject(
          message.errorCode === undefined
            ? new Error(message.error)
            : Object.assign(new Error(message.error), { code: message.errorCode }),
        );
      else waiting.resolve(message.result);
      return;
    }
    case "drawing-target-claimed": {
      const claim = pendingDrawingClaims.get(message.claimId);
      if (!claim) return;
      pendingDrawingClaims.delete(message.claimId);
      if (!message.ok) {
        claim.reject(new Error(message.error));
        return;
      }
      if (message.target.type === "canvas-worker-transfer") {
        const raw = message as unknown as {
          readonly canvas?: unknown;
          readonly [WORKER_FRAME_PORTS]?: { readonly canvas?: MessagePort };
        };
        const surface = raw.canvas;
        const framePort = raw[WORKER_FRAME_PORTS]?.canvas;
        if (surface !== undefined) {
          registerCanvasWorkerBinding(message.target, {
            surface,
            transferables: [surface as Transferable],
            ...(framePort ? { framePort } : {}),
          });
        }
      }
      claim.resolve(message.target);
      return;
    }
    case "events": {
      const targetRoot = remoteRootFor(message.window);
      const started = wallMs();
      let response: WidgetEventResponse = { type: "ignored" };
      currentTrace =
        traceEnabled && message.trace
          ? { round: message.seq, ...message.trace, workerAt: started }
          : null;
      currentInputRound = message.seq;
      currentFastWindow = message.window;
      currentFastMessages = [];
      let flushStarted = wallMs();
      try {
        if (targetRoot)
          for (const { event, route, keyHoldId } of message.events)
            response = deliverWorkerInput(
              () => targetRoot.deliverEvent(event, route, keyHoldId),
              (error) => {
                console.warn("[apps-worker] input handler aborted", error);
              },
            );
        else
          for (const { keyHoldId } of message.events) {
            if (keyHoldId !== undefined) {
              post({
                kind: "key-hold-answer",
                window: message.window,
                holdId: keyHoldId,
                verdict: "default",
              });
            }
          }
        flushStarted = wallMs();
        targetRoot?.flush();
        for (const remote of windows.values()) remote.root.flush();
        for (const overlay of overlays.values()) overlay.flush();
      } finally {
        currentTrace = null;
        currentInputRound = null;
      }
      publishCompletedInputRound(message.seq, message.window);
      post({
        kind: "ack",
        handled: message.seq,
        ran: [started, wallMs()],
        response,
        flushMs: wallMs() - flushStarted,
      });
      return;
    }
    case "window-key": {
      const remote = windows.get(message.window);
      const started = wallMs();
      let response: WidgetEventResponse = { type: "ignored" };
      currentInputRound = message.seq;
      currentFastWindow = message.window;
      currentFastMessages = [];
      let flushStarted = wallMs();
      try {
        if (remote)
          response = deliverWorkerInput(
            () => remote.root.deliverWindowKey(message.sample),
            (error) => {
              console.warn("[apps-worker] window key handler aborted", error);
            },
          );
        flushStarted = wallMs();
        remote?.root.flush();
      } finally {
        currentInputRound = null;
      }
      publishCompletedInputRound(message.seq, message.window);
      post({
        kind: "ack",
        handled: message.seq,
        ran: [started, wallMs()],
        response,
        flushMs: wallMs() - flushStarted,
      });
      return;
    }
    case "run-command": {
      const remote = windows.get(message.window);
      const started = wallMs();
      const response = deliverWorkerInput(
        () => (remote?.root.runCommand(message.path) ? { type: "consume" } : { type: "ignored" }),
        (error) => {
          console.warn("[apps-worker] command handler aborted", error);
        },
      );
      remote?.root.flush();
      post({ kind: "ack", handled: message.seq, ran: [started, wallMs()], response });
      return;
    }
    case "menu-open":
    case "menu-pick": {
      const remote = windows.get(message.window);
      const started = wallMs();
      const response = deliverWorkerInput(
        () =>
          remote?.root.menuEvent(message.kind, message.token)
            ? { type: "consume" }
            : { type: "ignored" },
        (error) => {
          console.warn("[apps-worker] menu handler aborted", error);
        },
      );
      remote?.root.flush();
      post({ kind: "ack", handled: message.seq, ran: [started, wallMs()], response });
      return;
    }
    case "palette-search-needed": {
      const remote = windows.get(message.window);
      deliverWorkerInput(
        () =>
          remote?.root.paletteSearchNeeded(message.searchId)
            ? { type: "consume" }
            : { type: "ignored" },
        (error) => {
          console.warn("[apps-worker] palette search needed handler aborted", error);
        },
      );
      remote?.root.flush();
      return;
    }
    case "palette-search-pick": {
      const remote = windows.get(message.window);
      deliverWorkerInput(
        () =>
          remote?.root.paletteSearchPick(message.searchId, message.itemId)
            ? { type: "consume" }
            : { type: "ignored" },
        (error) => {
          console.warn("[apps-worker] palette search pick handler aborted", error);
        },
      );
      remote?.root.flush();
      return;
    }
    case "control":
      remoteRootFor(message.window)?.applyControl(message.changes, message.revision);
      return;
    case "toolbar-state":
      windows.get(message.window)?.root.applyToolbarState(message.state);
      return;
    case "frame-state":
      windows.get(message.window)?.root.applyFrameMirror(message.mirror);
      return;
    case "frame-event": {
      const remote = windows.get(message.window);
      if (!remote) return;
      const frame = windowFrameNode(remote.window);
      frame._dispatch({ type: "window-frame", id: frame.id, event: message.event }, "bubble");
      return;
    }
    case "windows":
      for (const remote of windows.values()) remote.mounted = message.windows.includes(remote.ref);
      frontmost = message.frontmost;
      return;
    case "window-close": {
      const remote = windows.get(message.window);
      void remote?.onClose?.(remote.window);
      return;
    }
    case "before-close": {
      const remote = windows.get(message.window);
      if (remote) {
        for (const callback of Array.from(remote.beforeClose)) callback();
        deliverBridgedSignal(TOPIC_BEFORE_CLOSE, remote.window);
        windowSystem(remote.window).fireUnload();
      }
      return;
    }
    case "viewport":
      workerViewport = { ...message.viewport };
      workerWorkArea = message.workArea ? { ...message.workArea } : null;
      workerSelfPacedCanvases = message.selfPacedCanvases;
      for (const listener of Array.from(viewportListeners)) listener();
      return;
    case "preferences":
      workerColorScheme = message.colorScheme;
      workerReducedMotion = message.reducedMotion;
      for (const listener of Array.from(preferencesListeners)) listener();
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "painter-event":
      serviceProxies?.handlePainterEvent(message);
      return;
    case "mesh-event":
      serviceProxies?.handleMeshEvent(message.meshId, message.event, message.message);
      for (const remote of windows.values()) remote.root.flush();
      return;
    case "pdf-password":
      serviceProxies?.handlePdfPassword(message.requestId, message.retry);
      return;
    case "vfs-watch-event":
      vfsWatches.get(message.watchId)?.(message.event);
      for (const remote of windows.values()) remote.root.flush();
      return;
    case "document-open":
      serviceProxies?.handleDocumentOpen(message.openId, message.path);
      return;
    case "keyboard-event": {
      const kb = workerKeyboard;
      const started = wallMs();
      const expired = message.until !== undefined && started > message.until;
      // A menu that has closed by then did its work: only the app was slow.
      const late = expired && workerEnvironment !== null && menuIsOpen(workerEnvironment);
      try {
        // Too late for this key is too late for the menu: the keys behind it
        // would act on a row the user had already moved from.
        if (late && workerEnvironment) closeAllMenus(workerEnvironment);
        else if (kb && !expired)
          deliverWorkerInput(
            () => {
              kb.dispatch({
                ...message.sample,
                preventDefault() {},
                stopPropagation() {},
                consume() {},
              });
              return { type: "ignored" };
            },
            (error) => {
              console.warn("[apps-worker] overlay key handler aborted", error);
            },
          );
        for (const remote of windows.values()) remote.root.flush();
        for (const overlay of overlays.values()) overlay.flush();
      } finally {
        // Main waits for this: a menu that answers no key is closed there.
        post({
          kind: "ack",
          handled: message.seq,
          ran: [started, wallMs()],
          ...(late ? { late } : {}),
        });
      }
      return;
    }
    case "close-menus":
      if (workerEnvironment) closeAllMenus(workerEnvironment);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "speech-event":
      serviceProxies?.handleSpeechEvent(message.handle, message.event, message.error);
      return;
    case "screensaver-state":
      serviceProxies?.updateScreensaverState(message.state);
      return;
    case "bus-signal":
      if (message.topic === "vnet:state") serviceProxies?.updateVnetStatus(message.payload);
      deliverBridgedSignal(message.topic, message.payload);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "bus-property":
      deliverBridgedProperty(message.topic, message.value);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "storage-change":
      if (mirroredStorage) {
        if (message.key === null) {
          mirroredStorage.clear();
          if (message.entries) {
            for (const [k, v] of message.entries) mirroredStorage.set(k, v);
          }
        } else if (message.value === null) {
          mirroredStorage.delete(message.key);
        } else {
          mirroredStorage.set(message.key, message.value);
        }
        if (
          message.key === null ||
          message.key === "yore.monospaceFont" ||
          message.key === "yore.codeFont" ||
          message.key === "yore.monospaceFontSize" ||
          message.key === "yore.codeFontSize"
        ) {
          serviceProxies?.syncTypographyFromStorage();
        }
      }
      return;
    case "vnet-state":
      serviceProxies?.updateVnetState(message.state);
      return;
    case "yorenet-state":
      serviceProxies?.updateYorenetRelayCount(message.relayCount);
      return;
    case "remote-desktop-state":
      serviceProxies?.updateRemoteDesktopState(message.state);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "web-request-log":
      serviceProxies?.handleWebRequestLog(message.snapshot, message.entry, message.notify);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "lifecycle-event":
      if (message.event === "page-hide") {
        for (const fn of Array.from(pageHideListeners)) fn();
      } else {
        pageHidden = Boolean(message.hidden);
        for (const fn of Array.from(visibilityListeners)) fn(pageHidden);
      }
      return;
    case "notify-action":
      serviceProxies?.handleNotifyAction(message.id, message.label);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "tray-event":
      serviceProxies?.handleTrayEvent(message.id, message.event, message.sample);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "identity":
      serviceProxies?.updateIdentity(message.identity);
      return;
    case "mail-peers":
      serviceProxies?.updateMailPeers(message.peers);
      return;
    case "room-proof":
      serviceProxies?.handleRoomProof(message.roomId, message.peerId, message.proof);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "room-event":
      serviceProxies?.handleRoomEvent(message.roomId, message.event, message.peerId);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "room-message":
      serviceProxies?.handleRoomMessage(
        message.roomId,
        message.channel,
        message.binary,
        message.from,
        message.data,
        message.meta,
      );
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "mail-preview-mount": {
      overlays.get(message.ref)?.dispose();
      overlays.delete(message.ref);
      const renderer = getPreviewRenderer(message.previewKind);
      if (!renderer) return;
      try {
        const widget = renderer(message.envelope);
        const wrapper = new Box().child(widget);
        const root = new RemoteRoot(wrapper, {
          overlay: true,
          window: message.ref,
          environment: workerEnvironment ?? undefined,
          hostServices,
          post,
          mirror: EMPTY_FRAME_MIRROR,
          measure: (command) => {
            const sync = createSyncRectRead();
            post({ kind: "command", window: message.ref, command, sync });
            return waitForSyncRectRead(sync);
          },
          syncCommand: (command, initialBytes) => syncCommand(message.ref, command, initialBytes),
        });
        overlays.set(message.ref, root);
        root.attach();
        root.flush();
      } catch (error) {
        console.warn("[app-worker] mail preview render failed:", message.previewKind, error);
      }
      return;
    }
    case "mail-preview-unmount":
      overlays.get(message.ref)?.dispose();
      overlays.delete(message.ref);
      return;
    case "code-editor-history": {
      const target = windows.get(message.window)?.root ?? overlays.get(message.window);
      target?.applyCodeEditorHistory(message.id, message.state);
      return;
    }
    case "document-callback": {
      const proxies = serviceProxies;
      if (!proxies) {
        post({
          kind: "document-callback-reply",
          requestId: message.requestId,
          error: "app worker service proxies are not active",
        });
        return;
      }
      void proxies.handleDocumentCallback(message.callback).then(
        (result) => {
          for (const remote of windows.values()) remote.root.flush();
          for (const overlay of overlays.values()) overlay.flush();
          post({ kind: "document-callback-reply", requestId: message.requestId, result });
        },
        (error: unknown) => {
          post({
            kind: "document-callback-reply",
            requestId: message.requestId,
            ...failureParts(error),
          });
        },
      );
      return;
    }
    case "code-editor-collab-update":
      serviceProxies?.handleCodeEditorCollabUpdate(message.id, message.update);
      for (const remote of windows.values()) remote.root.flush();
      for (const overlay of overlays.values()) overlay.flush();
      return;
    case "code-editor-collab-awareness":
      serviceProxies?.handleCodeEditorCollabAwareness(
        message.id,
        message.cursor,
        message.yoreSelections,
      );
      return;
    case "ack":
      for (const remote of windows.values()) remote.root.acked(message.handled);
      for (const overlay of overlays.values()) overlay.acked(message.handled);
      return;
    case "result":
      for (const remote of windows.values()) remote.root.deliverResult(message.to, message.result);
      for (const overlay of overlays.values()) overlay.deliverResult(message.to, message.result);
      return;
    case "rich-text-task-result": {
      const outcome = message.ok
        ? ({ ok: true, value: message.value } as const)
        : ({ ok: false, error: message.error } as const);
      for (const remote of windows.values())
        remote.root.deliverRichTextTaskResult(message.to, outcome);
      for (const overlay of overlays.values())
        overlay.deliverRichTextTaskResult(message.to, outcome);
      return;
    }
    case "focus-owner":
      windows.get(message.window)?.root.applyFocusOwner(message.id);
      return;
  }
}

scope.onmessage = ({ data }) => {
  try {
    handleMessage(data);
  } catch (error) {
    post({
      kind: "fault",
      message: String((error as { stack?: unknown } | null | undefined)?.stack ?? error),
    });
  }
};
scope.onerror = (event) => {
  post({
    kind: "fault",
    message: String(
      // oxlint-disable-next-line typescript/no-base-to-string -- Preserve worker fault reporting for non-Error stack values.
      (event.error as { stack?: unknown } | null | undefined)?.stack ?? event.message,
    ),
  });
};
scope.onunhandledrejection = (event) => {
  post({
    kind: "fault",
    message: String(
      (event.reason as { stack?: unknown } | null | undefined)?.stack ?? event.reason,
    ),
  });
};
