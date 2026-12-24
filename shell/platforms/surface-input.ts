// The input of a desktop drawn into one native window (iOS, Linux): the
// window's events, routed through the desktop's input router like the Bun
// desktop's (scripts/native/desktop.ts).
// A finger on the screen (app event 39) goes through the touch gestures
// (sdk/platform/touch-gestures.ts): a tap is a primary press, a swipe
// scrolls, a flick flings and a long press is a secondary press. A pointer (an iPad's trackpad or mouse), a hardware keyboard and
// text input arrive as on the Mac.
//
// Each event is reported to the desktop's input observers (`observe`, bound
// to sdk/platform/input.ts by the session) before it is routed, as the Bun
// desktop reports SDL's: the idle timer, awareness and the screensaver hear
// input only that way. Input an observer took (the tap that wakes the saver,
// while `shielded()` says so) is not routed on to the desktop underneath.
//
// `YORE_IOS_INPUT_DEBUG=1` logs each touch, the gesture it made and what the
// router answered, as `[ios-input]`.

import {
  pointerButtonBit,
  pointerButtonOfSdl,
  pointerButtonsOfSdl,
} from "../../sdk/platform/pointer-buttons.ts";
import type { NativeSkiaEvent } from "../../sdk/platform/native/skia/objects.ts";
import type { DesktopInputRouter } from "../../sdk/system/windows/internal/desktop-input-router.ts";
import type { DesktopInputAdmission } from "../../sdk/platform/desktop-input-routing.ts";
import type { DesktopPointerSample, RawInputSample } from "../../sdk/platform/input.ts";
import {
  decodeNativePointer,
  decodeNativeSdlWheelRecord,
} from "../../sdk/platform/native/native-input-decoder.ts";
import {
  isUnnamedKey,
  mapSdlShortcutKey,
  nativeShortcutModifiers,
} from "../../sdk/platform/native/native-sdl-shortcut-key.ts";
import {
  createTouchGestures,
  type TouchClock,
  type TouchPoint,
} from "../../sdk/platform/touch-gestures.ts";
import { requiredValue } from "../../sdk/platform/required-value.ts";
import { admittedText, type TypedText } from "../../sdk/platform/typed-text.ts";

/** The SDL app event a finger reports (metal.rs): [2..3] window points,
 *  [4] phase 1 down / 2 move / 3 up / 4 cancel, [5] the finger, [6] pressure. */
export const TOUCH_EVENT = 39;

const TOUCH_PHASES = ["down", "move", "up", "cancel"] as const;

const DEBUG = process.env["YORE_IOS_INPUT_DEBUG"] === "1";
function debug(...values: unknown[]) {
  if (DEBUG) console.error("[ios-input]", ...values);
}

/** What the input needs from the presentation around it. */
export interface SurfaceInputHost {
  readonly router: Pick<
    DesktopInputRouter,
    "pointer" | "wheel" | "key" | "admitsText" | "cancelPointer"
  >;
  readonly admission: DesktopInputAdmission;
  /** The desktop's frames and timers, for a fling and a long press. */
  readonly clock: TouchClock;
  /** Whether the user asked for less motion (no fling). */
  reducedMotion(): boolean;
  /** Whether a point is the bare desktop (a press there deactivates windows). */
  background(x: number, y: number): boolean;
  /** Holds or lets go of the pointer stream (SDL's mouse capture). */
  capture(value: boolean): void;
  /** Text typed (8) or composed (9), and focus lost (10) or gained (11). */
  text(input: TypedText): void;
  focus(focused: boolean): void;
  /** Reports one raw observation to the desktop's input observers. */
  observe(sample: RawInputSample): void;
  /** Whether the observers took the input just reported (a saver it woke). */
  shielded(): boolean;
  /** The text being edited, for a key's `inText` and `composing`. */
  editing(): { readonly composing: boolean } | null;
}

export interface SurfaceInput {
  /** Routes one native event; false for one it does not handle (quit, a
   *  window event: the presentation's). */
  dispatch(event: NativeSkiaEvent): boolean;
  /** The OS took every touch and the pointer away (the app went to the
   *  background). */
  cancel(): void;
}

