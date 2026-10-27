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

import { createModuleWorker, terminateWorker } from "../../../../platform/make-worker.ts";
import { storageHost } from "../../../../platform/storage-host.ts";
import { readLocalStorage } from "../../../../platform/storage.ts";
import { shortcutPlatform } from "../../../../gui/shortcuts.ts";
import {
  APP_WORKER_DEBUG,
  APP_WORKER_TRACE_DEBUG,
  wallMs,
  type FrameMirror,
  type InputRoundTrace,
  type MainMessage,
  type Unsequenced,
  type WindowRef,
  type WorkerMessage,
} from "../../../../gui/internal/app-worker-protocol.ts";
import { ShadowTree } from "../../../../gui/internal/shadow-tree.ts";
import { answerSyncRectRead } from "../../../../gui/internal/app-worker-sync-read.ts";
import { windowSystem, type Window } from "../../../../gui/internal/widgets/window.ts";
import { isMobile, isTouch } from "../../../environment.ts";
import { messageDialog } from "../../../dialog.ts";
import { ResponsivenessPrompt } from "../../../windows/internal/responsiveness-prompt.ts";
import type { AppFactoryContext, AppInstance, AppModule } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import {
  clearPatchRingThrough,
  closePatchRing,
  completedPatchRound,
  createPatchRing,
  patchRingClosed,
  readPatchRing,
  type PatchRing,
} from "./patch-ring.ts";
import { WorkerMessageOrder } from "./worker-message-order.ts";

/** The watchdog's budget: a `pong` later than this is a stall (§ 7.5). */
export const APP_WORKER_BUDGET_MS = 5000;
const MAX_PATCH_RINGS_PER_WORKER = 32;

/** How many latency samples each history keeps (a bounded instrument). */
export const SAMPLE_HISTORY = 512;

function sample(history: number[], value: number): void {
  history.push(value);
  if (history.length > SAMPLE_HISTORY) history.splice(0, history.length - SAMPLE_HISTORY);
}

export interface AppWorkerApps {
  quitApp(id: string): Promise<void>;
  killApp(id: string): void;
  openApp(id: string, ...args: unknown[]): Promise<void>;
  isAppWindowVisible(id: string): boolean;
}

export interface AppWorkerOptions {
  readonly app: string;
  /** The app's label, for what the user is told ("Tips is not responding"). */
  readonly label?: string;
  /** The entry module's URL (the manifest's `worker`). */
  readonly entry: string;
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
  /** What a stall shows; the default is the Wait / Quit App sheet. */
  readonly onNotResponding?: (control: { quit(): void; wait(): void }) => void;
  readonly onResponding?: () => void;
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
  /** Flag-gated cross-thread input phases, on one wall clock. */
  readonly inputTraces: Array<
    InputRoundTrace & { receivedAt: number; applyStart: number; applyEnd: number }
  >;
  patchRingWins: number;
  patchPumpPolls: number;
  worstApplyMs: number;
  /** Totals over the app's windows: main `apply` time, split into the
   *  kernel's state application and the renderer's flush behind it. */
  applyMs: number;
  patchMs: number;
  flushMs: number;
  stalls: number;
  notResponding: boolean;
  alive: boolean;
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

function quantile(values: readonly number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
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
        patchRingWins: s.patchRingWins,
        patchPumpPolls: s.patchPumpPolls,
        eventHopMedianMs: quantile(s.eventHops, 0.5),
        eventHopP95Ms: quantile(s.eventHops, 0.95),
        worstApplyMs: s.worstApplyMs,
        applyMs: s.applyMs,
        patchMs: s.patchMs,
        flushMs: s.flushMs,
        stalls: s.stalls,
        notResponding: s.notResponding,
      };
    });
    console.table(rows);
    return rows;
  },
};
(globalThis as { yoreAppWorkers?: Registry }).yoreAppWorkers = registry;

const SITE_ROOT = new URL("../../../../../", import.meta.url).href;

function sizeOf(message: unknown): number {
  try {
    return JSON.stringify(message).length;
  } catch {
    return 0;
  }
}

