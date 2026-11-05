import type { DesktopPointerSample, DesktopWheelSample } from "../desktop-input-routing.ts";
import type { NativeInputObservation } from "./native-desktop-value-adapter.ts";

/** The native value vocabulary is the sole semantic decoder. SDL's FFI and
 * the sequenced helper transport both translate their envelopes into it. */
type Payload<T> = Omit<T, "epoch" | "firstSequence" | "lastSequence" | "timestampNanoseconds">;
export type NativePointerValue = Payload<Extract<NativeInputObservation, { kind: 3 }>>;
export type NativeWheelValue = Payload<Extract<NativeInputObservation, { kind: 4 }>>;

export function nativePointerId(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new TypeError("Pointer id is unavailable to the renderer-neutral router");
  return result;
}
export function nativeInputModifiers(value: number) {
  return {
    shift: (value & 1) !== 0,
    alt: (value & 2) !== 0,
    ctrl: (value & 4) !== 0,
    meta: (value & 8) !== 0,
  };
}
export function decodeNativePointer(value: NativePointerValue): DesktopPointerSample {
  if (value.phase === 5 || value.phase === 6)
    throw new Error("Native pointer enter/leave adaptation is not admitted by this slice");
  const type = (["move", "down", "up", "cancel"] as const)[value.phase - 1];
  const pointerType = (["mouse", "touch", "pen", "unknown"] as const)[value.pointerType - 1];
  if (!type || !pointerType)
    throw new RangeError("Native pointer sample has an invalid phase or pointer type");
  return Object.freeze({
    type,
    x: value.x,
    y: value.y,
    pointerId: nativePointerId(value.pointerId),
    ...(value.button === 0xffff ? {} : { button: value.button }),
    buttons: value.buttons,
    pointerType,
    primary: value.primary,
    pressure: value.pressure,
    movementX: value.deltaX,
    movementY: value.deltaY,
    modifiers: nativeInputModifiers(value.modifiers),
    ...(value.capture === 2
      ? { streamCapture: "confirmed" as const }
      : value.capture === 3
        ? { streamCapture: "refused" as const }
        : value.capture === 5
          ? { streamCapture: "lost" as const }
          : {}),
  });
}
export function decodeNativeWheel(value: NativeWheelValue, lineStep?: number): DesktopWheelSample {
  if (value.unit === 2 && (!Number.isFinite(lineStep) || (lineStep ?? 0) <= 0))
    throw new Error("Native line wheel policy returned an invalid step");
  return Object.freeze({
    x: value.x,
    y: value.y,
    deltaX: value.deltaX,
    deltaY: value.deltaY,
    unit: value.unit === 1 ? "pixel" : "line",
    ...(value.unit === 2 ? { lineStep } : {}),
    modifiers: nativeInputModifiers(value.modifiers),
  });
}