export function createSurfaceInput(host: SurfaceInputHost): SurfaceInput {
  const { router, admission } = host;
  let buttons = 0;
  /** Where the primary button went down, and whether it moved past a click. */
  let clickDown: { x: number; y: number; moved: boolean } | null = null;
  /** Fingers that pressed while the observers held the input: none of their
   *  events reach the desktop until they lift. */
  const shieldedFingers = new Set<number>();
  /** Each finger's last point, for a move's distance. */
  const fingerAt = new Map<number, { x: number; y: number }>();
  /** Whether SDL holds the mouse stream for us: only a capture that was
   *  taken is let go (SDL on iOS has none, and refuses both). */
  let captured = false;
  /** Whether the observers took the key now held (the one that woke a saver):
   *  its text is nobody's. */
  let keyStopped = false;
  function type(input: TypedText) {
    const admitted = admittedText(
      input,
      !keyStopped && router.admitsText(),
      host.editing()?.composing ?? false,
    );
    if (admitted) host.text(admitted);
  }
  function release() {
    if (!captured) return;
    captured = false;
    host.capture(false);
  }
  const gestures = createTouchGestures(
    {
      pointer(sample) {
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
    {
      clock: host.clock,
      reducedMotion: () => host.reducedMotion(),
      ...(DEBUG
        ? {
            debug: (...values: unknown[]) => {
              debug("gesture", ...values);
            },
          }
        : {}),
    },
  );

  function mouse(kind: number, value: (index: number) => number) {
    const button = pointerButtonOfSdl(value(4));
    const bit = pointerButtonBit(button);
    if (kind === 2) buttons = pointerButtonsOfSdl(value(5));
    if (kind === 3) buttons |= bit;
    if (kind === 4) buttons &= ~bit;
    const at = { x: value(2), y: value(3) };
    const mods = nativeShortcutModifiers(value(8));
    if (kind === 3 && button === 0) clickDown = { ...at, moved: false };
    if (kind === 2 && clickDown && Math.abs(at.x - clickDown.x) + Math.abs(at.y - clickDown.y) > 4)
      clickDown.moved = true;
    const observed: DesktopPointerSample = {
      phase: kind === 2 ? "move" : kind === 3 ? "down" : "up",
      ...at,
      button: kind === 2 ? -1 : button,
      buttons,
      pointerId: 1,
      pointerType: "mouse",
      detail: 0,
      overChrome: !host.background(at.x, at.y),
      ...mods,
    };
    const movement = {
      movementX: kind === 2 ? value(6) : 0,
      movementY: kind === 2 ? value(7) : 0,
    };
    host.observe({ type: "pointer", sample: observed, ...movement });
    host.observe({ type: "mouse-pointer", sample: observed, ...movement });
    let clickConsumed = false;
    // Read through a call: an observer's consume() sets it.
    const wasClickConsumed = () => clickConsumed;
    if (
      kind === 4 &&
      button === 0 &&
      clickDown &&
      !clickDown.moved &&
      Math.abs(at.x - clickDown.x) + Math.abs(at.y - clickDown.y) <= 4
    )
      host.observe({
        type: "pointer",
        movementX: 0,
        movementY: 0,
        sample: { ...observed, phase: "click", detail: 1 },
        consume() {
          clickConsumed = true;
        },
      });
    if (kind === 4 && button === 0) clickDown = null;
    if (kind === 3 && button === 2)
      host.observe({
        type: "contextmenu",
        sample: { ...at, ...mods },
        background: host.background(at.x, at.y),
        // There is no OS context menu behind it to suppress.
        consume() {},
      });
    // The observers may have just dismissed the saver: its waking press,
    // release or motion is not the restored desktop's.
    if (host.shielded()) {
      router.cancelPointer(1);
      if (kind === 4 && buttons === 0) release();
      return;
    }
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
    if (wasClickConsumed()) router.cancelPointer(1);
    else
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
    const editing = host.editing();
    let stopped = false;
    const wasStopped = () => stopped;
    host.observe({
      type: "key",
      sample: {
        ...mapped.value,
        ...mapped.value.modifiers,
        composing: editing?.composing ?? false,
        inText: editing !== null,
        preventDefault() {},
        stopPropagation() {
          stopped = true;
        },
        consume() {
          stopped = true;
        },
      },
    });
    keyStopped = kind === 6 && wasStopped();
    // The Enter that confirms a composition is the input method's alone.
    if (!wasStopped())
      router.key({ ...mapped.value, composing: editing?.composing ?? false }, admission);
  }

  /** One finger's report: a touch contact and a touch pointer to the
   *  observers (as a browser reports a finger), then the gestures, unless
   *  the observers took the finger's press. */
  function finger(point: TouchPoint) {
    const last = fingerAt.get(point.finger);
    if (point.phase === "down") host.observe({ type: "touch-start" });
    const held = point.phase === "down" || point.phase === "move";
    host.observe({
      type: "pointer",
      movementX: last && point.phase === "move" ? point.x - last.x : 0,
      movementY: last && point.phase === "move" ? point.y - last.y : 0,
      sample: {
        phase: point.phase,
        button: point.phase === "move" ? -1 : 0,
        buttons: held ? 1 : 0,
        pointerId: point.finger,
        pointerType: "touch",
        detail: 0,
        x: point.x,
        y: point.y,
        overChrome: !host.background(point.x, point.y),
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
      },
    });
    if (held) fingerAt.set(point.finger, { x: point.x, y: point.y });
    else fingerAt.delete(point.finger);
    if (point.phase === "down" && host.shielded()) shieldedFingers.add(point.finger);
    if (shieldedFingers.has(point.finger)) {
      if (!held) shieldedFingers.delete(point.finger);
      debug("touch shielded", point.phase, point.finger);
      return;
    }
    gestures.touch(point);
  }

  function cancel() {
    gestures.cancel();
    if (buttons) router.cancelPointer(1);
    buttons = 0;
    clickDown = null;
    keyStopped = false;
    shieldedFingers.clear();
    fingerAt.clear();
    release();
    host.observe({ type: "blur" });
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
        finger(point);
        return true;
      }
      if (kind >= 2 && kind <= 4) {
        mouse(kind, value);
        return true;
      }
      if (kind === 5) {
        host.observe({ type: "wheel" });
        if (!host.shielded()) router.wheel(decodeNativeSdlWheelRecord(value, 16), admission);
        return true;
      }
      if (kind === 6 || kind === 7) {
        key(kind, value);
        return true;
      }
      if (kind === 8) {
        type({ type: "text", text });
        return true;
      }
      if (kind === 9) {
        const offset = (count: number) =>
          Array.from(text).slice(0, Math.max(0, count)).join("").length;
        type({
          type: "preedit",
          text,
          start: offset(value(13)),
          length: offset(value(13) + Math.max(0, value(14))) - offset(value(13)),
        });
        return true;
      }
      if (kind === 10 || kind === 11) {
        // cancel() reports the blur to the observers.
        if (kind === 10) cancel();
        host.focus(kind === 11);
        return true;
      }
      return false;
    },
    cancel,
  };
}
