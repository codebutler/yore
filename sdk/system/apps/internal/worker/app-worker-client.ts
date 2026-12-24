import { requiredValue as checkedInvariant } from "../../../../platform/required-value.ts";
import { YoreError } from "../../../../std/errors.ts";
import { promiseFrom } from "../../../../std/promise.ts";
import { propertyAt } from "../../../../std/record.ts";
import type { JsonValue } from "../../../../std/json-value.ts";
// app-worker-client.ts — main's side of an app that runs in a worker
// (#1973 § 2.2, § 6, § 7). `spawnAppWorker` starts the worker, binds the
// services it calls (windows, vfs, apps, storage…) to this process's
// `AppFactoryContext`, keeps a `ShadowTree` per window, and hands the
// registry a proxy `AppInstance` whose asynchronous methods are RPCs and
// whose `isVisible()` is answered from main's own windows.
//
// Liveness (§ 7.5): while the worker lives, a `ping` goes every half budget
// and a `pong` is due within a budget; a missing one marks every window of
// the app Not Responding — the typed frame state #1986 added, which the
// frame renders — and asks through the window system's own prompt (Wait /
// Quit App); the next `pong` clears it. The main-thread detector (#1986)
// watches a window's own budget and never trips for a worker that spins,
// since main is idle then; where it has already flagged a window, this
// watchdog sets the state and leaves the prompt to it, so there is one.
//
// `localStorage["yore.apps.workerDebug"]="1"` traces every message on both
// threads as `[apps-worker]`; `globalThis.yoreAppWorkers.dump()` tables each
// app's messages, bytes, hop latency and stalls (§ 8.4).

import type { HostWorker, OwnedHostWorker } from "../../../../platform/host-worker.ts";
import { appWorkers } from "./app-worker-factory.ts";
import {
  canDrainHeldWindowPatch,
  ownFrameEndPatchDrain,
} from "../../../../platform/window-work.ts";
import { storageHost } from "../../../../platform/storage-host.ts";
import { readLocalStorage } from "../../../../platform/storage.ts";
import { speechAudioBound } from "../../../../platform/speech.ts";
import { pdfEngineBound } from "../../../../platform/pdf.ts";
import { canSpawnPainterWorkers } from "../../../../gui/internal/painter-workers.ts";
import { hasMeshHost } from "../../../../gui/internal/mesh-host.ts";
import {
  isAutomatedBrowser,
  onPageHide,
  onVisibilityChange,
  pageHref,
  pageOrigin,
  pageSearch,
} from "../../../../platform/lifecycle.ts";
import { portableLinkBase } from "../../../../platform/portable-link-base.ts";
import type { KeyInput } from "../../../../platform/keyboard.ts";
import type { UiEnvironment, UiMount } from "../../../../platform/ui-environment.ts";
import type { WidgetId } from "../../../../platform/renderer/types.ts";
import { shortcutPlatform, shortcutsInBrowserTab } from "../../../../gui/shortcuts.ts";
import { addForeignMenu } from "../../../../gui/internal/menu-engine.ts";
import { widgetKernel } from "../../../../gui/internal/widget-kernel-access.ts";
import { mountedEnvironmentOf } from "../../../../gui/environment.ts";
import {
  APP_WORKER_DEBUG,
  APP_WORKER_TRACE_DEBUG,
  wallMs,
  type FrameMirror,
  type InputRoundTrace,
  type MainMessage,
  type Unsequenced,
  type WindowRef,
  type WorkerAppMeta,
  type WorkerDocumentCallback,
  type WorkerDocumentCfg,
  type WorkerMessage,
  type WorkerScreensaverState,
} from "../../../../gui/internal/app-worker-protocol.ts";
import { registerWidgetSource } from "../../../../gui/internal/widget-path.ts";
import { createShadowNode, ShadowTree } from "../../../../gui/internal/shadow-tree.ts";
import { windowFrameNode } from "../../../../gui/internal/window-frame/frame-node.ts";
import {
  SYNC_RESULT_CANVAS_BYTES,
  answerSyncBoolRead,
  answerSyncRectRead,
  answerSyncValueNone,
  answerSyncValueRead,
} from "../../../../gui/internal/app-worker-sync-read.ts";
import { moduleWorkersBootThroughBlob } from "../../../../platform/module-worker-boot.ts";
import { windowSystem, type Window } from "../../../../gui/internal/widgets/window.ts";
import { desktopWorkArea } from "../../../../platform/desktop-area.ts";
import { windowEffectsAvailable } from "../../../../platform/renderer/window-effects.ts";
import { desktopEnvironment, isMobile, isTouch } from "../../../environment.ts";
import { messageDialog } from "../../../dialog.ts";
import {
  desktopWindowSystem,
  hasDesktopWindowSystem,
} from "../../../windows/internal/desktop-window-binding.ts";
import { ResponsivenessPrompt } from "../../../windows/internal/responsiveness-prompt.ts";
import { getConfig as getScreensaverConfig } from "../../../screensaver/internal/policy.ts";
import { screensaverActive } from "../../../screensaver/internal/active.ts";
import {
  emit as busEmit,
  onAny as busOnAny,
  readExistingProperty,
  setBridgedProperty,
  snapshotProperties,
} from "../../../bus.ts";
import type { AppFactoryContext, AppInstance, AppModule } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { FileWatch } from "../../../files.ts";
import {
  closeFramePatchMailbox,
  createFramePatchMailbox,
  framePatchReady,
  takeFramePatch,
  takeWindowFramePatch,
} from "./frame-patch-mailbox.ts";
import { OrderedWorkerMessages } from "./ordered-worker-messages.ts";
import { namedFolderTable } from "./worker-folders.ts";
import { noteStranger } from "../../../program/internal/calling.ts";
import { mayBeUnsaved, noteLastSaved } from "../../../documents/internal/last-save.ts";
import { mainTellHandler } from "../../../scripting/internal/tell-transport.ts";
import {
  createWorkerServiceHandlers,
  desktopWorkerServiceHandler,
  desktopWorkerStateBridge,
  rehydrateWorkerDocumentCfg,
  type DesktopWorkerStateSubscription,
} from "./worker-service-handlers.ts";

/** The watchdog's budget: a `pong` later than this is a stall (§ 7.5). */
export const APP_WORKER_BUDGET_MS = 5000;

/** How long an open menu may leave a key unanswered before the desktop closes
 *  it: until then every key is the menu's, and nothing else can be typed. */
const MENU_ANSWER_MS = 1000;

/** How many latency samples each history keeps (a bounded instrument). */
export const SAMPLE_HISTORY = 512;

function sample(history: number[], value: number): void {
  history.push(value);
  if (history.length > SAMPLE_HISTORY) history.splice(0, history.length - SAMPLE_HISTORY);
}

// The RPC returns the actual host result. Its synchronous storage contract
// ignores these values, but the transport must not erase an injected result.
interface RpcStorage {
  set(key: string, value: string): unknown;
  delete(key: string): unknown;
  clear(): unknown;
}

export interface AppWorkerApps {
  quitApp(id: string): Promise<void>;
  /** The RPC forwards the actual host result, including an awaitable completion. */
  killApp(id: string): unknown;
  openApp(id: string, ...args: unknown[]): Promise<void>;
  toggleAppVisibility?(id: string, ...args: unknown[]): Promise<void>;
  isAppWindowVisible(id: string): boolean;
  /** Optional override for `scripting.tell` RPCs (tests); defaults to `tell()`
   *  from `sdk/system/scripting/apps.ts` with the worker's trusted `Program`. */
  tellApp?(
    id: string,
    verb: string,
    args: JsonValue | null,
    opts?: { readonly timeout?: number; readonly window?: string },
  ): Promise<JsonValue>;
}

export interface AppWorkerOptions {
  readonly app: string;
  /** The app's label, for what the user is told ("Tips is not responding"). */
  readonly label?: string;
  /** The entry module's URL (the manifest's `worker`). */
  readonly entry: string;
  /** This app benefits from same-frame Skia patch publication. */
  readonly frameMailbox?: boolean;
  readonly context: AppFactoryContext;
  /** Whether the process generation that spawned this worker is still the
   *  app's: a retired worker (its record swept, its onQuit still running)
   *  may finish what its context allows, but may not act on the app by
   *  id — that app may be its own replacement by now (§ 7.3). */
  readonly current: () => boolean;
  /** During HMR the new worker builds against this existing singleton frame.
   *  Its shadow stays staged until the registry switches generations. */
  readonly handoffWindow?: Window;
  readonly apps: AppWorkerApps;
  /** The worker died or faulted; the registry kills the app. */
  readonly onDeath: (error: Error) => void;
  readonly budgetMs?: number;
  /** How long an open menu waits for the worker's answer to a key or an
   *  outside press before the desktop closes it. For half as long after that
   *  the keys are still the menu's. */
  readonly menuAnswerMs?: number;
  /** What a stall shows; the default is the Wait / Quit App sheet. */
  readonly onNotResponding?: (control: { quit(): void; wait(): void }) => void;
  readonly onResponding?: () => void;
  /** Read a bundled host asset by relative path (for `environment.services.assets.read`). */
  readonly readAsset?: (path: string) => Promise<Uint8Array>;
  /** Safe read-only app catalog metadata mirrored into the worker. */
  readonly appsCatalog?: readonly WorkerAppMeta[];
  /** Eligible screensaver app ids mirrored into the worker. */
  readonly eligibleSavers?: readonly string[];
  /** Bootstrap full Wren host bindings inside the worker (opt-in via manifest.workerWren). */
  readonly wren?: boolean;
  /** Explicit URL for the worker Wren bootstrap module (overrides desktop init bridge). */
  readonly wrenBootstrapUrl?: string;
}

