import type { NativeWebGLWorkerSurface } from "../renderer/worker-surface-contract.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import { SoftwareCanvas } from "../../std/software-canvas2d.ts";

/** Install one compatibility value without claiming the whole browser global surface. */
export function installWorkerGlobal(name: string, value: unknown): void {
  if (!Reflect.set(globalThis, name, value)) throw new TypeError(`Cannot install worker ${name}`);
}
export function workerGlobal(name: string): unknown {
  return Reflect.get(globalThis, name);
}
export function workerRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
/** Legacy guest protocols deliberately retain JavaScript's String conversion. */
export function workerText(value: unknown): string {
  return String(value);
}
export function workerProperty(error: unknown, name: PropertyKey): unknown {
  if (error === null || error === undefined) return undefined;
  const boxed: unknown = Object(error);
  if ((typeof boxed !== "object" || boxed === null) && typeof boxed !== "function")
    return undefined;
  return Reflect.get(boxed, name, error);
}
export function workerMessage(error: unknown): unknown {
  return workerProperty(error, "message");
}
export function workerStack(error: unknown): unknown {
  return workerProperty(error, "stack");
}
export function sendWorkerMessage(message: unknown, transfer?: readonly Transferable[]): void {
  const send = workerGlobal("postMessage");
  if (typeof send !== "function") throw new TypeError("Worker has no postMessage");
  Reflect.apply(send, globalThis, [message, transfer]);
}
/** A continuation failure belongs to the worker's uncaught-error route. */
export function workerFailure(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}
export function eventSurface<T extends object>(extra: T) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
}
/** Admit the pixel surfaces the renderer actually transfers; preserve their identity. */
export function workerPixelCanvas(value: unknown): OffscreenCanvas | SoftwareCanvas {
  if (
    value instanceof SoftwareCanvas ||
    (typeof OffscreenCanvas !== "undefined" && value instanceof OffscreenCanvas)
  )
    return value;
  if (
    workerRecord(value) &&
    value.type === "native-pixel-surface" &&
    typeof value.width === "number" &&
    typeof value.height === "number"
  )
    return new SoftwareCanvas(value.width, value.height);
  throw new TypeError("Worker requires a transferred canvas or native pixel surface");
}
/** These callers load pinned classic engine bundles, never guest program text.
 * Keep the original realm, explicit parameter shadowing, and receiver. */
export function evaluateWorkerScript(
  source: string,
  parameters: readonly string[],
  args: readonly unknown[],
  receiver: unknown,
): unknown {
  // oxlint-disable-next-line typescript/no-implied-eval -- Intentional execution of a pinned classic engine bundle with its original parameter and receiver contract.
  const evaluate = new Function(...parameters, source);
  return Reflect.apply(evaluate, receiver, args);
}

/** Preserve the legacy string-concatenation hint for arbitrary thrown values. */
export function workerConcat(prefix: string, value: unknown): string {
  // oxlint-disable-next-line typescript/restrict-plus-operands -- The legacy error wire intentionally uses ECMAScript + coercion for arbitrary thrown values.
  return prefix + value;
}

export function isWorkerNativeWebGLSurface(value: unknown): value is NativeWebGLWorkerSurface {
  return (
    workerRecord(value) &&
    value.type === "native-webgl-surface" &&
    typeof value.surface === "number" &&
    typeof value.width === "number" &&
    typeof value.height === "number" &&
    typeof value.library === "string" &&
    typeof value.angleDirectory === "string" &&
    typeof value.module === "string" &&
    (value.version === undefined || value.version === 1 || value.version === 2)
  );
}
export type WorkerDrawingCanvas = OffscreenCanvas | SoftwareCanvas | NativeWorkerWebGLCanvas;
export function workerDrawingCanvas(value: unknown): WorkerDrawingCanvas {
  if (
    value instanceof NativeWorkerWebGLCanvas ||
    value instanceof SoftwareCanvas ||
    (typeof OffscreenCanvas !== "undefined" && value instanceof OffscreenCanvas)
  )
    return value;
  throw new TypeError("Worker requires a transferred drawing canvas");
}

/** Preserve template-literal ToString where the legacy wire uses that hint. */
export function workerTemplate(value: unknown): string {
  // oxlint-disable-next-line typescript/restrict-template-expressions -- The legacy worker log intentionally interpolates arbitrary values with its original template ToString semantics.
  return `${value}`;
}

export function removeWorkerGlobal(name: string): void {
  if (!Reflect.deleteProperty(globalThis, name))
    throw new TypeError(`Cannot remove worker ${name}`);
}
