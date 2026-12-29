// The keyboard and the mouse of an engine in a process of its own: every key
// and button while its canvas has the focus, and all of them let go when it
// loses it.
import type { Canvas, KeyStrokeSample } from "../../gui/toolkit.ts";
import { usageOfCode } from "../../platform/native/native-sdl-shortcut-key.ts";
import { primeAudioForGesture } from "../../platform/audio.ts";
import type { EngineView } from "./engine-view.ts";

/** What a key types, where that is one character. */
function characterOf(key: string): number {
  const first = key.codePointAt(0) ?? 0;
  return key.length === String.fromCodePoint(first).length ? first : 0;
}

export function bindEngineInput(
  canvas: Canvas,
  { engine, place }: Pick<EngineView, "engine" | "place">,
): () => void {
  let active = true;
  const keys = new Map<number, KeyStrokeSample>();
  const buttons = new Set<number>();
  let last: { x: number; y: number } | null = null;

  const sayKey = (usage: number, key: KeyStrokeSample, down: boolean) => {
    engine.key({
      down,
      again: key.repeat,
      usage,
      character: characterOf(key.key),
      shift: key.shift,
      ctrl: key.ctrl,
      alt: key.alt,
      meta: key.meta,
    });
  };
  const sayPointer = (what: "move" | "down" | "up", button: number, dx = 0, dy = 0) => {
    engine.pointer({ what, button, ...place(last?.x ?? 0, last?.y ?? 0), dx, dy });
  };
  const letGo = () => {
    for (const [usage, key] of keys) sayKey(usage, key, false);
    keys.clear();
    for (const button of buttons) sayPointer("up", button);
    buttons.clear();
  };

  canvas.onPointer((point) => {
    if (!active) return;
    const before = last;
    last = { x: point.clientX, y: point.clientY };
    if (point.phase === "down") {
      primeAudioForGesture();
      canvas.focus();
      canvas.capturePointer(point.pointerId);
      buttons.add(point.button);
      sayPointer("down", point.button);
    } else if (point.phase === "move") {
      // A mouse that is held in place says how far it went.
      const held = point.movementX || point.movementY;
      const dx = held ? point.movementX : last.x - (before?.x ?? last.x);
      const dy = held ? point.movementY : last.y - (before?.y ?? last.y);
      sayPointer("move", 0, dx, dy);
    } else if (point.phase === "up") {
      if (buttons.delete(point.button)) sayPointer("up", point.button);
    } else if (point.phase === "cancel") letGo();
    else last = null;
  });
  canvas.onWheel((wheel) => {
    if (!active) return;
    engine.wheel(wheel.deltaX, wheel.deltaY);
    return { type: "prevent-default" };
  });
  canvas.onKeyStroke((key) => {
    const usage = usageOfCode(key.code);
    if (!active || usage === null) return;
    const down = key.kind === "down";
    if (down) {
      primeAudioForGesture();
      keys.set(usage, key);
    } else if (!keys.delete(usage)) return;
    sayKey(usage, key, down);
    // The keyboard is the engine's while it has the focus: function keys,
    // Escape and plain chords are its controls. The platform's own modifier
    // stays the desktop's.
    return key.meta ? { type: "prevent-default" } : { type: "consume" };
  });
  canvas.onBlur(() => {
    if (active) letGo();
  });
  return () => {
    active = false;
  };
}