export interface AppWorkerStats {
  readonly app: string;
  messagesIn: number;
  messagesOut: number;
  bytesIn: number;
  bytesOut: number;
  /** Messages by kind, each way: which traffic dominates when a count is high. */
  readonly kindsIn: Record<string, number>;
  readonly kindsOut: Record<string, number>;
  /** Worker flush → main applied, per patches message, in ms; the last
   *  `SAMPLE_HISTORY` only. */
  readonly hops: number[];
  /** Main relayed → worker handled, per event, in ms; the last `SAMPLE_HISTORY`. */
  readonly eventHops: number[];
  /** Worker flush → main's message task started, per patches message, in
   *  ms: the part of a hop spent waiting for main (a frame being drawn, a
   *  long task), as against `apply`. The last `SAMPLE_HISTORY`. */
  readonly queueWaits: number[];
  readonly workerFlushes: number[];
  /** Flag-gated cross-thread input phases, on one wall clock. */
  readonly inputTraces: Array<
    InputRoundTrace & { receivedAt: number; applyStart: number; applyEnd: number }
  >;
  worstApplyMs: number;
  /** Totals over the app's windows: main `apply` time, split into the
   *  kernel's state application and the renderer's flush behind it. */
  applyMs: number;
  patchMs: number;
  flushMs: number;
  stalls: number;
  notResponding: boolean;
  alive: boolean;
  frameMailboxWins: number;
  frameMailboxEnabled: boolean;
}

export interface AppWorkerHandle {
  readonly module: AppModule;
  /** Settles once `create()` ran in the worker and its methods are
   *  installed on the proxy instance; rejects when the entry failed. */
  readonly ready: Promise<void>;
  readonly stats: AppWorkerStats;
  /** End the worker at once; pending RPCs reject. Idempotent. */
  terminate(): Promise<void>;
  /** Stop the retired generation from relaying or changing its old frame. */
  retireForHandoff(win: Window): void;
  /** Apply the staged generation under the same frame, all in one task. */
  activateHandoff(): void;
  /** Only a singleton frame without an old onClose closure can be adopted. */
  readonly handoffEligible: boolean;
  readonly alive: boolean;
}

interface Registry {
  readonly handles: Map<string, AppWorkerHandle>;
  dump(): Record<string, unknown>[];
}

declare global {
  /** Optional diagnostics installed when the app-worker host is loaded. */
  var yoreAppWorkers: Registry | undefined;
}

function quantile(values: readonly number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return checkedInvariant(
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))],
    "required sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]",
  );
}

const registry: Registry = {
  handles: new Map(),
  dump() {
    const rows = [...this.handles.values()].map((handle) => {
      const s = handle.stats;
      return {
        app: s.app,
        alive: s.alive,
        messagesIn: s.messagesIn,
        messagesOut: s.messagesOut,
        bytesIn: s.bytesIn,
        bytesOut: s.bytesOut,
        kindsIn: { ...s.kindsIn },
        kindsOut: { ...s.kindsOut },
        hops: s.hops.length,
        hopMedianMs: quantile(s.hops, 0.5),
        hopP95Ms: quantile(s.hops, 0.95),
        hopMaxMs: s.hops.length ? Math.max(...s.hops) : null,
        queueWaitMedianMs: quantile(s.queueWaits, 0.5),
        queueWaitP95Ms: quantile(s.queueWaits, 0.95),
        eventHopMedianMs: quantile(s.eventHops, 0.5),
        eventHopP95Ms: quantile(s.eventHops, 0.95),
        worstApplyMs: s.worstApplyMs,
        applyMs: s.applyMs,
        patchMs: s.patchMs,
        flushMs: s.flushMs,
        stalls: s.stalls,
        frameMailboxWins: s.frameMailboxWins,
        notResponding: s.notResponding,
      };
    });
    console.table(rows);
    return rows;
  },
};
globalThis.yoreAppWorkers = registry;

const SITE_ROOT = new URL("../../../../../", import.meta.url).href;

function sizeOf(message: unknown): number {
  try {
    return JSON.stringify(message).length;
  } catch {
    return 0;
  }
}

// openUrl's params are dispatchUrl's parse, `{ scheme, url: URL, rest }`.
// A URL object cannot be structured-cloned, so it crosses as its text, the
// same as the url argument beside it.
function cloneableUrlParams(params: unknown): unknown {
  if (!params || typeof params !== "object") return params;
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, value instanceof URL ? value.href : value]),
  );
}