export function spawnAppWorker(options: AppWorkerOptions): AppWorkerHandle {
  const { app, context } = options;
  const budget = options.budgetMs ?? APP_WORKER_BUDGET_MS;
  const debug = readLocalStorage(APP_WORKER_DEBUG) === "1";
  const traceEnabled = readLocalStorage(APP_WORKER_TRACE_DEBUG) === "1";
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
    inputTraces: [],
    patchRingWins: 0,
    patchPumpPolls: 0,
    worstApplyMs: 0,
    applyMs: 0,
    patchMs: 0,
    flushMs: 0,
    stalls: 0,
    notResponding: false,
    alive: true,
  };
  let worker: Worker | null = createModuleWorker(new URL("./app-worker.ts", import.meta.url));
  let seq = 0;
  let death: Error | null = null;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const sentEvents = new Map<number, { sent: number; window: WindowRef }>();
  const shadows = new Map<WindowRef, ShadowTree>();
  const patchRings = new Map<WindowRef, PatchRing>();
  const patchPumps = new Map<WindowRef, { inputSeq: number; deadline: number }>();
  const shadowsByWindow = new Map<Window, ShadowTree>();
  type WindowUpdate = Extract<
    WorkerMessage,
    { kind: "patches" | "command" | "frame" | "frame-state" | "keymap" }
  >;
  const staged = new Map<WindowRef, { updates: WindowUpdate[] }>();
  const stagedByWindow = new Map<Window, WindowRef>();
  const stagedBeforeClose = new Set<WindowRef>();
  let handoffWindow: Window | null = options.handoffWindow ?? null;
  let handoffEligible = true;
  const beforeClose = new Map<WindowRef, () => void>();
  let lastRelayed: ShadowTree | null = null;
  let nextRef = 0;
  let retired = false;
  const order = new WorkerMessageOrder(
    (message) => processDelivered(message),
    (expected) => die(new Error(`${app}'s worker left message ${expected} missing for 5 s`)),
  );

  const stopPatchPump = (ref: WindowRef): void => {
    patchPumps.delete(ref);
  };
  const finishCompletedRound = (ref: WindowRef): boolean => {
    const pending = patchPumps.get(ref);
    const ring = patchRings.get(ref);
    const complete = ring && completedPatchRound(ring);
    if (!pending || !complete) return false;
    if (complete.round < pending.inputSeq || order.lastSeq < complete.lastSeq) return false;
    shadows.get(ref)?.workerPatchApplied(complete.round);
    stopPatchPump(ref);
    return true;
  };
  const deliverRingPatch = (ref: WindowRef): boolean => {
    const ring = patchRings.get(ref);
    if (!ring) return false;
    const message = readPatchRing(ring, order.nextSeq);
    if (message?.kind !== "patches" || message.window !== ref) return false;
    if (!order.early(message)) return false;
    drainOrdered();
    stats.patchRingWins++;
    return true;
  };
  const pumpPatchRing = (ref: WindowRef, inputSeq: number): void => {
    const ring = patchRings.get(ref);
    if (!ring) return;
    const state = { inputSeq, deadline: performance.now() + 50 };
    patchPumps.set(ref, state);
    const poll = (): void => {
      if (patchPumps.get(ref) !== state || retired || patchRingClosed(ring)) return;
      stats.patchPumpPolls++;
      deliverRingPatch(ref);
      if (finishCompletedRound(ref) || patchPumps.get(ref) !== state) return;
      if (performance.now() >= state.deadline) {
        stopPatchPump(ref);
        return;
      }
      const taskScheduler = (
        globalThis as {
          scheduler?: {
            postTask(
              callback: () => void,
              options: { priority: "user-blocking"; delay: number },
            ): Promise<void>;
          };
        }
      ).scheduler;
      if (taskScheduler)
        void taskScheduler.postTask(poll, { priority: "user-blocking", delay: 1 }).catch(() => {});
      else setTimeout(poll, 1);
    };
    poll();
  };
  const attachPatchRing = (win: Window, ref: WindowRef): void => {
    if (
      typeof SharedArrayBuffer === "undefined" ||
      !globalThis.crossOriginIsolated ||
      patchRings.size >= MAX_PATCH_RINGS_PER_WORKER
    )
      return;
    const { buffer, ring } = createPatchRing();
    patchRings.set(ref, ring);
    post({ kind: "patch-ring", window: ref, buffer });
    win.own(() => {
      stopPatchPump(ref);
      closePatchRing(ring);
      if (patchRings.get(ref) === ring) patchRings.delete(ref);
    });
  };

  const post = (message: Unsequenced<MainMessage>): number => {
    if (message.kind !== "events") lastRelayed?.flushPendingEvents();
    const next = ++seq;
    if (!worker) return next;
    const arm = (globalThis as { __workerPatchPumpArm?: "normal" | "priority" | "slot" })
      .__workerPatchPumpArm;
    const full = {
      ...message,
      seq: next,
      ...((message.kind === "events" || message.kind === "window-key") && arm
        ? { fastPatch: arm === "slot" }
        : {}),
    } as MainMessage;
    worker.postMessage(full);
    if (
      (full.kind === "events" || full.kind === "window-key") &&
      full.inputRound &&
      arm !== "normal"
    )
      pumpPatchRing(full.window, next);
    stats.messagesOut++;
    stats.kindsOut[full.kind] = (stats.kindsOut[full.kind] ?? 0) + 1;
    if (debug) {
      stats.bytesOut += sizeOf(full);
      dbg("main →", full.kind, next);
    }
    if (full.kind === "events" || full.kind === "window-key")
      sentEvents.set(next, { sent: wallMs(), window: full.window });
    return next;
  };

  const rpc = <T>(method: string, args: readonly unknown[] = []): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (death) return reject(death);
      const id = post({ kind: "rpc", method, args });
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    });

  // ── Liveness ──────────────────────────────────────────────────────

  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let awaitingPong: { seq: number; since: number } | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const quit = (): void => {
    if (!options.current()) return;
    options.apps.killApp(app);
  };
  const frontWindow = (): Window | null =>
    context.windows.frontmost() ?? context.windows.windows()[0] ?? null;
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
    quit: async () => quit(),
    wait: () => armStall(),
  });
  /** The typed Not Responding state on every window of the app. */
  const markWindows = (notResponding: boolean): void => {
    for (const shadow of shadows.values()) {
      const win = shadow.window;
      if (win.lifecycle !== "mounted" || win.isClosed()) continue;
      if (windowSystem(win).frameState().notResponding === notResponding) continue;
      windowSystem(win).applyFrameState({ notResponding });
    }
  };
  const offer = (): void => {
    if (!worker || !options.current()) return;
    if (options.onNotResponding) {
      options.onNotResponding({ quit, wait: () => armStall() });
      return;
    }
    // Already flagged by the window's own budget detector: its prompt is
    // the one on screen.
    const win = frontWindow();
    if (win && windowSystem(win).frameState().notResponding && !stats.notResponding) return;
    void prompt.offer().catch((error: unknown) => dbg("prompt failed", error));
  };
  const dismissPrompt = (): void => prompt.cancel();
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
    awaitingPong = { seq: post({ kind: "ping" }), since: wallMs() };
    armStall();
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
    if (!shadow) throw new Error(`${app} has no window ${String(ref)}`);
    return shadow.window;
  };

  const services: Record<string, (...args: unknown[]) => unknown> = {
    "windows.mount": async (manifest, flags) => {
      const plain = manifest as WindowManifest;
      const { hadOnClose } = flags as { hadOnClose: boolean };
      if (handoffWindow) {
        const mounted = handoffWindow;
        if (
          !plain.singleton ||
          hadOnClose ||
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
      if (!plain.singleton || hadOnClose) handoffEligible = false;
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
            trace: traceEnabled,
            beforeRelay: (tree) => {
              if (lastRelayed !== tree) lastRelayed?.flushPendingEvents();
              lastRelayed = tree;
            },
          });
          shadows.set(ref, shadow);
          shadowsByWindow.set(win, shadow);
          attachPatchRing(win, ref);
          win.own(() => {
            shadows.delete(ref);
            shadowsByWindow.delete(win);
            beforeClose.get(ref)?.();
            beforeClose.delete(ref);
            postRoster();
          });
        },
      });
      const shadow = shadowsByWindow.get(mounted);
      if (!shadow) throw new Error(`${app}'s window was mounted without a shadow`);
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
      const target = windowOf(ref);
      beforeClose.get(ref as WindowRef)?.();
      beforeClose.set(
        ref as WindowRef,
        context.windows.onBeforeClose(target, () =>
          post({ kind: "before-close", window: ref as WindowRef }),
        ),
      );
    },
    "windows.offBeforeClose": (ref) => {
      stagedBeforeClose.delete(ref as WindowRef);
      beforeClose.get(ref as WindowRef)?.();
      beforeClose.delete(ref as WindowRef);
    },
    "content.readText": (path) => context.content.readText(path as string),
    "urls.openHttp": (url) => context.urls.openHttp(url as string),
    "apps.quitApp": (id) => options.apps.quitApp(id as string),
    "apps.killApp": (id) => options.apps.killApp(id as string),
    "apps.openApp": (id, ...args) => options.apps.openApp(id as string, ...args),
    "apps.isAppWindowVisible": (id) => options.apps.isAppWindowVisible(id as string),
    "storage.set": (key, value) => storageHost().local.set(key as string, value as string),
    "storage.delete": (key) => storageHost().local.delete(key as string),
    "storage.clear": () => storageHost().local.clear(),
  };
  // A frame-state change is also a roster change (activation moves the
  // frontmost): the roster rides right behind it.
  const postWithRoster: typeof post = (message) => {
    const id = post(message);
    if (message.kind === "frame-state") postRoster();
    return id;
  };

  const callService = async (
    service: string,
    method: string,
    args: readonly unknown[],
  ): Promise<unknown> => {
    // The old worker may finish onQuit after the new tree is visible. Its
    // cleanup may still ask to hide or close its former frame; those calls
    // must not change the replacement generation's window.
    if (retired && service === "windows") {
      if (method === "close") return false;
      if (["show", "hide", "onBeforeClose", "offBeforeClose"].includes(method)) return;
      throw new Error(`${app}'s retired worker cannot call windows.${method}`);
    }
    if (service === "vfs") {
      // Fenced by the process context itself (createProcessVfs).
      const operation = (context.vfs as unknown as Record<string, unknown>)[method];
      if (typeof operation !== "function") throw new Error(`vfs has no ${method}`);
      return (operation as (...a: unknown[]) => unknown)(...args);
    }
    // `windows.*` is fenced by the context too (ownsWindow); everything that
    // acts by app id or on the desktop is refused once the generation is gone.
    if (service !== "windows" && !options.current())
      throw new Error(`${app}'s process is retired: ${service}.${method} refused`);
    const handler = services[`${service}.${method}`];
    if (!handler) throw new Error(`${service}.${method} is not available to an app worker`);
    return handler(...args);
  };

  // ── Messages from the worker ──────────────────────────────────────

  let created: ((methods: readonly string[]) => void) | null = null;
  let failed: ((error: Error) => void) | null = null;
  const createdPromise = new Promise<readonly string[]>((resolve, reject) => {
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
        if (message.finalInputPatch && message.inputRound !== undefined)
          shadow.workerPatchApplied(message.inputRound);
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
        }
        return;
      }
      case "frame":
        shadows.get(message.window)?.applyFrameCommand(message.command);
        return;
      case "frame-state": {
        const shadow = shadows.get(message.window);
        if (shadow && shadow.window.lifecycle === "mounted")
          windowSystem(shadow.window).applyFrameState(message.patch);
        return;
      }
      case "keymap":
        shadows.get(message.window)?.declareKeymap(message.chords);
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
        if (
          staged.has(message.window) &&
          message.kind === "command" &&
          (message.command.type === "measure" || message.command.type === "measure-layout")
        ) {
          // The staged shadow has no mounted nodes to measure yet. Answer
          // immediately so a synchronous worker read cannot stall the handoff.
          if (message.sync) answerSyncRectRead(message.sync, { type: "none" });
          else post({ kind: "result", to: message.seq, result: { type: "none" } });
        } else if (staged.has(message.window)) staged.get(message.window)!.updates.push(message);
        else applyWindowUpdate(message);
        return;
      case "reply": {
        const waiting = pending.get(message.to);
        if (!waiting) {
          if (message.error !== undefined && failed) failed(new Error(message.error));
          return;
        }
        pending.delete(message.to);
        if (message.error !== undefined) waiting.reject(new Error(message.error));
        else waiting.resolve(message.result);
        return;
      }
      case "call":
        void callService(message.service, message.method, message.args).then(
          (result) => post({ kind: "reply", to: message.seq, result }),
          (error: unknown) =>
            post({
              kind: "reply",
              to: message.seq,
              error: String((error as Error)?.message ?? error),
            }),
        );
        return;
      case "ack": {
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
      case "created":
        created?.(message.methods);
        return;
      case "fault":
        die(new Error(`${app}'s worker faulted: ${message.message}`));
        return;
    }
  };

  const processDelivered = (message: WorkerMessage): void => {
    handle(message);
    if (message.kind === "patches") {
      const ring = patchRings.get(message.window);
      if (ring) clearPatchRingThrough(ring, message.seq);
      const pending = patchPumps.get(message.window);
      if (
        pending &&
        message.finalInputPatch &&
        message.inputRound !== undefined &&
        message.inputRound >= pending.inputSeq
      )
        stopPatchPump(message.window);
    }
    if (message.kind === "ack")
      for (const [ref, state] of patchPumps)
        if (message.handled >= state.inputSeq) stopPatchPump(ref);
    for (const ref of patchPumps.keys()) finishCompletedRound(ref);
  };

  const drainOrdered = (): void => {
    // A port message can be buffered while a slot holds its predecessor.
    // Process only contiguous sequences; the port remains authoritative.
    while (true) {
      let advanced = false;
      for (const ref of patchPumps.keys()) {
        const ring = patchRings.get(ref);
        const message = ring && readPatchRing(ring, order.nextSeq);
        if (message?.kind !== "patches" || message.window !== ref) continue;
        if (!order.early(message)) continue;
        stats.patchRingWins++;
        advanced = true;
        break;
      }
      if (!advanced) break;
    }
  };

  const deliverPort = (message: WorkerMessage): void => {
    if (message.seq <= order.lastSeq) {
      if (message.kind === "patches") {
        const ring = patchRings.get(message.window);
        if (ring) clearPatchRingThrough(ring, message.seq);
      }
      return;
    }
    order.port(message);
    drainOrdered();
  };

  const die = (error: Error): void => {
    if (!worker) return;
    death = error;
    stats.alive = false;
    const dying = worker;
    worker = null;
    stopProbe();
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
    patchPumps.clear();
    order.clear();
    for (const ring of patchRings.values()) closePatchRing(ring);
    patchRings.clear();
    failed?.(error);
    void terminateWorker(dying);
    if (registry.handles.get(app) === handleObject) registry.handles.delete(app);
    staged.clear();
    stagedByWindow.clear();
    stagedBeforeClose.clear();
    options.onDeath(error);
  };

  worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => deliverPort(data);
  worker.onerror = (event) => {
    die(new Error(`${app}'s worker errored: ${event.message}`));
  };

  // ── Init and the proxy instance ───────────────────────────────────

  const vfsMethods = Object.keys(context.vfs as unknown as Record<string, unknown>);
  post({
    kind: "init",
    app,
    entry: options.entry,
    environment: {
      mobile: isMobile(),
      touch: isTouch(),
      shortcutPlatform: shortcutPlatform(),
      siteRoot: SITE_ROOT,
      storage: (() => {
        try {
          return storageHost().local.entries();
        } catch {
          return [];
        }
      })(),
      vfsMethods,
    },
  });

  // The probe runs for the worker's whole life: the registry ends the worker
  // with the record, so an app with no window costs one ping per half budget
  // only until its sweep.
  startProbe();

  const instance: AppInstance = {
    show: (...args) => createdPromise.then(() => rpc("show", args)),
    hide: () => void createdPromise.then(() => rpc("hide")),
    isVisible: () => options.apps.isAppWindowVisible(app),
    openFile: (entry) => createdPromise.then(() => rpc("openFile", [entry])),
    openUrl: (url, params) => createdPromise.then(() => rpc("openUrl", [String(url), params])),
    onQuit: () => {
      if (death || !worker) return Promise.resolve();
      // Bounded: a hung worker never answers, and the sweep then terminates it.
      return Promise.race([
        createdPromise.then(() => rpc<void>("onQuit")),
        new Promise<void>((resolve) => setTimeout(resolve, budget)),
      ]).catch(() => undefined);
    },
  };
  // Published intent methods (`openCompose`, `openIm`, a verb's `active`)
  // become RPCs once the worker reports them; `ready` settles after that, so
  // a load that awaits it finds them.
  const ready = createdPromise.then((methods) => {
    for (const method of methods) {
      if (method in instance) continue;
      (instance as unknown as Record<string, unknown>)[method] = (...args: unknown[]) =>
        rpc(method, args);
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
        trace: traceEnabled,
        beforeRelay: (tree) => {
          if (lastRelayed !== tree) lastRelayed?.flushPendingEvents();
          lastRelayed = tree;
        },
      });
      shadows.set(ref, shadow);
      shadowsByWindow.set(win, shadow);
      attachPatchRing(win, ref);
      win.own(() => {
        shadows.delete(ref);
        shadowsByWindow.delete(win);
        beforeClose.get(ref)?.();
        beforeClose.delete(ref);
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
    terminate: async () => {
      if (!worker) return;
      const dying = worker;
      worker = null;
      stats.alive = false;
      stopProbe();
      death ??= new Error(`${app}'s worker was terminated`);
      for (const waiting of pending.values()) waiting.reject(death);
      pending.clear();
      patchPumps.clear();
      order.clear();
      for (const ring of patchRings.values()) closePatchRing(ring);
      patchRings.clear();
      sentEvents.clear();
      if (registry.handles.get(app) === handleObject) registry.handles.delete(app);
      for (const shadow of shadows.values()) shadow.dispose();
      staged.clear();
      stagedByWindow.clear();
      stagedBeforeClose.clear();
      await terminateWorker(dying);
    },
  };
  if (!options.handoffWindow) registry.handles.set(app, handleObject);
  return handleObject;
}
