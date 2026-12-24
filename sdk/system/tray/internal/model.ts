// System tray model: the icons running programs and services keep in the
// tray, as a signal list. The public service (sdk/system/tray.ts) edits it;
// the taskbar (shell/taskbar/tray.ts) only draws it, so the taskbar can be
// rebuilt without losing an icon and nothing here knows about widgets.
//
// An icon is owned by the app whose id (or manifest `trayIds`) matches the
// icon's id, or whose id prefixes it (`<app>:<name>`): while it is in the tray
// the app counts as running, and when the app is torn down its icons leave the
// tray.

import { registerTrayIcon, unregisterTrayIcon } from "../../apps.ts";
import { signal, untrack, type ReadSignal, type Signal } from "../../../std/signal.ts";
import type { CanvasPixels, Color, Menu } from "../../../gui/toolkit.ts";
import type { WidgetId } from "../../../gui/widget-kernel.ts";

/** An icon's look: what the taskbar draws, and the menu it opens. */
export interface TrayIconState {
  readonly id: string;
  readonly label?: string;
  /** Pixelarticon class string used as the glyph. */
  readonly icon?: string | null;
  /** Two or three letters instead of a glyph (a keyboard's layout, `DE`); it
   * goes before everything else. */
  readonly text?: string | null;
  /** A raster glyph instead of a pixelarticon — a guest program's own
   * notification icon (Wine's Shell_NotifyIcon). Drawn at the tray's glyph
   * size; `icon` is ignored while it is set. */
  readonly pixels?: CanvasPixels | null;
  /** The URL of a picture whose shape is drawn in the tray's own colour, as a
   * pixelarticon is; it goes before `pixels` and `icon`. */
  readonly mask?: string | null;
  /** Semantic foreground tint for stateful system icons (e.g. YoreNet). */
  readonly color?: Color;
  readonly attention?: boolean;
  readonly playing?: boolean;
  /** Three normalized equalizer levels used by playing tray icons. */
  readonly equalizer?: readonly number[];
  /** Opened by a right-click (and by a click, with no click handler). */
  readonly menu?: Menu | null;
  /** Shown in a corner of the screen while something is over the taskbar: the
   *  desktop's own word that somebody sees or uses it. No program can ask for
   *  it (it is not in the public `TrayIconSpec`). */
  readonly inSight?: boolean;
}

/** A box on the screen, in pixels (value-only samples delivered to tray
 *  owners; native events never cross the taskbar/app boundary). */
export interface TrayRect {
  /** Its left edge. */
  readonly left: number;
  /** Its top edge. */
  readonly top: number;
  /** Its right edge. */
  readonly right: number;
  /** Its bottom edge. */
  readonly bottom: number;
  /** Its width. */
  readonly width: number;
  /** Its height. */
  readonly height: number;
}

/** A click on a tray icon: where, which button, how many times, the keys held. */
export interface TrayClickSample extends TrayRect {
  /** The retained tray control that owns the action, independent of its glyph. */
  readonly source: WidgetId;
  /** Where the pointer was, from the screen's left edge. */
  readonly x: number;
  /** Where the pointer was, from the screen's top edge. */
  readonly y: number;
  /** Which button: 0 the main one. */
  readonly button: number;
  /** 1 for a click, 2 for a double-click. */
  readonly clickCount: number;
  /** What pressed it. */
  readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
  /** The icon's box on the screen. */
  readonly bounds: TrayRect;
  /** Whether Ctrl was held. */
  readonly ctrl: boolean;
  /** Whether the Meta (⌘) key was held. */
  readonly meta: boolean;
  /** Whether Alt was held. */
  readonly alt: boolean;
  /** Whether Shift was held. */
  readonly shift: boolean;
}

/** The keys held during a right-click. */
export interface TrayModifiers {
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Alt was held. */
  readonly alt: boolean;
  /** Whether Ctrl was held. */
  readonly ctrl: boolean;
  /** Whether the Meta (⌘) key was held. */
  readonly meta: boolean;
}

