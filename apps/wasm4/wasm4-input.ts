import type { GamepadSnapshot } from "../../sdk/system/gamepads.ts";

/** The keyboard map used by the WASM-4 v2.7.1 player. */
export function wasm4Key(code: string): { player: number; button: number } | null {
  const first: Record<string, number> = {
    KeyX: 1,
    KeyV: 1,
    Space: 1,
    Period: 1,
    KeyZ: 2,
    KeyC: 2,
    Comma: 2,
    ArrowUp: 64,
    ArrowDown: 128,
    ArrowLeft: 16,
    ArrowRight: 32,
  };
  if (first[code]) return { player: 0, button: first[code] };
  const second: Record<string, number> = {
    KeyA: 1,
    KeyQ: 1,
    ShiftLeft: 2,
    Tab: 2,
    KeyE: 64,
    KeyD: 128,
    KeyS: 16,
    KeyF: 32,
  };
  if (second[code]) return { player: 1, button: second[code] };
  const third: Record<string, number> = {
    NumpadMultiply: 1,
    NumpadDecimal: 1,
    NumpadSubtract: 2,
    NumpadEnter: 2,
    Numpad8: 64,
    Numpad5: 128,
    Numpad4: 16,
    Numpad6: 32,
  };
  return third[code] ? { player: 2, button: third[code] } : null;
}

/** Standard-layout controllers supplement the keyboard, four players max. */
export function wasm4Gamepads(pads: readonly GamepadSnapshot[]): number[] {
  const result = [0, 0, 0, 0];
  for (const pad of pads) {
    if (!Number.isSafeInteger(pad.index) || pad.index < 0) continue;
    const button = (at: number) => pad.buttons[at] === true;
    const axis = (at: number) => pad.axes[at] ?? 0;
    let mask = 0;
    if (button(0) || button(3) || button(5) || button(7)) mask |= 1;
    if (button(1) || button(2) || button(4) || button(6)) mask |= 2;
    if (button(12) || axis(1) < -0.5) mask |= 64;
    if (button(13) || axis(1) > 0.5) mask |= 128;
    if (button(14) || axis(0) < -0.5) mask |= 16;
    if (button(15) || axis(0) > 0.5) mask |= 32;
    result[pad.index % 4] = mask;
  }
  return result;
}
