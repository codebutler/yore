// System tray model: the icons running programs and services keep in the
// tray, as a signal list. `add`/`update`/`remove` edit it; the taskbar
// (shell/taskbar/tray.ts) only draws it, so the taskbar can be rebuilt without
// losing an icon and nothing here knows about widgets.
//
// An icon is owned by the app whose id (or manifest `trayIds`) matches the
// icon's id: while it is in the tray the app counts as running, and when the
// app is torn down its icons leave the tray.
//
// Tree reorganization: this file becomes sdk/system/tray.ts (plan § 4.1 (4)).

import { registerTrayIcon, unregisterTrayIcon } from "./apps.ts";
import { signal, untrack, type ReadSignal, type Signal } from "../std/signal.ts";
import type { CanvasPixels, ThemeColor } from "../gui/toolkit.ts";
import type { WidgetId } from "../gui/widget-kernel.ts";

/** Value-only samples delivered to tray owners; native events never cross the
 * taskbar/app boundary. */
export interface TrayRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}
export interface TrayClickSample extends TrayRect {
  /** The retained tray control that owns the action, independent of its glyph. */
  readonly source: WidgetId;
  readonly x: number;
  readonly y: number;
  readonly button: number;
  readonly clickCount: number;
  readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
  readonly bounds: TrayRect;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}
export interface TrayContextSample {
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
  readonly bounds: TrayRect;
}

export interface TrayIconSpec {
  id: string;
  label?: string;
  /** Pixelarticon class string used as the glyph. */
  icon?: string | null;
  /** A raster glyph instead of a pixelarticon — a guest program's own
   * notification icon (Wine's Shell_NotifyIcon). Drawn at the tray's glyph
   * size; `icon` is ignored while it is set. */
  pixels?: CanvasPixels | null;
  /** Semantic foreground tint for stateful system icons (e.g. YoreNet). */
  color?: ThemeColor;
  attention?: unknown;
  playing?: unknown;
  /** Invoked with a renderer-owned, value-only pointer sample. */
  onClick?: (sample: TrayClickSample) => void;
  onContextMenu?: (sample: TrayContextSample) => void;
  /** Three normalized equalizer levels used by playing tray icons. */
  equalizer?: readonly [number, number, number];
}

/** One icon in the tray. Its identity is stable from `add` to `remove`;
 * `update` changes its spec in place. */
export interface TrayIcon {
  readonly id: string;
  readonly spec: ReadSignal<TrayIconSpec>;
  /** Counts `flashActivity` calls; the tray pulses the glyph on each one. */
  readonly activity: ReadSignal<number>;
}

type TrayRecord = TrayIcon & {
  readonly spec: Signal<TrayIconSpec>;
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

/** Put an icon in the tray, or replace the spec of the one with this id. */
export function add(spec: TrayIconSpec): void {
  if (!spec || !spec.id) throw new Error("tray.add: id required");
  const existing = records.get(spec.id);
  if (existing) {
    existing.spec.set({ ...spec });
    return;
  }
  const record: TrayRecord = {
    id: spec.id,
    spec: signal({ ...spec }),
    activity: signal(0),
    token: {},
  };
  records.set(spec.id, record);
  icons.set([...icons.get().filter((icon) => icon.id !== spec.id), record]);
  registerTrayIcon(record.id, record.token, () => drop(record));
}

/** True while an icon with this id is in the tray. */
export function has(id: string): boolean {
  return records.has(id);
}

/** Merge `patch` into the spec of the icon with this id, if it is in the tray. */
export function update(id: string, patch: Partial<TrayIconSpec>): void {
  const record = records.get(id);
  if (!record) return;
  record.spec.set({ ...untrack(() => record.spec.get()), ...patch });
}

/** Pulse the icon once to show activity (network traffic, a sync). */
export function flashActivity(id: string): void {
  const record = records.get(id);
  if (!record) return;
  record.activity.set(untrack(() => record.activity.get()) + 1);
}

/** Take the icon with this id out of the tray. */
export function remove(id: string): void {
  const record = records.get(id);
  if (record) drop(record);
}
