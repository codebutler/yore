import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
import { AsyncRetirement } from "../../../platform/async-retirement.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { spawnAppWorker, type AppWorkerHandle } from "./worker/app-worker-client.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { APP_WORKER_DEBUG } from "../../../gui/internal/app-worker-protocol.ts";

/** `localStorage["yore.apps.launchDebug"]="1"` traces each `openApp` from the
 *  request through load and show to its commit or failure (`[apps-launch]`). */
const LAUNCH_DEBUG = "yore.apps.launchDebug";

/** Set to "0" to run worker apps on the main thread (the measurement control). */
export const WORKER_APPS_FLAG = "yore.apps.workerApps";
import type {
  AppCatalogContext,
  AppCatalogMetadata,
  AppCatalogVerbMetadata,
  AppFactoryContext,
  AppInstance,
  AppManifest,
  AppModule,
  AppPackageSpec,
  AppProcessScope,
  CreatableFile,
} from "./app-registry-types.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { onWindowLeaving, windowDeparture } from "../../windows/internal/window-departures.ts";
import { noteAppQuitting } from "../../windows/internal/session-end.ts";
import { appsInCategory } from "./app-categories.ts";
import { forgetStart } from "./start-window.ts";
import { makeProgram, type Program } from "../../program/internal/program.ts";

// Injected schedulers may use browser numeric ids or native timer handles.
type RuntimeTimer = ReturnType<typeof setTimeout> | number;

export interface AppRuntimeEvents {
  processesChanged(): void;
  servicesChanged(): void;
  onWindowClosed(handler: (settlement: WindowClosedSettlement) => void): () => void;
  /** A worker app's worker died without being quit: the host tells the user
   * (a death is otherwise only a console line, and the app just vanishes). */
  appDied?(app: Readonly<{ id: string; label: string }>, error: Error): void;
  /** A launch (`openApp`, `toggleAppVisibility`, `startApp`) failed: the app
   *  could not load, or its first show or start threw. The host tells the
   *  user (`reportLaunchFailure`, launch-alert.ts), which ignores
   *  cancellations and a failure it has already shown. Fired before the
   *  launch rejects, so a launcher that drops the rejection still shows it. */
  launchFailed?(app: Readonly<{ id: string; label: string }>, error: unknown): void;
  /** Someone started the screen saver `id`: the host plays it as the idle wait
   *  would, with the part that ends it on a key or a click, which starts the
   *  program itself with `startVisual`. */
  playSaver?(id: string): void;
}

export interface AppRuntimeScheduling {
  setTimeout(callback: () => void, milliseconds: number): RuntimeTimer;
  clearTimeout(timer: RuntimeTimer): void;
  setInterval(callback: () => void, milliseconds: number): RuntimeTimer;
  clearInterval(timer: RuntimeTimer): void;
  scheduleFrame(callback: (time: number) => void): () => void;
}

export interface TransitionalWindowPolicy {
  readonly showHideMilliseconds: number;
  close(appWindow: Window): Promise<boolean>;
}

export interface AppRuntimeDevelopmentHost {
  isInstanceWindow(this: void, appWindow: Window): boolean;
  currentPath(appWindow: Window): Promise<string | null> | string | null;
  stat(path: string): Promise<unknown>;
  activeWindow(): Window | null;
  minimizeWindow(appWindow: Window): void;
  showWindowGroup(appWindow: Window): void;
  releaseInstanceWindow(appWindow: Window): void;
  instanceWindowRebuilt(appWindow: Window): Promise<unknown>;
}

export interface AppRuntimeOptions {
  readonly catalog: Readonly<Record<string, AppManifest>>;
  readonly events: AppRuntimeEvents;
  readonly scheduling: AppRuntimeScheduling;
  readonly windows: TransitionalWindowPolicy;
  readonly createFactoryContext: (
    scope: AppProcessScope,
    catalog: AppCatalogContext,
    program: Program,
  ) => AppFactoryContext;
  readonly loadDevelopmentHost: () => Promise<AppRuntimeDevelopmentHost>;
  /** What asking for an app the catalog does not have throws: "Unknown
   *  app" by default; a standalone app names the app it cannot reach. */
  readonly missingApp?: (id: string) => never;
  /** Optional raw host asset reader for worker apps (`environment.services.assets.read`). */
  readonly readAsset?: (path: string) => Promise<Uint8Array>;
  /** Whether manifests declaring `worker` spawn isolated app workers (default
   *  true). Standalone single-app packages pass false because they already run
   *  one bundled app inside its own OS process. */
  readonly allowAppWorkers?: boolean;
}

export class AppRuntimeDisposedError extends Error {
  constructor() {
    super("Application runtime has been disposed");
    this.name = "AppRuntimeDisposedError";
  }
}

export class AppRuntimeStaleOperationError extends Error {
  constructor(readonly appId: string) {
    super(`Application operation became stale: ${appId}`);
    this.name = "AppRuntimeStaleOperationError";
  }
}

export class AppRuntimeDuplicateOwnershipError extends Error {
  constructor(
    readonly appId: string,
    readonly resource: "window" | "teardown",
  ) {
    super(`Application ${appId} already owns this ${resource}`);
    this.name = "AppRuntimeDuplicateOwnershipError";
  }
}

