import { createDesktopSession } from "../../shell/desktop-session.ts";
import type { CanvasKit, Surface } from "../../vendor/canvaskit/canvaskit.cjs";
import type { Dispose } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  type DesktopInputFrameReceipt,
  type DesktopPointerSample,
} from "../../sdk/platform/desktop-input-routing.ts";
import type { Rect } from "../../sdk/platform/renderer/types.ts";
import type { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import {
  createSkiaDesktopEnvironment,
  type SkiaDesktopEnvironment,
  type SkiaDesktopFrameTarget,
  type SkiaDesktopResource,
} from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import type { UiEnvironmentServices } from "../../sdk/platform/ui-environment.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import {
  NativeDesktopValueAdapter,
  admitNativeInputBatch,
  type NativeDesktopTransport,
  type NativeGeometryBinding,
  type NativeInputBatch,
} from "../../sdk/platform/native/native-desktop-value-adapter.ts";
import { APP_TABLE as APPS } from "../../shell/app-table.ts";
import { bindAppRuntime } from "../../sdk/system/apps.ts";
import type { AppRuntimeScheduling } from "../../sdk/system/apps/internal/app-runtime.ts";
import { createDesktopAppRuntime } from "../../sdk/system/apps/internal/desktop-runtime-composition.ts";
import { installSemanticDocumentPolicy } from "../../sdk/system/documents/model.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
  type SemanticWindowMounts,
} from "../../sdk/system/windows/internal/semantic-window-mounts.ts";
import type { WindowClosedSettlement } from "../../sdk/system/windows/internal/window-close-events.ts";
import { DesktopInputRouter } from "../../sdk/system/windows/internal/desktop-input-router.ts";
import { DesktopWindowSystem } from "../../sdk/system/windows/internal/desktop-window-system.ts";
import { bindDesktopWindowSystem } from "../../sdk/system/windows/internal/desktop-window-binding.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import {
  NativeDesktopFramePublisher,
  type NativeDesktopFrameIdentity,
  type NativeDesktopPendingFrame,
} from "./native-desktop-frame-publisher.ts";

type RuntimeTimer = ReturnType<typeof setTimeout>;
type DesktopRuntime = ReturnType<typeof createDesktopAppRuntime>;

class NativeDesktopLifetimeEnded extends Error {
  constructor() {
    super("Native desktop catalog child lifetime ended");
  }
}

function deferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export interface NativeDesktopSurfaceOffer {
  readonly type: "surface-offer";
  readonly generation: bigint;
  readonly geometryRevision: bigint;
  readonly width: number;
  readonly height: number;
  readonly rowBytes: number;
  readonly scale: number;
}

export type NativeDesktopCatalogEvent =
  | NativeDesktopSurfaceOffer
  | Readonly<{ type: "frame-release"; generation: bigint; sequence: bigint }>
  | Readonly<{ type: "retire-request"; generation: bigint }>
  | Readonly<{ type: "surface-retire"; generation: bigint }>
  | Readonly<{ type: "surface-rejected"; generation: bigint; reason: string }>
  | Readonly<{ type: "shutdown-request"; reason: string }>
  | Readonly<{ type: "eof" }>
  | NativeInputBatch;

export interface NativeDesktopCatalogTransport extends NativeDesktopTransport {
  acceptSurface(generation: bigint): Readonly<{ accepted: boolean; reason?: "backpressured" }>;
  rejectSurface(generation: bigint): Readonly<{ rejected: boolean; reason?: "backpressured" }>;
  commitBgraFrame(
    generation: bigint,
    sequence: bigint,
    pixels: Uint8Array,
    width: number,
    height: number,
    rowBytes: number,
  ): Readonly<{ accepted: boolean; reason?: "backpressured" }>;
  commitCatalogFixtureCheckpoint?(
    stage: 1 | 2 | 4,
    semanticState: 1 | 2 | 3,
    generation: bigint,
    geometryRevision: bigint,
    sequence: bigint,
  ): Readonly<{ accepted: boolean; reason?: "backpressured" }>;
}

export interface NativeDesktopCatalogCheckpointSemantic {
  readonly stage: 1 | 2 | 4;
  readonly semanticState: 1 | 2 | 3;
}

export interface NativeDesktopAllocatedSurface {
  readonly surface: Surface;
  /** Reacquires the current CanvasKit/WASM view. */
  readonly pixels: () => Uint8Array;
  readonly dispose: Dispose;
}

export interface NativeDesktopCatalogAcceptanceCanvas {
  readonly windowIndex: number;
  readonly canvasIndex: number;
  readonly rect: Rect;
  /** Immutable PNG bytes copied while the exact CanvasKit receipt is current. */
  readonly png: Uint8Array;
}

/** Private acceptance-only value seam. It exposes neither native descriptors
 * nor renderer handles and is absent from normal catalog composition. */
export interface NativeDesktopCatalogAcceptanceContext {
  readonly windows: readonly Window[];
  snapshotSkiaCanvases(windowIndex: number): readonly NativeDesktopCatalogAcceptanceCanvas[];
  routePointer(samples: readonly DesktopPointerSample[]): readonly boolean[];
}

export interface NativeDesktopCatalogChildOptions {
  readonly kit: CanvasKit;
  readonly scheduler: ManualUiScheduler;
  readonly text: SkiaDesktopResource<SkiaText>;
  readonly services: SkiaDesktopResource<Omit<UiEnvironmentServices, "geometry">>;
  readonly transport: NativeDesktopCatalogTransport;
  readonly vfs: AppVfs;
  readonly maximumCanvasKitBytes: number;
  readonly maximumSnapshotBytes: number;
  readonly allocateSurface: (
    offer: NativeDesktopSurfaceOffer,
    role: "bootstrap" | "offered",
  ) => NativeDesktopAllocatedSurface | Promise<NativeDesktopAllocatedSurface>;
  readonly shell?: boolean;
  readonly fixture?: Readonly<{
    appId: string;
    instances: number;
    arrange?: (windows: readonly Window[]) => void;
    /** Private fault/acceptance seam; production callers omit it. */
    open?: (openCatalogApp: () => Promise<void>, index: number) => Promise<void>;
    /** Runs after the real catalog app's async show has completed, while the
     * bootstrap renderer tree is live but before the offered frame is
     * accepted. Acceptance callers may inspect copied values and route finite
     * semantic pointer samples; generic composition never names an app. */
    afterOpen?: (context: NativeDesktopCatalogAcceptanceContext) => void | Promise<void>;
    /** Synchronously snapshots closed semantic fixture state in the same
     * postDraw callback as its immutable pixels. */
    checkpoint?: (windows: readonly Window[]) => NativeDesktopCatalogCheckpointSemantic | null;
  }>;
}

