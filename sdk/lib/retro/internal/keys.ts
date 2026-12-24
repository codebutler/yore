// The keyboard as player one's controller, whichever engine runs the console.
import type { Canvas } from "../../../gui/toolkit.ts";
import { primeAudioForGesture } from "../../../platform/audio.ts";

/** EmulatorJS's default player-one keyboard layout, as RetroPad indices. */
export const RETRO_KEYS: Readonly<Record<string, number>> = {
  KeyX: 0, // B
  KeyS: 1, // Y
  KeyV: 2, // Select
  Enter: 3, // Start
  ArrowUp: 4,
  ArrowDown: 5,
  ArrowLeft: 6,
  ArrowRight: 7,
  KeyZ: 8, // A
  KeyA: 9, // X
  KeyQ: 10, // L
  KeyE: 11, // R
  Tab: 12, // L2
  KeyR: 13, // R2
};

/** Tells `press` which of the RetroPad's buttons the keyboard holds on
 *  `canvas`. A held key is released when the canvas loses the focus, so no
 *  button stays down. */
export function bindRetroKeys(canvas: Canvas, press: (index: number, value: 0 | 1) => void): void {
  const held = new Set<number>();
  canvas.onPointer((point) => {
    if (point.phase !== "down") return;
    primeAudioForGesture();
    canvas.focus();
  });
  canvas.onKeyStroke((key) => {
    const index = RETRO_KEYS[key.code];
    if (index === undefined || key.ctrl || key.meta || key.alt) return;
    if (key.kind === "down") {
      primeAudioForGesture();
      if (!key.repeat && !held.has(index)) {
        held.add(index);
        press(index, 1);
      }
    } else if (held.delete(index)) press(index, 0);
    return { type: "consume" };
  });
  canvas.onBlur(() => {
    for (const index of held) press(index, 0);
    held.clear();
  });
}