export function createAppRuntime({
  catalog,
  events,
  scheduling,
  windows: windowPolicy,
  createFactoryContext,
  loadDevelopmentHost,
  missingApp = (id) => {
    throw new Error("Unknown app: " + id);
  },
  readAsset,
  allowAppWorkers = true,
}: AppRuntimeOptions) {
  const APPS: Record<string, AppManifest> = { ...catalog };
  const providedOwners = new Map<string, string>();
  // The registry is sparse even though its present entries are all manifests.
  const manifestOf = (id: string): AppManifest | undefined => APPS[id];
  // Every launch reports its failure here before it rejects (launch-failure.ts):
  // launchers fire and forget, so this is the one place a failure is seen.
  // Only a launch of an app the catalog carries is reported. An id it does
  // not carry never came from a launcher the user chose it in (they list the
  // catalog): a program or a handoff asked, and missingApp's refusal is its
  // answer to handle (a standalone app refuses every other app by design).
  const launchFailed = (id: string, error: unknown) => {
    const manifest = manifestOf(id);
    if (isDisposed() || !manifest) return;
    events.launchFailed?.({ id, label: manifest.label || id }, error);
  };
  const isMounted = (win: Window) => win.lifecycle === "mounted";
  const currentInstance = (record: ProcessRecord): AppInstance | null => record.instance;

  const projectVerbs = (
    verbs: AppManifest["verbs"],
  ): Readonly<Record<string, AppCatalogVerbMetadata>> | undefined => {
    if (!verbs) return undefined;
    const projected: Record<string, AppCatalogVerbMetadata> = Object.create(null) as Record<
      string,
      AppCatalogVerbMetadata
    >;
    for (const [name, value] of Object.entries(verbs)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const source = value as Record<string, unknown>;
      const argsSource = source.args;
      let args: Readonly<Record<string, Readonly<{ type?: string }>>> | undefined;
      if (argsSource && typeof argsSource === "object" && !Array.isArray(argsSource)) {
        const projectedArgs: Record<string, Readonly<{ type?: string }>> = Object.create(
          null,
        ) as Record<string, Readonly<{ type?: string }>>;
        for (const [argName, argValue] of Object.entries(argsSource)) {
          if (!argValue || typeof argValue !== "object" || Array.isArray(argValue)) continue;
          const type = (argValue as Record<string, unknown>).type;
          projectedArgs[argName] = Object.freeze(typeof type === "string" ? { type } : {});
        }
        args = Object.freeze(projectedArgs);
      }
      const returnsSource = source.returns;
      const returns =
        returnsSource && typeof returnsSource === "object" && !Array.isArray(returnsSource)
          ? Object.freeze(
              typeof (returnsSource as Record<string, unknown>).type === "string"
                ? { type: (returnsSource as Record<string, unknown>).type as string }
                : {},
            )
          : undefined;
      projected[name] = Object.freeze({
        ...(typeof source.description === "string" ? { description: source.description } : {}),
        ...(args ? { args } : {}),
        ...(returns ? { returns } : {}),
      });
    }
    return Object.freeze(projected);
  };

  const projectCatalog = (): readonly AppCatalogMetadata[] =>
    Object.freeze(
      Object.entries(APPS).map(([id, manifest]) => {
        const verbs = projectVerbs(manifest.verbs);
        return Object.freeze({
          id,
          label: manifest.label,
          kind: manifest.kind,
          ...(typeof manifest.category === "string" ? { category: manifest.category } : {}),
          ...(typeof manifest.description === "string"
            ? { description: manifest.description }
            : {}),
          ...(typeof manifest.help === "string" ? { help: manifest.help } : {}),
          dynamic: manifest._dynamic === true,
          ...(manifest.mailKinds?.length
            ? { mailKinds: Object.freeze([...manifest.mailKinds]) }
            : {}),
          ...(verbs ? { verbs } : {}),
        });
      }),
    );
  let disposed = false;
  const isDisposed = () => disposed;
  let generation = 1;
  let disposePromise: Promise<void> | null = null;
  const scheduledOperations = new Set<RuntimeTimer>();
  const pendingDelayRejectors = new Map<RuntimeTimer, (error: Error) => void>();
  interface RuntimeOperation {
    readonly generation: number;
    readonly cancellation: Promise<never>;
    cancelled?: Error;
    cancel(error: Error): void;
  }
  const pendingOperations = new Set<RuntimeOperation>();

  const disposedError = () => new AppRuntimeDisposedError();
  const assertLive = () => {
    if (isDisposed()) throw disposedError();
  };
  const beginOperation = (): RuntimeOperation => {
    assertLive();
    let rejectCancellation!: (error: Error) => void;
    const cancellation = new Promise<never>((_resolve, reject) => {
      rejectCancellation = reject;
    });
    // A synchronous reentrant callback can dispose the runtime before the
    // operation reaches its first race. Observe cancellation immediately so
    // that path cannot surface an ambient unhandled rejection; callers still
    // race the original rejected promise and receive the disposal error.
    void cancellation.catch(() => {});
    const operation: RuntimeOperation = {
      generation,
      cancellation,
      cancel(error) {
        operation.cancelled ??= error;
        rejectCancellation(error);
      },
    };
    pendingOperations.add(operation);
    return operation;
  };
  const finishOperation = (operation: RuntimeOperation) => pendingOperations.delete(operation);
  const raceOperation = <T>(operation: RuntimeOperation, value: T | PromiseLike<T>): Promise<T> =>
    Promise.race([Promise.resolve(value), operation.cancellation]);
  const assertOperation = (operation: RuntimeOperation) => {
    if (operation.cancelled) throw operation.cancelled;
    if (disposed || generation !== operation.generation) throw disposedError();
  };
  const scheduleOperation = (callback: () => void, milliseconds: number): RuntimeTimer => {
    assertLive();
    const operationGeneration = generation;
    const timer = scheduling.setTimeout(() => {
      scheduledOperations.delete(timer);
      if (disposed || generation !== operationGeneration) return;
      callback();
    }, milliseconds);
    scheduledOperations.add(timer);
    return timer;
  };
  const delayOperation = (milliseconds: number): Promise<void> => {
    assertLive();
    const operationGeneration = generation;
    return new Promise<void>((resolve, reject) => {
      const timer = scheduling.setTimeout(() => {
        scheduledOperations.delete(timer);
        pendingDelayRejectors.delete(timer);
        if (disposed || generation !== operationGeneration) reject(disposedError());
        else resolve();
      }, milliseconds);
      scheduledOperations.add(timer);
      pendingDelayRejectors.set(timer, reject);
    });
  };
  // ── Dynamic (synthetic) registration ─────────────────────────────────
  // Installed-file discovery owns provided rows by path. Droplets use
  // dynamic rows for scripts outside the installed app folders. Both feed
  // launch, Start, file handlers, and process records through APPS. Callers
  // must kill a running app before removing its registration.
  function registerProvidedApp(
    id: string,
    manifest: AppManifest | null | undefined,
    owner: string,
  ) {
    if (!id || !manifest || !owner)
      throw new Error("registerProvidedApp: id, manifest and owner required");
    if (manifestOf(id) && providedOwners.get(id) !== owner)
      throw new Error("registerProvidedApp: app id already registered: " + id);
    APPS[id] = { ...manifest };
    providedOwners.set(id, owner);
    notifyProcessesChanged();
  }
  function unregisterProvidedApp(id: string, owner: string) {
    if (providedOwners.get(id) !== owner) return;
    providedOwners.delete(id);
    Reflect.deleteProperty(APPS, id);
    notifyProcessesChanged();
  }
  function registerDynamicApp(id: string, manifest: AppManifest | null | undefined) {
    if (!id || !manifest) throw new Error("registerDynamicApp: id and manifest required");
    if (manifestOf(id) && !manifestOf(id)?._dynamic) {
      throw new Error("registerDynamicApp: id collides with a static app: " + id);
    }
    APPS[id] = { ...manifest, _dynamic: true };
    notifyProcessesChanged();
  }

  function unregisterDynamicApp(id: string) {
    const entry = manifestOf(id);
    if (!entry || !entry._dynamic) return;
    Reflect.deleteProperty(APPS, id);
    notifyProcessesChanged();
  }

  // Full-screen-visual kinds: any of these takes over the desktop layer.
  // Mutual exclusion in launchApp / startApp / currentVisualId / screensaver
  // spans this whole set — they can't coexist visually.
  const VISUAL_KINDS = new Set(["wallpaper", "saver"]);

  // ── Process records ──────────────────────────────────────────────────
  //
  // Every running app gets a ProcessRecord owned by this module. The record
  // is the authoritative roster of resources the app holds: windows, tray
  // icons, intervals, timeouts, scheduled frames,
  // custom teardowns. Apps acquire resources through the `proc.*` helpers
  // returned by getProc(id) so the registry can guarantee clean teardown
  // on kill, even if the module's onQuit() is missing, broken, or no-ops.

  class ProcessRecord {
    readonly controller = new AbortController();
    id: string;
    entry: AppManifest | undefined;
    module: AppModule | null;
    instance: AppInstance | null;
    instanceOwner: RuntimeOperation | null;
    // The value is the exact acquisition identity. A Window can be
    // unregistered and reacquired without an older receipt releasing the new
    // ownership merely because the semantic object is the same.
    windows: Map<Window, object>;
    // Tray registrations are value identities owned by the tray widget layer;
    // keeping DOM elements here would couple process lifetime to one renderer.
    tray: Map<object, (() => void) | null>;
    intervals: Set<RuntimeTimer>;
    timeouts: Set<RuntimeTimer>;
    frames: Set<() => void>;
    /** Explicit background work that survives the last window closing. */
    keepAlives: Set<object>;
    teardowns: Set<() => unknown>;
    resourcesSettled: Promise<void> = Promise.resolve();
    quitting: Promise<void> | null;
    /** The windows' closes that run: the app may end with any of them. */
    readonly leaving = new Set<Promise<void>>();
    operationRevision: number;
    tearingDown: boolean;
    /** The app's program worker, when its manifest asks for one (#1973). */
    worker: AppWorkerHandle | null;
    scope!: AppProcessScope;
    factoryContext!: AppFactoryContext;

    constructor(id: string, entry: AppManifest | undefined) {
      this.id = id;
      this.entry = entry;
      this.module = null; // raw module object (lazy import result)
      this.instance = null; // active app instance (module.create() result, or module itself for legacy apps)
      this.instanceOwner = null; // first launch owns rollback until one launcher succeeds
      this.windows = new Map();
      this.tray = new Map();
      this.intervals = new Set();
      this.timeouts = new Set();
      this.frames = new Set();
      this.keepAlives = new Set();
      this.teardowns = new Set();
      this.quitting = null; // exact quit completion, also awaited by relaunch
      this.operationRevision = 0;
      this.tearingDown = false;
      this.worker = null;
    }
    hasLiveWindow() {
      // Runtime ownership follows the semantic mounted lifetime. The browser
      // mount boundary disposes that lifetime on native disconnect; no native
      // connectivity query crosses into this runtime.
      for (const w of this.windows.keys()) {
        if (windowSystem(w).onDesktop()) return true;
      }
      return false;
    }
    isAlive() {
      if (this.hasLiveWindow()) return true;
      if (this.tray.size) return true;
      if (this.intervals.size || this.timeouts.size) return true;
      if (this.frames.size) return true;
      if (this.keepAlives.size) return true;
      if (this.teardowns.size) return true;
      if (VISUAL_KINDS.has(this.entry?.kind ?? "") && this.instance) {
        try {
          return !!this.instance.isActive?.();
        } catch {
          return false;
        }
      }
      return false;
    }
    // Should the app keep running once its last window has closed? Only an
    // EXPLICIT background presence counts — a live window, a tray icon, a
    // tracked service, or an active visual. Background getProc resources (timers/frame callbacks)
    // deliberately do NOT: when × closes the last window, those get released
    // by the sweep rather than pinning a window-less, trayless record alive
    // forever (the "shows as running after close" bug in issue #90). Distinct
    // from isAlive(), which answers "is it running at all?" for the Monitor.
    keepsRunning() {
      if (this.hasLiveWindow()) return true;
      if (this.tray.size) return true;
      if (this.keepAlives.size) return true;
      if (VISUAL_KINDS.has(this.entry?.kind ?? "") && this.instance) {
        try {
          return !!this.instance.isActive?.();
        } catch {
          return false;
        }
      }
      return false;
    }
  }

  const processes = new Map<string, ProcessRecord>();
  // Context construction is synchronous but observable: a composition may
  // register exact-record resources, reenter getProc(), cancel the record, or
  // dispose the runtime. Keep that unpublished record separate so no ordinary
  // process listing can observe a context that has not completed construction.
  const constructingRecords = new Map<string, ProcessRecord>();
  interface PendingLoad {
    readonly record: ProcessRecord;
    readonly generation: number;
    readonly operation: RuntimeOperation;
    promise: Promise<AppInstance>;
  }
  const pendingLoads = new Map<string, PendingLoad>();
  // Runtime disposal closes public admission immediately, but published
  // onQuit hooks retain their exact record scope until their returned promise
  // settles. This is the only disposed-state exception: no replacement record
  // can be created while these captured records quiesce.
  const quiescingRecords = new Set<ProcessRecord>();
  const quitReceipts = new WeakMap<ProcessRecord, Promise<void>>();
  // Kills invalidate admission synchronously; the runtime still owns retirement
  // of the exact resources released by an earlier, already-detached record.
  const resourceRetirements = new AsyncRetirement();
  const stopReceipts = new WeakMap<ProcessRecord, Promise<void>>();
  function retirementOnce(
    receipts: WeakMap<ProcessRecord, Promise<void>>,
    rec: ProcessRecord,
    retire: () => void | Promise<void>,
  ): Promise<void> {
    const existing = receipts.get(rec);
    if (existing) return existing;
    let invoke = () => {};
    const receipt = new Promise<void>((resolve, reject) => {
      invoke = () => {
        try {
          Promise.resolve(retire()).then(resolve, reject);
        } catch (error) {
          // Lifecycle hooks may throw arbitrary values; retain the original failure identity.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        }
      };
    });
    // Publish before invoking user code: reentrant shutdown observes the same receipt.
    receipts.set(rec, receipt);
    invoke();
    return receipt;
  }
  function retireInstance(rec: ProcessRecord, instance: AppInstance | null = rec.instance) {
    return retirementOnce(quitReceipts, rec, () => instance?.onQuit?.());
  }
  function stopInstance(rec: ProcessRecord, instance: AppInstance | null = rec.instance) {
    return retirementOnce(stopReceipts, rec, () => instance?.stop?.());
  }
  function stopDetachedVisual(id: string, rec: ProcessRecord, instance = rec.instance) {
    // A synchronous stop invalidates the visual immediately; its asynchronous
    // worker/VM retirement remains owned even after this record is detached.
    const completion = stopInstance(rec, instance);
    resourceRetirements.own(completion);
    void completion.catch((error: unknown) => {
      console.error("[registry] stop rejected:", id, error);
    });
  }
  // Vite-only module overrides. Production never populates this map; in
  // development an accepted app update lands here so the next factory instance
  // comes from the revised native-ESM graph rather than the manifest thunk's
  // browser-cached namespace.
  const developmentModules = new Map<string, AppModule>();

  function recordScopeCurrent(rec: ProcessRecord): boolean {
    return (
      (!disposed || quiescingRecords.has(rec)) &&
      !rec.tearingDown &&
      (processes.get(rec.id) === rec || constructingRecords.get(rec.id) === rec)
    );
  }

  function processScope(rec: ProcessRecord): AppProcessScope {
    const assertCurrent = () => {
      if (!recordScopeCurrent(rec)) throw new AppRuntimeStaleOperationError(rec.id);
    };
    return Object.freeze({
      appId: rec.id,
      current: () => recordScopeCurrent(rec),
      ownsWindow: (semanticWindow: Window) => {
        if (!recordScopeCurrent(rec)) return false;
        const acquisition = rec.windows.get(semanticWindow);
        if (!acquisition || !isMounted(semanticWindow)) return false;
        // Lifecycle/ownership reads are kept behind exact record and
        // acquisition checks so a same-id relaunch or release/reacquire cannot
        // make an old scope observe a replacement acquisition as its own.
        return (
          recordScopeCurrent(rec) &&
          rec.windows.get(semanticWindow) === acquisition &&
          isMounted(semanticWindow) &&
          recordScopeCurrent(rec) &&
          rec.windows.get(semanticWindow) === acquisition
        );
      },
      windows: () =>
        [...rec.windows.keys()].filter(
          (semanticWindow) => isMounted(semanticWindow) && !semanticWindow.isClosed(),
        ),
      ownWindow: (semanticWindow: Window) => {
        assertCurrent();
        if (!isMounted(semanticWindow)) throw new AppRuntimeStaleOperationError(rec.id);
        if (rec.windows.has(semanticWindow))
          throw new AppRuntimeDuplicateOwnershipError(rec.id, "window");
        const acquisition = {};
        rec.windows.set(semanticWindow, acquisition);
        const release = () => {
          if (rec.windows.get(semanticWindow) !== acquisition) return;
          rec.windows.delete(semanticWindow);
          if (!disposed && processes.get(rec.id) === rec) notifyProcessesChanged();
        };
        try {
          if (processes.get(rec.id) === rec) notifyProcessesChanged();
        } catch (error) {
          if (rec.windows.get(semanticWindow) === acquisition) rec.windows.delete(semanticWindow);
          throw error;
        }
        if (
          !recordScopeCurrent(rec) ||
          rec.windows.get(semanticWindow) !== acquisition ||
          !isMounted(semanticWindow)
        ) {
          if (rec.windows.get(semanticWindow) === acquisition) rec.windows.delete(semanticWindow);
          throw new AppRuntimeStaleOperationError(rec.id);
        }
        return release;
      },
      own: (dispose: () => void) => {
        assertCurrent();
        if (rec.teardowns.has(dispose))
          throw new AppRuntimeDuplicateOwnershipError(rec.id, "teardown");
        let owned = true;
        rec.teardowns.add(dispose);
        return () => {
          if (!owned) return;
          owned = false;
          rec.teardowns.delete(dispose);
        };
      },
    });
  }

  function ensureRecord(id: string) {
    assertLive();
    let rec = processes.get(id);
    if (rec) return rec;
    rec = constructingRecords.get(id);
    if (rec) {
      if (rec.tearingDown) throw new AppRuntimeStaleOperationError(id);
      return rec;
    }

    rec = new ProcessRecord(id, manifestOf(id));
    rec.scope = processScope(rec);
    constructingRecords.set(id, rec);
    try {
      const catalogContext: AppCatalogContext = Object.freeze({
        list: () => {
          if (!recordScopeCurrent(rec)) throw new AppRuntimeStaleOperationError(id);
          const projected = projectCatalog();
          if (!recordScopeCurrent(rec)) throw new AppRuntimeStaleOperationError(id);
          return projected;
        },
      });
      // The app as a program, one per record: ending it quits this record
      // only, never a successor launched after it. It is the factory's own
      // TypeScript — the desktop's, so never asked to act as the user (a
      // Wren VM the app runs makes a Program of its own).
      const program = makeProgram({
        title: rec.entry?.label ?? id,
        path: "",
        app: id,
        trusted: true,
        end: () => {
          if (processes.get(id) !== rec) return;
          void quitApp(id).catch((error: unknown) => {
            console.error("[registry] Program.end quit failed:", id, error);
          });
        },
      });
      const context = createFactoryContext(rec.scope, catalogContext, program);
      // Quiescing records deliberately remain scope-current for an existing
      // instance's onQuit hook; that exception must never let a reentrant
      // context construction publish after runtime admission closed.
      if (isDisposed()) throw disposedError();
      if (!recordScopeCurrent(rec)) throw new AppRuntimeStaleOperationError(id);
      rec.factoryContext = context;
      constructingRecords.delete(id);
      processes.set(id, rec);
      return rec;
    } catch (error) {
      if (constructingRecords.get(id) === rec) constructingRecords.delete(id);
      if (!rec.tearingDown) {
        rec.tearingDown = true;
        sweepRecord(rec, id);
      }
      throw error;
    }
  }

  /** Composition-only capture for a mount that begins outside the factory
   * context migration. Unknown service ids deliberately have no process
   * owner; catalog apps receive the exact current record scope before the
   * mount's first asynchronous boundary. */
  function captureProcessScope(id: string): AppProcessScope | null {
    assertLive();
    if (!manifestOf(id)) return null;
    return ensureRecord(id).scope;
  }

  function notifyProcessesChanged() {
    events.processesChanged();
  }

  // Per-app handle. Apps stash this at module scope and use it for every
  // resource acquisition. Each helper auto-records against the owning
  // record so killApp(id) can walk and tear down even when the module's
  // own onQuit() is missing, broken, or no-ops.
  function getProc(id: string) {
    // Resolve the record on every call rather than capturing it once: a
    // module-level `const proc = getProc(id)` must keep working after the
    // record is swept + recreated (maybeQuit deletes the record on the last
    // window close, then the next launch builds a fresh one). ensureRecord
    // returns the live record, so resources always register against the
    // record the registry will actually tear down. Cleanup closures capture
    // the record they registered against — that's the same record, and if
    // it's already been swept the delete is a harmless no-op.
    return {
      id,
      get signal() {
        return ensureRecord(id).controller.signal;
      },
      get record() {
        return ensureRecord(id);
      },

      setInterval(fn: () => void, ms: number) {
        const rec = ensureRecord(id);
        const tid = scheduling.setInterval(() => {
          if (!disposed && processes.get(id) === rec) fn();
        }, ms);
        rec.intervals.add(tid);
        return tid;
      },
      clearInterval(tid: RuntimeTimer) {
        scheduling.clearInterval(tid);
        ensureRecord(id).intervals.delete(tid);
      },

      setTimeout(fn: () => void, ms: number) {
        const rec = ensureRecord(id);
        const tid = scheduling.setTimeout(() => {
          rec.timeouts.delete(tid);
          if (!disposed && processes.get(id) === rec) fn();
        }, ms);
        rec.timeouts.add(tid);
        return tid;
      },
      clearTimeout(tid: RuntimeTimer) {
        scheduling.clearTimeout(tid);
        ensureRecord(id).timeouts.delete(tid);
      },

      scheduleFrame(fn: (now: number) => void) {
        const rec = ensureRecord(id);
        let cancelNative = () => {};
        const cancel = () => {
          cancelNative();
          rec.frames.delete(cancel);
        };
        cancelNative = scheduling.scheduleFrame((time) => {
          rec.frames.delete(cancel);
          if (!disposed && processes.get(id) === rec) fn(time);
        });
        rec.frames.add(cancel);
        return cancel;
      },

      registerTeardown(fn: () => unknown) {
        const rec = ensureRecord(id);
        rec.teardowns.add(fn);
        return () => rec.teardowns.delete(fn);
      },

      /** An explicit service keeps its process alive without a window. */
      keepAlive() {
        const rec = ensureRecord(id);
        const token = {};
        rec.keepAlives.add(token);
        notifyProcessesChanged();
        return () => {
          if (!rec.keepAlives.delete(token)) return;
          notifyProcessesChanged();
          queueMicrotask(() => {
            if (!disposed && processes.get(id) === rec && !rec.tearingDown) maybeQuit(id);
          });
        };
      },
      /** Whether `keepAlive` keeps it running now. */
      isKept: () => (processes.get(id)?.keepAlives.size ?? 0) > 0,
      /** While it quits, or a window of it is closing, the end of that: the
       *  app may be gone by then, or go on. Null when neither is so. */
      ending(): Promise<void> | null {
        const rec = processes.get(id);
        if (!rec) return null;
        const going = [...rec.leaving, ...(rec.quitting ? [rec.quitting] : [])];
        return going.length ? Promise.all(going).then(() => {}) : null;
      },
    };
  }

  // Registry-internal hooks for window + tray auto-registration. Imported
  // by app-mount.js and taskbar/tray.js, not by app code.
  function registerWindow(id: string, win: Window | null | undefined) {
    if (!id || !win) return;
    const rec = ensureRecord(id);
    if (!rec.windows.has(win)) rec.windows.set(win, {});
    notifyProcessesChanged();
  }
  function unregisterWindow(id: string, win: Window) {
    const rec = processes.get(id);
    if (!rec) return;
    rec.windows.delete(win);
    notifyProcessesChanged();
  }

  /** Mounted semantic window roster reserved for registry policy. */
  function systemWindows(id: string): Window[] {
    const rec = processes.get(id);
    if (!rec) return [];
    const out: Window[] = [];
    for (const appWindow of rec.windows.keys()) {
      if (appWindow.lifecycle === "mounted" && !appWindow.isClosed()) out.push(appWindow);
    }
    return out;
  }

  // All live (mounted, not closed) yore-windows for an app. Covers cached
  // windows (singleton: true / instanceKey: ...) AND uncached windows
  // (apps that mount fresh-per-launch). Apps use this for "do something
  // to every open instance" — broadcast events, flush state, etc. — and
  // for the focus-existing-or-mount-new pattern when they choose not to
  // rely on the cache.
  function appWindows(id: string): Window[] {
    return systemWindows(id);
  }
  /** True when the app has at least one open (connected, not closed) window
   *  that isn't minimized. */
  function isAppWindowVisible(id: string): boolean {
    return appWindows(id).some((w) => !windowSystem(w).frameState().minimized);
  }

  // `localStorage["yore.apps.quitDebug"]="1"` traces why an app keeps
  // running or quits: its tray icons coming and going, each maybe-quit
  // check, and each record discarded ([apps-quit]).
  function quitDbg(message: string, id: string, rec?: ProcessRecord): void {
    if (readLocalStorage("yore.apps.quitDebug") !== "1") return;
    console.log(
      `[apps-quit] ${message} ${id}`,
      rec
        ? {
            liveWindow: rec.hasLiveWindow(),
            windows: rec.windows.size,
            tray: rec.tray.size,
            keepAlives: rec.keepAlives.size,
          }
        : "(no record)",
    );
  }

  function registerTrayIcon(
    trayId: string,
    token: object | null | undefined,
    onOwnerTeardown?: () => void,
  ) {
    const ownerId = trayOwnerFor(trayId);
    if (!ownerId || !token) {
      quitDbg(`tray icon ${trayId} has no owner app`, ownerId ?? "-");
      return;
    }
    const rec = ensureRecord(ownerId);
    rec.tray.set(token, onOwnerTeardown ?? null);
    quitDbg(`tray icon ${trayId} added to`, ownerId, rec);
    notifyProcessesChanged();
  }
  function unregisterTrayIcon(trayId: string, token: object) {
    const ownerId = trayOwnerFor(trayId);
    const rec = ownerId && processes.get(ownerId);
    if (!rec) return;
    rec.tray.delete(token);
    quitDbg(`tray icon ${trayId} removed from`, ownerId, rec);
    notifyProcessesChanged();
  }

  function trayOwnerFor(trayId: string) {
    if (manifestOf(trayId)) return trayId;
    // "<appId>:<anything>" is one of that app's dynamic icons — an emulated
    // guest's notification-area icons, a program's own (sdk/system/tray.ts).
    // The longest app id wins: a made app's id has a colon of its own
    // (`droplet:Notes:main` is droplet:Notes's).
    for (let colon = trayId.lastIndexOf(":"); colon > 0; colon = trayId.lastIndexOf(":", colon - 1))
      if (manifestOf(trayId.slice(0, colon))) return trayId.slice(0, colon);
    for (const [appId, entry] of Object.entries(APPS)) {
      if (Array.isArray(entry.trayIds) && entry.trayIds.includes(trayId)) {
        return appId;
      }
    }
    return null;
  }

  function moduleFor(id: string) {
    return processes.get(id)?.module || null;
  }
  function isLoaded(id: string) {
    return !!moduleFor(id);
  }

  // The A/B control (§ 8.5): `localStorage["yore.apps.workerApps"]="0"` runs
  // every worker app on main, so the same interaction can be measured both
  // ways on one build.
  const workerAppsEnabled = (id: string, entry: AppManifest) =>
    allowAppWorkers &&
    readLocalStorage(WORKER_APPS_FLAG) !== "0" &&
    (!entry.workerOptIn || readLocalStorage(`yore.apps.workerOptIn.${id}`) === "1");

  const workerAppCatalog = () =>
    Object.entries(APPS).map(([appId, manifest]) => {
      const verbs = projectVerbs(manifest.verbs);
      return {
        id: appId,
        label: manifest.label,
        kind: manifest.kind,
        ...(typeof manifest.category === "string" ? { category: manifest.category } : {}),
        ...(typeof manifest.icon === "string" ? { icon: manifest.icon } : {}),
        ...(typeof manifest.description === "string" ? { description: manifest.description } : {}),
        ...(typeof manifest.help === "string" ? { help: manifest.help } : {}),
        ...(typeof manifest.scheme === "string" ? { scheme: manifest.scheme } : {}),
        ...(manifest.schemes?.length ? { schemes: [...manifest.schemes] } : {}),
        ...(typeof manifest.installedPath === "string"
          ? { installedPath: manifest.installedPath }
          : {}),
        ...(typeof manifest.scriptClass === "string" ? { scriptClass: manifest.scriptClass } : {}),
        ...(manifest.mailKinds?.length ? { mailKinds: [...manifest.mailKinds] } : {}),
        ...(verbs ? { verbs } : {}),
        ...(manifest.events ? { events: manifest.events } : {}),
        dynamic: manifest._dynamic === true,
        ...(manifest.shipped === true ? { shipped: true } : {}),
      };
    });

  // A worker app's module is a stub whose create() returns the proxy
  // instance; the worker itself imports the real entry (#1973 § 7.1). The
  // module is handed back only once the worker has created its instance, so
  // a load's caller finds the published methods, and a failed entry fails
  // the load.
  function spawnWorkerModule(id: string, entry: string, rec: ProcessRecord): Promise<AppModule> {
    const handle = spawnAppWorker({
      app: id,
      label: rec.entry?.label,
      entry,
      frameMailbox: rec.entry?.workerFrameMailbox === true,
      wren: rec.entry?.workerWren === true,
      context: rec.factoryContext,
      current: () => recordScopeCurrent(rec) && rec.worker === handle,
      apps: { quitApp, killApp, openApp, toggleAppVisibility, isAppWindowVisible },
      readAsset,
      appsCatalog: workerAppCatalog(),
      eligibleSavers: eligibleSaverIds(),
      onDeath: (error) => {
        if (processes.get(id) !== rec || rec.worker !== handle) return;
        console.error("[registry] app worker died:", id, error);
        rec.worker = null;
        discardRecord(id, rec);
        events.appDied?.({ id, label: rec.entry?.label ?? id }, error);
      },
    });
    rec.worker = handle;
    return handle.ready.then(() => handle.module);
  }

  // loadApp returns the live "app instance". For apps that export a
  // `create()` factory, the registry calls create() lazily on first
  // launch, caches the returned object on the process record, and
  // releases it during maybeQuit so the next launch gets a fresh
  // instance (with reset state).
  //
  // For legacy apps that export show/hide/etc directly at the module
  // level, the module *is* the instance — `create` is undefined, so we
  // just return the module. Both shapes flow through the same callers
  // (mod.show(...), mod.isVisible(), etc.).
  async function loadApp(id: string, launchOwner: RuntimeOperation | null = null) {
    assertLive();
    if (processes.get(id)?.quitting) {
      const waiting = beginOperation();
      try {
        for (let quit = processes.get(id)?.quitting; quit; quit = processes.get(id)?.quitting)
          await raceOperation(waiting, quit);
        assertOperation(waiting);
      } finally {
        finishOperation(waiting);
      }
    }
    const entry = manifestOf(id);
    if (!entry) return missingApp(id);
    const rec = ensureRecord(id);
    if (rec.instance) {
      if (launchOwner === null) rec.instanceOwner = null;
      return rec.instance;
    }
    const existing = pendingLoads.get(id);
    if (existing?.record === rec && existing.generation === generation) {
      const instance = await existing.promise;
      if (launchOwner === null && processes.get(id) === rec && currentInstance(rec) === instance)
        rec.instanceOwner = null;
      return instance;
    }
    if (existing) pendingLoads.delete(id);

    const operationGeneration = generation;
    const operation = beginOperation();
    const pending: PendingLoad = {
      record: rec,
      generation: operationGeneration,
      operation,
      get promise() {
        return promise;
      },
    };
    const promise: Promise<AppInstance> = (async () => {
      let instance: AppInstance | null = null;
      let published = false;
      let cleaned = false;
      const cleanupUnpublished = () => {
        if (!instance || published || cleaned) return;
        cleaned = true;
        try {
          const completion = instance.onQuit?.();
          if (completion && typeof completion.then === "function")
            void completion.catch((error: unknown) => {
              console.error("[registry] unpublished instance onQuit rejected:", id, error);
            });
        } catch (error) {
          console.error("[registry] unpublished instance onQuit threw:", id, error);
        }
      };
      try {
        const module = await raceOperation(
          operation,
          entry.worker && workerAppsEnabled(id, entry)
            ? spawnWorkerModule(id, entry.worker, rec)
            : (rec.module ?? developmentModules.get(id) ?? entry.module()),
        );
        assertOperation(operation);
        if (generation !== operationGeneration || processes.get(id) !== rec)
          throw new AppRuntimeStaleOperationError(id);
        rec.module = module;
        instance = typeof module.create === "function" ? module.create(rec.factoryContext) : module;
        if (isDisposed()) {
          cleanupUnpublished();
          throw disposedError();
        }
        if (generation !== operationGeneration || processes.get(id) !== rec) {
          cleanupUnpublished();
          throw new AppRuntimeStaleOperationError(id);
        }
        rec.instance = instance;
        rec.instanceOwner = launchOwner;
        published = true;
        notifyProcessesChanged();
        if (isDisposed()) throw disposedError();
        if (
          generation !== operationGeneration ||
          processes.get(id) !== rec ||
          rec.instance !== instance
        )
          throw new AppRuntimeStaleOperationError(id);
        return instance;
      } catch (error) {
        if (processes.get(id) === rec) {
          if (published) discardRecord(id, rec, instance);
          else {
            cleanupUnpublished();
            discardRecord(id, rec, null, false);
          }
        } else cleanupUnpublished();
        throw error;
      } finally {
        if (pendingLoads.get(id) === pending) pendingLoads.delete(id);
        finishOperation(operation);
      }
    })();
    pendingLoads.set(id, pending);
    return pending.promise;
  }

  // ── Quit / Kill ──────────────────────────────────────────────────────

  // Tear down exactly the captured record. Hooks run while getProc(id) still
  // resolves that record; it is detached before resource callbacks run so a
  // callback may create a replacement without a later delete touching it.
  function discardRecord(
    id: string,
    rec: ProcessRecord,
    instance: AppInstance | null = rec.instance,
    invokeLifecycle = true,
    cleanupFailures?: unknown[],
  ) {
    if (rec.tearingDown || quiescingRecords.has(rec)) return;
    quitDbg("discardRecord", id, rec);
    const wasPublished = processes.get(id) === rec;
    rec.tearingDown = true;
    rec.operationRevision++;
    if (invokeLifecycle) {
      try {
        const completion = retireInstance(rec, instance);
        void completion.catch((error: unknown) => {
          console.error("[registry] onQuit rejected:", id, error);
        });
      } catch (e) {
        console.error("[registry] onQuit threw:", id, e);
      }
      if (VISUAL_KINDS.has(rec.entry?.kind ?? "")) {
        try {
          stopDetachedVisual(id, rec, instance);
        } catch (e) {
          console.error("[registry] stop threw:", id, e);
        }
      }
    }
    if (wasPublished) processes.delete(id);
    rec.instance = null;
    rec.instanceOwner = null;
    sweepRecord(rec, id, cleanupFailures);
    if (!disposed && wasPublished) notifyProcessesChanged();
  }

  // Graceful, cancellable quit. Drives each of the app's window clusters
  // through the real close flow (closeWindow) so per-window prompts —
  // document "Save this draft?", the dirty-cluster discard-changes
  // dialog — fire and the user can cancel. The first cancelled close
  // aborts the whole quit (nothing is torn down). Once every window has
  // closed, teardownApp flushes onQuit() and sweeps the leftover footprint
  // (tray icon, timers, listeners) and drops the record.
  //
  // Reentrant close hooks must not wait on themselves. A fresh launch does
  // await this exact record's quit completion before acquiring its successor.
  async function quitApp(id: string) {
    const operation = beginOperation();
    const rec = processes.get(id);
    const completion: { settle?: () => void } = {};
    let quitEnded: (() => void) | null = null;
    try {
      if (!rec || rec.quitting) return;
      quitEnded = noteAppQuitting(id);
      // Now, not once it has quit: a start that waits for that is a new one.
      forgetStart(id);
      rec.quitting = new Promise<undefined>((resolve) => {
        completion.settle = () => {
          resolve(undefined);
        };
      });
      const revision = ++rec.operationRevision;
      const leads = systemWindows(id).filter(
        (w) => !windowSystem(w).group() || windowSystem(w).isGroupLead(),
      );
      for (const w of leads) {
        const closed = await raceOperation(operation, windowPolicy.close(w));
        if (disposed || processes.get(id) !== rec || rec.operationRevision !== revision) return;
        if (!closed) return;
      }
      await raceOperation(operation, delayOperation(windowPolicy.showHideMilliseconds));
      assertOperation(operation);
      if (processes.get(id) === rec && rec.operationRevision === revision) {
        const failures: unknown[] = [];
        try {
          await raceOperation(operation, retireInstance(rec));
        } catch (error) {
          if (error instanceof AppRuntimeDisposedError) throw error;
          failures.push(error);
        }
        assertOperation(operation);
        if (processes.get(id) === rec && rec.operationRevision === revision) {
          if (VISUAL_KINDS.has(rec.entry?.kind ?? ""))
            try {
              await raceOperation(operation, stopInstance(rec));
            } catch (error) {
              failures.push(error);
            }
          discardRecord(id, rec, rec.instance, false, failures);
          await raceOperation(operation, rec.resourcesSettled);
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) throw new AggregateError(failures, "Application quit failed");
      }
    } finally {
      quitEnded?.();
      if (completion.settle && rec) {
        rec.quitting = null;
        completion.settle();
      }
      finishOperation(operation);
    }
  }

  // Auto-quit hook: after a window closes (destroyed via × / destroyWindowGroup,
  // or hidden via a tray-app's onClose), check whether the owning record still
  // keeps the app running — a live window, a tray icon, or an active visual. If
  // not, drop the record (and give the module one last onQuit() call).
  // Triggered by the cb.window.closed bus signal window-actions emits.
  //
  // Apps with module-level state (a cached `mountPromise`, a cached `win`
  // ref) MUST export an `onQuit()` that resets that state — otherwise the
  // next launch thinks it's already mounted but finds the DOM gone.
  // Apps that don't define `onQuit()` still get their yore-windows removed
  // here as a safety net, so the DOM doesn't leak; the module-state
  // staleness is on the app to fix.
  function maybeQuit(id: string) {
    assertLive();
    const rec = processes.get(id);
    if (!rec || rec.quitting) return;
    const keeps = rec.keepsRunning();
    quitDbg(keeps ? "maybeQuit keeps" : "maybeQuit discards", id, rec);
    if (keeps) return;
    forgetStart(id);
    discardRecord(id, rec);
  }

  // Tear down every tracked resource on a process record. Shared by
  // maybeQuit (cooperative — runs after mod.onQuit()) and killApp
  // (forceful — runs even if mod.onQuit() threw). The owned collections are
  // intentionally walked individually so one failing teardown doesn't
  // skip the rest.
  function sweepRecord(rec: ProcessRecord, id: string, cleanupFailures?: unknown[]) {
    const retirements: Promise<void>[] = [];
    const owned = {
      windows: [...rec.windows.keys()],
      tray: [...rec.tray.values()],
      intervals: [...rec.intervals],
      timeouts: [...rec.timeouts],
      frames: [...rec.frames],
      teardowns: [...rec.teardowns],
    };
    rec.windows.clear();
    rec.tray.clear();
    rec.intervals.clear();
    rec.timeouts.clear();
    rec.frames.clear();
    rec.keepAlives.clear();
    rec.teardowns.clear();
    const cleanupFailed = (kind: string, error: unknown) => {
      if (cleanupFailures) cleanupFailures.push(error);
      else if (kind === "frame" || kind === "teardown")
        console.error(
          `[registry] ${kind} ${kind === "frame" ? "cancellation " : ""}threw:`,
          id,
          error,
        );
    };
    try {
      rec.controller.abort();
    } catch (error) {
      cleanupFailed("abort", error);
    }
    // The worker ends once its onQuit has answered or timed out (§ 7.3); a
    // kill terminated it already.
    const worker = rec.worker;
    rec.worker = null;
    if (worker) {
      const receipt = quitReceipts.get(rec) ?? Promise.resolve();
      void receipt.catch(() => undefined).then(() => worker.terminate());
    }
    for (const win of owned.windows) {
      // A window already leaving (a dialog's sheet sliding away as its
      // program ends) finishes its departure, then goes.
      const departure = windowDeparture(win);
      if (departure) {
        void departure.then(() => {
          win.dispose();
        });
        continue;
      }
      try {
        // dispose() owns the complete semantic mount. Window.detach() is only
        // a renderer command and Recording intentionally records it without
        // retiring the MountedWidgetTree.
        win.dispose();
      } catch (error) {
        cleanupFailed("window", error);
      }
    }
    for (const onOwnerTeardown of owned.tray) {
      try {
        onOwnerTeardown?.();
      } catch (error) {
        cleanupFailed("tray", error);
      }
    }
    for (const tid of owned.intervals) {
      try {
        scheduling.clearInterval(tid);
      } catch (error) {
        cleanupFailed("interval", error);
      }
    }
    for (const tid of owned.timeouts) {
      try {
        scheduling.clearTimeout(tid);
      } catch (error) {
        cleanupFailed("timeout", error);
      }
    }
    for (const cancel of owned.frames) {
      try {
        cancel();
      } catch (error) {
        cleanupFailed("frame", error);
      }
    }
    for (const fn of owned.teardowns) {
      try {
        const completion = fn();
        retirements.push(
          Promise.resolve(completion).then(
            () => {},
            (error: unknown) => {
              cleanupFailed("teardown", error);
            },
          ),
        );
      } catch (error) {
        cleanupFailed("teardown", error);
      }
    }
    rec.resourcesSettled = Promise.all(retirements).then(() => {});
    resourceRetirements.own(rec.resourcesSettled);
  }

  // Ending an app because its source is going away with the desktop (an app
  // provider's session ending at shutdown): no prompts, no cancel, but its
  // onQuit() is awaited before its windows are released, so an editor's last
  // save lands. killApp, by contrast, releases them at once — a document's
  // final flush then finds its editor already retired.
  async function retireApp(id: string) {
    assertLive();
    const rec = processes.get(id) ?? constructingRecords.get(id);
    if (!rec || rec.tearingDown || quiescingRecords.has(rec)) return;
    const failures: unknown[] = [];
    try {
      await retireInstance(rec);
    } catch (error) {
      failures.push(error);
    }
    if (VISUAL_KINDS.has(rec.entry?.kind ?? ""))
      try {
        await stopInstance(rec);
      } catch (error) {
        failures.push(error);
      }
    if (!disposed) {
      discardRecord(id, rec, rec.instance, false, failures);
      await rec.resourcesSettled;
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Application retirement failed");
  }

  // Forceful shutdown — no prompts, no cancel. Best-effort onQuit() then
  // tear everything down regardless of what the module did. The escape
  // hatch for a wedged app (Monitor's Kill button).
  function killApp(id: string): undefined {
    assertLive();
    const rec = processes.get(id) ?? constructingRecords.get(id);
    if (!rec) return;
    forgetStart(id);
    // A worker app is ended first: nothing waits on a hung program (§ 7.3).
    const worker = rec.worker;
    rec.worker = null;
    if (worker) void worker.terminate();
    discardRecord(id, rec);
  }

  // Vite's app-entry acceptance boundary calls this with the newly evaluated
  // module namespace. Keep the desktop alive, but rebuild the changed app from
  // its normal create() factory so all retained widgets, signals, listeners, and
  // process resources cross the same teardown boundary as a real app restart.
  //
  // The toolkitApp seam is usable only when the instance's LIFECYCLE is still
  // the toolkitApp object's own. `{ ...app, add, complete }` (Tasks — scripting
  // verbs added) qualifies; `{ ...app, onQuit() { engine.teardown(); … } }` or
  // a wrapped show() that claims an emulator slot (DOOM, DOSBox, TIC-80,
  // ClassiCube) does not — that wrapper lifecycle is invisible to the seam, so
  // such an instance takes the full quit + relaunch.
  const LIFECYCLE_METHODS = ["show", "hide", "isVisible", "onQuit", "start", "stop"] as const;
  function developmentSeamOf(instance: AppInstance): AppInstance["development"] | undefined {
    const seam = instance.development;
    if (!seam) return undefined;
    const base = seam.instance as AppInstance;
    if (base === instance) return seam;
    for (const method of LIFECYCLE_METHODS) if (instance[method] !== base[method]) return undefined;
    return seam;
  }

  // Two paths. HOT: when the running instance and the new module's instance
  // both publish the toolkitApp `development` seam and the old one built every
  // live window, each window's content is released and rebuilt in place — the
  // frame keeps its geometry/stacking, and the record (with every store timer,
  // frame, or teardown registered against it) is left alone, since the modules
  // that registered them keep their identity across the update. FALLBACK:
  // quit + relaunch, restoring each window's frame rect. Multi-window/document
  // instances cannot yet be replayed because the registry does not retain the
  // arguments that opened each window. Returning false asks the dev client to
  // perform a full reload instead of silently reopening the wrong document or
  // losing windows.
  // How long the document rebuild path waits for the new module's mount before
  // giving up on the in-place rebuild (see below).
  const REBUILD_SETTLE_MS = 5000;

  async function replaceAppModuleForDevelopment(
    id: string,
    nextModule: AppModule,
    workerEntry?: string,
  ) {
    assertLive();
    const entry = manifestOf(id);
    if (!entry) return false;
    developmentModules.set(id, nextModule);

    const rec = processes.get(id);
    if (!rec?.instance) return true;
    if (typeof nextModule.create !== "function") return false;
    const runtimeOperation = beginOperation();
    const operationGeneration = runtimeOperation.generation;
    const revision = ++rec.operationRevision;
    const assertCurrent = () => {
      assertOperation(runtimeOperation);
      if (
        generation !== operationGeneration ||
        processes.get(id) !== rec ||
        rec.operationRevision !== revision
      )
        throw new AppRuntimeStaleOperationError(id);
    };
    const createNextInstance = () => {
      if (!nextModule.create) throw new Error("Replacement app factory is unavailable");
      const instance = nextModule.create(rec.factoryContext);
      try {
        assertCurrent();
      } catch (error) {
        try {
          void Promise.resolve(instance.onQuit?.()).catch((error: unknown) => {
            console.error("[registry] unpublished HMR instance onQuit rejected:", id, error);
          });
        } catch {}
        throw error;
      }
      return instance;
    };
    const ownUnpublished = (instance: AppInstance) => {
      let owned = true;
      return {
        publish() {
          owned = false;
        },
        cleanup() {
          if (!owned) return;
          owned = false;
          try {
            void Promise.resolve(instance.onQuit?.()).catch((error: unknown) => {
              console.error("[registry] unpublished HMR instance onQuit rejected:", id, error);
            });
          } catch (error) {
            console.error("[registry] unpublished HMR instance onQuit threw:", id, error);
          }
        },
      };
    };

    try {
      const windows = appWindows(id);
      const previous = rec.instance;
      const workerApp = rec.worker !== null;
      const currentWorker = (): AppWorkerHandle => {
        if (!rec.worker) throw new Error("App worker is unavailable for handoff");
        return rec.worker;
      };

      // A singleton worker app can prepare its replacement while the old
      // shadow remains visible. The new worker mounts against the cached
      // semantic frame, but its patches stay staged until show() has built
      // the view. Swap the two shadows in one task; the frame itself never
      // moves or loses its minimized/stacking state (§ 7.6).
      if (
        workerApp &&
        entry.worker &&
        currentWorker().handoffEligible &&
        windows.length === 1 &&
        windowSystem(checkedInvariant(windows[0], "required windows[0]")).instanceKey() == null &&
        rec.tray.size === 0
      ) {
        const frame = checkedInvariant(windows[0], "required windows[0]");
        const oldWorker = currentWorker();
        let replacement: AppWorkerHandle | null = null;
        const waitForStage = <T>(promise: Promise<T>, phase: string): Promise<T> =>
          raceOperation(
            runtimeOperation,
            Promise.race([
              promise,
              delayOperation(REBUILD_SETTLE_MS).then(() => {
                throw new Error(`${id}'s replacement worker did not finish ${phase}`);
              }),
            ]),
          );
        try {
          replacement = spawnAppWorker({
            app: id,
            label: entry.label,
            entry: workerEntry ?? entry.worker,
            frameMailbox: entry.workerFrameMailbox === true,
            wren: entry.workerWren === true,
            context: rec.factoryContext,
            handoffWindow: frame,
            current: () => recordScopeCurrent(rec) && rec.worker === replacement,
            apps: { quitApp, killApp, openApp, toggleAppVisibility, isAppWindowVisible },
            readAsset,
            appsCatalog: workerAppCatalog(),
            eligibleSavers: eligibleSaverIds(),
            onDeath: (error) => {
              if (processes.get(id) !== rec || rec.worker !== replacement) return;
              console.error("[registry] replacement app worker died:", id, error);
              rec.worker = null;
              discardRecord(id, rec);
              events.appDied?.({ id, label: entry.label }, error);
            },
          });
          flagLog(APP_WORKER_DEBUG, "apps-worker", "hmr staged", id, workerEntry);
          await waitForStage(replacement.ready, "create()");
          assertCurrent();
          if (rec.worker !== oldWorker) throw new AppRuntimeStaleOperationError(id);
          if (!replacement.module.create)
            throw new Error("Replacement worker factory is unavailable");
          const next = replacement.module.create(rec.factoryContext);
          await waitForStage(Promise.resolve(next.show?.()), "show()");
          assertCurrent();
          if (rec.worker !== oldWorker) throw new AppRuntimeStaleOperationError(id);
          oldWorker.retireForHandoff(frame);
          replacement.activateHandoff();
          rec.worker = replacement;
          rec.module = replacement.module;
          rec.instance = next;
          notifyProcessesChanged();
          flagLog(APP_WORKER_DEBUG, "apps-worker", "hmr swapped", id);
          void (async () => {
            try {
              await previous.onQuit?.();
            } catch (error) {
              console.error(`[hmr] ${id}: old worker onQuit failed:`, error);
            } finally {
              await oldWorker.terminate();
              flagLog(APP_WORKER_DEBUG, "apps-worker", "hmr retired old worker", id);
            }
          })();
          return true;
        } catch (error) {
          flagLog(APP_WORKER_DEBUG, "apps-worker", "hmr handoff failed", id, String(error));
          if (replacement) await replacement.terminate();
          // The original relaunch path below can rebuild a singleton even if
          // staging failed or activation retired part of the old shadow.
          assertCurrent();
        }
      }

      // Document instance windows (Text, Page, Sheet, Brush — anything mounted
      // with `instanceKey` + `document:`): the window's instanceKey is the file's
      // inode, so the argument that opened it is recoverable. Release each
      // window's content and per-window records, quit the old module, and
      // re-open every file through the NEW module's openFile — its mount hits
      // the instanceKey cache and rebuilds into the same frame (sdk/system/windows/toolkit-app.ts
      // releaseInstanceWindowForDevelopment). Any other instance-keyed window
      // (folders, notes, IM peers) has no generic open verb: full reload.
      if (
        !workerApp &&
        windows.length > 0 &&
        windows.every((win) => windowSystem(win).instanceKey() != null)
      ) {
        if (!windows.every((win) => windowSystem(win).isDocument())) return false;
        const development = await raceOperation(runtimeOperation, loadDevelopmentHost());
        assertCurrent();
        if (!windows.every(development.isInstanceWindow)) return false;
        const targets: Array<{ win: Window; entry: unknown; minimized: boolean }> = [];
        for (const win of windows) {
          const path = await raceOperation(runtimeOperation, development.currentPath(win));
          assertCurrent();
          const entry = path
            ? await raceOperation(
                runtimeOperation,
                development.stat(path).catch(() => null),
              )
            : null;
          assertCurrent();
          if (!entry) return false;
          targets.push({ win, entry, minimized: windowSystem(win).frameState().minimized });
        }
        const activeBefore = development.activeWindow();
        const next: AppInstance = createNextInstance();
        const nextOwnership = ownUnpublished(next);
        if (typeof next.openFile !== "function") {
          nextOwnership.cleanup();
          return false;
        }
        try {
          for (const { win } of targets) {
            development.releaseInstanceWindow(win);
            assertCurrent();
          }
          try {
            void Promise.resolve(previous.onQuit?.()).catch((error: unknown) => {
              console.error("[registry] onQuit rejected during hot rebuild:", id, error);
            });
          } catch (e) {
            console.error("[registry] onQuit threw during hot rebuild:", id, e);
          }
          assertCurrent();
          rec.module = nextModule;
          rec.instance = next;
          nextOwnership.publish();
        } catch (error) {
          nextOwnership.cleanup();
          throw error;
        }
        // The released frames are empty until the new module's mount rebuilds
        // them, so an openFile that throws or never reaches the mount has no
        // in-page recovery: report failure and let the dev loop reload the page.
        // The editors return show()'s promise, so this also waits for the file
        // read, the editor fill, and the per-window wiring that follow the mount.
        for (const { entry } of targets) {
          try {
            await raceOperation(runtimeOperation, next.openFile(entry));
            assertCurrent();
          } catch (e) {
            console.error(`[hmr] ${id}: openFile threw during hot rebuild:`, e);
            return false;
          }
        }
        // Backstop for an openFile that resolves without reaching the mount: the
        // frame's own rebuild signal.
        const timeout = delayOperation(REBUILD_SETTLE_MS).then(() => "timeout" as const);
        for (const { win } of targets) {
          const outcome = await raceOperation(
            runtimeOperation,
            Promise.race([development.instanceWindowRebuilt(win), timeout]),
          );
          assertCurrent();
          if (outcome === "timeout") {
            console.error(
              `[hmr] ${id}: window was not rebuilt within ${String(REBUILD_SETTLE_MS)}ms`,
            );
            return false;
          }
        }
        // The editors' show() raises and restores each window. Put back what the
        // user had: the window that was active before the edit is active after
        // it (with several documents open, the last openFile would otherwise
        // win), and a minimized document stays minimized. Each step waits out the
        // previous animation — the window actions refuse to act on an animating
        // frame, and a minimize whose frame state moves underneath it (the
        // activation change) abandons itself.
        const restoreMinimized = targets.filter((t) => t.minimized);
        const restoreActive = activeBefore?.lifecycle === "mounted" ? activeBefore : null;
        const settle = () => delayOperation(windowPolicy.showHideMilliseconds + 20);
        if (restoreActive) {
          await settle();
          assertCurrent();
          development.showWindowGroup(restoreActive);
        }
        if (restoreMinimized.length > 0) {
          await settle();
          assertCurrent();
          for (const t of restoreMinimized) development.minimizeWindow(t.win);
        }
        notifyProcessesChanged();
        assertCurrent();
        return true;
      }

      if (windows.length > 1 || windows.some((win) => windowSystem(win).instanceKey() != null))
        return false;

      const previousSeam = workerApp ? undefined : developmentSeamOf(previous);
      const previousWindow = windows[0];
      let probed: AppInstance | null = null;
      let probedOwnership: ReturnType<typeof ownUnpublished> | null = null;
      if (
        previousSeam &&
        windows.length === 1 &&
        previousWindow &&
        previousSeam.owns(previousWindow)
      ) {
        probed = createNextInstance();
        probedOwnership = ownUnpublished(probed);
        const nextSeam = developmentSeamOf(probed);
        if (nextSeam) {
          // Tray-resident apps: the old hooks.onQuit usually removes the tray
          // icon and the new hooks.onShow puts it back (Tasks, Wire,
          // Butler all `ensureTray` on show). If the rebuilt instance did NOT
          // restore it, the icon would be gone until the next launch — so fall
          // through to the full relaunch below, which rebuilds it.
          const trayBefore = rec.tray.size;
          try {
            await raceOperation(
              runtimeOperation,
              Promise.resolve(previousSeam.release(previousWindow)),
            );
            assertCurrent();
          } catch (error) {
            probedOwnership.cleanup();
            throw error;
          }
          rec.module = nextModule;
          rec.instance = probed;
          probedOwnership.publish();
          await raceOperation(runtimeOperation, nextSeam.adopt(previousWindow));
          assertCurrent();
          if (rec.tray.size >= trayBefore) {
            notifyProcessesChanged();
            return true;
          }
          console.info(`[hmr] ${id}: tray icon not restored by the rebuilt instance; relaunching`);
          probed = null; // already running; teardownApp below quits it properly
        }
      }

      const wasVisible = windows.some((win) => !windowSystem(win).frameState().minimized);
      let frameRect: ReturnType<Window["frame"]> | null = null;
      try {
        frameRect = windows[0]?.frame() ?? null;
      } catch {
        // A headless renderer may have no frame geometry to restore.
      }
      const hadAppFootprint = windows.length > 0 || rec.tray.size > 0;
      const wasVisualActive = VISUAL_KINDS.has(entry.kind) && Boolean(rec.instance.isActive?.());

      // A probed instance was created with this record's factory context. If it
      // cannot be adopted in place, it cannot cross the full-relaunch boundary:
      // the replacement record owns a new exact context. Retire the unpublished
      // probe before discarding the old record, then let loadApp create once for
      // the replacement context.
      if (probed) {
        probedOwnership?.cleanup();
        probed = null;
        probedOwnership = null;
      }
      discardRecord(id, rec);
      if (!hadAppFootprint && !wasVisualActive) {
        return true;
      }

      // Window disconnect observers run after remove(). Let the old generation's
      // unregister/maybeQuit callbacks drain while no record exists; otherwise
      // one of those callbacks can mistake the new generation's just-created
      // record for the dead one and sweep the replacement window.
      await raceOperation(runtimeOperation, delayOperation(0));
      assertOperation(runtimeOperation);

      const nextRecord = ensureRecord(id);
      nextRecord.module = nextModule;
      const nextInstance = await raceOperation(runtimeOperation, loadApp(id));

      if (wasVisualActive) {
        await raceOperation(runtimeOperation, nextInstance.start?.());
      } else if (entry.kind === "app" && hadAppFootprint) {
        await raceOperation(runtimeOperation, nextInstance.show?.());
        // The relaunched window would otherwise land on the next cascade slot.
        const reopened = appWindows(id);
        const reopenedWindow = reopened[0];
        if (frameRect && reopened.length === 1 && reopenedWindow)
          reopenedWindow.setGeometry(frameRect);
        if (!wasVisible) nextInstance.hide?.();
      }
      return true;
    } finally {
      finishOperation(runtimeOperation);
    }
  }

  // Cooperative stop for a visual. Visuals have no onQuit() hook and
  // own no DOM/tray footprint, so the quit/maybeQuit flow doesn't
  // fit. Used by launchApp's toggle and the mutual-exclusion sweep when
  // another visual takes over the desktop layer. Also clears any resources
  // the visual registered through proc.* so an uncooperative stop() can't
  // leak.
  function unloadVisual(id: string) {
    const rec = processes.get(id);
    if (!rec || rec.tearingDown) return;
    rec.tearingDown = true;
    rec.operationRevision++;
    const pending = pendingLoads.get(id);
    if (pending?.record === rec) {
      pendingLoads.delete(id);
      pending.operation.cancel(new AppRuntimeStaleOperationError(id));
    }
    try {
      if (rec.instance?.isActive?.()) stopDetachedVisual(id, rec);
    } catch (e) {
      console.error("[registry] stop threw:", id, e);
    }
    if (processes.get(id) === rec) processes.delete(id);
    rec.instance = null;
    rec.instanceOwner = null;
    sweepRecord(rec, id);
    if (!disposed) notifyProcessesChanged();
  }

  // Auto-quit on last-window-closed. The bus signal fires after the close
  // fade completes. A destroyed window (× / destroyWindowGroup) is already
  // detached by now — drop its registry ref so a kept-alive app (one with a
  // tray icon) doesn't accumulate dead window references across close/reopen
  // cycles. Hidden windows (minimize, or a tray app's onClose) stay
  // connected and remain registered for re-show. Defer maybeQuit one tick so
  // every cluster member is settled before it re-checks.
  const unsubscribeWindowClosed = events.onWindowClosed((settlement) => {
    const appWindow = settlement.window;
    const id = appWindow.app();
    if (!id) return;
    const rec = processes.get(id);
    // A close source can be shared by multiple runtimes, and a delayed
    // settlement can outlive the process generation that owned its window.
    // Admit only the exact semantic Window owned by the current record before
    // unregistering, notifying subscribers, or scheduling maybe-quit work.
    if (!rec?.windows.has(appWindow)) return;
    if (settlement.disposition === "detached") unregisterWindow(id, appWindow);
    quitDbg(`window closed (${settlement.disposition})`, id, rec);
    scheduleOperation(() => {
      if (processes.get(id) === rec && !rec.quitting && !rec.keepsRunning()) {
        quitDbg("last window closed: discards", id, rec);
        discardRecord(id, rec);
      }
    }, 0);
  });

  // A close is the start of an app's end, as a quit is, and is noted as early:
  // before the close action and the fade, which the event above comes after.
  const unsubscribeWindowLeaving = onWindowLeaving((appWindow, over) => {
    const rec = processes.get(appWindow.app() ?? "");
    if (!rec?.windows.has(appWindow)) return;
    // A turn longer: the last window's end is looked at then (above).
    const noticed = over.then(
      () =>
        new Promise<void>((resolve) => {
          scheduling.setTimeout(resolve, 0);
        }),
    );
    rec.leaving.add(noticed);
    void noticed.then(() => rec.leaving.delete(noticed));
  });

  // ── Process + service listings ───────────────────────────────────────

  // Rows for the Monitor app's Processes tab. Sorted by label.
  function listRunningProcesses() {
    const out = [];
    for (const [id, rec] of processes) {
      if (!rec.isAlive()) continue;
      const entry = rec.entry;
      out.push({
        id,
        label: entry?.label || id,
        icon: entry?.icon || null,
        kind: entry?.kind || "app",
        isVisual: VISUAL_KINDS.has(entry?.kind ?? ""),
        windowCount: [...rec.windows.keys()].filter(
          (semanticWindow) => isMounted(semanticWindow) && !semanticWindow.isClosed(),
        ).length,
        hasTray: rec.tray.size > 0,
      });
    }
    out.sort((a, b) => a.label.localeCompare(b.label));
    return out;
  }

  // ── Services ─────────────────────────────────────────────────────────
  // Background subsystems with no window or tray (e.g. the net-fs lobby).
  // The Monitor surfaces them in a distinct section. Each spec is
  // { label, isActive(), quit() }. Listeners subscribe to
  // TOPIC_SERVICES_CHANGED for live updates without polling.

  interface ServiceSpec {
    label?: string;
    isActive: () => boolean;
    /** Optional per-package check for multi-package apps: when false, removing
     *  `pkgId` does not require quitting the running owner app. */
    usesPackage?: (pkgId: string) => boolean;
    /** What runs out of `pkgId` now, by the names the user knows: what a
     *  question about removing the package tells them they would lose. */
    runs?: (pkgId: string) => readonly string[];
    /** Shuts down what runs out of `pkgId`, as the app's own command does and
     *  with what that asks; false when the user cancelled. Without it the whole
     *  app quits. */
    stop?: (pkgId: string) => Promise<boolean>;
    quit?: (() => boolean) | (() => void) | (() => Promise<unknown>);
  }
  const services = new Map<string, ServiceSpec>();

  function registerService(id: string, spec: ServiceSpec | null | undefined) {
    assertLive();
    if (!id || typeof spec?.isActive !== "function") return;
    services.set(id, spec);
    notifyServicesChanged();
  }

  function serviceUsesPackage(id: string, pkgId: string): boolean | undefined {
    const spec = services.get(id);
    if (!spec?.usesPackage) return undefined;
    try {
      return spec.usesPackage(pkgId);
    } catch (e) {
      console.warn("[registry] service usesPackage threw:", id, e);
      return true;
    }
  }

  function serviceRuns(id: string, pkgId: string): readonly string[] {
    try {
      return services.get(id)?.runs?.(pkgId) ?? [];
    } catch (e) {
      console.warn("[registry] service runs threw:", id, e);
      return [];
    }
  }

  /** Null when the service leaves it to quitting the app. */
  function stopServiceRuns(id: string, pkgId: string): Promise<boolean> | null {
    return services.get(id)?.stop?.(pkgId) ?? null;
  }

  function listActiveServices() {
    const out = [];
    for (const [id, spec] of services) {
      try {
        if (!spec.isActive()) continue;
      } catch (e) {
        console.warn("[registry] service isActive threw:", id, e);
        continue;
      }
      out.push({ id, label: spec.label || id, quit: spec.quit });
    }
    out.sort((a, b) => a.label.localeCompare(b.label));
    return out;
  }

  function notifyServicesChanged() {
    events.servicesChanged();
  }

  // Public alias — file-opener.js shares this cache so opening a file via
  // a creator/type lookup uses the same module instance as launching the
  // app from the Start menu.
  const loadAppModule = (id: string) => loadApp(id);

  function commitLaunch(id: string, instance: AppInstance) {
    const rec = processes.get(id);
    if (!rec || rec.instance !== instance) throw new AppRuntimeStaleOperationError(id);
    rec.instanceOwner = null;
  }

  function rollbackLaunch(id: string, instance: AppInstance | null, operation: RuntimeOperation) {
    if (!instance) return;
    const rec = processes.get(id);
    if (rec?.instance === instance && rec.instanceOwner === operation) discardRecord(id, rec);
  }

  // Focus-or-launch — show the app's window (or activate a visual) and
  // never hide/stop it as a side-effect. Used by entrypoints whose
  // semantics are "open this app", not "toggle": Start menu, Run dialog,
  // Quick Launch, file-opener (double-click), taskbar right-click "Open".
  // Tray icons use `toggleAppVisibility` instead (clicking a tray icon
  // for an open app should hide it, since the tray entry persists).
  async function openApp(id: string, ...args: unknown[]) {
    const operation = beginOperation();
    let mod: AppInstance | null = null;
    const started = performance.now();
    const trace = (step: string, ...values: unknown[]) => {
      flagLog(
        LAUNCH_DEBUG,
        "apps-launch",
        id,
        step,
        `+${(performance.now() - started).toFixed(0)}ms`,
        ...values,
      );
    };
    trace("open");
    try {
      const entry = manifestOf(id);
      if (!entry) return missingApp(id);
      if (playedByHost(entry, id)) return;
      mod = await raceOperation(operation, loadApp(id, operation));
      trace("loaded", { worker: processes.get(id)?.worker != null });
      if (entry.kind === "app") {
        await raceOperation(operation, mod.show?.(...args));
        trace("shown");
        commitLaunch(id, mod);
        return;
      }
      if (VISUAL_KINDS.has(entry.kind)) {
        // Already active → no-op (Start-menu "Wallpaper > X" shouldn't
        // turn off the wallpaper).
        if (mod.isActive?.()) {
          commitLaunch(id, mod);
          return;
        }
        for (const [otherId, otherEntry] of Object.entries(APPS)) {
          if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
          if (otherId === id) continue;
          if (!isLoaded(otherId)) continue;
          unloadVisual(otherId);
        }
        await raceOperation(operation, mod.start?.(...args));
        trace("started");
        commitLaunch(id, mod);
      }
    } catch (error) {
      trace("failed", error instanceof Error ? error.message : String(error));
      rollbackLaunch(id, mod, operation);
      launchFailed(id, error);
      throw error;
    } finally {
      finishOperation(operation);
    }
  }

  // Toggle visibility: show ↔ hide for app windows; start ↔ stop for
  // visuals (with mutual exclusion across wallpaper and saver).
  // Args forwarded to mod.start() / mod.show(). Use for tray icon
  // onClick — launchers (Start menu, Run dialog, file open, Quick
  // Launch) must call openApp instead so they never accidentally close
  // an already-running app.
  async function toggleAppVisibility(id: string, ...args: unknown[]) {
    const operation = beginOperation();
    let mod: AppInstance | null = null;
    try {
      const entry = manifestOf(id);
      if (!entry) return missingApp(id);
      if (!isAppActive(id) && playedByHost(entry, id)) return;
      mod = await raceOperation(operation, loadApp(id, operation));
      if (entry.kind === "app") {
        if (mod.isVisible?.()) await raceOperation(operation, mod.hide?.());
        else await raceOperation(operation, mod.show?.(...args));
        commitLaunch(id, mod);
        return;
      }
      if (VISUAL_KINDS.has(entry.kind)) {
        if (mod.isActive?.()) {
          unloadVisual(id);
          return;
        }
        // Mutual exclusion: stop any visual that's already loaded + active.
        // Only check apps we've already loaded — unloaded ones can't be active.
        for (const [otherId, otherEntry] of Object.entries(APPS)) {
          if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
          if (otherId === id) continue;
          if (!isLoaded(otherId)) continue;
          unloadVisual(otherId);
        }
        await raceOperation(operation, mod.start?.(...args));
        commitLaunch(id, mod);
        return;
      }
    } catch (error) {
      rollbackLaunch(id, mod, operation);
      launchFailed(id, error);
      throw error;
    } finally {
      finishOperation(operation);
    }
  }

  // Synchronous "is this app active right now" — used by menus to render
  // checkmarks. False for any app whose instance hasn't been created yet.
  function isAppActive(id: string) {
    const inst = processes.get(id)?.instance;
    if (!inst) return false;
    const entry = manifestOf(id);
    if (entry?.kind === "app") return !!inst.isVisible?.();
    if (VISUAL_KINDS.has(entry?.kind ?? "")) return !!inst.isActive?.();
    return false;
  }

  // Non-toggling start. Stops any currently-running visual (mutual
  // exclusion) before starting the requested one. Idempotent: if the
  // target is already running, this is a no-op.
  const visualStarts = new Map<string, Set<RuntimeOperation>>();
  async function startApp(id: string, ...args: unknown[]) {
    const entry = manifestOf(id);
    if (entry && playedByHost(entry, id)) return null;
    return startVisual(id, ...args);
  }

  /** A saver lies over everything and takes no input, so only the host's
   *  runner may put one up: whoever else starts one asks the host to. */
  function playedByHost(entry: AppManifest, id: string): boolean {
    if (entry.kind !== "saver" || !events.playSaver) return false;
    events.playSaver(id);
    return true;
  }

  /** What `startApp` does, for the host's own saver runner too. */
  async function startVisual(id: string, ...args: unknown[]) {
    const operation = beginOperation();
    let starts = visualStarts.get(id);
    if (!starts) visualStarts.set(id, (starts = new Set()));
    starts.add(operation);
    let mod: AppInstance | null = null;
    try {
      const entry = manifestOf(id);
      if (!entry) return missingApp(id);
      if (!VISUAL_KINDS.has(entry.kind)) {
        throw new Error("startApp only valid for visual kinds (wallpaper/saver): " + id);
      }
      mod = await raceOperation(operation, loadApp(id, operation));
      assertOperation(operation);
      if (mod.isActive?.()) {
        commitLaunch(id, mod);
        return mod;
      }
      for (const [otherId, otherEntry] of Object.entries(APPS)) {
        if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
        if (otherId === id) continue;
        if (!isLoaded(otherId)) continue;
        unloadVisual(otherId);
      }
      await raceOperation(operation, mod.start?.(...args));
      assertOperation(operation);
      commitLaunch(id, mod);
      return mod;
    } catch (error) {
      rollbackLaunch(id, mod, operation);
      launchFailed(id, error);
      throw error;
    } finally {
      starts.delete(operation);
      if (!starts.size && visualStarts.get(id) === starts) visualStarts.delete(id);
      finishOperation(operation);
    }
  }

  // Non-toggling stop. No-op if the app isn't loaded or isn't active.
  function stopApp(id: string) {
    const starts = visualStarts.get(id);
    visualStarts.delete(id);
    for (const operation of starts ?? []) operation.cancel(new AppRuntimeStaleOperationError(id));
    const entry = manifestOf(id);
    if (!entry) return;
    if (VISUAL_KINDS.has(entry.kind)) unloadVisual(id);
  }

  // id of the currently-active visual (wallpaper/saver), or null.
  // Used by the screensaver orchestrator to honour the "saver replaces
  // wallpaper" rule.
  function currentVisualId() {
    for (const [id, entry] of Object.entries(APPS)) {
      if (!VISUAL_KINDS.has(entry.kind)) continue;
      const inst = processes.get(id)?.instance;
      if (inst && inst.isActive?.()) return id;
    }
    return null;
  }

  // All ids eligible for the screensaver pool — only `kind: 'saver'`.
  // Wallpapers stay out of the saver rotation, but the visual
  // mutual exclusion in launchApp/startApp/currentVisualId still spans
  // both because they share the full-desktop layer (one at a time).
  function eligibleSaverIds() {
    return Object.entries(APPS)
      .filter(([, entry]) => entry.kind === "saver")
      .map(([id]) => id);
  }

  // ── VFS / launcher helpers ────────────────────────────────────────────

  // All apps of a given kind, in declared order. Each result is
  // `{ id, label, kind, category, icon }`. Used by the VFS listing mounts
  // to populate /Apps, /Apps/Games, /System/Toys,
  // /System/Savers.
  //
  // `category` defaults to `kind` but can be overridden per entry to place
  // a windowed app elsewhere (e.g. kind:'app' for launch semantics but
  // category:'game-beta' so it sits in /Apps/Games/Beta).
  function appsByKind(kind: string) {
    const out = [];
    for (const [id, entry] of Object.entries(APPS)) {
      if (entry.kind !== kind) continue;
      out.push({
        id,
        label: entry.label,
        kind: entry.kind,
        category: entry.category || entry.kind,
        icon: entry.icon,
      });
    }
    return out;
  }

  // All apps with a given listing-category. The /Apps and
  // /Apps/Games mounts use this so entries can opt into the Games
  // folder without changing their launch kind.
  function appsByCategory(category: string) {
    return appsInCategory(APPS, category);
  }

  // Disc packages (issue #288) an app declares via its `packages` manifest
  // field, in manifest order. A bare string is a required component;
  // { id, optional: true } is a selectable optional one, and `label`,
  // `group` and `description` place it in the Setup wizard's component
  // tree. Returns [] for apps that declare none.
  function appPackages(appId: string): (AppPackageSpec & { optional: boolean })[] {
    const list = manifestOf(appId)?.packages;
    if (!Array.isArray(list)) return [];
    return list.map((p) =>
      typeof p === "string" ? { id: p, optional: false } : { ...p, optional: !!p.optional },
    );
  }

  // Reverse lookup: which app declares `pkgId` in its manifest, or null if
  // no app claims it (e.g. the standalone 'sample' test package). Used by
  // the Add/Remove control panel to label each disc with its owning app.
  /** @param {string} pkgId @returns {string | null} */
  function ownerOfPackage(pkgId: string): string | null {
    for (const [id, entry] of Object.entries(APPS)) {
      if (!Array.isArray(entry.packages)) continue;
      for (const p of entry.packages) {
        if ((typeof p === "string" ? p : p.id) === pkgId) return id;
      }
    }
    return null;
  }

  // Canonical VFS .app path for a registry id (e.g. 'notes' →
  // '/Apps/Accessories/Notes.app'). Mirrors the mapping appEntry in
  // vfs/entries.js uses to populate /Apps. Returns null for shells like
  // Filer that don't surface under /Apps at all.
  const CATEGORY_PATHS: Record<string, string> = {
    app: "/Apps/",
    accessories: "/Apps/Accessories/",
    reference: "/Apps/Reference/",
    personal: "/Apps/Personal/",
    system: "/Apps/System/",
    game: "/Apps/Games/",
    "game-beta": "/Apps/Games/Beta/",
    legacy: "/Apps/Legacy/",
    internet: "/Apps/Internet/",
    media: "/Apps/Media/",
    studio: "/Apps/Studio/",
    desk: "/Apps/Desk/",
    setting: "/System/Settings/",
  };
  function appPath(id: string) {
    const entry = manifestOf(id);
    if (!entry) return null;
    const cat = entry.category || entry.kind;
    const base = CATEGORY_PATHS[cat];
    if (!base) return null; // 'shell' (Filer/PC), wallpaper, saver — not under /Apps
    return entry.installedPath ?? base + entry.label + ".app";
  }

  // Flat list of every `creates` entry across the registry, paired with
  // the owning app id so the create-flow can stamp a creator tag onto
  // the new record. Used by the desktop "New" submenu (and Filer's
  // folder-empty-area menu, eventually) to populate items dynamically —
  // no per-call-site hard-coding of "Folder / Note".
  //
  // Result shape: [{ appId, label, type, defaultName, defaultRecord,
  //                  create? (optional async override), icon? }, ...]
  function creatableFiles(): CreatableFile[] {
    const out: CreatableFile[] = [];
    for (const [appId, app] of Object.entries(APPS)) {
      if (!Array.isArray(app.creates)) continue;
      for (const spec of app.creates) {
        out.push({ appId, icon: app.fileIcon || app.icon || null, ...spec });
      }
    }
    return out;
  }

  // File glyph for a VFS entry type, derived from the registry:
  //   - If the owning app declares `fileIcon`, use it as-is (single
  //     standalone glyph). Used when the file's appearance shouldn't
  //     reference the launcher icon at all (folders, pages).
  //   - Otherwise, compose a generic file-shape with the owning app's
  //     launcher `icon` overlaid in the corner — classic Mac "doc with
  //     creator badge" look.
  //   - Returns a string (single class) or { base, overlay } (composed).
  //     Renderers handle both shapes.
  //
  // Two distinct icons per app:
  //   icon      — launcher glyph (Start menu, desktop alias).
  //   fileIcon  — explicit file glyph (no composition). Set when the
  //               composed look would be redundant or wrong.
  function iconForType(type: string | null | undefined) {
    if (!type) return null;
    for (const app of Object.values(APPS)) {
      if (!Array.isArray(app.opens) || !app.opens.includes(type)) continue;
      if (app.fileIcon) return app.fileIcon;
      if (app.icon) return { base: "px-file-text", overlay: app.icon };
      return null;
    }
    return null;
  }

  function dispose(): Promise<void> {
    if (disposePromise) return disposePromise;
    let resolveDispose!: () => void;
    let rejectDispose!: (error: unknown) => void;
    disposePromise = new Promise<void>((resolve, reject) => {
      resolveDispose = resolve;
      rejectDispose = reject;
    });
    // Snapshot first: lifecycle hooks may mutate the map, but disposal owns
    // only the records present when this generation began shutting down.
    const recordsToDispose = [
      ...Array.from(processes),
      ...Array.from(constructingRecords).filter(([id, rec]) => processes.get(id) !== rec),
    ];
    for (const [, rec] of recordsToDispose) quiescingRecords.add(rec);
    disposed = true;
    generation++;

    void (async () => {
      const failures: unknown[] = [];
      try {
        unsubscribeWindowClosed();
        unsubscribeWindowLeaving();
      } catch (error) {
        failures.push(error);
      }
      for (const operation of pendingOperations) operation.cancel(disposedError());
      for (const timer of scheduledOperations) {
        try {
          scheduling.clearTimeout(timer);
        } catch (error) {
          failures.push(error);
        }
      }
      scheduledOperations.clear();
      for (const reject of pendingDelayRejectors.values()) {
        try {
          reject(disposedError());
        } catch (error) {
          failures.push(error);
        }
      }
      pendingDelayRejectors.clear();

      // Every lifecycle hook runs while its captured record and process VFS
      // are still current. Only after all accepted asynchronous saves settle
      // do we invalidate scopes and release windows/teardowns.
      const lifecycleFailures = await Promise.all(
        recordsToDispose.map(async ([, rec]) => {
          const recordFailures: unknown[] = [];
          try {
            await retireInstance(rec);
          } catch (error) {
            recordFailures.push(error);
          }
          if (VISUAL_KINDS.has(rec.entry?.kind ?? ""))
            try {
              await stopInstance(rec);
            } catch (error) {
              recordFailures.push(error);
            }
          return recordFailures;
        }),
      );
      for (const recordFailures of lifecycleFailures) failures.push(...recordFailures);

      for (const [id, rec] of recordsToDispose) {
        quiescingRecords.delete(rec);
        discardRecord(id, rec, rec.instance, false, failures);
      }
      quiescingRecords.clear();
      constructingRecords.clear();
      pendingLoads.clear();
      developmentModules.clear();

      try {
        await resourceRetirements.settled();
      } catch (error) {
        failures.push(error);
      }

      const serviceQuits = [...services.values()].map(async (service) => {
        if (!service.quit) return;
        await service.quit();
      });
      services.clear();
      const serviceResults = await Promise.allSettled(serviceQuits);
      for (const result of serviceResults)
        if (result.status === "rejected") failures.push(result.reason);
      if (failures.length)
        rejectDispose(new AggregateError(failures, "Application runtime disposal failed"));
      else resolveDispose();
    })().catch(rejectDispose);
    return disposePromise;
  }

  return {
    APPS,
    registerDynamicApp,
    registerProvidedApp,
    unregisterProvidedApp,
    unregisterDynamicApp,
    captureProcessScope,
    getProc,
    registerWindow,
    unregisterWindow,
    appWindows,
    isAppWindowVisible,
    registerTrayIcon,
    unregisterTrayIcon,
    quitApp,
    maybeQuit,
    killApp,
    retireApp,
    replaceAppModuleForDevelopment,
    listRunningProcesses,
    registerService,
    serviceUsesPackage,
    serviceRuns,
    stopServiceRuns,
    listActiveServices,
    notifyServicesChanged,
    loadAppModule,
    openApp,
    toggleAppVisibility,
    isAppActive,
    startApp,
    startVisual,
    stopApp,
    currentVisualId,
    eligibleSaverIds,
    appsByKind,
    appsByCategory,
    appPackages,
    ownerOfPackage,
    appPath,
    creatableFiles,
    iconForType,
    dispose,
  };
}

export type AppRuntime = ReturnType<typeof createAppRuntime>;