interface PendingCatalogCheckpoint extends NativeDesktopCatalogCheckpointSemantic {
  readonly frame: NativeDesktopPendingFrame;
}

interface AllocatedFrame {
  readonly offer: NativeDesktopSurfaceOffer;
  readonly role: "bootstrap" | "offered";
  readonly target: SkiaDesktopFrameTarget;
  readonly pixels: () => Uint8Array;
  readonly byteLength: number;
  readonly disposed: boolean;
  accepted: boolean;
  transferred: boolean;
  binding: NativeGeometryBinding | null;
  dispose(): void;
}

interface QueuedInput {
  readonly type: "native-input-batch";
  readonly value: NativeInputBatch;
}

type QueuedEvent = Exclude<NativeDesktopCatalogEvent, NativeInputBatch> | QueuedInput;

const MAX_QUEUED_EVENTS = 128;
const MAX_PRECOMPOSITION_BATCHES = 32;

function checkedOffer(input: NativeDesktopSurfaceOffer): NativeDesktopSurfaceOffer {
  if (
    input.generation <= 0n ||
    input.geometryRevision <= 0n ||
    !Number.isSafeInteger(input.width) ||
    input.width <= 0 ||
    !Number.isSafeInteger(input.height) ||
    input.height <= 0 ||
    !Number.isSafeInteger(input.rowBytes) ||
    input.rowBytes < input.width * 4 ||
    !Number.isFinite(input.scale) ||
    input.scale <= 0
  )
    throw new Error("Native desktop surface offer is invalid");
  const byteLength = input.rowBytes * input.height;
  if (!Number.isSafeInteger(byteLength) || byteLength <= 0)
    throw new Error("Native desktop surface offer byte length overflowed");
  return Object.freeze({ ...input });
}

function countKind(root: WidgetNode, kind: WidgetNode["kind"]): number {
  let count = root.kind === kind ? 1 : 0;
  for (const child of root.childNodes) count += countKind(child, kind);
  return count;
}

class RuntimeScheduler {
  readonly #scheduler: ManualUiScheduler;
  readonly #timers = new Map<number, Dispose>();
  readonly #frames = new Set<Dispose>();
  #next = 0;
  #disposed = false;

  constructor(scheduler: ManualUiScheduler) {
    this.#scheduler = scheduler;
  }

  readonly scheduling: AppRuntimeScheduling = {
    setTimeout: (callback, milliseconds) => {
      this.#assertLive();
      const id = ++this.#next;
      this.#timers.set(
        id,
        this.#scheduler.delay(milliseconds, () => {
          this.#timers.delete(id);
          callback();
        }),
      );
      return id as RuntimeTimer;
    },
    clearTimeout: (timer) => this.#cancel(timer),
    setInterval: (callback, milliseconds) => {
      this.#assertLive();
      const id = ++this.#next;
      const tick = () => {
        if (!this.#timers.has(id)) return;
        callback();
        if (this.#timers.has(id)) this.#timers.set(id, this.#scheduler.delay(milliseconds, tick));
      };
      this.#timers.set(id, this.#scheduler.delay(milliseconds, tick));
      return id as RuntimeTimer;
    },
    clearInterval: (timer) => this.#cancel(timer),
    scheduleFrame: (callback) => {
      this.#assertLive();
      let active = true;
      let cancelNative: Dispose = () => {};
      const cancel = () => {
        if (!active) return;
        active = false;
        this.#frames.delete(cancel);
        cancelNative();
      };
      cancelNative = this.#scheduler.frame((time) => {
        if (!active) return;
        active = false;
        this.#frames.delete(cancel);
        callback(time);
      });
      this.#frames.add(cancel);
      return cancel;
    },
  };

  get pending(): number {
    return this.#timers.size + this.#frames.size;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
    for (const cancel of this.#frames) cancel();
    this.#frames.clear();
  }

  #cancel(timer: RuntimeTimer): void {
    const id = timer as number;
    this.#timers.get(id)?.();
    this.#timers.delete(id);
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Native desktop runtime scheduler is disposed");
  }
}

/** Private Bun-side composition. Protocol admission remains in the addon and
 * NativeDesktopValueAdapter; this class only preserves copied event order and
 * correlates accepted surface values with exact renderer receipts. */
export class NativeDesktopCatalogChild {
  readonly #options: NativeDesktopCatalogChildOptions;
  readonly #publisher: NativeDesktopFramePublisher;
  readonly #queue: QueuedEvent[] = [];
  readonly #precompositionBatches: NativeInputBatch[] = [];
  readonly #frames = new Map<bigint, AllocatedFrame>();
  readonly #terminalGenerations = new Set<bigint>();
  readonly #offerOperations = new Map<bigint, number>();
  readonly #pendingRejections = new Set<bigint>();
  readonly #lateCleanupFailures: unknown[] = [];
  readonly #lifetimeEnd = deferredPromise<void>();
  #latestEnqueuedOffer: NativeDesktopSurfaceOffer | null = null;
  #latestEnqueuedGeometry: { revision: bigint; generation: bigint } | null = null;
  #latestProcessedGeometry: { revision: bigint; generation: bigint } | null = null;
  #blockedOffer: AllocatedFrame | null = null;
  #host: SkiaDesktopEnvironment | null = null;
  #windows: DesktopWindowSystem | null = null;
  #releaseWindowBinding: Dispose | null = null;
  #mounts: SemanticWindowMounts | null = null;
  #runtime: DesktopRuntime | null = null;
  #releaseRuntimeBinding: Dispose | null = null;
  #shell: ReturnType<typeof createDesktopSession> | null = null;
  #runtimeScheduler: RuntimeScheduler | null = null;
  #router: DesktopInputRouter | null = null;
  #adapter: NativeDesktopValueAdapter | null = null;
  #activeIdentity: NativeDesktopFrameIdentity | null = null;
  #closedListeners = new Set<(settlement: WindowClosedSettlement) => void>();
  #beforeClose = new Map<Window, Set<Dispose>>();
  #drain: Promise<void> | null = null;
  #disposePromise: Promise<void> | null = null;
  #failureCleanup: Promise<void> | null = null;
  #failure: unknown = undefined;
  #failed = false;
  #lifetime = 0;
  #lifetimeEnded = false;
  #canvasKitBytes = 0;
  #peakCanvasKitBytes = 0;
  #textTransferred = false;
  #servicesTransferred = false;
  #fixtureInstancesOpened = 0;
  #shellBootstrapFinished = false;
  #capturedCheckpoint: PendingCatalogCheckpoint | null = null;
  #pendingCheckpoint: PendingCatalogCheckpoint | null = null;
  readonly #confirmedCheckpointStages = new Set<1 | 2 | 4>();
  #disposed = false;

