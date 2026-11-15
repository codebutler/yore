import type {
  NativeSkiaEvent,
  NativeSkiaWindow,
} from "../../../../sdk/platform/native/skia/objects.ts";
import type { SkiaDesktopEnvironment } from "../../../../sdk/platform/renderer/skia-desktop-environment.ts";
import type { UiKeyboard } from "../../../../sdk/platform/ui-keyboard.ts";
import { skiaKeyboardIngress } from "../../../../sdk/platform/renderer/skia-desktop-queries.ts";
import { DesktopInputRouter } from "../../../../sdk/system/windows/internal/desktop-input-router.ts";
import type { DesktopWindowSystem } from "../../../../sdk/system/windows/internal/desktop-window-system.ts";
import {
  decodeNativePointer,
  decodeNativeWheel,
} from "../../../../sdk/platform/native/native-input-decoder.ts";
import {
  mapSdlShortcutKey,
  isUnnamedKey,
  nativeShortcutModifiers,
} from "../../../../sdk/platform/native/native-sdl-shortcut-key.ts";

function value(values: Float64Array, index: number): number {
  const result = values[index];
  if (result === undefined || !Number.isFinite(result)) throw new Error("Invalid SDL input value");
  return result;
}

/** The SDL envelope is decoded through the same native vocabulary as the full host. */
export function createSingleAppInput(
  host: SkiaDesktopEnvironment,
  windows: DesktopWindowSystem,
  keyboard: UiKeyboard,
  native: NativeSkiaWindow,
) {
  const router = new DesktopInputRouter(
    host.inputRoots,
    windows,
    skiaKeyboardIngress(host, keyboard),
  );
  const admission = { current: () => !host.environment.disposed };
  let buttons = 0;
  let focused = true;
  function dispatch(event: NativeSkiaEvent): "quit" | "continue" {
    const v = event.values;
    const kind = value(v, 0);
    if (kind === 1) return "quit";
    if (kind === 10 || kind === 11) {
      focused = kind === 11;
      host.renderer.textInput({ type: "focus", focused });
      if (!focused) {
        router.recoverGeometry(() => {});
        buttons = 0;
      }
    } else if (kind >= 2 && kind <= 4) {
      const rawButton = value(v, 4);
      const button = rawButton === 3 ? 2 : rawButton === 2 ? 1 : 0;
      const bit = button === 1 ? 4 : button === 2 ? 2 : 1;
      if (kind === 2) {
        const mask = value(v, 5);
        buttons = (mask & 1) | ((mask & 2) << 1) | ((mask & 4) >> 1);
      } else if (kind === 3) buttons |= bit;
      else buttons &= ~bit;
      let capture: 1 | 2 | 3 = 1;
      if (kind === 3) {
        try {
          native.capture(true);
          capture = 2;
        } catch {
          capture = 3;
        }
      }
      const mods = nativeShortcutModifiers(value(v, 8));
      router.pointer(
        decodeNativePointer({
          kind: 3,
          phase: kind === 2 ? 1 : kind === 3 ? 2 : 3,
          x: value(v, 2),
          y: value(v, 3),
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
          capture,
          deltaX: kind === 2 ? value(v, 6) : 0,
          deltaY: kind === 2 ? value(v, 7) : 0,
          sampleCount: 1,
        }),
        admission,
      );
      if (kind === 4 && buttons === 0) native.capture(false);
    } else if (kind === 5) {
      router.wheel(
        decodeNativeWheel(
          {
            kind: 4,
            x: value(v, 2),
            y: value(v, 3),
            deltaX: -value(v, 10),
            deltaY: -value(v, 11),
            unit: 2,
            modifiers: 0,
            sampleCount: 1,
          },
          16,
        ),
        admission,
      );
    } else if (kind === 6 || kind === 7) {
      const location = value(v, 15);
      if (location !== 0 && location !== 1 && location !== 2 && location !== 3)
        throw new Error("Invalid native key location");
      const mapped = mapSdlShortcutKey({
        phase: kind === 6 ? 1 : 2,
        location,
        scancode: value(v, 7),
        keycode: value(v, 6),
        raw: value(v, 13),
        modifiers: value(v, 8),
        repeat: value(v, 9) !== 0,
      });
      if (mapped.status === "mapped")
        router.key(
          { ...mapped.value, composing: host.renderer.editingTarget()?.composing ?? false },
          admission,
        );
      else if (!isUnnamedKey(mapped.reason))
        throw new Error(`Unsupported native key: ${mapped.reason}`);
    } else if ((kind === 8 || kind === 9) && focused) {
      const offset = (count: number) =>
        Array.from(event.text).slice(0, Math.max(0, count)).join("").length;
      const start = value(v, 13);
      host.renderer.textInput(
        kind === 8
          ? { type: "text", text: event.text }
          : {
              type: "preedit",
              text: event.text,
              start: offset(start),
              length: offset(start + Math.max(0, value(v, 14))) - offset(start),
            },
      );
    }
    return "continue";
  }
  return {
    dispatch,
    router,
    dispose: () => {
      router.dispose();
    },
  };
}