export function spawnAppWorker(
  options: AppWorkerOptions,
  spawn: () => OwnedHostWorker<MainMessage, WorkerMessage> = () => appWorkers.create(),
): AppWorkerHandle {
  const { app, context } = options;
  const budget = options.budgetMs ?? APP_WORKER_BUDGET_MS;
  const menuAnswer = options.menuAnswerMs ?? MENU_ANSWER_MS;
  const debug = readLocalStorage(APP_WORKER_DEBUG) === "1";
  const traceEnabled = readLocalStorage(APP_WORKER_TRACE_DEBUG) === "1";
  const mailboxDebug = readLocalStorage("yore.apps.frameMailboxDebug") === "1";
  const dbg = (...values: unknown[]): void => {
    if (debug) console.log("[apps-worker]", wallMs().toFixed(1), app, ...values);
  };
  const stats: AppWorkerStats = {
    app,
    messagesIn: 0,
    messagesOut: 0,
    bytesIn: 0,
    bytesOut: 0,
    kindsIn: {},
    kindsOut: {},
    hops: [],
    eventHops: [],
    queueWaits: [],
    workerFlushes: [],
    inputTraces: [],
    worstApplyMs: 0,
    applyMs: 0,
    patchMs: 0,
    flushMs: 0,
    stalls: 0,
    notResponding: false,
    alive: true,
    frameMailboxWins: 0,
    frameMailboxEnabled: false,
  };
  const owned = spawn();
  let initializing = true;
  let worker: HostWorker<MainMessage, WorkerMessage> | null = owned.worker;
  // Host subscriptions can synchronously end this owner; re-read after callbacks.
  const hasWorker = () => worker !== null;
  const isAborted = () => owned.signal.aborted;
  const subscriptions: Array<() => void> = [];
  let retirement: Promise<void> | null = null;
  // Cache before cleanup: host disposal may synchronously abort its lifetime.
  // Observe rejection here as death can start retirement without an awaiting
  // caller; terminate() still returns the same rejecting barrier.
  const retire = (primary?: { error: unknown }): Promise<void> => {
    if (retirement) return retirement;
    retirement = Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      for (const remove of subscriptions.splice(0)) {
        try {
          remove();
        } catch (error) {
          failures.push(error);
        }
      }
      try {
        await owned.dispose();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length && primary) failures.unshift(primary.error);
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, `${app}'s worker retirement failed`);
    });
    void retirement.catch(() => undefined);
    return retirement;
  };
  let frameMailbox: ReturnType<typeof createFramePatchMailbox> | null = null;
  let seq = 0;
  let death: unknown = null;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: unknown): void }
  >();
  const sentEvents = new Map<number, { sent: number; window: WindowRef }>();
  const shadows = new Map<WindowRef, ShadowTree>();
  const shadowsByWindow = new Map<Window, ShadowTree>();
  const overlayMounts = new Map<WindowRef, UiMount>();
  const DEFAULT_GRAB_KEYS: readonly string[] = [
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Enter",
    " ",
    "Home",
    "End",
  ];
  let keyboardGrabDispose: (() => void) | null = null;
  let keyboardGrabKeys: ReadonlySet<string> | "all" = new Set(DEFAULT_GRAB_KEYS);
  /** The window whose menu has every key: the menu goes when it stops being
   *  the active one. */
  let menuWindow: Window | null = null;
  /** The menu is one of the desktop's: a dialog that opens closes it. */
  let releaseMenu: (() => void) | null = null;
  /** Keys and outside presses handed to the worker's overlays and not
   *  answered yet: when each was sent, oldest first. */
  const unanswered = new Map<number, { readonly sent: number; readonly key: boolean }>();
  let menuTimer: ReturnType<typeof setTimeout> | null = null;
  const releaseGrab = (): void => {
    keyboardGrabDispose?.();
    keyboardGrabDispose = null;
    keyboardGrabKeys = new Set(DEFAULT_GRAB_KEYS);
    menuWindow = null;
    releaseMenu?.();
    releaseMenu = null;
    if (menuTimer) clearTimeout(menuTimer);
    menuTimer = null;
  };
  const disposeOverlay = (ref: WindowRef): void => {
    const shadow = shadows.get(ref);
    shadows.delete(ref);
    shadow?.dispose();
    const mount = overlayMounts.get(ref);
    overlayMounts.delete(ref);
    try {
      mount?.dispose();
    } catch {
      /* Overlay mount may already be disposed. */
    }
  };
  let releaseLateKeys: (() => void) | null = null;
  /** A menu closed by itself: what the user presses in the next moment was
   *  meant for it, and must not reach the text of the window behind it. Only
   *  while that window is in front, and until a dialog opens on it: typing in
   *  another is free at once. */
  const keepLateKeys = (win: Window | null): void => {
    releaseLateKeys?.();
    const env = resolveDesktopEnv();
    if (!win?.isActive() || !shadowsByWindow.has(win) || !env || env.disposed) return;
    const release = env.services.keyboard.push("worker-menu-closed", () => win.isActive(), {
      keys: "all",
      late: true,
    });
    const timer = setTimeout(() => releaseLateKeys?.(), menuAnswer / 2);
    // The window stays the active one under its own dialog.
    const forget = addForeignMenu(env, () => releaseLateKeys?.());
    releaseLateKeys = () => {
      releaseLateKeys = null;
      clearTimeout(timer);
      forget();
      release();
    };
  };
  /** Closes the worker's menus from this side, whether or not it is
   *  answering. What it still says about them names overlays that are gone;
   *  `close-menus` has it close its own once it runs again. */
  const closeMenus = (why: string): void => {
    if (!keyboardGrabDispose || keyboardGrabKeys !== "all") return;
    dbg("menu closed by the desktop", why);
    releaseGrab();
    // What the worker answers from here on is about a menu that is gone.
    unanswered.clear();
    for (const ref of Array.from(overlayMounts.keys())) {
      const root = shadows.get(ref)?.rootNode;
      if (root && widgetKernel(root).state.semantics.role === "menu") disposeOverlay(ref);
    }
    post({ kind: "close-menus" });
  };
  /** The window the user is in: one of this app's, or else the desktop's. */
  const activeNow = (): Window | null => {
    for (const win of shadowsByWindow.keys()) if (win.isActive()) return win;
    return hasDesktopWindowSystem() ? desktopWindowSystem().activeWindow() : null;
  };
  const watchFront = (win: Window): void => {
    win.onActiveChange((active) => {
      if (active) return;
      releaseLateKeys?.();
      if (win === menuWindow) closeMenus("another window");
    });
  };
  /** Closes the menu once its oldest unanswered key or press is too old. */
  const watchMenu = (wait?: number): void => {
    const oldest = unanswered.values().next().value?.sent;
    if (menuTimer || oldest === undefined || !keyboardGrabDispose || keyboardGrabKeys !== "all")
      return;
    const due = wait === undefined ? oldest + menuAnswer : wallMs() + wait;
    menuTimer = setTimeout(
      () => {
        menuTimer = null;
        const sent = unanswered.values().next().value?.sent;
        if (sent === undefined) return;
        // This thread was busy itself: the answer may be waiting behind it.
        if (wallMs() - due > menuAnswer / 10) watchMenu(menuAnswer / 10);
        else if (wallMs() - sent >= menuAnswer) {
          const win = menuWindow ?? activeNow();
          // After a press outside and no key, the user has left the menu.
          const typing = Array.from(unanswered.values()).some(({ key }) => key);
          closeMenus("no answer");
          if (typing) keepLateKeys(win);
        } else watchMenu();
      },
      Math.max(0, due - wallMs()),
    );
  };
  const awaitAnswer = (sequence: number, key: boolean): void => {
    unanswered.set(sequence, { sent: wallMs(), key });
    watchMenu();
  };
  /** A key for the worker's open overlay; false leaves it to the others. */
  const overlayKey = (sample: KeyInput): boolean => {
    const everyKey = keyboardGrabKeys === "all";
    // A menu does nothing on a release: it may come as late as it likes.
    const press = sample.kind === "down";
    const oldest = unanswered.values().next().value?.sent;
    if (!everyKey && !(keyboardGrabKeys as ReadonlySet<string>).has(sample.key)) return false;
    if (everyKey) {
      const active = activeNow();
      if (active && active !== menuWindow) {
        // After this key: a claim let go while it is asked would end the key's
        // way to the others.
        queueMicrotask(() => {
          closeMenus("another window");
        });
        return false;
      }
    } else {
      // A worker that does not answer keeps no key from the others.
      if (oldest !== undefined && wallMs() - oldest >= menuAnswer) return false;
    }
    post(
      {
        kind: "keyboard-event",
        // Too late, a key would act on a menu this side has closed. Every key
        // that waits has the first one's limit: none runs without those
        // before it.
        ...(everyKey && press ? { until: (oldest ?? wallMs()) + menuAnswer * 0.75 } : {}),
        sample: {
          key: sample.key,
          code: sample.code,
          keyCode: sample.keyCode,
          location: sample.location,
          repeat: sample.repeat,
          composing: sample.composing,
          kind: sample.kind,
          ctrl: sample.ctrl,
          meta: sample.meta,
          alt: sample.alt,
          shift: sample.shift,
          inText: sample.inText,
          inLocalControl: sample.inLocalControl,
          inMultilineText: sample.inMultilineText,
        },
      },
      press
        ? (sequence) => {
            awaitAnswer(sequence, true);
          }
        : undefined,
    );
    return true;
  };
  let nextSyncRetryId = 0;
  const syncRetries = new Map<
    number,
    {
      readonly kind: number;
      readonly bytes: Uint8Array;
      readonly meta0: number;
      readonly meta1: number;
    }
  >();
  const storeSyncRetry = (payload: {
    readonly kind: number;
    readonly bytes: Uint8Array;
    readonly meta0: number;
    readonly meta1: number;
  }): number => {
    const id = ++nextSyncRetryId;
    syncRetries.set(id, payload);
    return id;
  };
  let viewportUnsub: (() => void) | null = null;
  let preferencesUnsub: (() => void) | null = null;
  let trackedViewportEnv: UiEnvironment | null = null;
  const resolveDesktopEnv = (): UiEnvironment | null => {
    for (const shadow of shadows.values()) {
      if (!shadow.window) continue;
      const env = mountedEnvironmentOf(shadow.window);
      if (env) return env;
    }
    return null;
  };
  const resolveMainId = (mainId: WidgetId): WidgetId | undefined => {
    for (const shadow of shadows.values()) {
      const mapped = shadow.workerIdForMain(mainId);
      if (mapped !== undefined) return mapped;
    }
    return undefined;
  };
  const resolvedWorkArea = () => {
    const area = desktopWorkArea();
    return area && area.width > 0 && area.height > 0 ? area : null;
  };
  const syncViewportFrom = (env: UiEnvironment | null): void => {
    if (!env) return;
    const postViewport = (): void => {
      post({
        kind: "viewport",
        viewport: env.services.geometry.read(),
        workArea: resolvedWorkArea(),
        selfPacedCanvases: env.services.selfPacedCanvases?.() ?? false,
      });
    };
    postViewport();
    const currentPrefs = env.services.preferences.read();
    post({
      kind: "preferences",
      colorScheme: currentPrefs.colorScheme,
      reducedMotion: currentPrefs.reducedMotion,
    });
    if (trackedViewportEnv === env) return;
    viewportUnsub?.();
    preferencesUnsub?.();
    trackedViewportEnv = env;
    viewportUnsub = env.services.geometry.subscribe(postViewport);
    preferencesUnsub = env.services.preferences.subscribe(() => {
      const nextPrefs = env.services.preferences.read();
      post({
        kind: "preferences",
        colorScheme: nextPrefs.colorScheme,
        reducedMotion: nextPrefs.reducedMotion,
      });
    });
  };
  const releaseOverlaysAndGrabs = (): void => {
    releaseGrab();
    releaseLateKeys?.();
    unanswered.clear();
    viewportUnsub?.();
    viewportUnsub = null;
    preferencesUnsub?.();
    preferencesUnsub = null;
    trackedViewportEnv = null;
    for (const [ref, mount] of Array.from(overlayMounts)) {
      overlayMounts.delete(ref);
      shadows.get(ref)?.dispose();
      shadows.delete(ref);
      try {
        mount.dispose();
      } catch {
        /* Overlay mount may already be disposed with its environment. */
      }
    }
  };
  const frameDrainOwners = new Map<WindowRef, () => void>();
  let drainFramePatch: (ref: WindowRef) => boolean = () => false;
  let enableFrameMailbox: () => boolean = () => false;
  const ownFrameDrain = (ref: WindowRef, win: Window): void => {
    if (!canDrainHeldWindowPatch(windowFrameNode(win).id) || !enableFrameMailbox()) return;
    frameDrainOwners.get(ref)?.();
    const release = ownFrameEndPatchDrain(windowFrameNode(win).id, () => drainFramePatch(ref));
    frameDrainOwners.set(ref, release);
    win.own(() => {
      release();
      if (frameDrainOwners.get(ref) === release) frameDrainOwners.delete(ref);
    });
  };
  const closeFrameDrains = (): void => {
    for (const release of frameDrainOwners.values()) release();
    frameDrainOwners.clear();
    if (frameMailbox) closeFramePatchMailbox(frameMailbox.mailbox);
  };
  type WindowUpdate = Extract<
    WorkerMessage,
    {
      kind:
        | "patches"
        | "command"
        | "frame"
        | "frame-state"
        | "keymap"
        | "window-chrome"
        | "window-intent"
        | "rich-text-policy"
        | "edit-takers"
        | "key-hold-answer";
    }
  >;
  const staged = new Map<WindowRef, { updates: WindowUpdate[] }>();
  const stagedByWindow = new Map<Window, WindowRef>();
  const stagedBeforeClose = new Set<WindowRef>();
  let handoffWindow: Window | null = options.handoffWindow ?? null;
  let handoffEligible = true;
  const beforeClose = new Map<WindowRef, () => void>();
  let lastRelayed: ShadowTree | null = null;
  let nextRef = 0;
  let nextPreviewRef = 0;
  let retired = false;

  const post = (
    message: Unsequenced<MainMessage>,
    beforeSend?: (sequence: number) => void,
  ): number => {
    if (message.kind !== "events") lastRelayed?.flushPendingEvents();
    const next = ++seq;
    beforeSend?.(next);
    if (!worker) return next;
    const full = { ...message, seq: next } as MainMessage;
    if (full.kind === "events" || full.kind === "window-key")
      sentEvents.set(next, { sent: wallMs(), window: full.window });
    if (
      full.kind === "events" &&
      keyboardGrabKeys === "all" &&
      full.events.some(({ event }) => event.type === "outside-press")
    )
      awaitAnswer(next, false);
    try {
      worker.postMessage(full);
    } catch (error) {
      // die rejects registered RPCs and reports the original host failure.
      // A service reply or event has no awaiting caller to catch a rethrow.
      die(error);
      return next;
    }
    stats.messagesOut++;
    stats.kindsOut[full.kind] = (stats.kindsOut[full.kind] ?? 0) + 1;
    if (debug) {
      stats.bytesOut += sizeOf(full);
      dbg("main →", full.kind, next);
    }
    return next;
  };
  enableFrameMailbox = () => {
    if (frameMailbox) return true;
    if (
      !options.frameMailbox ||
      typeof SharedArrayBuffer === "undefined" ||
      !(globalThis as typeof globalThis & { crossOriginIsolated?: boolean }).crossOriginIsolated ||
      readLocalStorage("yore.apps.frameMailbox") === "0"
    )
      return false;
    frameMailbox = createFramePatchMailbox();
    stats.frameMailboxEnabled = true;
    post({ kind: "frame-mailbox", buffer: frameMailbox.buffer });
    return true;
  };

  const rpc = <T>(method: string, args: readonly unknown[] = []): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (!worker) {
        // Preserve the exact host failure, which may be an arbitrary thrown value.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(death);
        return;
      }
      post({ kind: "rpc", method, args }, (id) => {
        // Prior input flushes run before sequence allocation. They can kill
        // the owner; otherwise register before a host can reply or abort.
        if (!worker) {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve exact host death reason.
          reject(death);
        } else pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      });
    });

  // Main holds stand-ins for this app's widgets, so what a widget is called
  // is asked of the worker (`widget-path.ts`).
  const forgetWidgetSource = registerWidgetSource((id) => {
    for (const [windowId, shadow] of shadows) {
      const workerId = shadow.workerIdForMain(id);
      if (workerId === undefined) continue;
      return new Promise((resolve, reject) => {
        if (!worker) {
          resolve(null);
          return;
        }
        post({ kind: "describe-widget", window: windowId, id: workerId }, (sequence) => {
          pending.set(sequence, {
            resolve: resolve as (value: unknown) => void,
            reject,
          });
        });
      });
    }
    return null;
  });

  let nextRpcAbortId = 0;
  const wrenServiceRpc = <T>(method: string, args: readonly unknown[] = []): Promise<T> => {
    const cleanups: Array<() => void> = [];
    const finish = () => {
      for (const cleanup of cleanups.splice(0)) cleanup();
    };
    const wireArgs: unknown[] = [];
    for (const arg of args) {
      if (typeof AbortSignal !== "undefined" && arg instanceof AbortSignal) {
        if (arg.aborted) {
          finish();
          return Promise.reject(new YoreError("the program ended", "CANCELLED"));
        }
        const abortId = ++nextRpcAbortId;
        const onAbort = () => {
          if (worker) post({ kind: "rpc-abort", abortId });
        };
        arg.addEventListener("abort", onAbort, { once: true });
        cleanups.push(() => {
          arg.removeEventListener("abort", onAbort);
        });
        wireArgs.push({ __yoreAbortId: abortId });
      } else {
        wireArgs.push(arg);
      }
    }
    return new Promise<T>((resolve, reject) => {
      if (!worker) {
        finish();
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve exact host death reason.
        reject(death);
        return;
      }
      post({ kind: "wren-service", method, args: wireArgs }, (id) => {
        if (!worker) {
          finish();
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve exact host death reason.
          reject(death);
        } else {
          pending.set(id, {
            resolve: (value) => {
              finish();
              resolve(value as T);
            },
            reject: (error) => {
              finish();
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve exact host death/error reason.
              reject(error);
            },
          });
        }
      });
    });
  };

  // ── Liveness ──────────────────────────────────────────────────────

  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let awaitingPong: { seq: number; since: number } | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const quit = (): void => {
    if (!options.current()) return;
    options.apps.killApp(app);
  };
  const frontWindow = (): Window | null =>
    context.windows.frontmost() ?? context.windows.windows().at(0) ?? null;
  /** The window system's own question (#1986), asked over the app's
   *  frontmost window; Quit App ends the worker at once, since a hung
   *  program cannot answer onQuit. */
  const prompt = new ResponsivenessPrompt({
    title: () => frontWindow()?.getTitle() ?? options.label ?? app,
    app: () => app,
    visible: () => {
      const win = frontWindow();
      return worker !== null && options.current() && win !== null && !win.isSuspended();
    },
    show: (message, title, buttons, signal) => {
      const win = frontWindow();
      if (!win || signal.aborted) return Promise.resolve(null);
      return messageDialog(message, { title, buttons, owner: win, modal: false, signal });
    },
    quit: () => {
      return promiseFrom(() => {
        quit();
      });
    },
    wait: () => {
      armStall();
    },
  });
  /** The typed Not Responding state on every window of the app. */
  const markWindows = (notResponding: boolean): void => {
    for (const shadow of shadows.values()) {
      const win = shadow.window;
      if (!win || win.lifecycle !== "mounted" || win.isClosed()) continue;
      if (windowSystem(win).frameState().notResponding === notResponding) continue;
      windowSystem(win).applyFrameState({ notResponding });
    }
  };
  const offer = (): void => {
    if (!worker || !options.current()) return;
    if (options.onNotResponding) {
      options.onNotResponding({
        quit,
        wait: () => {
          armStall();
        },
      });
      return;
    }
    // Already flagged by the window's own budget detector: its prompt is
    // the one on screen.
    const win = frontWindow();
    if (win && windowSystem(win).frameState().notResponding && !stats.notResponding) return;
    void prompt.offer().catch((error: unknown) => {
      dbg("prompt failed", error);
    });
  };
  const dismissPrompt = (): void => {
    prompt.cancel();
  };
  const stalled = (): void => {
    if (!stats.notResponding) {
      offer();
      stats.notResponding = true;
      stats.stalls++;
      dbg("not responding", awaitingPong);
    } else offer();
    markWindows(true);
  };
  const responding = (): void => {
    if (!stats.notResponding) return;
    stats.notResponding = false;
    dbg("responding again");
    options.onResponding?.();
    dismissPrompt();
    markWindows(false);
  };
  const armStall = (): void => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (awaitingPong) stalled();
    }, budget);
  };
  const ping = (): void => {
    if (!worker || awaitingPong) return;
    post({ kind: "ping" }, (sequence) => {
      if (worker) awaitingPong = { seq: sequence, since: wallMs() };
    });
    const hasPongOutstanding = () => awaitingPong !== null;
    if (hasWorker() && hasPongOutstanding()) armStall();
  };
  const startProbe = (): void => {
    if (pingTimer) return;
    pingTimer = setInterval(ping, budget / 2);
  };
  const stopProbe = (): void => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = null;
    awaitingPong = null;
    dismissPrompt();
  };

  // ── Services the worker calls ─────────────────────────────────────

  const postRoster = (): void => {
    const mounted = context.windows.windows();
    const refOf = (win: Window): WindowRef | undefined =>
      shadowsByWindow.get(win)?.ref ?? stagedByWindow.get(win);
    const refs = mounted.map(refOf).filter((ref) => ref !== undefined);
    const front = context.windows.frontmost();
    post({
      kind: "windows",
      windows: refs,
      frontmost: (front && refOf(front)) ?? null,
    });
  };

  const frameMirror = (win: Window): FrameMirror => {
    const system = windowSystem(win);
    let frame: ReturnType<Window["frame"]> | null = null;
    try {
      frame = win.frame();
    } catch {
      frame = null;
    }
    return { state: system.frameState(), revision: system.frameStateRevision(), frame };
  };

  const windowOf = (ref: unknown): Window => {
    const shadow = shadows.get(ref as WindowRef);
    if (!shadow?.window) throw new Error(`${app} has no window ${String(ref)}`);
    return shadow.window;
  };

  let nextDocCallbackRequestId = 0;
  const pendingDocCallbacks = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  const invokeDocumentCallback = <T = unknown>(callback: WorkerDocumentCallback): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (!worker) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve exact host death reason.
        reject(death ?? new Error(`${app}'s worker is not running`));
        return;
      }
      const requestId = ++nextDocCallbackRequestId;
      pendingDocCallbacks.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      post({ kind: "document-callback", requestId, callback });
    });

  const openDocument = async (openId: number, path: string): Promise<void> => {
    await invokeDocumentCallback({ type: "document-open", openId, path });
  };

  const resolveWindowRef = (win: Window): WindowRef | null => {
    const direct = shadowsByWindow.get(win);
    if (direct) return direct.ref;
    const stagedRef = stagedByWindow.get(win);
    return stagedRef ?? null;
  };

  const serviceHandlers = createWorkerServiceHandlers({
    resolveWindow: (ref) => shadows.get(ref)?.window ?? null,
    resolveWindowRef,
    resolveWidget: (windowRef, widgetId) => shadows.get(windowRef)?.nodeForWorker(widgetId) ?? null,
    mountWorkerPreview: (slot, previewKind, envelope) => {
      const ref = -1_000_000 - ++nextPreviewRef;
      const box = createShadowNode("box");
      const shadow = new ShadowTree({
        overlay: true,
        root: box,
        ref,
        post: postWithRoster,
        resolveMainId,
        storeSyncRetry,
        trace: traceEnabled,
        beforeRelay: (tree) => {
          if (lastRelayed !== tree) lastRelayed?.flushPendingEvents();
          lastRelayed = tree;
        },
      });
      shadows.set(ref, shadow);
      slot.replaceChildren([box]);
      post({ kind: "mail-preview-mount", ref, previewKind, envelope });
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        if (shadows.get(ref) === shadow) shadows.delete(ref);
        shadow.dispose();
        if (box.parent === slot) slot.remove(box);
        box.dispose();
        if (worker) post({ kind: "mail-preview-unmount", ref });
      };
    },
    showWindow: (ref) => {
      if (staged.has(ref)) return;
      context.windows.show(windowOf(ref));
      postRoster();
    },
    hideWindow: (ref) => {
      if (staged.has(ref)) return;
      context.windows.hide(windowOf(ref));
      postRoster();
    },
    closeWindow: (ref) =>
      staged.has(ref) ? Promise.resolve(false) : context.windows.close(windowOf(ref)),
    openDocument,
    invokeDocumentCallback,
    post: (message) => post(message),
  });

  // ── Bridged bus + storage + VFS watch + desktop state subscriptions ───
  const vfsWatches = new Map<number, FileWatch>();
  const busSignalSubs = new Set<string>();
  const busPropertySubs = new Set<string>();
  let applyingWorkerBus = false;
  let applyingWorkerStorage = false;
  let desktopStateSub: DesktopWorkerStateSubscription | null = null;
  const sanitizeCloneable = (value: unknown, seen = new WeakSet()): unknown => {
    if (value === null || typeof value !== "object")
      return typeof value === "function" ? undefined : value;
    if (
      ArrayBuffer.isView(value) ||
      value instanceof ArrayBuffer ||
      value instanceof Date ||
      value instanceof RegExp ||
      (typeof Blob !== "undefined" && value instanceof Blob)
    )
      return value;
    if (seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) {
      let changed = false;
      const out: unknown[] = [];
      for (const item of value) {
        const next = sanitizeCloneable(item, seen);
        if (next !== item) changed = true;
        out.push(next);
      }
      return changed ? out : value;
    }
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "function") {
        changed = true;
        continue;
      }
      const next = sanitizeCloneable(v, seen);
      if (next !== v) changed = true;
      out[k] = next;
    }
    return changed ? out : value;
  };
  const cloneSafe = (value: unknown): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: structuredClone(value) };
    } catch {
      try {
        return { ok: true, value: structuredClone(sanitizeCloneable(value)) };
      } catch {
        return { ok: false };
      }
    }
  };
  const snapshotCloneableProperties = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [topic, value] of Object.entries(snapshotProperties())) {
      const cloned = cloneSafe(value);
      if (cloned.ok) out[topic] = cloned.value;
    }
    return out;
  };
  const unsubBus = busOnAny((topic, payload, kind) => {
    if (!worker || applyingWorkerBus) return;
    if (kind === "signal") {
      if (!busSignalSubs.has(topic)) return;
      const cloned = cloneSafe(payload);
      if (cloned.ok) post({ kind: "bus-signal", topic, payload: cloned.value });
      return;
    }
    if (!busPropertySubs.has(topic)) return;
    if (topic === "yore.network.state" || topic === "yore.network.peer-stats") {
      desktopStateSub?.refreshYorenetRelayCount();
    }
    const cloned = cloneSafe(payload);
    if (cloned.ok) post({ kind: "bus-property", topic, value: cloned.value });
  });
  let unsubStorage: (() => void) | null = null;
  try {
    unsubStorage = storageHost().onLocalChange(({ key }) => {
      if (!worker || applyingWorkerStorage) return;
      try {
        if (key === null) {
          post({
            kind: "storage-change",
            key: null,
            value: null,
            entries: storageHost().local.entries(),
          });
        } else {
          post({ kind: "storage-change", key, value: storageHost().local.get(key) });
        }
      } catch {
        /* Storage host may be unavailable during teardown. */
      }
    });
  } catch {
    unsubStorage = null;
  }
  let unsubPageHide: (() => void) | null = null;
  let unsubVisibility: (() => void) | null = null;
  try {
    unsubPageHide = onPageHide(() => {
      if (worker) post({ kind: "lifecycle-event", event: "page-hide" });
    });
    unsubVisibility = onVisibilityChange((hidden) => {
      if (worker) post({ kind: "lifecycle-event", event: "visibility-change", hidden });
    });
  } catch {
    unsubPageHide = null;
    unsubVisibility = null;
  }
  const disposeHostBridges = (): void => {
    unsubBus();
    unsubStorage?.();
    unsubStorage = null;
    unsubPageHide?.();
    unsubPageHide = null;
    unsubVisibility?.();
    unsubVisibility = null;
    desktopStateSub?.dispose();
    desktopStateSub = null;
    for (const watch of vfsWatches.values()) {
      try {
        watch.cancel();
      } catch {
        /* Best-effort watch teardown on worker exit. */
      }
    }
    vfsWatches.clear();
    busSignalSubs.clear();
    busPropertySubs.clear();
  };

  const readScreensaverState = (): WorkerScreensaverState => {
    try {
      const cfg = getScreensaverConfig();
      return {
        config: { timeoutSec: cfg.timeoutSec, enabled: { ...cfg.enabled }, locks: cfg.locks },
        active: screensaverActive.get(),
      };
    } catch {
      return { config: { timeoutSec: 120, enabled: {}, locks: true }, active: false };
    }
  };

  const services: Record<string, (...args: unknown[]) => unknown> = {
    "windows.mount": async (manifest, flags) => {
      const rawPlain = manifest as WindowManifest & {
        document?: WorkerDocumentCfg;
        sheetRef?: WindowRef;
      };
      const { hadOnClose, hasDocument } = flags as {
        hadOnClose: boolean;
        hasDocument?: boolean;
      };
      const sheetWindow =
        typeof rawPlain.sheetRef === "number" ? shadows.get(rawPlain.sheetRef)?.window : undefined;
      const basePlain: Record<string, unknown> = { ...rawPlain };
      Reflect.deleteProperty(basePlain, "sheetRef");
      if (sheetWindow) basePlain.sheet = sheetWindow;
      const plain: WindowManifest =
        hasDocument && rawPlain.document
          ? {
              ...(basePlain as unknown as WindowManifest),
              document: rehydrateWorkerDocumentCfg(rawPlain.document, {
                openDocument,
                resolveWindowRef,
                invokeDocumentCallback,
              }),
            }
          : (basePlain as unknown as WindowManifest);
      if (handoffWindow) {
        const mounted = handoffWindow;
        if (
          !plain.singleton ||
          hadOnClose ||
          hasDocument ||
          plain.app !== app ||
          !context.windows.windows().includes(mounted)
        )
          throw new Error(`${app}'s HMR handoff requires its live singleton frame`);
        let ref = stagedByWindow.get(mounted);
        const fresh = ref === undefined;
        if (ref === undefined) {
          ref = ++nextRef;
          staged.set(ref, { updates: [] });
          stagedByWindow.set(mounted, ref);
        }
        postRoster();
        return { ref, mirror: frameMirror(mounted), fresh };
      }
      // Keep this conservative even after a transient second window closes:
      // the runtime cannot replay that window's arguments into a replacement.
      if (!plain.singleton || hadOnClose || hasDocument) handoffEligible = false;
      let fresh = false;
      const mounted = await context.windows.mount({
        ...plain,
        onClose: hadOnClose
          ? (closing) => {
              const shadow = shadowsByWindow.get(closing);
              if (shadow) post({ kind: "window-close", window: shadow.ref });
            }
          : undefined,
        setup: (win) => {
          fresh = true;
          const ref = ++nextRef;
          const shadow = new ShadowTree({
            window: win,
            ref,
            post: postWithRoster,
            resolveMainId,
            storeSyncRetry,
            trace: traceEnabled,
            beforeRelay: (tree) => {
              if (lastRelayed !== tree) lastRelayed?.flushPendingEvents();
              lastRelayed = tree;
            },
          });
          shadows.set(ref, shadow);
          shadowsByWindow.set(win, shadow);
          watchFront(win);
          win.own(() => {
            frameDrainOwners.get(ref)?.();
            frameDrainOwners.delete(ref);
            shadows.delete(ref);
            shadowsByWindow.delete(win);
            beforeClose.get(ref)?.();
            beforeClose.delete(ref);
            if (worker) post({ kind: "window-disposed", window: ref });
            postRoster();
          });
        },
      });
      const shadow = shadowsByWindow.get(mounted);
      if (!shadow) throw new Error(`${app}'s window was mounted without a shadow`);
      if (plain.sheet || plain.modal) {
        mounted.onCloseRequest(() => {
          post({ kind: "window-close", window: shadow.ref });
        });
      }
      if (!beforeClose.has(shadow.ref)) {
        beforeClose.set(
          shadow.ref,
          context.windows.onBeforeClose(mounted, () =>
            post({ kind: "before-close", window: shadow.ref }),
          ),
        );
      }
      ownFrameDrain(shadow.ref, mounted);
      syncViewportFrom(mountedEnvironmentOf(mounted));
      postRoster();
      return { ref: shadow.ref, mirror: shadow.frameMirror(), fresh };
    },
    "windows.show": (ref) => {
      if (staged.has(ref as WindowRef)) return;
      context.windows.show(windowOf(ref));
      postRoster();
    },
    "windows.hide": (ref) => {
      if (staged.has(ref as WindowRef)) return;
      context.windows.hide(windowOf(ref));
      postRoster();
    },
    "windows.close": (ref) =>
      staged.has(ref as WindowRef) ? false : context.windows.close(windowOf(ref)),
    "windows.onBeforeClose": (ref) => {
      if (staged.has(ref as WindowRef)) {
        stagedBeforeClose.add(ref as WindowRef);
        return;
      }
      if (beforeClose.has(ref as WindowRef)) return;
      const target = windowOf(ref);
      beforeClose.set(
        ref as WindowRef,
        context.windows.onBeforeClose(target, () =>
          post({ kind: "before-close", window: ref as WindowRef }),
        ),
      );
    },
    "windows.offBeforeClose": (ref) => {
      stagedBeforeClose.delete(ref as WindowRef);
    },
    "content.readText": (path) => context.content.readText(path as string),
    "assets.read": async (path) => {
      const target = path as string;
      if (options.readAsset) return options.readAsset(target);
      const env = resolveDesktopEnv();
      if (env) {
        try {
          return await env.services.assets.read(target);
        } catch (error) {
          // Fall through to content.readText only if the environment has no assets.
          if (!(error instanceof Error) || !error.message.includes("No recording host assets"))
            throw error;
        }
      }
      return new TextEncoder().encode(await context.content.readText(target));
    },
    "urls.openHttp": (url) => context.urls.openHttp(url as string),
    "apps.quitApp": (id) => options.apps.quitApp(id as string),
    "apps.killApp": (id) => options.apps.killApp(id as string),
    "apps.openApp": (id, ...args) => options.apps.openApp(id as string, ...args),
    "apps.toggleAppVisibility": (id, ...args) => {
      if (options.apps.toggleAppVisibility) {
        return options.apps.toggleAppVisibility(id as string, ...args);
      }
      return options.apps.openApp(id as string, ...args);
    },
    "apps.isAppWindowVisible": (id) => options.apps.isAppWindowVisible(id as string),
    "scripting.tell": async (id, verb, args, opts) => {
      const o = (opts as { timeout?: number; window?: string } | null | undefined) ?? undefined;
      if (options.apps.tellApp) {
        return await options.apps.tellApp(
          id as string,
          verb as string,
          (args ?? null) as JsonValue,
          o,
        );
      }
      const handler = mainTellHandler();
      if (!handler) throw new Error("scripting.tell is not available in this host");
      return await handler(id as string, verb as string, (args ?? null) as JsonValue, {
        ...o,
        program: context.program,
      });
    },
    "storage.set": (key, value) => {
      applyingWorkerStorage = true;
      try {
        return (storageHost().local as RpcStorage).set(key as string, value as string);
      } finally {
        applyingWorkerStorage = false;
      }
    },
    "storage.delete": (key) => {
      applyingWorkerStorage = true;
      try {
        return (storageHost().local as RpcStorage).delete(key as string);
      } finally {
        applyingWorkerStorage = false;
      }
    },
    "storage.clear": () => {
      applyingWorkerStorage = true;
      try {
        return (storageHost().local as RpcStorage).clear();
      } finally {
        applyingWorkerStorage = false;
      }
    },
    "webLog.subscribe": (active) => {
      desktopStateSub?.setWebRequestLogSubscribed(Boolean(active));
    },
    ...serviceHandlers.handlers,
  };
  // A frame-state change is also a roster change (activation moves the
  // frontmost): the roster rides right behind it.
  const postWithRoster: typeof post = (message) => {
    const id = post(message);
    if (message.kind === "frame-state") postRoster();
    return id;
  };

  const callService = (
    service: string,
    method: string,
    args: readonly unknown[],
  ): Promise<unknown> => {
    return promiseFrom(() => {
      // The old worker may finish onQuit after the new tree is visible. Its
      // cleanup may still ask to hide or close its former frame; those calls
      // must not change the replacement generation's window.
      if (retired && service === "windows") {
        if (method === "close") return false;
        if (["show", "hide", "onBeforeClose", "offBeforeClose"].includes(method)) return;
        throw new Error(`${app}'s retired worker cannot call windows.${method}`);
      }
      if (service === "vfs") {
        if (method === "watch") {
          const watchId = args[0] as number;
          const path = args[1] as string;
          if (typeof context.vfs.watch !== "function") throw new Error("vfs has no watch");
          const watch = context.vfs.watch(path, (event) => {
            if (!worker) return;
            const cloned = cloneSafe(event);
            if (cloned.ok) post({ kind: "vfs-watch-event", watchId, event: cloned.value });
          });
          vfsWatches.set(watchId, watch);
          return undefined;
        }
        if (method === "unwatch") {
          const watchId = args[0] as number;
          const watch = vfsWatches.get(watchId);
          vfsWatches.delete(watchId);
          watch?.cancel();
          return undefined;
        }
        // Fenced by the process context itself (createProcessVfs).
        const operation = (context.vfs as unknown as Record<string, unknown>)[method];
        if (typeof operation !== "function") throw new Error(`vfs has no ${method}`);
        const resolvedArgs = args.map((arg) => {
          if (
            !arg ||
            typeof arg !== "object" ||
            Array.isArray(arg) ||
            !("__yoreWindowRef" in arg)
          ) {
            return arg;
          }
          const ref = (arg as { __yoreWindowRef?: unknown }).__yoreWindowRef;
          const copy: Record<string, unknown> = { ...(arg as Record<string, unknown>) };
          Reflect.deleteProperty(copy, "__yoreWindowRef");
          const win = typeof ref === "number" ? shadows.get(ref)?.window : undefined;
          if (win) copy.window = win;
          return copy;
        });
        return (operation as (...a: unknown[]) => unknown)(...resolvedArgs);
      }
      // `windows.*` is fenced by the context too (ownsWindow); everything that
      // acts by app id or on the desktop is refused once the generation is gone.
      if (service !== "windows" && !options.current())
        throw new Error(`${app}'s process is retired: ${service}.${method} refused`);
      const serviceKey = `${service}.${method}`;
      const perWorker = desktopStateSub?.handleService?.(serviceKey, args);
      if (perWorker !== undefined) return perWorker;
      const handler = propertyAt(services, serviceKey) ?? desktopWorkerServiceHandler(serviceKey);
      if (!handler) throw new Error(`${serviceKey} is not available to an app worker`);
      return handler(...args);
    });
  };

  // ── Messages from the worker ──────────────────────────────────────

  let created:
    | ((info: {
        readonly methods: readonly string[];
        readonly wrenServiceMethods?: readonly string[];
      }) => void)
    | null = null;
  let failed: ((error: unknown) => void) | null = null;
  const createdPromise = new Promise<{
    readonly methods: readonly string[];
    readonly wrenServiceMethods?: readonly string[];
  }>((resolve, reject) => {
    created = resolve;
    failed = reject;
  });

  const applyWindowUpdate = (message: WindowUpdate): void => {
    switch (message.kind) {
      case "patches": {
        const shadow = shadows.get(message.window);
        if (!shadow) return;
        const receivedAt = wallMs();
        sample(stats.queueWaits, receivedAt - message.sent);
        const applyStart = wallMs();
        shadow.apply(message.batch, message.controlRevision, message.seq);
        const applyEnd = wallMs();
        sample(stats.hops, applyEnd - message.sent);
        if (traceEnabled && message.trace) {
          stats.inputTraces.push({ ...message.trace, receivedAt, applyStart, applyEnd });
          if (stats.inputTraces.length > SAMPLE_HISTORY) stats.inputTraces.shift();
        }
        if (shadow.stats.worstApplyMs > stats.worstApplyMs)
          stats.worstApplyMs = shadow.stats.worstApplyMs;
        stats.applyMs = 0;
        stats.patchMs = 0;
        stats.flushMs = 0;
        for (const each of shadows.values()) {
          stats.applyMs += each.stats.applyMs;
          stats.patchMs += each.stats.patchMs;
          stats.flushMs += each.stats.flushMs;
        }
        return;
      }
      case "command": {
        const shadow = shadows.get(message.window);
        if (shadow) shadow.applyCommand(message.command, message.seq, message.sync);
        else if (message.command.type === "measure" || message.command.type === "measure-layout") {
          if (message.sync) answerSyncRectRead(message.sync, { type: "none" });
          else post({ kind: "result", to: message.seq, result: { type: "none" } });
        } else if (message.sync) {
          answerSyncValueNone(message.sync);
        }
        return;
      }
      case "frame": {
        const shadow = shadows.get(message.window);
        if (shadow) shadow.applyFrameCommand(message.command, message.sync);
        else if (message.sync) answerSyncRectRead(message.sync, { type: "none" });
        return;
      }
      case "frame-state": {
        const shadow = shadows.get(message.window);
        if (shadow?.window && shadow.window.lifecycle === "mounted")
          windowSystem(shadow.window).applyFrameState(message.patch);
        return;
      }
      case "keymap":
        shadows.get(message.window)?.declareKeymap(message.chords);
        return;
      case "window-chrome":
        shadows.get(message.window)?.applyChrome(message.mirror, message.controlRevision);
        return;
      case "window-intent":
        shadows.get(message.window)?.applyWindowIntent(message.intent);
        return;
      case "rich-text-policy":
        shadows.get(message.window)?.applyRichTextPolicy(message.id, message.policy);
        return;
      case "edit-takers":
        shadows
          .get(message.window)
          ?.applyEditTakers(message.focusedId, message.operations, message.claimsEditingKeys);
        return;
      case "key-hold-answer":
        shadows.get(message.window)?.answerKeyHold(message.holdId, message.verdict);
        return;
    }
  };

  const handle = (message: WorkerMessage): void => {
    stats.messagesIn++;
    stats.kindsIn[message.kind] = (stats.kindsIn[message.kind] ?? 0) + 1;
    if (debug) {
      stats.bytesIn += sizeOf(message);
      dbg("← worker", message.kind, message.seq);
    }
    switch (message.kind) {
      case "patches":
      case "command":
      case "frame":
      case "frame-state":
      case "keymap":
      case "window-chrome":
      case "window-intent":
      case "rich-text-policy":
      case "edit-takers":
      case "key-hold-answer":
        if (
          staged.has(message.window) &&
          message.kind === "command" &&
          (message.command.type === "measure" ||
            message.command.type === "measure-layout" ||
            message.sync !== undefined)
        ) {
          // The staged shadow has no mounted nodes to read yet. Answer
          // immediately so a synchronous worker read cannot stall the handoff.
          if (message.command.type === "measure" || message.command.type === "measure-layout") {
            if (message.sync) answerSyncRectRead(message.sync, { type: "none" });
            else post({ kind: "result", to: message.seq, result: { type: "none" } });
          } else if (message.sync) {
            answerSyncValueNone(message.sync);
          }
        } else if (staged.has(message.window) && message.kind === "frame" && message.sync) {
          answerSyncRectRead(message.sync, { type: "none" });
        } else {
          const pendingStage = staged.get(message.window);
          if (pendingStage) pendingStage.updates.push(message);
          else applyWindowUpdate(message);
        }
        return;
      case "reply": {
        const waiting = pending.get(message.to);
        const replyErr =
          message.error !== undefined
            ? message.errorCode
              ? new YoreError(message.error, message.errorCode)
              : new Error(message.error)
            : null;
        if (replyErr && message.errorName) replyErr.name = message.errorName;
        if (replyErr && message.errorStack) replyErr.stack = message.errorStack;
        if (!waiting) {
          if (replyErr && failed) failed(replyErr);
          return;
        }
        pending.delete(message.to);
        if (replyErr) waiting.reject(replyErr);
        else waiting.resolve(message.result);
        return;
      }
      case "call":
        void callService(message.service, message.method, message.args).then(
          (result) => post({ kind: "reply", to: message.seq, result: sanitizeCloneable(result) }),
          (error: unknown) => {
            const failure = error as { message?: unknown; code?: unknown } | null | undefined;
            post({
              kind: "reply",
              to: message.seq,
              error: String(failure?.message ?? error),
              ...(typeof failure?.code === "string" ? { errorCode: failure.code } : {}),
            });
          },
        );
        return;
      case "ack": {
        if (message.flushMs !== undefined) sample(stats.workerFlushes, message.flushMs);
        if (unanswered.delete(message.handled) && message.late) keepLateKeys(activeNow());
        const sent = sentEvents.get(message.handled);
        if (sent !== undefined) {
          sentEvents.delete(message.handled);
          sample(stats.eventHops, message.ran[1] - sent.sent);
          shadows.get(sent.window)?.workerAck(message.handled);
        }
        return;
      }
      case "pong":
        if (awaitingPong?.seq === message.to) {
          const waited = wallMs() - awaitingPong.since;
          awaitingPong = null;
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = null;
          if (waited > budget / 4) dbg("slow pong", `${waited.toFixed(0)}ms`);
          responding();
        }
        return;
      case "overlay-mount": {
        const env = resolveDesktopEnv();
        if (!env || env.disposed) return;
        const root = createShadowNode(message.rootKind);
        const mount = env.mount(root);
        const shadow = new ShadowTree({
          overlay: true,
          root,
          contentId: message.contentId,
          ref: message.overlay,
          post: postWithRoster,
          resolveMainId,
          storeSyncRetry,
          trace: traceEnabled,
          beforeRelay: (tree) => {
            if (lastRelayed !== tree) lastRelayed?.flushPendingEvents();
            lastRelayed = tree;
          },
        });
        shadows.set(message.overlay, shadow);
        overlayMounts.set(message.overlay, mount);
        syncViewportFrom(env);
        return;
      }
      case "overlay-dispose": {
        disposeOverlay(message.overlay);
        return;
      }
      case "keyboard-grab": {
        if (!message.active) {
          releaseGrab();
          return;
        }
        const keys = message.keys === "all" ? "all" : new Set(message.keys ?? DEFAULT_GRAB_KEYS);
        const env = resolveDesktopEnv();
        if (!env || env.disposed) {
          keyboardGrabKeys = keys;
          return;
        }
        releaseGrab();
        releaseLateKeys?.();
        keyboardGrabKeys = keys;
        keyboardGrabDispose = env.services.keyboard.push(
          "worker-overlay",
          overlayKey,
          keys === "all" ? { keys } : {},
        );
        if (keys === "all") {
          menuWindow = activeNow();
          releaseMenu = addForeignMenu(env, () => {
            closeMenus("a dialog");
          });
          // The user went to another app's window before the menu came, or a
          // dialog of the desktop's opened on this one.
          const front =
            menuWindow && hasDesktopWindowSystem()
              ? desktopWindowSystem().inputWindow(menuWindow)
              : menuWindow;
          if (front && !shadowsByWindow.has(front)) closeMenus("not in front");
        }
        return;
      }
      case "bus-emit":
        if (!options.current()) return;
        applyingWorkerBus = true;
        try {
          busEmit(message.topic, message.payload);
        } finally {
          applyingWorkerBus = false;
        }
        return;
      case "bus-set-property":
        if (!options.current()) return;
        applyingWorkerBus = true;
        try {
          setBridgedProperty(message.topic, message.value);
        } finally {
          applyingWorkerBus = false;
        }
        return;
      case "bus-sub":
        if (message.kindOf === "signal") {
          if (message.active) busSignalSubs.add(message.topic);
          else busSignalSubs.delete(message.topic);
        } else {
          if (message.active) {
            busPropertySubs.add(message.topic);
            const current = readExistingProperty(message.topic);
            if (current.found) {
              const cloned = cloneSafe(current.value);
              if (cloned.ok)
                post({ kind: "bus-property", topic: message.topic, value: cloned.value });
            }
          } else {
            busPropertySubs.delete(message.topic);
          }
        }
        return;
      case "stranger":
        noteStranger();
        return;
      case "sync-vfs-bool": {
        let value = false;
        try {
          const fn = (context.vfs as unknown as Record<string, unknown>)[message.method];
          if (typeof fn === "function")
            value = Boolean((fn as (p: string) => unknown)(message.path));
        } catch {
          value = false;
        }
        answerSyncBoolRead(message.sync, value);
        return;
      }
      case "sync-audio": {
        try {
          const handler = desktopWorkerServiceHandler(`audio.${message.method}`);
          if (!handler) {
            answerSyncValueNone(message.sync);
            return;
          }
          const raw = handler();
          if (message.method === "now") {
            const bytes = new Uint8Array(8);
            new DataView(bytes.buffer).setFloat64(0, typeof raw === "number" ? raw : 0, true);
            answerSyncValueRead(message.sync, SYNC_RESULT_CANVAS_BYTES, bytes);
          } else if (raw instanceof Uint8Array) {
            answerSyncValueRead(message.sync, SYNC_RESULT_CANVAS_BYTES, raw);
          } else {
            answerSyncValueNone(message.sync);
          }
        } catch {
          answerSyncValueNone(message.sync);
        }
        return;
      }
      case "claim-drawing-target": {
        try {
          const node = shadows.get(message.window)?.nodeForWorker(message.id);
          if (!node || node.lifecycle !== "mounted" || !node._root) {
            post({
              kind: "drawing-target-claimed",
              claimId: message.claimId,
              ok: false,
              error: `Canvas widget ${String(message.id)} is not mounted`,
            });
            return;
          }
          const begin = node._root.command({
            type: "canvas-surface",
            id: node.id,
            action: {
              type: "begin-drawing",
              width: message.width,
              height: message.height,
            },
          });
          if (begin.type !== "canvas-drawing") {
            post({
              kind: "drawing-target-claimed",
              claimId: message.claimId,
              ok: false,
              error: "Main renderer returned no canvas drawing target",
            });
            return;
          }
          post({
            kind: "drawing-target-claimed",
            claimId: message.claimId,
            ok: true,
            target: begin.target,
          });
        } catch (error) {
          post({
            kind: "drawing-target-claimed",
            claimId: message.claimId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      case "debug-log": {
        console.log(`[${message.prefix}]`, ...message.values);
        return;
      }
      case "sync-read-retry": {
        const cached = syncRetries.get(message.retryId);
        syncRetries.delete(message.retryId);
        if (cached) {
          answerSyncValueRead(message.sync, cached.kind, cached.bytes, cached.meta0, cached.meta1);
        } else {
          answerSyncValueNone(message.sync);
        }
        return;
      }
      case "document-callback-reply": {
        const entry = pendingDocCallbacks.get(message.requestId);
        if (!entry) return;
        pendingDocCallbacks.delete(message.requestId);
        if (message.error !== undefined)
          entry.reject(
            message.errorCode
              ? new YoreError(message.error, message.errorCode)
              : new Error(message.error),
          );
        else entry.resolve(message.result);
        return;
      }
      case "created":
        created?.({
          methods: message.methods,
          ...(message.wrenServiceMethods ? { wrenServiceMethods: message.wrenServiceMethods } : {}),
        });
        return;
      case "fault":
        die(new Error(`${app}'s worker faulted: ${message.message}`));
        return;
    }
  };

  // A mailbox patch may overtake its port copy, but never an earlier worker
  // message. Buffer any future port message until the missing sequence lands.
  const orderedMessages = new OrderedWorkerMessages<WorkerMessage>();
  const deliver = (message: WorkerMessage): boolean => {
    if (!worker) return false;
    return orderedMessages.deliver(message, (next) => {
      if (mailboxDebug) console.log("[apps-mailbox] delivered", next.seq, next.kind);
      handle(next);
      if (
        frameMailbox &&
        (framePatchReady(frameMailbox.mailbox)?.seq ?? Infinity) < orderedMessages.expected
      )
        takeFramePatch(frameMailbox.mailbox, orderedMessages.expected);
    });
  };

  drainFramePatch = (ref) => {
    const mailbox = frameMailbox?.mailbox;
    const shadow = shadows.get(ref);
    if (!mailbox || !shadow || retired || !worker) return false;
    const ready = framePatchReady(mailbox);
    if (!ready) {
      if (mailboxDebug) console.log("[apps-mailbox] frame drain empty", app, ref);
      return false;
    }
    const expected = orderedMessages.expected;
    if (mailboxDebug)
      console.log(
        "[apps-mailbox] frame drain",
        JSON.stringify({
          app,
          ref,
          ready,
          expected,
        }),
      );
    const bundle = takeWindowFramePatch(mailbox, expected, ref);
    if (!bundle) return false;
    for (const message of bundle.messages) if (!deliver(message)) return false;
    if (!shadow.workerPatchPresented(bundle.round)) return false;
    stats.frameMailboxWins++;
    return true;
  };

  const die = (error: unknown): void => {
    if (!worker) return;
    death = error;
    stats.alive = false;
    worker = null;
    closeFrameDrains();
    releaseOverlaysAndGrabs();
    disposeHostBridges();
    serviceHandlers.dispose();
    orderedMessages.clear();
    stopProbe();
    forgetWidgetSource();
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
    for (const waiting of pendingDocCallbacks.values()) waiting.reject(error);
    pendingDocCallbacks.clear();
    sentEvents.clear();
    failed?.(error);
    void retire({ error });
    if (registry.handles.get(app) === handleObject) registry.handles.delete(app);
    staged.clear();
    stagedByWindow.clear();
    stagedBeforeClose.clear();
    syncRetries.clear();
    const reported = error instanceof Error ? error : new Error(String(error), { cause: error });
    // The registry's callback closes over the handle returned by this function.
    // Setup-time host failure must not call it before that handle is assigned.
    if (initializing)
      queueMicrotask(() => {
        options.onDeath(reported);
      });
    else options.onDeath(reported);
  };

  /** Its windows go now: the user hears which documents may not be saved. */
  const tellGivenUp = async (): Promise<void> => {
    const unsaved = [...shadowsByWindow.keys()].filter(mayBeUnsaved);
    if (!unsaved.length) return;
    const names = unsaved.map((win) => win.label());
    for (const win of unsaved) noteLastSaved(win);
    try {
      const { tellNotSaved } = await import("../../../documents/internal/not-saved.ts");
      for (const name of names) tellNotSaved(name, "late");
    } catch (error) {
      console.error("[app-worker] nobody is told what was not saved:", names, error);
    }
  };

  const instance: AppInstance = {
    show: (...args) =>
      createdPromise.then(() => {
        post({ kind: "screensaver-state", state: readScreensaverState() });
        desktopStateSub?.refreshBeforeShow();
        return rpc("show", args);
      }),
    hide: () => void createdPromise.then(() => rpc("hide")),
    isVisible: () => options.apps.isAppWindowVisible(app),
    onQuit: () => {
      if (death || !worker) return Promise.resolve();
      // Bounded: a hung worker never answers, and the sweep then terminates it.
      // The budget timer ends with the race: left running, it would keep a
      // native session's process alive for the whole budget after a quit.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        createdPromise.then(() => rpc<undefined>("onQuit")),
        new Promise<void>((resolve) => {
          deadline = setTimeout(() => {
            // Told first: a process of its own may end with the quit.
            resolve(tellGivenUp());
          }, budget);
        }),
      ])
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(deadline);
        });
    },
  };
  // Published intent methods (`openCompose`, `openIm`, a verb's `active`)
  // and `wrenService` methods become RPCs once the worker reports them;
  // `ready` settles after that, so a load that awaits it finds them.
  const ready = createdPromise.then(({ methods, wrenServiceMethods }) => {
    // Optional entry points exist only when the worker's instance has them:
    // a caller asks `typeof mod.openUrl === "function"` to choose between
    // handing the app a URL and just launching it (dispatchUrl), as it does
    // for an app on main (#2906).
    if (methods.includes("openFile")) instance.openFile = (entry) => rpc("openFile", [entry]);
    if (methods.includes("openUrl"))
      instance.openUrl = (url, params) =>
        rpc("openUrl", [
          url instanceof URL ? { __yoreUrl: url.href } : url,
          cloneableUrlParams(params),
        ]);
    for (const method of methods) {
      if (method in instance) continue;
      (instance as unknown as Record<string, unknown>)[method] = (...args: unknown[]) =>
        rpc(method, args);
    }
    if (wrenServiceMethods?.length) {
      const proxyService: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
      for (const method of wrenServiceMethods) {
        proxyService[method] = (...args: unknown[]) => wrenServiceRpc(method, args);
      }
      instance.wrenService = Object.freeze(proxyService);
    }
  });
  void ready.catch(() => undefined);

  const handleObject: AppWorkerHandle = {
    module: { create: () => instance },
    ready,
    stats,
    get handoffEligible() {
      return handoffEligible;
    },
    get alive() {
      return worker !== null;
    },
    retireForHandoff: (win) => {
      const shadow = shadowsByWindow.get(win);
      if (!shadow) throw new Error(`${app}'s old shadow is unavailable for HMR`);
      retired = true;
      frameDrainOwners.get(shadow.ref)?.();
      frameDrainOwners.delete(shadow.ref);
      shadow.dispose();
      shadows.delete(shadow.ref);
      shadowsByWindow.delete(win);
      beforeClose.get(shadow.ref)?.();
      beforeClose.delete(shadow.ref);
      postRoster();
    },
    activateHandoff: () => {
      const win = handoffWindow;
      const ref = win ? stagedByWindow.get(win) : undefined;
      const stage = ref === undefined ? undefined : staged.get(ref);
      if (!win || ref === undefined || !stage || !stage.updates.some((m) => m.kind === "patches"))
        throw new Error(`${app}'s new worker has no staged window snapshot`);
      if (win.lifecycle !== "mounted" || win.isClosed())
        throw new Error(`${app}'s HMR frame closed before the swap`);
      const shadow = new ShadowTree({
        window: win,
        ref,
        post: postWithRoster,
        resolveMainId,
        storeSyncRetry,
        trace: traceEnabled,
        beforeRelay: (tree) => {
          if (lastRelayed !== tree) lastRelayed?.flushPendingEvents();
          lastRelayed = tree;
        },
      });
      shadows.set(ref, shadow);
      shadowsByWindow.set(win, shadow);
      watchFront(win);
      ownFrameDrain(ref, win);
      win.own(() => {
        frameDrainOwners.get(ref)?.();
        frameDrainOwners.delete(ref);
        shadows.delete(ref);
        shadowsByWindow.delete(win);
        beforeClose.get(ref)?.();
        beforeClose.delete(ref);
        if (worker) post({ kind: "window-disposed", window: ref });
        postRoster();
      });
      staged.delete(ref);
      stagedByWindow.delete(win);
      for (const update of stage.updates) applyWindowUpdate(update);
      if (stagedBeforeClose.delete(ref)) services["windows.onBeforeClose"]?.(ref);
      // Subsequent mounts are ordinary mounts into the adopted generation.
      handoffWindow = null;
      post({ kind: "frame-state", window: ref, mirror: shadow.frameMirror() });
      registry.handles.set(app, handleObject);
      postRoster();
    },
    terminate: () => {
      if (!worker) return retire();
      worker = null;
      closeFrameDrains();
      releaseOverlaysAndGrabs();
      disposeHostBridges();
      serviceHandlers.dispose();
      orderedMessages.clear();
      stats.alive = false;
      stopProbe();
      forgetWidgetSource();
      death = new Error(`${app}'s worker was terminated`);
      for (const waiting of pending.values()) waiting.reject(death);
      pending.clear();
      for (const waiting of pendingDocCallbacks.values()) waiting.reject(death);
      pendingDocCallbacks.clear();
      failed?.(death);
      sentEvents.clear();
      if (registry.handles.get(app) === handleObject) registry.handles.delete(app);
      for (const shadow of shadows.values()) shadow.dispose();
      staged.clear();
      stagedByWindow.clear();
      stagedBeforeClose.clear();
      syncRetries.clear();
      return retire();
    },
  };
  if (!options.handoffWindow) registry.handles.set(app, handleObject);
  try {
    if (isAborted()) throw owned.signal.reason;
    subscriptions.push(owned.worker.onMessage(deliver));
    if (hasWorker()) subscriptions.push(owned.worker.onError(die));
    if (hasWorker()) {
      const aborted = () => {
        die(owned.signal.reason);
      };
      owned.signal.addEventListener("abort", aborted, { once: true });
      subscriptions.push(() => {
        owned.signal.removeEventListener("abort", aborted);
      });
      if (isAborted()) throw owned.signal.reason;
    }
    if (hasWorker()) {
      // ── Init and the proxy instance ───────────────────────────────────

      const vfsMethods = Object.keys(context.vfs as unknown as Record<string, unknown>);
      const named = namedFolderTable(context.vfs);
      const safePage = <T>(read: () => T, fallback: T): T => {
        try {
          return read();
        } catch {
          return fallback;
        }
      };
      const initEnv = options.handoffWindow
        ? mountedEnvironmentOf(options.handoffWindow)
        : resolveDesktopEnv();
      const prefs = initEnv?.services.preferences.read();
      const viewport = initEnv?.services.geometry.read() ?? { width: 1280, height: 800, scale: 1 };
      const appsCatalog: readonly WorkerAppMeta[] =
        options.appsCatalog ??
        context.catalog.list().map((entry) => ({
          id: entry.id,
          label: entry.label,
          kind: entry.kind,
          ...(entry.category !== undefined ? { category: entry.category } : {}),
          ...(entry.description !== undefined ? { description: entry.description } : {}),
          ...(entry.help !== undefined ? { help: entry.help } : {}),
          ...(entry.mailKinds?.length ? { mailKinds: [...entry.mailKinds] } : {}),
          ...(entry.verbs !== undefined ? { verbs: entry.verbs } : {}),
          dynamic: entry.dynamic,
        }));
      const bridge = desktopWorkerStateBridge();
      const desktopInit = bridge?.readInitState();
      if (bridge) {
        desktopStateSub = bridge.attachWorker({
          pushVnetState: (state) => {
            if (worker) post({ kind: "vnet-state", state });
          },
          pushYorenetRelayCount: (relayCount) => {
            if (worker) post({ kind: "yorenet-state", relayCount });
          },
          pushRemoteDesktopState: (state) => {
            if (worker) post({ kind: "remote-desktop-state", state });
          },
          pushWebRequestLog: (snapshot, entry, notify) => {
            if (worker) post({ kind: "web-request-log", snapshot, entry, notify });
          },
          pushIdentity: (identity) => {
            if (worker) post({ kind: "identity", identity });
          },
          pushMailPeers: (peers) => {
            if (worker) post({ kind: "mail-peers", peers });
          },
          pushRoomEvent: (roomId, event, peerId) => {
            if (worker) post({ kind: "room-event", roomId, event, peerId });
          },
          pushRoomProof: (roomId, peerId, proof) => {
            if (worker) post({ kind: "room-proof", roomId, peerId, proof });
          },
          pushRoomMessage: (roomId, channel, binary, from, data, meta) => {
            if (worker) post({ kind: "room-message", roomId, channel, binary, from, data, meta });
          },
        });
      }
      const busProperties = snapshotCloneableProperties();
      for (const topic of Object.keys(busProperties)) busPropertySubs.add(topic);
      post({
        kind: "init",
        app,
        entry: options.entry,
        environment: {
          mobile: isMobile(),
          touch: isTouch(),
          shortcutPlatform: shortcutPlatform(),
          browserTab: shortcutsInBrowserTab(),
          siteRoot: SITE_ROOT,
          pageSearch: safePage(pageSearch, ""),
          pageOrigin: safePage(pageOrigin, ""),
          pageHref: safePage(pageHref, ""),
          linkBase: safePage<string | null>(portableLinkBase, null),
          automated: safePage(isAutomatedBrowser, false),
          colorScheme: prefs?.colorScheme ?? "light",
          reducedMotion: prefs?.reducedMotion ?? false,
          effectsAvailable: windowEffectsAvailable(),
          // An app asks as it opens its first file, when no window of its own
          // has said yet which desktop it is on.
          longLines: safePage(
            () => (initEnv ?? desktopEnvironment()).services.longLines ?? "whole",
            "whole",
          ),
          viewport,
          workArea: resolvedWorkArea(),
          appsCatalog,
          eligibleSavers: options.eligibleSavers ?? [],
          screensaver: readScreensaverState(),
          busProperties,
          yorenetRelayCount: desktopInit?.yorenetRelayCount ?? 0,
          remoteDesktop: desktopInit?.remoteDesktop ?? {
            availability: "offline",
            remoteControlActive: false,
            sessions: [],
          },
          ...(desktopInit?.vnet ? { vnet: desktopInit.vnet } : {}),
          ...(desktopInit?.webRequestLog ? { webRequestLog: desktopInit.webRequestLog } : {}),
          ...(desktopInit?.identity !== undefined ? { identity: desktopInit.identity } : {}),
          ...(desktopInit?.mailPeers ? { mailPeers: desktopInit.mailPeers } : {}),
          speechAudio: speechAudioBound(),
          hasPdfEngine: pdfEngineBound(),
          hasPainterWorkers: canSpawnPainterWorkers(),
          hasMeshHost: hasMeshHost(),
          hasAudio: true,
          hasCanvasImageHost: true,
          useBlobModuleWorkerShim: moduleWorkersBootThroughBlob(),
          ...(options.wren && (options.wrenBootstrapUrl ?? desktopInit?.wrenBootstrapUrl)
            ? { wrenBootstrapUrl: options.wrenBootstrapUrl ?? desktopInit?.wrenBootstrapUrl }
            : {}),
          storage: (() => {
            try {
              return storageHost().local.entries();
            } catch {
              return [];
            }
          })(),
          vfsMethods,
          folders: named.folders,
          appDataRoot: named.appDataRoot,
        },
      });

      // The probe runs for the worker's whole life: the registry ends the worker
      // with the record, so an app with no window costs one ping per half budget
      // only until its sweep.
      if (hasWorker()) startProbe();
    }
  } catch (error) {
    die(error);
  }
  initializing = false;
  return handleObject;
}
