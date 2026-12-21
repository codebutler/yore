// The iOS app's input: the native window's events, routed through the
// desktop's input router like the Bun desktop's (scripts/native/desktop.ts).
// Each pointer sample is also observed first, as the Bun desktop observes
// it, so a program watching the whole desktop's pointer (an emulator
// following a drag past its window) sees touches and the trackpad alike.
// A finger on the screen (app event 39) goes through the touch gestures
// (sdk/platform/touch-gestures.ts): a tap is a primary press, a swipe
// scrolls. A pointer (an iPad's trackpad or mouse), a hardware keyboard and
// text input arrive as on the Mac.
//
// `YORE_IOS_INPUT_DEBUG=1` logs each touch, the gesture it made and what the
// router answered, as `[ios-input]`.

import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { DesktopInputRouter } from "../../../sdk/system/windows/internal/desktop-input-router.ts";
import type {
  DesktopInputAdmission,
  DesktopPointerSample as RoutedPointer,
} from "../../../sdk/platform/desktop-input-routing.ts";
import type { RawInputSample } from "../../../sdk/platform/input.ts";
import {
  decodeNativePointer,
  decodeNativeSdlWheelRecord,
} from "../../../sdk/platform/native/native-input-decoder.ts";
import {
  isUnnamedKey,
  mapSdlShortcutKey,
  nativeShortcutModifiers,
} from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import { createTouchGestures, type TouchPoint } from "../../../sdk/platform/touch-gestures.ts";
import { requiredValue } from "../../../sdk/platform/required-value.ts";

/** The SDL app event a finger reports (metal.rs): [2..3] window points,
 *  [4] phase 1 down / 2 move / 3 up / 4 cancel, [5] the finger, [6] pressure. */
export const TOUCH_EVENT = 39;

const TOUCH_PHASES = ["down", "move", "up", "cancel"] as const;

const DEBUG = process.env["YORE_IOS_INPUT_DEBUG"] === "1";
function debug(...values: unknown[]) {
  if (DEBUG) console.error("[ios-input]", ...values);
}

/** What the input needs from the presentation around it. */
export interface IosInputHost {
  readonly router: DesktopInputRouter;
  readonly admission: DesktopInputAdmission;
  /** Whether a point is the bare desktop (a press there deactivates windows). */
  background(x: number, y: number): boolean;
  /** Holds or lets go of the pointer stream (SDL's mouse capture). */
  capture(value: boolean): void;
  /** Text typed (8) or composed (9), and focus lost (10) or gained (11). */
  text(
    input:
      | { type: "text"; text: string }
      | { type: "preedit"; text: string; start: number; length: number },
  ): void;
  focus(focused: boolean): void;
  /** Hears each pointer sample before the router does (the desktop's input
   *  observers). */
  observe?(input: RawInputSample): void;
}

export interface IosInput {
  /** Routes one native event; false for one it does not handle (quit, a
   *  window event: the presentation's). */
  dispatch(event: NativeSkiaEvent): boolean;
  /** The OS took every touch and the pointer away (the app went to the
   *  background). */
  cancel(): void;
}

/** A routed pointer sample as the desktop's input observers hear it. */
export function observedPointer(
  sample: RoutedPointer,
  background: (x: number, y: number) => boolean,
): RawInputSample {
  const modifiers = sample.modifiers ?? { shift: false, alt: false, ctrl: false, meta: false };
  return {
    type: "pointer",
    movementX: sample.movementX ?? 0,
    movementY: sample.movementY ?? 0,
    sample: {
      phase: sample.type,
      button: sample.type === "move" ? -1 : (sample.button ?? 0),
      buttons: sample.buttons ?? 0,
      pointerId: sample.pointerId ?? 1,
      pointerType: sample.pointerType ?? "unknown",
      detail: 0,
      x: sample.x,
      y: sample.y,
      overChrome: !background(sample.x, sample.y),
      shift: modifiers.shift,
      ctrl: modifiers.ctrl,
      alt: modifiers.alt,
      meta: modifiers.meta,
    },
  };
}

