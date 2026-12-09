import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
import { propertyAt } from "../../../../std/record.ts";
import { bindAudioAssets } from "../../../../platform/audio-assets.ts";
import { fetchAudioAssets } from "../../../../platform/fetch-audio-assets.ts";
import { bindCompressionHost, hasCompressionHost } from "../../../../platform/compression.ts";
import { streamCompressionHost } from "../../../../platform/stream-compression.ts";
import { bindAppWorkers } from "./worker-factories.ts";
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
import { setShortcutPlatform } from "../../../../gui/shortcuts.ts";
import {
  APP_WORKER_DEBUG,
  APP_WORKER_TRACE_DEBUG,
  wallMs,
  type FrameMirror,
  type InitEnvironment,
  type InputRoundTrace,
  type MainMessage,
  type Unsequenced,
  type WindowRef,
  type WorkerMessage,
} from "../../../../gui/internal/app-worker-protocol.ts";
import { RemoteRoot } from "../../../../gui/internal/remote-root.ts";
import type { UiHostServices } from "../../../../gui/internal/host-services.ts";
import { Window } from "../../../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../../../gui/internal/window-frame/frame-node.ts";
import {
  createSyncRectRead,
  waitForSyncRectRead,
} from "../../../../gui/internal/app-worker-sync-read.ts";
import { onWindowKeymap, windowKeymap } from "../../../../gui/internal/window-keymap.ts";
import type { Dispose } from "../../../../gui/widget-kernel.ts";
import { bindFileSystem, type FileSystemHost } from "../../../files/internal/files-binding.ts";
import type { JsonValue } from "../../../../std/json-value.ts";
import { bindAppRuntime } from "../../../apps.ts";
import { setScriptingTellTransport } from "../../../scripting/internal/tell-transport.ts";
import { markBusUnavailable } from "../../../bus.ts";
import type { AppRuntime } from "../app-runtime.ts";
import type {
  AppFactoryContext,
  AppInstance,
  AppModule,
  AppWindowContext,
} from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { AppVfs } from "../../../files/internal/vfs-instance.ts";
import { makeProgram } from "../../../program/internal/program.ts";
import type { FolderName } from "../../../files.ts";
import { deliverWorkerInput } from "./app-worker-input.ts";
import { workerFolders } from "./worker-folders.ts";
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
  onClose: ((win: Window) => void | Promise<void>) | null;
  mounted: boolean;
}

const windows = new Map<WindowRef, RemoteWindow>();
let frontmost: WindowRef | null = null;
/** What this worker's windows give their widgets (`bindSeams` builds it):
 *  widget state over the mirrored storage map, and nothing else yet. */
let hostServices: UiHostServices = Object.freeze({});

function remoteWindowContext(appId: string): AppWindowContext {
  const byWindow = (win: Window): RemoteWindow => {
    for (const remote of windows.values()) if (remote.window === win) return remote;
    throw new Error(`Window is not one of ${appId}'s`);
  };
  const context: AppWindowContext = {
    async mount(manifest: WindowManifest) {
      if (manifest.app !== appId)
        throw new Error(`Window app ${manifest.app} does not match ${appId}`);
      // A document window's chrome (a DocumentCfg or a document kind's
      // WindowDocument) is not proxied to a worker: refuse it, never drop it.
      if (manifest.document != null)
        throw new Error(`Document windows are not supported in an app worker yet (${appId})`);
      // Only values cross: the callables and the toolkit objects stay here.
      const plain: Record<string, unknown> = { ...manifest };
      for (const key of ["setup", "onClose", "body", "sheet", "document"])
        Reflect.deleteProperty(plain, key);
      const { setup, onClose } = manifest;
      const reply = await call<{ ref: WindowRef; mirror: FrameMirror; fresh: boolean }>(
        "windows",
        "mount",
        [plain, { hadOnClose: typeof onClose === "function" }],
      );
      const existing = windows.get(reply.ref);
      if (existing && !reply.fresh) return existing.window;
      const win = new Window({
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
        hostServices,
        post,
        mirror: reply.mirror,
        measure: (command) => {
          const sync = createSyncRectRead();
          post({ kind: "command", window: reply.ref, command, sync });
          return waitForSyncRectRead(sync);
        },
      });
      const remote: RemoteWindow = {
        ref: reply.ref,
        window: win,
        root,
        beforeClose: new Set(),
        onClose: onClose ?? null,
        mounted: true,
      };
      windows.set(reply.ref, remote);
      root.attach();
      const declare = (chords: readonly string[]) =>
        post({ kind: "keymap", window: reply.ref, chords });
      onWindowKeymap(win, declare);
      if (windowKeymap(win).length) declare(windowKeymap(win));
      win.own(() => {
        windows.delete(reply.ref);
        root.dispose();
      });
      await setup?.(win);
      root.flush();
      return win;
    },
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

function remoteContext(appId: string, environment: InitEnvironment): AppFactoryContext {
  const vfs = Object.create(null) as Record<string, (...args: unknown[]) => unknown>;
  for (const method of environment.vfsMethods) {
    vfs[method] =
      method === "watch"
        ? () => {
            throw new Error("files.watch is not available in an app worker yet");
          }
        : (...args: unknown[]) => call("vfs", method, args);
  }
  // The named folders are synchronous: answered here from the page's table,
  // never as a call (which would hand the app a Promise for a path).
  const folders = workerFolders(environment);
  vfs.folder = (name) => folders.folder(name as FolderName);
  vfs.appDataFolder = (id) => folders.appDataFolder(id as string);
  vfs.appDataRoot = () => folders.appDataRoot();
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
      list: (): never => {
        throw unavailable("catalog.list");
      },
    }),
    content: Object.freeze({
      readText: (path: string) => call<string>("content", "readText", [path]),
    }),
    urls: Object.freeze({
      openHttp: (url: string) =>
        call<Awaited<ReturnType<AppFactoryContext["urls"]["openHttp"]>>>("urls", "openHttp", [url]),
    }),
    lifecycle: Object.freeze({
      onSuspend: (): never => {
        throw unavailable("lifecycle.onSuspend");
      },
    }),
  });
}