  constructor(options: NativeDesktopCatalogChildOptions) {
    if (!Number.isSafeInteger(options.maximumCanvasKitBytes) || options.maximumCanvasKitBytes <= 0)
      throw new Error("Native desktop CanvasKit cap must be a positive safe integer");
    if (options.services.value.scheduler !== options.scheduler)
      throw new Error("Native desktop services must use the composition scheduler");
    this.#options = options;
    this.#publisher = new NativeDesktopFramePublisher(options.maximumSnapshotBytes);
  }

  enqueue(events: readonly NativeDesktopCatalogEvent[]): void {
    this.#assertLive();
    if (this.#queue.length + events.length > MAX_QUEUED_EVENTS)
      throw new Error("Native desktop copied event queue exceeded its fixed capacity");
    const admitted: QueuedEvent[] = [];
    let latestOffer = this.#latestEnqueuedOffer;
    let latestGeometry = this.#latestEnqueuedGeometry;
    const terminalGenerations: bigint[] = [];
    for (const event of events) {
      if (event.type === "native-input-batch") {
        const value = admitNativeInputBatch(event);
        admitted.push({ type: "native-input-batch", value });
        for (const observation of value.observations)
          if (observation.kind === 1)
            latestGeometry = {
              revision: observation.revision,
              generation: observation.surfaceGeneration,
            };
        continue;
      }
      if (event.type === "surface-offer") {
        const offer = checkedOffer(event);
        admitted.push(offer);
        latestOffer = offer;
        continue;
      }
      admitted.push(Object.freeze({ ...event }) as QueuedEvent);
      if (event.type === "retire-request" || event.type === "surface-retire")
        terminalGenerations.push(event.generation);
      if (event.type === "surface-rejected") terminalGenerations.push(event.generation);
    }
    this.#latestEnqueuedOffer = latestOffer;
    this.#latestEnqueuedGeometry = latestGeometry;
    for (const generation of terminalGenerations) this.#terminalGenerations.add(generation);
    this.#queue.push(...admitted);
  }

  drain(): Promise<void> {
    this.#assertLive();
    if (this.#drain) return this.#drain;
    const completion = deferredPromise<void>();
    this.#drain = completion.promise;
    void this.#runGuardedDrain(completion);
    return completion.promise;
  }

  advance(milliseconds: number): void {
    this.#assertLive();
    if (this.#failed) return;
    try {
      this.#options.scheduler.advance(milliseconds);
    } catch (error) {
      void this.#fail(error);
      throw error;
    }
  }

  flushPresentation(): void {
    this.#assertLive();
    if (this.#failed) return;
    try {
      if (this.#pendingCheckpoint) {
        if (!this.#flushCheckpoint()) return;
        const identity = this.#activeIdentity;
        if (identity && this.#publisher.takeRedraw(identity)) this.#host?.drawNow();
      }
      const pending = this.#publisher.pending;
      if (!pending || !pending.receipt.current()) return;
      const result = this.#options.transport.commitBgraFrame(
        pending.generation,
        pending.sequence,
        pending.pixels,
        pending.width,
        pending.height,
        pending.rowBytes,
      );
      if (!result.accepted) {
        if (result.reason !== "backpressured")
          throw new Error("Native desktop frame commit returned an unknown refusal");
        return;
      }
      const capturedCheckpoint =
        this.#capturedCheckpoint?.frame === pending ? this.#capturedCheckpoint : null;
      if (this.#capturedCheckpoint && !capturedCheckpoint)
        throw new Error("Native desktop checkpoint lost its immutable frame identity");
      const redraw = this.#publisher.confirmAccepted(pending);
      this.#capturedCheckpoint = null;
      if (capturedCheckpoint) {
        if (this.#pendingCheckpoint)
          throw new Error("Native desktop checkpoint queue exceeded its fixed capacity");
        this.#pendingCheckpoint = capturedCheckpoint;
        if (!this.#flushCheckpoint()) return;
      }
      const identity = this.#activeIdentity;
      if (redraw && identity && this.#publisher.takeRedraw(identity)) this.#host?.drawNow();
    } catch (error) {
      void this.#fail(error);
      throw error;
    }
  }

  #flushCheckpoint(): boolean {
    const checkpoint = this.#pendingCheckpoint;
    if (!checkpoint) return true;
    const transport = this.#options.transport;
    if (!transport.commitCatalogFixtureCheckpoint)
      throw new Error("Catalog fixture checkpoint transport operation is unavailable");
    const result = transport.commitCatalogFixtureCheckpoint(
      checkpoint.stage,
      checkpoint.semanticState,
      checkpoint.frame.generation,
      checkpoint.frame.geometryRevision,
      checkpoint.frame.sequence,
    );
    if (!result.accepted) {
      if (result.reason !== "backpressured")
        throw new Error("Catalog fixture checkpoint returned an unknown refusal");
      return false;
    }
    this.#confirmedCheckpointStages.add(checkpoint.stage);
    this.#pendingCheckpoint = null;
    return true;
  }

  get failure(): unknown {
    return this.#failure;
  }

  get failed(): boolean {
    return this.#failed;
  }

  get evidence() {
    const inputDiagnostics = this.#adapter?.diagnostics();
    return Object.freeze({
      catalogSize: Object.keys(APPS).length,
      windows: this.#windows?.windows().length ?? 0,
      buttonCounts: this.#windows?.windows().map((window) => countKind(window, "button")) ?? [],
      roots: this.#host?.rootCount ?? 0,
      processes: this.#runtime?.listRunningProcesses() ?? [],
      pointerBatches: inputDiagnostics?.pointerBatches ?? 0,
      wheelBatches: inputDiagnostics?.wheelBatches ?? 0,
      lastPointerMotion: inputDiagnostics?.lastPointerMotion ?? null,
      lastWheelMotion: inputDiagnostics?.lastWheelMotion ?? null,
      keyObservationsUnavailable: inputDiagnostics?.keyObservationsUnavailable ?? 0,
      currentCanvasKitBytes: this.#canvasKitBytes,
      peakCanvasKitBytes: this.#peakCanvasKitBytes,
      pendingSnapshotBytes: this.#publisher.pending?.pixels.byteLength ?? 0,
      pendingCatalogCheckpoint: this.#pendingCheckpoint?.stage ?? null,
      confirmedCatalogCheckpoints: this.#confirmedCheckpointStages.size,
      queuedEvents: this.#queue.length,
      retainedInputBatches: this.#precompositionBatches.length,
      surfaceFrames: this.#frames.size,
      terminalGenerationCount: this.#terminalGenerations.size,
      runtimeScheduled: this.#runtimeScheduler?.pending ?? 0,
      lateCleanupFailures: this.#lateCleanupFailures.length,
      failed: this.#failed,
      disposed: this.#disposed,
    });
  }

  /** Private acceptance evidence only. Coordinates and app labels remain in
   * the caller's finite fixture, outside generic composition and routing. */
  inspectAcceptanceInputRoots(
    points: readonly Readonly<{ point: string; x: number; y: number }>[],
  ) {
    this.#assertLive();
    if (!this.#host || !this.#windows)
      throw new Error("Native desktop acceptance composition is unavailable");
    const snapshot = this.#host.inputRoots.snapshot();
    const values = points.map(({ point, x, y }) => {
      let selected: DesktopInputFrameReceipt | null = null;
      let rootId: (typeof snapshot.roots)[number]["rootId"] | null = null;
      let rootCurrent = false;
      for (const root of snapshot.roots) {
        const frame = root.measure();
        if (
          root.current() &&
          frame.current() &&
          frame.visible &&
          x >= frame.rect.left &&
          x < frame.rect.right &&
          y >= frame.rect.top &&
          y < frame.rect.bottom
        ) {
          selected = frame;
          rootId = root.rootId;
          rootCurrent = root.current();
          break;
        }
      }
      return Object.freeze({
        point,
        rootId,
        snapshotCurrent: snapshot.current(),
        rootCurrent,
        frameCurrent: selected?.current() ?? false,
        visible: selected?.visible ?? false,
        rect: selected?.rect ?? null,
      });
    });
    return Object.freeze({
      windows: Object.freeze([...this.#windows.windows()]),
      routes: Object.freeze(values),
    });
  }

  dispose(): Promise<void> {
    if (this.#disposePromise) return this.#disposePromise;
    const completion = deferredPromise<void>();
    this.#disposePromise = completion.promise;
    this.#disposed = true;
    this.#endLifetime();
    void this.#runDispose(completion).catch(completion.reject);
    return completion.promise;
  }

  async #runDispose(completion: ReturnType<typeof deferredPromise<void>>): Promise<void> {
    const failures: unknown[] = [];
    const failureCleanup = this.#failureCleanup;
    if (failureCleanup)
      try {
        await failureCleanup;
      } catch (error) {
        failures.push(error);
      }
    await this.#disposeComposition(failures);
    const drain = this.#drain;
    if (drain)
      try {
        await drain;
      } catch (error) {
        failures.push(error);
      }
    failures.push(...this.#lateCleanupFailures.splice(0));
    await this.#disposeComposition(failures);
    for (const frame of this.#frames.values())
      if (!frame.transferred)
        try {
          frame.dispose();
        } catch (error) {
          failures.push(error);
        }
    this.#frames.clear();
    this.#capturedCheckpoint = null;
    this.#pendingCheckpoint = null;
    this.#confirmedCheckpointStages.clear();
    this.#publisher.dispose();
    this.#releaseUntransferredService(this.#options.text, this.#textTransferred, failures);
    this.#releaseUntransferredService(this.#options.services, this.#servicesTransferred, failures);
    this.#queue.length = 0;
    this.#precompositionBatches.length = 0;
    if (failures.length === 0) completion.resolve();
    else if (failures.length === 1) completion.reject(failures[0]);
    else
      completion.reject(
        new AggregateError(failures, "Native desktop catalog child disposal failed"),
      );
  }

  async #runGuardedDrain(completion: ReturnType<typeof deferredPromise<void>>): Promise<void> {
    try {
      try {
        await this.#drainLoop();
      } catch (error) {
        await this.#handleDrainFailure(error);
      }
      completion.resolve();
    } catch (error) {
      completion.reject(error);
    } finally {
      if (this.#drain === completion.promise) this.#drain = null;
    }
  }

  async #drainLoop(): Promise<void> {
    try {
      if (!(await this.#retryLifecycleTransactions())) return;
    } catch (error) {
      await this.#handleDrainFailure(error);
    }
    while (!this.#disposed && this.#queue.length) {
      if (this.#blockedOffer && !(await this.#retryBlockedOffer())) return;
      const event = this.#queue.shift()!;
      try {
        await this.#handleEvent(event);
      } catch (error) {
        await this.#handleDrainFailure(error);
      }
      if (this.#disposed) return;
      for (const generation of this.#terminalGenerations)
        this.#releaseGenerationReferences(generation);
      try {
        if (!(await this.#retryLifecycleTransactions())) return;
        if (!this.#failed) this.#adapter?.retryPendingCommands();
      } catch (error) {
        await this.#handleDrainFailure(error);
      }
    }
    if (!this.#disposed && this.#blockedOffer) await this.#retryBlockedOffer();
  }

  async #handleDrainFailure(error: unknown): Promise<void> {
    if (this.#disposed) return;
    if (error instanceof NativeDesktopLifetimeEnded && this.#failed) return;
    await this.#fail(error);
  }

  async #handleEvent(event: QueuedEvent): Promise<void> {
    if (event.type === "surface-offer") {
      await this.#handleOffer(event);
      return;
    }
    if (event.type === "native-input-batch") {
      if (this.#failed) return;
      if (!this.#adapter) {
        if (this.#precompositionBatches.length >= MAX_PRECOMPOSITION_BATCHES)
          throw new Error("Native desktop precomposition input queue exceeded its fixed capacity");
        this.#precompositionBatches.push(event.value);
        return;
      }
      this.#deliverInputBatch(this.#adapter, event.value);
      return;
    }
    if (event.type === "retire-request" || event.type === "surface-retire") {
      this.#publisher.cancelGeneration(event.generation);
      this.#cancelCheckpointGeneration(event.generation);
      if (this.#activeIdentity?.generation === event.generation) this.#activeIdentity = null;
      const frame = this.#frames.get(event.generation);
      if (frame && !frame.transferred) frame.dispose();
      if (event.type === "surface-retire") this.#frames.delete(event.generation);
      this.#clearGenerationLookahead(event.generation);
      this.#releaseGenerationReferences(event.generation);
      return;
    }
    if (event.type === "surface-rejected") {
      this.#cancelCheckpointGeneration(event.generation);
      const frame = this.#frames.get(event.generation);
      if (frame && !frame.transferred) frame.dispose();
      this.#frames.delete(event.generation);
      this.#pendingRejections.delete(event.generation);
      this.#clearGenerationLookahead(event.generation);
      this.#releaseGenerationReferences(event.generation);
      return;
    }
    if (event.type === "eof") {
      await this.#fail(new Error("Native desktop transport reached EOF"));
      return;
    }
    // Frame releases only make a prior backpressured commit retryable; the
    // next outer tick calls flushPresentation. Shutdown policy remains in the
    // existing helper supervisor for this bounded slice.
  }

  async #handleOffer(offer: NativeDesktopSurfaceOffer): Promise<void> {
    if (this.#failed) {
      this.#pendingRejections.add(offer.generation);
      return;
    }
    this.#offerOperations.set(
      offer.generation,
      (this.#offerOperations.get(offer.generation) ?? 0) + 1,
    );
    try {
      await this.#handleLiveOffer(offer);
    } finally {
      const remaining = (this.#offerOperations.get(offer.generation) ?? 1) - 1;
      if (remaining === 0) this.#offerOperations.delete(offer.generation);
      else this.#offerOperations.set(offer.generation, remaining);
      this.#releaseGenerationReferences(offer.generation);
    }
  }

  async #handleLiveOffer(offer: NativeDesktopSurfaceOffer): Promise<void> {
    if (this.#frames.has(offer.generation))
      throw new Error("Native desktop surface generation was offered twice");
    const lifetime = this.#lifetime;
    const offered = await this.#allocate(offer, "offered", lifetime);
    this.#assertLifetime(lifetime);
    this.#frames.set(offer.generation, offered);
    if (!this.#offerCurrent(offer)) {
      this.#pendingRejections.add(offer.generation);
      return;
    }
    if (!this.#host) await this.#initializeComposition(offer, lifetime);
    this.#assertLifetime(lifetime);
    await this.#continueFixture(offer, lifetime);
    this.#assertLifetime(lifetime);
    if (!this.#offerCurrent(offer)) {
      this.#pendingRejections.add(offer.generation);
      return;
    }
    if (!this.#shellBootstrapFinished) {
      this.#shellBootstrapFinished = true;
      this.#shell?.finishBootstrap();
    }
    this.#blockedOffer = offered;
    await this.#retryBlockedOffer();
    this.#assertLifetime(lifetime);
    if (!this.#offerCurrent(offer) && !offered.accepted)
      this.#pendingRejections.add(offer.generation);
  }

  async #initializeComposition(offer: NativeDesktopSurfaceOffer, lifetime: number): Promise<void> {
    const bootstrap = await this.#allocate(offer, "bootstrap", lifetime);
    this.#assertLifetime(lifetime);
    const postDraw = (receipt: NativeGeometryBinding["frame"]) => {
      const identity = this.#activeIdentity;
      if (!identity || identity.receipt !== receipt || !receipt.current()) return;
      const frame = this.#frames.get(identity.generation);
      if (!frame || frame.disposed || !frame.transferred) return;
      const semantic =
        this.#windows && this.#options.fixture?.checkpoint
          ? this.#options.fixture.checkpoint(this.#windows.windows())
          : null;
      const result = this.#publisher.captureDraw(
        identity,
        {
          width: frame.offer.width,
          height: frame.offer.height,
          rowBytes: frame.offer.rowBytes,
        },
        frame.pixels,
      );
      if (
        result.status === "captured" &&
        semantic &&
        !this.#confirmedCheckpointStages.has(semantic.stage) &&
        this.#pendingCheckpoint?.stage !== semantic.stage
      ) {
        if (this.#capturedCheckpoint)
          throw new Error("Native desktop captured checkpoint capacity exceeded");
        this.#capturedCheckpoint = Object.freeze({ ...semantic, frame: result.frame });
      }
    };
    let host: SkiaDesktopEnvironment | null = null;
    let runtimeScheduler: RuntimeScheduler | null = null;
    let windows: DesktopWindowSystem | null = null;
    let releaseWindowBinding: Dispose | null = null;
    let mounts: SemanticWindowMounts | null = null;
    let runtime: DesktopRuntime | null = null;
    let releaseRuntimeBinding: Dispose | null = null;
    let router: DesktopInputRouter | null = null;
    let adapter: NativeDesktopValueAdapter | null = null;
    let shell: ReturnType<typeof createDesktopSession> | null = null;
    this.#textTransferred = true;
    this.#servicesTransferred = true;
    try {
      host = await this.#awaitLifetime(
        createSkiaDesktopEnvironment({
          kit: this.#options.kit,
          frame: bootstrap.target,
          text: this.#options.text,
          services: this.#options.services,
          postDraw,
        }),
        lifetime,
        (lateHost) => lateHost.dispose(),
      );
      this.#assertLifetime(lifetime);
      runtimeScheduler = new RuntimeScheduler(this.#options.scheduler);
      const publishBeforeClose = (window: Window) => {
        const callbacks = this.#beforeClose.get(window);
        this.#beforeClose.delete(window);
        const failures: unknown[] = [];
        for (const callback of callbacks ?? []) {
          try {
            callback();
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1)
          throw new AggregateError(failures, "Native accepted-close callbacks failed");
      };
      windows = new DesktopWindowSystem(this.#options.scheduler, {
        windowsChanged: () => shell?.refresh(),
        windowOpened: () => {},
        windowClosing: publishBeforeClose,
        windowClosed: (settlement) => {
          for (const callback of this.#closedListeners) callback(settlement);
        },
      });
      releaseWindowBinding = bindDesktopWindowSystem(windows);
      mounts = createSemanticWindowMounts(
        environmentDesktopWindowComposition(host.environment, {
          install: (window, config) =>
            installSemanticDocumentPolicy(window, config, {
              confirmDeleteDraft: async () => "unavailable",
              reportError: (error) => void this.#fail(error),
            }),
        }),
        windows,
        (error) => {
          void this.#fail(error);
        },
      );
      const ownedWindows = windows;
      const close = (window: Window) => ownedWindows.close(window);
      runtime = createDesktopAppRuntime({
        catalog: APPS,
        vfs: this.#options.vfs,
        events: {
          processesChanged: () => {},
          servicesChanged: () => {},
          onWindowClosed: (callback) => {
            this.#closedListeners.add(callback);
            return () => this.#closedListeners.delete(callback);
          },
        },
        scheduling: runtimeScheduler.scheduling,
        windows: { showHideMilliseconds: 500, close },
        appContext: {
          assets: host.environment.services.assets,
          openHttp: async () =>
            Object.freeze({
              disposition: "unavailable" as const,
              reason: "web-content-unavailable" as const,
            }),
        },
        appWindows: {
          mounts,
          windowSystem: windows,
          show: (window) => ownedWindows.show(window),
          hide: (window) => ownedWindows.hide(window),
          close,
          onBeforeClose: (window, callback) => {
            let callbacks = this.#beforeClose.get(window);
            if (!callbacks) this.#beforeClose.set(window, (callbacks = new Set()));
            callbacks.add(callback);
            return () => {
              callbacks?.delete(callback);
              if (callbacks?.size === 0) this.#beforeClose.delete(window);
            };
          },
        },
        loadDevelopmentHost: async () => {
          throw new Error("Native desktop catalog composition has no development host");
        },
      });
      releaseRuntimeBinding = bindAppRuntime(runtime);
      if (this.#options.shell)
        shell = createDesktopSession({
          environment: host.environment,
          runtime,
          windows,
          vfs: this.#options.vfs,
        });
      router = new DesktopInputRouter(
        host.inputRoots,
        windows,
        DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
      );
      adapter = new NativeDesktopValueAdapter({
        transport: this.#options.transport,
        router,
        windows,
        lineStep: () => 16,
      });
      this.#flushPrecompositionBatches(adapter, lifetime);
      this.#assertLifetime(lifetime);
      if (this.#host) throw new Error("Native desktop composition was initialized twice");
      this.#host = host;
      this.#runtimeScheduler = runtimeScheduler;
      this.#windows = windows;
      this.#releaseWindowBinding = releaseWindowBinding;
      this.#mounts = mounts;
      this.#runtime = runtime;
      this.#releaseRuntimeBinding = releaseRuntimeBinding;
      this.#shell = shell;
      this.#router = router;
      this.#adapter = adapter;
    } catch (error) {
      const failures: unknown[] = [];
      const attempt = async (operation: (() => void | Promise<void>) | null) => {
        if (!operation) return;
        try {
          await operation();
        } catch (cleanupError) {
          failures.push(cleanupError);
        }
      };
      await attempt(shell ? () => shell!.dispose() : null);
      await attempt(adapter ? () => adapter!.dispose() : null);
      await attempt(runtime ? () => runtime!.dispose() : null);
      await attempt(releaseRuntimeBinding);
      await attempt(releaseWindowBinding);
      await attempt(mounts ? () => mounts!.dispose() : null);
      await attempt(router ? () => router!.dispose() : null);
      await attempt(windows ? () => windows!.dispose() : null);
      await attempt(runtimeScheduler ? () => runtimeScheduler!.dispose() : null);
      await attempt(host ? () => host!.dispose() : null);
      if (!this.#lifetimeCurrent(lifetime)) {
        this.#lateCleanupFailures.push(...failures);
        throw new NativeDesktopLifetimeEnded();
      }
      if (failures.length)
        throw new AggregateError([error, ...failures], "Native composition setup failed");
      throw error;
    }
  }

  async #continueFixture(offer: NativeDesktopSurfaceOffer, lifetime: number): Promise<void> {
    const fixture = this.#options.fixture;
    const runtime = this.#runtime;
    const windows = this.#windows;
    if (!fixture || !runtime || !windows) return;
    if (!Number.isSafeInteger(fixture.instances) || fixture.instances <= 0 || fixture.instances > 8)
      throw new Error("Native desktop fixture instance count is invalid");
    let opened = false;
    while (this.#fixtureInstancesOpened < fixture.instances) {
      this.#assertLifetime(lifetime);
      if (!this.#offerCurrent(offer)) return;
      const openCatalogApp = () => runtime.openApp(fixture.appId);
      await this.#awaitLifetime(
        fixture.open
          ? fixture.open(openCatalogApp, this.#fixtureInstancesOpened)
          : openCatalogApp(),
        lifetime,
      );
      this.#assertLifetime(lifetime);
      if (runtime !== this.#runtime || windows !== this.#windows)
        throw new NativeDesktopLifetimeEnded();
      this.#fixtureInstancesOpened++;
      opened = true;
      if (!this.#offerCurrent(offer)) return;
    }
    if (!opened) return;
    fixture.arrange?.(windows.windows());
    this.#assertLifetime(lifetime);
    if (fixture.afterOpen)
      await this.#awaitLifetime(
        Promise.resolve(fixture.afterOpen(this.#acceptanceContext(lifetime))),
        lifetime,
      );
    this.#assertLifetime(lifetime);
    if (runtime !== this.#runtime || windows !== this.#windows)
      throw new NativeDesktopLifetimeEnded();
  }

  #acceptanceContext(lifetime: number): NativeDesktopCatalogAcceptanceContext {
    const host = this.#host;
    const windows = this.#windows;
    const router = this.#router;
    if (!host || !windows || !router)
      throw new Error("Native desktop acceptance context is unavailable");
    const exactWindows = Object.freeze([...windows.windows()]);
    const current = () =>
      this.#lifetimeCurrent(lifetime) &&
      this.#host === host &&
      this.#windows === windows &&
      this.#router === router;
    return Object.freeze({
      windows: exactWindows,
      snapshotSkiaCanvases: (windowIndex: number) => {
        this.#assertLifetime(lifetime);
        if (
          !Number.isSafeInteger(windowIndex) ||
          windowIndex < 0 ||
          windowIndex >= exactWindows.length
        )
          throw new Error("Native desktop acceptance window index is invalid");
        const window = exactWindows[windowIndex]!;
        if (!windows.windows().includes(window))
          throw new Error("Native desktop acceptance window receipt is stale");
        const tree = host.renderer.tree(window.frameId());
        const canvases: NativeDesktopCatalogAcceptanceCanvas[] = [];
        tree.scene.walk((node) => {
          if (node.kind !== "canvas" || node.state.content.canvasSurface?.profile !== "skia")
            return;
          const receipt = tree.canvasSurface(node.id).receipt();
          if (!receipt.current())
            throw new Error("Native desktop acceptance canvas receipt is stale");
          const image = receipt.surface.makeImageSnapshot();
          try {
            const encoded = image.encodeToBytes();
            if (!encoded) throw new Error("Native desktop acceptance canvas PNG encoding failed");
            canvases.push(
              Object.freeze({
                windowIndex,
                canvasIndex: canvases.length,
                rect: Object.freeze({ ...tree.visualRect(node.id) }),
                png: new Uint8Array(encoded),
              }),
            );
          } finally {
            image.delete();
          }
        });
        if (!current()) throw new NativeDesktopLifetimeEnded();
        return Object.freeze(canvases);
      },
      routePointer: (samples: readonly DesktopPointerSample[]) => {
        this.#assertLifetime(lifetime);
        const admission = Object.freeze({ current });
        const results: boolean[] = [];
        for (const sample of samples) {
          if (!current()) throw new NativeDesktopLifetimeEnded();
          results.push(router.pointer(Object.freeze({ ...sample }), admission));
        }
        if (!current()) throw new NativeDesktopLifetimeEnded();
        return Object.freeze(results);
      },
    });
  }

  #flushPrecompositionBatches(adapter: NativeDesktopValueAdapter, lifetime: number): void {
    while (this.#precompositionBatches.length) {
      this.#assertLifetime(lifetime);
      const batch = this.#precompositionBatches.shift()!;
      this.#deliverInputBatch(adapter, batch, false);
    }
  }

  #deliverInputBatch(
    adapter: NativeDesktopValueAdapter,
    batch: NativeInputBatch,
    installLatest = true,
  ): void {
    adapter.consumeInputBatch(batch);
    for (const observation of batch.observations)
      if (observation.kind === 1)
        this.#latestProcessedGeometry = {
          revision: observation.revision,
          generation: observation.surfaceGeneration,
        };
    if (installLatest) this.#maybeInstallLatest();
    for (const generation of this.#terminalGenerations)
      this.#releaseGenerationReferences(generation);
  }

  #maybeInstallLatest(): void {
    const observed = this.#latestProcessedGeometry;
    if (!observed || !this.#adapter || !this.#host || this.#failed) return;
    if (
      this.#latestEnqueuedGeometry?.revision !== observed.revision ||
      this.#latestEnqueuedOffer?.geometryRevision !== observed.revision ||
      (observed.generation !== 0n && observed.generation !== this.#latestEnqueuedOffer.generation)
    )
      return;
    const frame = this.#frames.get(this.#latestEnqueuedOffer.generation);
    if (
      !frame ||
      !frame.accepted ||
      frame.disposed ||
      frame.binding ||
      this.#terminalGenerations.has(frame.offer.generation)
    )
      return;
    const lifetime = this.#lifetime;
    const adapter = this.#adapter;
    const host = this.#host;
    let ownershipTransferred = false;
    const binding = adapter.installGeometry({
      revision: observed.revision,
      generation: frame.offer.generation,
      install: () => {
        const result = host.replaceFrameTarget(frame.target);
        if (result.status === "installed") {
          frame.transferred = true;
          ownershipTransferred = true;
        }
        return result;
      },
    });
    this.#assertLifetime(lifetime);
    if (adapter !== this.#adapter || host !== this.#host) throw new NativeDesktopLifetimeEnded();
    if (!ownershipTransferred || !frame.transferred)
      throw new Error("Native desktop frame ownership did not transfer");
    frame.binding = binding;
    const identity = Object.freeze({
      generation: frame.offer.generation,
      geometryRevision: observed.revision,
      receipt: binding.frame,
    });
    const discarded = this.#publisher.bind(identity);
    if (discarded && this.#capturedCheckpoint?.frame === discarded) this.#capturedCheckpoint = null;
    if (
      this.#pendingCheckpoint &&
      (this.#pendingCheckpoint.frame.generation !== identity.generation ||
        this.#pendingCheckpoint.frame.geometryRevision !== identity.geometryRevision)
    )
      this.#pendingCheckpoint = null;
    this.#activeIdentity = identity;
  }

  #cancelCheckpointGeneration(generation: bigint): void {
    if (this.#capturedCheckpoint?.frame.generation === generation) this.#capturedCheckpoint = null;
    if (this.#pendingCheckpoint?.frame.generation === generation) this.#pendingCheckpoint = null;
  }

  async #retryBlockedOffer(): Promise<boolean> {
    const frame = this.#blockedOffer;
    if (!frame) return true;
    if (!this.#offerCurrent(frame.offer) || this.#failed) {
      this.#pendingRejections.add(frame.offer.generation);
      this.#blockedOffer = null;
      return true;
    }
    const result = this.#options.transport.acceptSurface(frame.offer.generation);
    if (this.#disposed || this.#failed) {
      if (result.accepted) frame.accepted = true;
      this.#blockedOffer = null;
      throw new NativeDesktopLifetimeEnded();
    }
    if (!result.accepted) {
      if (result.reason !== "backpressured")
        throw new Error("Native desktop surface acceptance returned an unknown refusal");
      return false;
    }
    frame.accepted = true;
    this.#blockedOffer = null;
    this.#maybeInstallLatest();
    return true;
  }

  async #retryLifecycleTransactions(): Promise<boolean> {
    for (const generation of this.#pendingRejections) {
      const frame = this.#frames.get(generation);
      if (frame?.accepted) {
        this.#pendingRejections.delete(generation);
        continue;
      }
      const result = this.#options.transport.rejectSurface(generation);
      if (!result.rejected) {
        if (result.reason !== "backpressured")
          throw new Error("Native desktop surface rejection returned an unknown refusal");
        return false;
      }
      this.#pendingRejections.delete(generation);
      frame?.dispose();
      this.#frames.delete(generation);
      this.#releaseGenerationReferences(generation);
    }
    return true;
  }

  async #allocate(
    offer: NativeDesktopSurfaceOffer,
    role: "bootstrap" | "offered",
    lifetime: number,
  ): Promise<AllocatedFrame> {
    this.#assertLifetime(lifetime);
    const byteLength = offer.rowBytes * offer.height;
    if (this.#canvasKitBytes + byteLength > this.#options.maximumCanvasKitBytes)
      throw new Error("Native desktop aggregate CanvasKit frame cap exceeded");
    this.#canvasKitBytes += byteLength;
    this.#peakCanvasKitBytes = Math.max(this.#peakCanvasKitBytes, this.#canvasKitBytes);
    let allocationPromise: Promise<NativeDesktopAllocatedSurface>;
    try {
      allocationPromise = Promise.resolve(this.#options.allocateSurface(offer, role)).catch(
        (error: unknown) => {
          this.#canvasKitBytes -= byteLength;
          throw error;
        },
      );
    } catch (error) {
      this.#canvasKitBytes -= byteLength;
      this.#assertLifetime(lifetime);
      throw error;
    }
    const allocation = await this.#awaitLifetime(allocationPromise, lifetime, (lateAllocation) => {
      try {
        lateAllocation.dispose();
      } finally {
        this.#canvasKitBytes -= byteLength;
      }
    });
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try {
        allocation.dispose();
      } finally {
        this.#canvasKitBytes -= byteLength;
      }
    };
    const target: SkiaDesktopFrameTarget = Object.freeze({
      surface: { ownership: "owned" as const, value: allocation.surface, dispose },
      surfacePixels: { width: offer.width, height: offer.height },
      geometry: {
        width: offer.width / offer.scale,
        height: offer.height / offer.scale,
        scale: offer.scale,
      },
    });
    const frame: AllocatedFrame = {
      offer,
      role,
      target,
      pixels: allocation.pixels,
      byteLength,
      get disposed() {
        return disposed;
      },
      accepted: false,
      transferred: false,
      binding: null,
      dispose,
    };
    if (!this.#lifetimeCurrent(lifetime)) {
      try {
        frame.dispose();
      } catch (error) {
        this.#lateCleanupFailures.push(error);
      }
      throw new NativeDesktopLifetimeEnded();
    }
    return frame;
  }

  #offerCurrent(offer: NativeDesktopSurfaceOffer): boolean {
    if (
      this.#disposed ||
      this.#failed ||
      this.#latestEnqueuedOffer?.generation !== offer.generation ||
      this.#latestEnqueuedOffer.geometryRevision !== offer.geometryRevision ||
      this.#terminalGenerations.has(offer.generation)
    )
      return false;
    const geometry = this.#latestEnqueuedGeometry;
    if (!geometry || geometry.revision < offer.geometryRevision) return true;
    if (geometry.revision > offer.geometryRevision) return false;
    return geometry.generation === 0n || geometry.generation === offer.generation;
  }

  #clearGenerationLookahead(generation: bigint): void {
    if (this.#latestEnqueuedOffer?.generation === generation) this.#latestEnqueuedOffer = null;
    if (this.#latestEnqueuedGeometry?.generation === generation)
      this.#latestEnqueuedGeometry = null;
    if (this.#latestProcessedGeometry?.generation === generation)
      this.#latestProcessedGeometry = null;
  }

  #releaseGenerationReferences(generation: bigint): void {
    if (!this.#terminalGenerations.has(generation)) return;
    if (
      this.#offerOperations.has(generation) ||
      this.#frames.has(generation) ||
      this.#blockedOffer?.offer.generation === generation ||
      this.#pendingRejections.has(generation) ||
      this.#activeIdentity?.generation === generation ||
      this.#latestEnqueuedOffer?.generation === generation ||
      this.#latestEnqueuedGeometry?.generation === generation ||
      this.#latestProcessedGeometry?.generation === generation ||
      this.#queue.some((event) => this.#eventReferencesGeneration(event, generation)) ||
      this.#precompositionBatches.some((batch) =>
        batch.observations.some(
          (observation) =>
            "surfaceGeneration" in observation && observation.surfaceGeneration === generation,
        ),
      )
    )
      return;
    this.#terminalGenerations.delete(generation);
  }

  #eventReferencesGeneration(event: QueuedEvent, generation: bigint): boolean {
    if (event.type === "native-input-batch")
      return event.value.observations.some(
        (observation) =>
          "surfaceGeneration" in observation && observation.surfaceGeneration === generation,
      );
    return "generation" in event && event.generation === generation;
  }

  #lifetimeCurrent(lifetime: number): boolean {
    return lifetime === this.#lifetime && !this.#disposed && !this.#failed;
  }

  #assertLifetime(lifetime: number): void {
    if (!this.#lifetimeCurrent(lifetime)) throw new NativeDesktopLifetimeEnded();
  }

  #endLifetime(): void {
    this.#lifetime++;
    if (this.#lifetimeEnded) return;
    this.#lifetimeEnded = true;
    this.#lifetimeEnd.resolve();
  }

  async #awaitLifetime<T>(
    operation: Promise<T>,
    lifetime: number,
    disposeLateValue?: (value: T) => void,
  ): Promise<T> {
    const settled = operation.then(
      (value) => ({ status: "value" as const, value }),
      (error: unknown) => ({ status: "error" as const, error }),
    );
    const outcome = await Promise.race([
      settled,
      this.#lifetimeEnd.promise.then(() => ({ status: "ended" as const })),
    ]);
    if (outcome.status === "ended") {
      void settled.then((late) => {
        if (late.status !== "value" || !disposeLateValue) return;
        try {
          disposeLateValue(late.value);
        } catch (error) {
          this.#lateCleanupFailures.push(error);
        }
      });
      throw new NativeDesktopLifetimeEnded();
    }
    if (!this.#lifetimeCurrent(lifetime)) {
      if (outcome.status === "value" && disposeLateValue)
        try {
          disposeLateValue(outcome.value);
        } catch (error) {
          this.#lateCleanupFailures.push(error);
        }
      throw new NativeDesktopLifetimeEnded();
    }
    if (outcome.status === "error") throw outcome.error;
    return outcome.value;
  }

  #fail(error: unknown): Promise<void> {
    if (this.#disposed) return this.#disposePromise ?? Promise.resolve();
    if (!this.#failed) {
      this.#failed = true;
      this.#failure = error;
      this.#endLifetime();
    }
    if (this.#failureCleanup) return this.#failureCleanup;
    const completion = deferredPromise<void>();
    this.#failureCleanup = completion.promise;
    void this.#runFailureCleanup(completion).catch(completion.reject);
    return completion.promise;
  }

  async #runFailureCleanup(completion: ReturnType<typeof deferredPromise<void>>): Promise<void> {
    const failures: unknown[] = [];
    const activeIdentity = this.#activeIdentity;
    if (activeIdentity)
      try {
        this.#publisher.cancelGeneration(activeIdentity.generation);
      } catch (error) {
        failures.push(error);
      }
    await this.#disposeComposition(failures);
    if (failures.length)
      this.#failure = new AggregateError(
        [this.#failure, ...failures],
        "Native desktop terminal cleanup failed",
      );
    this.#precompositionBatches.length = 0;
    for (const [generation, frame] of this.#frames)
      if (!frame.accepted) this.#pendingRejections.add(generation);
    for (const generation of this.#terminalGenerations)
      this.#releaseGenerationReferences(generation);
    completion.resolve();
  }

  async #disposeComposition(failures: unknown[]): Promise<void> {
    const attempt = async (operation: (() => void | Promise<void>) | null) => {
      if (!operation) return;
      try {
        await operation();
      } catch (error) {
        failures.push(error);
      }
    };
    const shell = this.#shell;
    this.#shell = null;
    const adapter = this.#adapter;
    const runtime = this.#runtime;
    const releaseRuntimeBinding = this.#releaseRuntimeBinding;
    const mounts = this.#mounts;
    const router = this.#router;
    const windows = this.#windows;
    const runtimeScheduler = this.#runtimeScheduler;
    const releaseWindowBinding = this.#releaseWindowBinding;
    const host = this.#host;
    this.#adapter = null;
    this.#runtime = null;
    this.#releaseRuntimeBinding = null;
    this.#mounts = null;
    this.#router = null;
    this.#windows = null;
    this.#releaseWindowBinding = null;
    this.#runtimeScheduler = null;
    this.#host = null;
    this.#activeIdentity = null;
    this.#closedListeners.clear();
    this.#beforeClose.clear();
    await attempt(shell ? () => shell.dispose() : null);
    await attempt(adapter ? () => adapter.dispose() : null);
    await attempt(runtime ? () => runtime.dispose() : null);
    await attempt(releaseRuntimeBinding);
    await attempt(releaseWindowBinding);
    await attempt(mounts ? () => mounts.dispose() : null);
    await attempt(router ? () => router.dispose() : null);
    await attempt(windows ? () => windows.dispose() : null);
    await attempt(runtimeScheduler ? () => runtimeScheduler.dispose() : null);
    await attempt(host ? () => host.dispose() : null);
  }

  #releaseUntransferredService<T>(
    resource: SkiaDesktopResource<T>,
    transferred: boolean,
    failures: unknown[],
  ): void {
    if (transferred || resource.ownership !== "owned") return;
    try {
      resource.dispose();
    } catch (error) {
      failures.push(error);
    }
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Native desktop catalog child is disposed");
  }
}