export function createIosInput(host: IosInputHost): IosInput {
  const { router, admission } = host;
  const observe = (sample: RoutedPointer) => {
    if (!host.observe) return;
    const input = observedPointer(sample, (x, y) => host.background(x, y));
    host.observe(input);
    if (input.type === "pointer") host.observe({ ...input, type: "mouse-pointer" });
  };
  let buttons = 0;
  /** Whether SDL holds the mouse stream for us: only a capture that was
   *  taken is let go (SDL on iOS has none, and refuses both). */
  let captured = false;
  function release() {
    if (!captured) return;
    captured = false;
    host.capture(false);
  }
  const gestures = createTouchGestures(
    {
      pointer(sample) {
        observe(sample);
        const taken = router.pointer(
          sample.type === "down"
            ? { ...sample, background: host.background(sample.x, sample.y) }
            : sample,
          admission,
        );
        debug("pointer", sample.type, sample.pointerId, sample.x, sample.y, taken);
        return taken;
      },
      wheel(sample) {
        const taken = router.wheel(sample, admission);
        debug("wheel", sample.x, sample.y, sample.deltaX, sample.deltaY, taken);
        return taken;
      },
      cancelPointer(id) {
        debug("cancel", id);
        router.cancelPointer(id);
      },
    },
    DEBUG
      ? {
          debug: (...values) => {
            debug("gesture", ...values);
          },
        }
      : {},
  );

  function mouse(kind: number, value: (index: number) => number) {
    const button = value(4) === 3 ? 2 : value(4) === 2 ? 1 : 0;
    const bit = button === 1 ? 4 : button === 2 ? 2 : 1;
    if (kind === 2) buttons = (value(5) & 1) | ((value(5) & 2) << 1) | ((value(5) & 4) >> 1);
    if (kind === 3) buttons |= bit;
    if (kind === 4) buttons &= ~bit;
    let capture: "confirmed" | "refused" | undefined;
    if (kind === 3) {
      try {
        host.capture(true);
        captured = true;
        capture = "confirmed";
      } catch {
        capture = "refused";
      }
    }
    const mods = nativeShortcutModifiers(value(8));
    const pointer = decodeNativePointer({
      kind: 3,
      phase: kind === 2 ? 1 : kind === 3 ? 2 : 3,
      x: value(2),
      y: value(3),
      pointerId: 1n,
      button: kind === 2 ? 0xffff : button,
      buttons,
      modifiers:
        Number(mods.shift) |
        (Number(mods.alt) << 1) |
        (Number(mods.ctrl) << 2) |
        (Number(mods.meta) << 3),
      pointerType: 1,
      primary: true,
      pressure: buttons ? 0.5 : 0,
      capture: capture === "confirmed" ? 2 : capture === "refused" ? 3 : 1,
      deltaX: kind === 2 ? value(6) : 0,
      deltaY: kind === 2 ? value(7) : 0,
      sampleCount: 1,
    });
    observe(pointer);
    router.pointer(
      kind === 3 ? { ...pointer, background: host.background(value(2), value(3)) } : pointer,
      admission,
    );
    if (kind === 4 && buttons === 0) release();
  }

  function key(kind: number, value: (index: number) => number) {
    const mapped = mapSdlShortcutKey({
      phase: kind === 6 ? 1 : 2,
      location: value(14) as 0 | 1 | 2 | 3,
      scancode: value(7),
      keycode: value(6),
      raw: value(13),
      modifiers: value(8),
      repeat: value(9) !== 0,
    });
    if (mapped.status !== "mapped") {
      // A key with no name in the vocabulary is real hardware: dropped, as
      // the desktop drops it. A malformed value is a fault.
      if (!isUnnamedKey(mapped.reason)) throw new Error(`Unsupported native key: ${mapped.reason}`);
      debug("key dropped", mapped.reason);
      return;
    }
    router.key({ ...mapped.value, composing: false }, admission);
  }

  function cancel() {
    gestures.cancel();
    if (buttons) router.cancelPointer(1);
    buttons = 0;
    release();
  }

  return {
    dispatch({ values, text }) {
      const value = (index: number): number =>
        requiredValue(values[index], `native event slot ${String(index)}`);
      const kind = value(0);
      if (kind === TOUCH_EVENT) {
        const phase = TOUCH_PHASES[value(4) - 1];
        if (!phase)
          throw new RangeError(`Native touch phase ${String(value(4))} is not one of 1–4`);
        const point: TouchPoint = {
          phase,
          finger: value(5),
          x: value(2),
          y: value(3),
          pressure: value(6),
        };
        debug("touch", point.phase, point.finger, point.x, point.y);
        gestures.touch(point);
        return true;
      }
      if (kind >= 2 && kind <= 4) {
        mouse(kind, value);
        return true;
      }
      if (kind === 5) {
        router.wheel(decodeNativeSdlWheelRecord(value, 16), admission);
        return true;
      }
      if (kind === 6 || kind === 7) {
        key(kind, value);
        return true;
      }
      if (kind === 8) {
        host.text({ type: "text", text });
        return true;
      }
      if (kind === 9) {
        const offset = (count: number) =>
          Array.from(text).slice(0, Math.max(0, count)).join("").length;
        host.text({
          type: "preedit",
          text,
          start: offset(value(13)),
          length: offset(value(13) + Math.max(0, value(14))) - offset(value(13)),
        });
        return true;
      }
      if (kind === 10 || kind === 11) {
        if (kind === 10) cancel();
        host.focus(kind === 11);
        return true;
      }
      return false;
    },
    cancel,
  };
}
