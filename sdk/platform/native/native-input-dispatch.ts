// One native window's SDL input records (`NativeSkiaEvent`: pointer, wheel,
// keys, text, IME edits, focus) delivered to the Skia renderer: the press
// that captures the pointer, the tree under it, the key mapped and handed to
// the keyboard broker, the preedit's offsets in UTF-16. Shared by every host
// that draws Skia roots into a native window (the standalone app's window
// renderer and the single-window loop), so a decoding fix lands once.

import type { NativeSkiaEvent } from "./skia/objects.ts";
import { mapSdlShortcutKey, nativeShortcutModifiers } from "./native-sdl-shortcut-key.ts";
import type { SkiaPointerSample, SkiaWheelSample } from "../renderer/skia-renderer-core.ts";
import type { EditingInput } from "../renderer/editing-contract.ts";
import type { KeyInput } from "../keyboard.ts";

/** The renderer calls input needs (`SkiaWidgetRenderer`'s). */
export interface NativeInputRenderer<Tree> {
  pointer(tree: Tree, sample: SkiaPointerSample): unknown;
  wheel(tree: Tree, sample: SkiaWheelSample): unknown;
  textInput(input: EditingInput): unknown;
  editingTarget(): { readonly composing: boolean; readonly multiline: boolean } | null;
  observeHostBlur(tree: Tree): void;
}

/** Where keys go (`UiKeyboard`'s calls). */
export interface NativeInputKeyboard {
  dispatch(event: KeyInput): unknown;
  captureCancellation(): { finish(): void };
}

/** One native window's input state and where its input goes. */
export interface NativeInputWindow<Tree> {
  /** The window's own root: where input goes when nothing else is hit. */
  readonly root: Tree;
  /** Every root drawn in the window, bottom first. */
  trees(): readonly Tree[];
  /** Whether a pointer at (x, y) hits `tree`. */
  hit(tree: Tree, x: number, y: number): boolean;
  /** The root a pressed pointer belongs to until it is released. */
  pointerOwner: Tree | undefined;
  /** The mouse buttons held (a pointer sample's mask: left 1, right 2,
   *  middle 4), kept between records: SDL's motion records carry none, and
   *  a move with none held ends a drag. A window that keeps none (absent)
   *  sends samples without it, so the renderer's frame drag and resize end
   *  on their first move: a host that cannot carry a frame's move to its OS
   *  window (the single-window loop) relies on that. */
  buttons?: number;
  /** Captures the OS pointer (throws when the OS refuses). */
  capture(value: boolean): void;
}

function eventValue(values: Float64Array, index: number): number {
  const value = values[index];
  if (value === undefined || !Number.isFinite(value)) throw new Error("Invalid native event field");
  return value;
}

/** The topmost root at (x, y), or undefined. */
function hitTree<Tree>(window: NativeInputWindow<Tree>, x: number, y: number): Tree | undefined {
  const trees = window.trees();
  for (let i = trees.length - 1; i >= 0; i--) {
    const tree = trees[i];
    if (tree !== undefined && window.hit(tree, x, y)) return tree;
  }
  return undefined;
}

/**
 * Delivers one input record to the renderer. Kinds: 2 move, 3 press, 4
 * release, 5 wheel, 6/7 key down/up, 8 text, 9 IME edit, 10/11 focus lost/
 * gained. Other kinds are not input and are ignored. True when the record
 * was input.
 */
export function dispatchNativeInput<Tree>(
  renderer: NativeInputRenderer<Tree>,
  keyboard: NativeInputKeyboard,
  window: NativeInputWindow<Tree>,
  event: NativeSkiaEvent,
): boolean {
  const v = event.values;
  const kind = v[0];
  if (kind === 2 || kind === 3 || kind === 4) {
    const button = v[4] === 3 ? 2 : v[4] === 2 ? 1 : 0;
    const mask = button === 2 ? 2 : button === 1 ? 4 : 1;
    if (window.buttons !== undefined) {
      if (kind === 3) window.buttons |= mask;
      else if (kind === 4) window.buttons &= ~mask;
    }
    let capture: "confirmed" | "refused" | undefined;
    if (kind === 3) {
      try {
        window.capture(true);
        capture = "confirmed";
      } catch {
        capture = "refused";
      }
    }
    const x = eventValue(v, 2);
    const y = eventValue(v, 3);
    const destination = window.pointerOwner ?? hitTree(window, x, y) ?? window.root;
    if (kind === 3) window.pointerOwner = destination;
    renderer.pointer(destination, {
      type: kind === 2 ? "move" : kind === 3 ? "down" : "up",
      x,
      y,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button,
      ...(window.buttons === undefined ? {} : { buttons: window.buttons }),
      modifiers: nativeShortcutModifiers(eventValue(v, 8)),
      streamCapture: capture,
    });
    if (kind === 4) {
      window.pointerOwner = undefined;
      window.capture(false);
    }
    return true;
  }
  if (kind === 5) {
    const x = eventValue(v, 2);
    const y = eventValue(v, 3);
    renderer.wheel(hitTree(window, x, y) ?? window.root, {
      x,
      y,
      deltaX: -eventValue(v, 10),
      deltaY: -eventValue(v, 11),
      unit: "line",
      lineStep: 16,
      modifiers: nativeShortcutModifiers(eventValue(v, 8)),
    });
    return true;
  }
  if (kind === 6 || kind === 7) {
    const location = v[14];
    if (location !== 0 && location !== 1 && location !== 2 && location !== 3)
      throw new Error("Invalid native key location");
    const key = mapSdlShortcutKey({
      phase: kind === 6 ? 1 : 2,
      location,
      scancode: eventValue(v, 7),
      keycode: eventValue(v, 6),
      raw: eventValue(v, 13),
      modifiers: eventValue(v, 8),
      repeat: v[9] !== 0,
    });
    if (key.status === "mapped") {
      const value = key.value;
      const editor = renderer.editingTarget();
      keyboard.dispatch({
        kind: value.kind,
        key: value.key,
        code: value.code,
        keyCode: value.keyCode,
        location: value.location,
        repeat: value.repeat,
        ...value.modifiers,
        inText: editor !== null,
        inMultilineText: editor?.multiline ?? false,
        composing: editor?.composing ?? false,
        consume() {},
        preventDefault() {},
      });
    }
    return true;
  }
  if (kind === 8) {
    renderer.textInput({ type: "text", text: event.text });
    return true;
  }
  if (kind === 9) {
    // SDL counts the edit's start and length in code points.
    const offset = (count: number) =>
      Array.from(event.text).slice(0, Math.max(0, count)).join("").length;
    const start = eventValue(v, 13);
    renderer.textInput({
      type: "preedit",
      text: event.text,
      start: offset(start),
      length: offset(start + Math.max(0, eventValue(v, 14))) - offset(start),
    });
    return true;
  }
  if (kind === 10 || kind === 11) {
    renderer.textInput({ type: "focus", focused: kind === 11 });
    if (kind === 10) {
      renderer.pointer(window.pointerOwner ?? window.root, {
        type: "cancel",
        x: 0,
        y: 0,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
      });
      window.pointerOwner = undefined;
      if (window.buttons !== undefined) window.buttons = 0;
      keyboard.captureCancellation().finish();
      for (const tree of window.trees()) renderer.observeHostBlur(tree);
    }
    return true;
  }
  return false;
}
