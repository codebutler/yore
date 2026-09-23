import type { Dispose } from "../../gui/widget-kernel.ts";
import type {
  DesktopInputAdmission,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../desktop-input-routing.ts";
import type {
  SkiaDesktopFrameInstallation,
  SkiaDesktopFrameReceipt,
} from "../renderer/skia-desktop-environment.ts";

type CommonObservation = Readonly<{
  epoch: bigint;
  firstSequence: bigint;
  lastSequence: bigint;
  timestampNanoseconds: bigint;
}>;

export type NativeGeometryValue = Readonly<{
  revision: bigint;
  surfaceGeneration: bigint;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
  pixelWidth: number;
  pixelHeight: number;
}>;

export type NativeInputObservation =
  | (CommonObservation & Readonly<{ kind: 1 }> & NativeGeometryValue)
  | (CommonObservation & Readonly<{ kind: 2 }> & NativeGeometryValue)
  | (CommonObservation &
      Readonly<{
        kind: 3;
        pointerId: bigint;
        phase: 1 | 2 | 3 | 4 | 5 | 6;
        pointerType: 1 | 2 | 3 | 4;
        button: number;
        capture: 1 | 2 | 3 | 4 | 5;
        buttons: number;
        modifiers: number;
        x: number;
        y: number;
        deltaX: number;
        deltaY: number;
        pressure: number;
        primary: boolean;
        sampleCount: number;
      }>)
  | (CommonObservation &
      Readonly<{
        kind: 4;
        x: number;
        y: number;
        deltaX: number;
        deltaY: number;
        unit: 1 | 2;
        modifiers: number;
        sampleCount: number;
      }>)
  | (CommonObservation &
      Readonly<{
        kind: 5;
        phase: 1 | 2;
        location: 0 | 1 | 2 | 3;
        scancode: number;
        keycode: number;
        raw: number;
        modifiers: number;
        repeat: boolean;
      }>)
  | (CommonObservation & Readonly<{ kind: 6; focused: boolean }>)
  | (CommonObservation & Readonly<{ kind: 7; pointerId: bigint; capture: 1 | 2 | 3 | 4 | 5 }>)
  | (CommonObservation & Readonly<{ kind: 8; reason: 1 | 2 | 3 | 4 | 5; previousEpoch: bigint }>)
  | (CommonObservation &
      Readonly<{
        kind: 9;
        token: bigint;
        focused: boolean;
        keyboardReleased: boolean;
        pointerButtons: number;
        pressedStatePolicy: 1;
      }> &
      NativeGeometryValue)
  | (CommonObservation & Readonly<{ kind: 10; token: bigint }> & NativeGeometryValue);

export interface NativeInputBatch {
  readonly type: "native-input-batch";
  readonly session: bigint;
  readonly observations: readonly NativeInputObservation[];
}

export interface NativeDesktopTransport {
  activateInputGeometry(
    revision: bigint,
    generation: bigint,
  ): Readonly<{ accepted: boolean; reason?: "backpressured" }>;
  acknowledgeInputResync(token: bigint): Readonly<{ accepted: boolean; reason?: "backpressured" }>;
}

export interface NativeGeometryInstallation {
  readonly revision: bigint;
  readonly generation: bigint;
  install(): SkiaDesktopFrameInstallation;
}

export interface NativeGeometryBinding {
  readonly revision: bigint;
  readonly generation: bigint;
  readonly frame: SkiaDesktopFrameReceipt;
  current(): boolean;
}

export interface NativeDesktopValueDiagnostics {
  readonly pointerBatches: number;
  readonly wheelBatches: number;
  readonly keyObservationsUnavailable: number;
  readonly lastPointerMotion: Readonly<{
    deltaX: number;
    deltaY: number;
    sampleCount: number;
  }> | null;
  readonly lastWheelMotion: Readonly<{
    sampleCount: number;
  }> | null;
}

export interface NativeDesktopValueAdapterOptions {
  readonly transport: NativeDesktopTransport;
  readonly router: {
    pointer(sample: DesktopPointerSample, admission: DesktopInputAdmission): boolean;
    wheel(sample: DesktopWheelSample, admission: DesktopInputAdmission): boolean;
    cancelPointer(pointerId: number): void;
    recoverGeometry<T>(publishGeometry: () => T): T;
  };
  readonly windows: { deactivateDesktop(): void };
  readonly lineStep: () => number;
  /** These resources transfer to the adapter and are all attempted on terminal
   * adaptation failure, EOF, or explicit disposal. */
  readonly owned?: readonly Dispose[];
}

const MAX_U32 = 0xffff_ffff;
const NO_POINTER_BUTTON = 0xffff;
const MODIFIER_SHIFT = 1 << 0;
const MODIFIER_ALT = 1 << 1;
const MODIFIER_CONTROL = 1 << 2;
const MODIFIER_META = 1 << 3;
const ALL_MODIFIERS = 0xff;
const NO_TERMINAL_FAILURE = Symbol("no-terminal-failure");

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${name} must be a record`);
  return value as Record<string, unknown>;
}

function bigint(value: unknown, name: string, allowZero = false): bigint {
  if (typeof value !== "bigint" || value < (allowZero ? 0n : 1n))
    throw new TypeError(`${name} must be a ${allowZero ? "non-negative" : "positive"} bigint`);
  return value;
}

function finite(value: unknown, name: string, positive = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || (positive && value <= 0))
    throw new TypeError(`${name} must be a ${positive ? "positive " : ""}finite number`);
  return value;
}

function integer(value: unknown, name: string, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum)
    throw new TypeError(`${name} must be a bounded non-negative integer`);
  return value;
}

function positiveInteger(value: unknown, name: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const result = integer(value, name, maximum);
  if (result === 0) throw new TypeError(`${name} must be positive`);
  return result;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`${name} must be boolean`);
  return value;
}

function oneOf<const T extends readonly number[]>(
  value: unknown,
  values: T,
  name: string,
): T[number] {
  const result = integer(value, name);
  if (!values.includes(result)) throw new TypeError(`${name} is outside the closed vocabulary`);
  return result;
}

function common(value: Record<string, unknown>): CommonObservation {
  const firstSequence = bigint(value.firstSequence, "firstSequence");
  const lastSequence = bigint(value.lastSequence, "lastSequence");
  if (lastSequence < firstSequence) throw new TypeError("lastSequence precedes firstSequence");
  return Object.freeze({
    epoch: bigint(value.epoch, "epoch"),
    firstSequence,
    lastSequence,
    timestampNanoseconds: bigint(value.timestampNanoseconds, "timestampNanoseconds", true),
  });
}

function geometry(value: Record<string, unknown>): NativeGeometryValue {
  return Object.freeze({
    revision: bigint(value.revision, "revision"),
    surfaceGeneration: bigint(value.surfaceGeneration, "surfaceGeneration", true),
    logicalWidth: finite(value.logicalWidth, "logicalWidth", true),
    logicalHeight: finite(value.logicalHeight, "logicalHeight", true),
    scale: finite(value.scale, "scale", true),
    pixelWidth: positiveInteger(value.pixelWidth, "pixelWidth", MAX_U32),
    pixelHeight: positiveInteger(value.pixelHeight, "pixelHeight", MAX_U32),
  });
}

function admitObservation(input: unknown): NativeInputObservation {
  const value = record(input, "native input observation");
  const kind = oneOf(value.kind, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const, "kind");
  const base = common(value);
  if (kind === 1 || kind === 2) return Object.freeze({ ...base, kind, ...geometry(value) });
  if (kind === 3)
    return Object.freeze({
      ...base,
      kind,
      pointerId: bigint(value.pointerId, "pointerId"),
      phase: oneOf(value.phase, [1, 2, 3, 4, 5, 6] as const, "pointer phase"),
      pointerType: oneOf(value.pointerType, [1, 2, 3, 4] as const, "pointer type"),
      button: oneOf(value.button, [0, 1, 2, NO_POINTER_BUTTON] as const, "button"),
      capture: oneOf(value.capture, [1, 2, 3, 4, 5] as const, "capture"),
      buttons: integer(value.buttons, "buttons", MAX_U32),
      modifiers: integer(value.modifiers, "modifiers", ALL_MODIFIERS),
      x: finite(value.x, "x"),
      y: finite(value.y, "y"),
      deltaX: finite(value.deltaX, "deltaX"),
      deltaY: finite(value.deltaY, "deltaY"),
      pressure: finite(value.pressure, "pressure"),
      primary: boolean(value.primary, "primary"),
      sampleCount: positiveInteger(value.sampleCount, "sampleCount", MAX_U32),
    });
  if (kind === 4)
    return Object.freeze({
      ...base,
      kind,
      x: finite(value.x, "x"),
      y: finite(value.y, "y"),
      deltaX: finite(value.deltaX, "deltaX"),
      deltaY: finite(value.deltaY, "deltaY"),
      unit: oneOf(value.unit, [1, 2] as const, "wheel unit"),
      modifiers: integer(value.modifiers, "modifiers", ALL_MODIFIERS),
      sampleCount: positiveInteger(value.sampleCount, "sampleCount", MAX_U32),
    });
  if (kind === 5)
    return Object.freeze({
      ...base,
      kind,
      phase: oneOf(value.phase, [1, 2] as const, "key phase"),
      location: oneOf(value.location, [0, 1, 2, 3] as const, "key location"),
      scancode: integer(value.scancode, "scancode", 511),
      keycode: integer(value.keycode, "keycode", MAX_U32),
      raw: integer(value.raw, "raw key", 0xffff),
      modifiers: integer(value.modifiers, "modifiers", ALL_MODIFIERS),
      repeat: boolean(value.repeat, "repeat"),
    });
  if (kind === 6)
    return Object.freeze({ ...base, kind, focused: boolean(value.focused, "focused") });
  if (kind === 7)
    return Object.freeze({
      ...base,
      kind,
      pointerId: bigint(value.pointerId, "pointerId"),
      capture: oneOf(value.capture, [1, 2, 3, 4, 5] as const, "capture"),
    });
  if (kind === 8)
    return Object.freeze({
      ...base,
      kind,
      reason: oneOf(value.reason, [1, 2, 3, 4, 5] as const, "loss reason"),
      previousEpoch: bigint(value.previousEpoch, "previousEpoch"),
    });
  if (kind === 9)
    return Object.freeze({
      ...base,
      kind,
      token: bigint(value.token, "resync token"),
      focused: boolean(value.focused, "resync focused"),
      keyboardReleased: boolean(value.keyboardReleased, "keyboardReleased"),
      pointerButtons: integer(value.pointerButtons, "pointerButtons", MAX_U32),
      pressedStatePolicy: oneOf(value.pressedStatePolicy, [1] as const, "pressed-state policy"),
      ...geometry(value),
    });
  return Object.freeze({
    ...base,
    kind,
    token: bigint(value.token, "resync token"),
    ...geometry(value),
  });
}

/** The sole dynamic boundary. The returned batch is a closed, immutable copy;
 * protocol ordering has already been admitted by the addon's coordinator. */
export function admitNativeInputBatch(input: unknown): NativeInputBatch {
  const value = record(input, "native input batch");
  if (value.type !== "native-input-batch")
    throw new TypeError("Native input batch has an unexpected type");
  if (
    !Array.isArray(value.observations) ||
    value.observations.length === 0 ||
    value.observations.length > 64
  )
    throw new TypeError("Native input batch has an invalid observation count");
  return Object.freeze({
    type: "native-input-batch",
    session: bigint(value.session, "session"),
    observations: Object.freeze(value.observations.map(admitObservation)),
  });
}

function sameGeometry(left: NativeGeometryValue, right: NativeGeometryValue): boolean {
  return (
    left.revision === right.revision &&
    left.logicalWidth === right.logicalWidth &&
    left.logicalHeight === right.logicalHeight &&
    left.scale === right.scale &&
    left.pixelWidth === right.pixelWidth &&
    left.pixelHeight === right.pixelHeight
  );
}

function pointerId(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new TypeError("Pointer id is unavailable to the renderer-neutral router");
  return result;
}

function modifiers(value: number) {
  return Object.freeze({
    shift: (value & MODIFIER_SHIFT) !== 0,
    alt: (value & MODIFIER_ALT) !== 0,
    ctrl: (value & MODIFIER_CONTROL) !== 0,
    meta: (value & MODIFIER_META) !== 0,
  });
}

interface RecoveryRecord {
  cancellationCaptured: boolean;
  snapshot: Extract<NativeInputObservation, { kind: 9 }> | null;
  acknowledged: boolean;
}

/** Private value-only bridge. It never interprets protocol sequence/epoch
 * progression; the addon has already admitted those facts before this class
 * receives an immutable batch. */
export class NativeDesktopValueAdapter {
  readonly #transport: NativeDesktopTransport;
  readonly #router: NativeDesktopValueAdapterOptions["router"];
  readonly #windows: NativeDesktopValueAdapterOptions["windows"];
  readonly #lineStep: () => number;
  readonly #owned: Dispose[];
  #latestObserved: Extract<NativeInputObservation, { kind: 1 }> | null = null;
  #binding: NativeGeometryBinding | null = null;
  #pendingActivation: NativeGeometryBinding | null = null;
  #recovery: RecoveryRecord | null = null;
  #activeDelivery: object | null = null;
  #admissionsLive = false;
  #focused = false;
  #disposed = false;
  #operation = 0;
  #batchActive = false;
  #retryAfterBatch = false;
  #pointerBatches = 0;
  #wheelBatches = 0;
  #keyObservationsUnavailable = 0;
  #lastPointerMotion: NativeDesktopValueDiagnostics["lastPointerMotion"] = null;
  #lastWheelMotion: NativeDesktopValueDiagnostics["lastWheelMotion"] = null;

  constructor(options: NativeDesktopValueAdapterOptions) {
    this.#transport = options.transport;
    this.#router = options.router;
    this.#windows = options.windows;
    this.#lineStep = options.lineStep;
    this.#owned = [...(options.owned ?? [])];
  }

  installGeometry(candidate: NativeGeometryInstallation): NativeGeometryBinding {
    this.#assertLive();
    if (this.#batchActive)
      return this.#fail(
        new Error("Native geometry installation cannot reenter an admitted input batch"),
      );
    const operation = ++this.#operation;
    const observed = this.#latestObserved;
    if (!observed || observed.revision !== candidate.revision || candidate.generation <= 0n)
      return this.#fail(new Error("Geometry installation does not match the latest observation"));
    this.#invalidateAdmissions();
    this.#ensureRecovery();
    // This replacement barrier is also the cancellation captured for the
    // current recovery. A later ResyncSnapshot verifies it; it must not cancel
    // the same old routes a second time.
    this.#recovery!.cancellationCaptured = true;
    let installation: SkiaDesktopFrameInstallation;
    try {
      installation = this.#router.recoverGeometry(() => {
        this.#assertInstallationCurrent(operation, observed);
        const result = candidate.install();
        if (result.status === "rejected") throw result.error;
        if (result.terminalError !== undefined) throw result.terminalError;
        this.#assertInstallationCurrent(operation, observed);
        if (!result.receipt.current())
          throw new Error("Installed Skia frame receipt is already stale");
        const frame = result.receipt.frame;
        const actual: NativeGeometryValue = {
          ...observed,
          surfaceGeneration: candidate.generation,
          logicalWidth: frame.geometry.width,
          logicalHeight: frame.geometry.height,
          scale: frame.geometry.scale,
          pixelWidth: frame.surfacePixels.width,
          pixelHeight: frame.surfacePixels.height,
        };
        if (!sameGeometry(observed, actual))
          throw new Error("Installed Skia frame does not match observed native geometry");
        return result;
      });
      this.#assertInstallationCurrent(operation, observed);
      const receipt = installation.receipt;
      if (!receipt.current()) throw new Error("Installed Skia frame receipt became stale");
      const binding: NativeGeometryBinding = Object.freeze({
        revision: candidate.revision,
        generation: candidate.generation,
        frame: receipt,
        current: () =>
          !this.#disposed &&
          this.#binding === binding &&
          receipt.current() &&
          this.#latestObserved === observed,
      });
      this.#binding = binding;
      this.#pendingActivation = binding;
      this.#retryActivation(operation);
      this.#assertInstallationCurrent(operation, observed);
      if (!binding.current()) throw new Error("Installed native geometry binding became stale");
      return binding;
    } catch (error) {
      if (this.#disposed) throw error;
      return this.#fail(error);
    }
  }

  consumeInputBatch(batch: NativeInputBatch): void {
    this.#assertLive();
    if (this.#batchActive)
      return this.#fail(new Error("Native input batch delivery is not reentrant"));
    const operation = ++this.#operation;
    this.#batchActive = true;
    let completed = false;
    try {
      for (const observation of batch.observations) {
        if (this.#disposed) return;
        if (this.#operation !== operation)
          throw new Error("Native input batch was synchronously superseded");
        this.#consume(observation, operation);
        if (this.#disposed) return;
        if (this.#operation !== operation)
          throw new Error("Native input batch was synchronously superseded");
      }
      completed = true;
    } catch (error) {
      if (this.#disposed) throw error;
      this.#fail(error);
    } finally {
      this.#batchActive = false;
    }
    if (completed && this.#retryAfterBatch && !this.#disposed) {
      this.#retryAfterBatch = false;
      this.retryPendingCommands();
    }
  }

  retryPendingCommands(): void {
    this.#assertLive();
    if (this.#batchActive) {
      // Retry carries no protocol observation of its own. Coalesce callback
      // requests and run one retry only after the already-admitted tail.
      this.#retryAfterBatch = true;
      return;
    }
    const operation = ++this.#operation;
    try {
      this.#retryActivation(operation);
      if (this.#disposed || this.#operation !== operation) return;
      this.#retryResync(operation);
    } catch (error) {
      if (this.#disposed) throw error;
      this.#fail(error);
    }
  }

  handleEof(): void {
    this.#terminate(NO_TERMINAL_FAILURE, "Native desktop EOF cleanup failed");
  }

  diagnostics(): NativeDesktopValueDiagnostics {
    return Object.freeze({
      pointerBatches: this.#pointerBatches,
      wheelBatches: this.#wheelBatches,
      keyObservationsUnavailable: this.#keyObservationsUnavailable,
      lastPointerMotion: this.#lastPointerMotion,
      lastWheelMotion: this.#lastWheelMotion,
    });
  }

  dispose(): void {
    this.handleEof();
  }

  #consume(observation: NativeInputObservation, operation: number): void {
    switch (observation.kind) {
      case 1:
        this.#invalidateAdmissions();
        this.#latestObserved = observation;
        this.#pendingActivation = null;
        if (this.#recovery?.snapshot && !sameGeometry(this.#recovery.snapshot, observation)) {
          this.#recovery.snapshot = null;
          this.#recovery.acknowledged = false;
        }
        return;
      case 2:
        if (!this.#bindingMatches(observation))
          throw new Error("Activated geometry does not match the installed frame binding");
        return;
      case 3:
        this.#deliverPointer(observation, operation);
        return;
      case 4:
        this.#deliverWheel(observation, operation);
        return;
      case 5:
        this.#keyObservationsUnavailable++;
        return;
      case 6:
        this.#focused = observation.focused;
        if (!observation.focused) {
          this.#invalidateAdmissions();
          this.#ensureRecovery();
          this.#captureRecovery(() => this.#windows.deactivateDesktop());
        } else if (!this.#recovery && this.#binding?.current()) this.#admissionsLive = true;
        return;
      case 7:
        if (observation.capture === 5) this.#router.cancelPointer(pointerId(observation.pointerId));
        return;
      case 8:
        this.#invalidateAdmissions();
        this.#ensureRecovery();
        this.#captureRecovery(() => {});
        return;
      case 9:
        this.#focused = observation.focused;
        if (!observation.keyboardReleased || observation.pointerButtons !== 0)
          throw new Error("Native resynchronization did not release physical input state");
        this.#ensureRecovery();
        this.#recovery!.snapshot = observation;
        this.#recovery!.acknowledged = false;
        this.#captureRecovery(() => {});
        if (this.#disposed || this.#operation !== operation) return;
        this.#retryResync(operation);
        return;
      case 10:
        if (
          !this.#recovery?.acknowledged ||
          this.#recovery.snapshot?.token !== observation.token ||
          !this.#bindingMatches(observation)
        )
          throw new Error("Native resynchronization completed without the exact acknowledgement");
        this.#recovery = null;
        this.#admissionsLive = this.#focused;
        return;
    }
  }

  #deliverPointer(
    observation: Extract<NativeInputObservation, { kind: 3 }>,
    operation: number,
  ): void {
    if (!this.#admissionsLive || !this.#focused || !this.#binding?.current()) return;
    if (observation.phase === 5 || observation.phase === 6)
      throw new Error("Native pointer enter/leave adaptation is not admitted by this slice");
    const sample: DesktopPointerSample = Object.freeze({
      type: (["move", "down", "up", "cancel"] as const)[observation.phase - 1],
      x: observation.x,
      y: observation.y,
      pointerId: pointerId(observation.pointerId),
      ...(observation.button === NO_POINTER_BUTTON ? {} : { button: observation.button }),
      buttons: observation.buttons,
      pointerType: (["mouse", "touch", "pen", "unknown"] as const)[observation.pointerType - 1],
      primary: observation.primary,
      pressure: observation.pressure,
      modifiers: modifiers(observation.modifiers),
      ...(observation.capture === 2
        ? { streamCapture: "confirmed" as const }
        : observation.capture === 3
          ? { streamCapture: "refused" as const }
          : observation.capture === 5
            ? { streamCapture: "lost" as const }
            : {}),
    });
    this.#pointerBatches++;
    this.#lastPointerMotion = Object.freeze({
      deltaX: observation.deltaX,
      deltaY: observation.deltaY,
      sampleCount: observation.sampleCount,
    });
    if (observation.capture === 5) {
      this.#router.cancelPointer(sample.pointerId ?? 1);
      return;
    }
    this.#deliver(operation, (admission) => this.#router.pointer(sample, admission));
  }

  #deliverWheel(
    observation: Extract<NativeInputObservation, { kind: 4 }>,
    operation: number,
  ): void {
    if (!this.#admissionsLive || !this.#focused || !this.#binding?.current()) return;
    const binding = this.#binding;
    const lineStep = observation.unit === 2 ? this.#lineStep() : undefined;
    if (
      this.#disposed ||
      this.#operation !== operation ||
      !this.#admissionsLive ||
      this.#binding !== binding ||
      !binding.current()
    )
      return;
    if (lineStep !== undefined && (!Number.isFinite(lineStep) || lineStep <= 0))
      throw new Error("Native line wheel policy returned an invalid step");
    const sample: DesktopWheelSample = Object.freeze({
      x: observation.x,
      y: observation.y,
      deltaX: observation.deltaX,
      deltaY: observation.deltaY,
      unit: observation.unit === 1 ? "pixel" : "line",
      ...(lineStep === undefined ? {} : { lineStep }),
      modifiers: modifiers(observation.modifiers),
    });
    this.#wheelBatches++;
    this.#lastWheelMotion = Object.freeze({ sampleCount: observation.sampleCount });
    this.#deliver(operation, (admission) => this.#router.wheel(sample, admission));
  }

  #deliver(operation: number, deliver: (admission: DesktopInputAdmission) => unknown): void {
    const token = {};
    this.#activeDelivery = token;
    const binding = this.#binding;
    const admission: DesktopInputAdmission = Object.freeze({
      current: () =>
        !this.#disposed &&
        this.#operation === operation &&
        this.#admissionsLive &&
        this.#activeDelivery === token &&
        this.#binding === binding &&
        binding?.current() === true,
    });
    try {
      deliver(admission);
    } finally {
      if (this.#activeDelivery === token) this.#activeDelivery = null;
    }
  }

  #ensureRecovery(): void {
    this.#recovery ??= { cancellationCaptured: false, snapshot: null, acknowledged: false };
  }

  #captureRecovery(publish: () => void): void {
    this.#ensureRecovery();
    if (this.#recovery!.cancellationCaptured) {
      publish();
      return;
    }
    // Capture before entering the router: it cancels old routes before calling
    // publish, even when publish throws. Never repeat that cancellation.
    this.#recovery!.cancellationCaptured = true;
    this.#router.recoverGeometry(publish);
  }

  #retryActivation(operation: number): void {
    const binding = this.#pendingActivation;
    if (!binding) return;
    const observed = this.#latestObserved;
    if (!binding.current() || this.#latestObserved?.revision !== binding.revision) {
      this.#pendingActivation = null;
      return;
    }
    const result = this.#transport.activateInputGeometry(binding.revision, binding.generation);
    if (
      this.#disposed ||
      this.#operation !== operation ||
      this.#pendingActivation !== binding ||
      this.#latestObserved !== observed ||
      !binding.current()
    ) {
      if (result.accepted)
        throw new Error("Native geometry activation completed after its binding was superseded");
      return;
    }
    if (!result.accepted) {
      if (result.reason !== "backpressured")
        throw new Error("Native geometry activation returned an unknown refusal");
      return;
    }
    this.#pendingActivation = null;
  }

  #retryResync(operation: number): void {
    const recovery = this.#recovery;
    const snapshot = recovery?.snapshot;
    if (!recovery || !snapshot || recovery.acknowledged) return;
    if (!this.#bindingMatches(snapshot)) {
      recovery.snapshot = null;
      return;
    }
    const result = this.#transport.acknowledgeInputResync(snapshot.token);
    if (
      this.#disposed ||
      this.#operation !== operation ||
      this.#recovery !== recovery ||
      recovery.snapshot !== snapshot ||
      !this.#bindingMatches(snapshot)
    ) {
      if (result.accepted)
        throw new Error("Native input resynchronization completed after it was superseded");
      return;
    }
    if (!result.accepted) {
      if (result.reason !== "backpressured")
        throw new Error("Native input resynchronization returned an unknown refusal");
      return;
    }
    recovery.acknowledged = true;
  }

  #bindingMatches(value: NativeGeometryValue): boolean {
    const binding = this.#binding;
    if (!binding?.current() || binding.revision !== value.revision) return false;
    if (value.surfaceGeneration !== 0n && binding.generation !== value.surfaceGeneration)
      return false;
    const frame = binding.frame.frame;
    return (
      frame.geometry.width === value.logicalWidth &&
      frame.geometry.height === value.logicalHeight &&
      frame.geometry.scale === value.scale &&
      frame.surfacePixels.width === value.pixelWidth &&
      frame.surfacePixels.height === value.pixelHeight
    );
  }

  #invalidateAdmissions(): void {
    this.#admissionsLive = false;
    this.#activeDelivery = null;
  }

  #fail(error: unknown): never {
    this.#terminate(error, "Native desktop value adaptation failed");
    throw error;
  }

  #terminate(primary: unknown | typeof NO_TERMINAL_FAILURE, message: string): void {
    if (this.#disposed) {
      if (primary !== NO_TERMINAL_FAILURE) throw primary;
      return;
    }

    // Publish the terminal lifetime before any observable callback. Reentrant
    // disposal is now idempotent, while all other mutating entry points reject.
    const cancellationCaptured = this.#recovery?.cancellationCaptured === true;
    this.#disposed = true;
    this.#operation++;
    this.#invalidateAdmissions();
    this.#binding = null;
    this.#pendingActivation = null;
    this.#recovery = null;
    this.#retryAfterBatch = false;

    const failures: unknown[] = primary === NO_TERMINAL_FAILURE ? [] : [primary];
    if (!cancellationCaptured)
      try {
        this.#router.recoverGeometry(() => {});
      } catch (error) {
        failures.push(error);
      }
    try {
      this.#windows.deactivateDesktop();
    } catch (error) {
      failures.push(error);
    }
    this.#disposeOwned(failures);

    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, message);
  }

  #assertInstallationCurrent(
    operation: number,
    observed: Extract<NativeInputObservation, { kind: 1 }>,
  ): void {
    if (this.#disposed)
      throw new Error("Native desktop value adapter was disposed during installation");
    if (this.#operation !== operation || this.#latestObserved !== observed)
      throw new Error("Native geometry observation was superseded during installation");
  }

  #disposeOwned(failures: unknown[]): void {
    for (const dispose of this.#owned.splice(0).reverse())
      try {
        dispose();
      } catch (error) {
        failures.push(error);
      }
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Native desktop value adapter is disposed");
  }
}