// ── Host seams the app's imports reach ────────────────────────────────

function bindSeams(environment: InitEnvironment, context: AppFactoryContext): void {
  const local = new Map<string, string>(environment.storage);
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
  // Widgets keep their state (a split's width, a dock's arrangement) in the
  // same mirrored map, under the keys they use on the desktop. Windows,
  // files, floating panels and engines are not offered in a worker yet.
  hostServices = Object.freeze({
    widgetState: Object.freeze({
      read: (key: string) => mirrored.get(key),
      write: (key: string, value: string | null) => {
        if (value === null) mirrored.delete(key);
        else mirrored.set(key, value);
      },
    }),
  });
  // The bus would be a private Map here that crosses to nothing.
  markBusUnavailable(unavailable("the system bus").message);
  bindMobileHost({
    initializeShell: () => environment.mobile,
    coarsePointer: () => environment.touch,
  });
  setShortcutPlatform(environment.shortcutPlatform, environment.browserTab);
  const vfs = context.vfs as unknown as Record<string, unknown>;
  bindFileSystem(
    new Proxy({} as FileSystemHost, {
      get: (_target, name) => {
        if (typeof name !== "string") return undefined;
        if (name === "invalidate") return () => {};
        return vfs[name];
      },
    }),
  );
  bindAppRuntime(remoteAppRuntime(context));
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
function remoteAppRuntime(context: AppFactoryContext): AppRuntime {
  const own = (id: unknown, member: string): void => {
    if (id !== context.appId)
      throw new Error(`${member}(${String(id)}) is not available in an app worker: only its own`);
  };
  const mirrored: Record<string, (...args: unknown[]) => unknown> = {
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
  };
  const refuse = (name: string) => {
    throw unavailable(`apps.${name}`);
  };
  const apps = new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_t, name) => refuse(`APPS.${String(name)}`),
    ownKeys: () => refuse("APPS"),
    has: () => refuse("APPS"),
  });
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
let releaseAppWorkers: (() => Promise<void>) | null = null;
let releaseAppAudioAssets: (() => void) | null = null;
let releaseAppCompression: (() => void) | null = null;

async function releaseAppServices(): Promise<void> {
  try {
    await releaseAppWorkers?.();
  } finally {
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

async function handleRpc(method: string, args: readonly unknown[]): Promise<unknown> {
  if (!instance) throw new Error("app worker has no instance yet");
  let result: unknown;
  try {
    const target = (instance as unknown as Record<string, unknown>)[method];
    if (typeof target !== "function") throw new Error(`app instance has no ${method}`);
    result = await (target as (...a: unknown[]) => unknown).apply(instance, [...args]);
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
  releaseAppAudioAssets = bindAudioAssets(fetchAudioAssets);
  releaseAppWorkers = bindAppWorkers();
  const started = performance.now();
  const module = (await import(/* @vite-ignore */ message.entry)) as AppModule;
  dbg("imported", message.entry, `${(performance.now() - started).toFixed(1)}ms`);
  if (typeof module.create !== "function")
    throw new Error(`${message.app}'s entry exports no create()`);
  instance = module.create(context);
  const methods = Object.keys(instance).filter(
    (name) => typeof (instance as Record<string, unknown>)[name] === "function",
  );
  post({ kind: "created", to: message.seq, methods });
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
          post({
            kind: "reply",
            to: message.seq,
            error: String((error as { stack?: unknown } | null | undefined)?.stack ?? error),
          });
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
          (error: unknown) =>
            post({
              kind: "reply",
              to: message.seq,
              error: String((error as { message?: unknown } | null | undefined)?.message ?? error),
            }),
        );
      return;
    }
    case "reply": {
      const waiting = pending.get(message.to);
      if (!waiting) return;
      pending.delete(message.to);
      if (message.error !== undefined) waiting.reject(new Error(message.error));
      else waiting.resolve(message.result);
      return;
    }
    case "events": {
      const remote = windows.get(message.window);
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
        if (remote)
          for (const { event, route } of message.events)
            response = deliverWorkerInput(
              () => remote.root.deliverEvent(event, route),
              (error) => {
                console.warn("[apps-worker] input handler aborted", error);
              },
            );
        flushStarted = wallMs();
        remote?.root.flush();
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
    case "control":
      windows.get(message.window)?.root.applyControl(message.changes, message.revision);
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
      if (remote) for (const callback of Array.from(remote.beforeClose)) callback();
      return;
    }
    case "ack":
      for (const remote of windows.values()) remote.root.acked(message.handled);
      return;
    case "result":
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