/** A right-click on a tray icon: where, and the keys held. */
export interface TrayContextSample {
  /** Where the pointer was, from the screen's left edge. */
  readonly x: number;
  /** Where the pointer was, from the screen's top edge. */
  readonly y: number;
  /** The icon's left edge. */
  readonly left: number;
  /** The icon's top edge. */
  readonly top: number;
  /** The icon's right edge. */
  readonly right: number;
  /** The icon's bottom edge. */
  readonly bottom: number;
  /** The keys held. */
  readonly modifiers: TrayModifiers;
  /** The icon's box on the screen. */
  readonly bounds: TrayRect;
}

/** What an icon's owner is told: a click, or a right-click. */
export interface TrayHandlers {
  readonly click?: (sample: TrayClickSample) => void;
  readonly contextMenu?: (sample: TrayContextSample) => void;
}

/** One icon in the tray. Its identity is stable from `add` to `remove`;
 * `update` changes its state in place. */
export interface TrayIcon {
  readonly id: string;
  readonly spec: ReadSignal<TrayIconState>;
  readonly handlers: ReadSignal<TrayHandlers>;
  /** Counts `flashActivity` calls; the tray pulses the glyph on each one. */
  readonly activity: ReadSignal<number>;
}

type TrayRecord = TrayIcon & {
  readonly spec: Signal<TrayIconState>;
  readonly handlers: Signal<TrayHandlers>;
  readonly activity: Signal<number>;
  /** The registry's ownership token for this icon. */
  readonly token: object;
};

const records = new Map<string, TrayRecord>();
const icons = signal<readonly TrayIcon[]>([]);

/** The icons in the tray, in the order they were added. */
export const trayIcons: ReadSignal<readonly TrayIcon[]> = icons;

function drop(record: TrayRecord): void {
  if (records.get(record.id) !== record) return;
  records.delete(record.id);
  unregisterTrayIcon(record.id, record.token);
  icons.set(icons.get().filter((icon) => icon !== record));
}

/** Put an icon in the tray, or replace the state of the one with this id
 *  (its handlers stay). Returns the icon. */
export function putIcon(state: TrayIconState | null | undefined): TrayIcon {
  if (!state || !state.id) throw new Error("tray.add: id required");
  const existing = records.get(state.id);
  if (existing) {
    existing.spec.set({ ...state });
    return existing;
  }
  const record: TrayRecord = {
    id: state.id,
    spec: signal({ ...state }),
    handlers: signal({}),
    activity: signal(0),
    token: {},
  };
  records.set(state.id, record);
  icons.set([...icons.get().filter((icon) => icon.id !== state.id), record]);
  registerTrayIcon(record.id, record.token, () => {
    drop(record);
  });
  return record;
}

/** The icon with this id, if it is in the tray. */
export function iconById(id: string): TrayIcon | null {
  return records.get(id) ?? null;
}

/** Merge `patch` into the state of the icon with this id, if it is in the tray. */
export function patchIcon(id: string, patch: Partial<TrayIconState>): void {
  const record = records.get(id);
  if (!record) return;
  record.spec.set({ ...untrack(() => record.spec.get()), ...patch, id });
}

/** Set (or, with null, clear) one of the icon's handlers. */
export function setHandler<K extends keyof TrayHandlers>(
  id: string,
  kind: K,
  handler: TrayHandlers[K] | null,
): void {
  const record = records.get(id);
  if (!record) return;
  const next = { ...untrack(() => record.handlers.get()) };
  if (handler) next[kind] = handler;
  else Reflect.deleteProperty(next, kind);
  record.handlers.set(next);
}

/** Pulse the icon once to show activity. */
export function pulseIcon(id: string): void {
  const record = records.get(id);
  if (!record) return;
  record.activity.set(untrack(() => record.activity.get()) + 1);
}

/** Take the icon with this id out of the tray. */
export function removeIcon(id: string): void {
  const record = records.get(id);
  if (record) drop(record);
}
