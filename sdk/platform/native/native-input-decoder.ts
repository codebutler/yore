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
/** SDL's buttons, from its 1, as a browser's number and bit: left, middle,
 *  right, back and forward. */
const MOUSE_BUTTONS = [
  { button: 0, bit: 1 },
  { button: 1, bit: 4 },
  { button: 2, bit: 2 },
  { button: 3, bit: 8 },
  { button: 4, bit: 16 },
] as const;

/** The button SDL calls `number`; one it does not know is taken as the first. */
export const nativeMouseButton = (number: number): (typeof MOUSE_BUTTONS)[number] =>
  MOUSE_BUTTONS[number - 1] ?? MOUSE_BUTTONS[0];

/** SDL's mask of held buttons as a browser's. */
export const nativeMouseButtons = (mask: number): number =>
  MOUSE_BUTTONS.reduce((all, { bit }, index) => all | (mask & (1 << index) ? bit : 0), 0);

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
  if (value.pinch && (value.unit !== 1 || value.deltaX !== 0))
    throw new Error("Native pinch wheel must use pixel units with zero deltaX");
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
    ...(value.pinch ? { pinch: true } : {}),
  });
}

/** Decodes an SDL `kind === 5` wheel/pinch record emitted by `metal.mm`. */
export function decodeNativeSdlWheelRecord(
  read: (index: number) => number,
  lineStep = 16,
): DesktopWheelSample {
  const pinchFlag = read(14);
  if (pinchFlag !== 0 && pinchFlag !== 1) throw new Error("Invalid native wheel pinch flag");
  const x = read(2);
  const y = read(3);
  const modifiers = read(8);
  if (pinchFlag === 1) {
    return decodeNativeWheel({
      kind: 4,
      x,
      y,
      deltaX: 0,
      deltaY: read(11),
      unit: 1,
      modifiers,
      sampleCount: 1,
      pinch: true,
    });
  }
  return decodeNativeWheel(
    {
      kind: 4,
      x,
      y,
      deltaX: -read(10),
      deltaY: -read(11),
      unit: 2,
      modifiers,
      sampleCount: 1,
    },
    lineStep,
  );
}
