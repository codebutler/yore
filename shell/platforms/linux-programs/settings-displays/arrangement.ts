// The picture of the monitors as they stand beside each other: one is picked
// with a press and dragged to where it is, or moved with the arrow keys.

import {
  accentColor,
  Box,
  each,
  foregroundColor as fg,
  Style,
  Text,
  windowColor,
  type PointerSample,
  type Widget,
} from "../../../../sdk/gui/toolkit.ts";
import { computed, effect, signal, type ReadSignal } from "../../../../sdk/std/signal.ts";
import { besideMonitor, type Monitor, type MonitorSide } from "../../../../sdk/system/monitors.ts";

const WIDTH = 320;
const HEIGHT = 112;
/** Room to drag one out into, on every side. */
const MARGIN = 18;
/** Less than this is a press that shook. */
const DRAG_FROM = 4;

const ARROWS: ReadonlyMap<string, MonitorSide> = new Map([
  ["ArrowLeft", "left"],
  ["ArrowRight", "right"],
  ["ArrowUp", "above"],
  ["ArrowDown", "below"],
]);

interface Scaled {
  readonly left: number;
  readonly top: number;
  /** Of the picture's pixels to the desktop's. */
  readonly scale: number;
}

/** How the desktop fits in the picture. */
export function fitted(list: readonly Monitor[]): Scaled {
  const right = Math.max(...list.map((each_) => each_.x + each_.width));
  const bottom = Math.max(...list.map((each_) => each_.y + each_.height));
  const scale = Math.min((WIDTH - 2 * MARGIN) / right, (HEIGHT - 2 * MARGIN) / bottom);
  return { left: (WIDTH - right * scale) / 2, top: (HEIGHT - bottom * scale) / 2, scale };
}

export function arrangement(options: {
  /** Those that are on, the main one first. */
  readonly monitors: ReadSignal<readonly Monitor[]>;
  readonly number: (monitor: Monitor) => number;
  readonly picked: ReadSignal<Monitor | null>;
  pick(monitor: Monitor): void;
  /** Where one was let go, in the desktop's own pixels. */
  place(monitor: Monitor, at: { readonly x: number; readonly y: number }): void;
}): Widget {
  const { monitors } = options;
  const fit = computed(() => fitted(monitors.get()));

  // One keeps its widget, and the keyboard, when it is moved.
  const monitorBox = (name: string): Widget => {
    const mine = () => monitors.get().find((monitor) => monitor.name === name);
    const moved = signal({ x: 0, y: 0 });
    let from: { readonly x: number; readonly y: number; readonly id: number } | null = null;
    const digit = new Text().lineHeight(1).foreground(fg(0.85)).noPointer();
    const box: Box = new Box()
      .absolute()
      .flexCol()
      .items("center")
      .justify("center")
      .background(windowColor())
      .border(accentColor(0.7))
      .overflow("hidden")
      .cursor("move")
      .focusStop()
      .role("button")
      .bindSelected(computed(() => options.picked.get()?.name === name))
      .selectedStyle(new Style().background(accentColor(0.25)))
      .focusStyle(new Style().focusRing())
      .child(digit);
    box.own(
      effect(() => {
        const monitor = mine();
        if (!monitor) return;
        const { left, top, scale } = fit.get();
        const [x, y] = [left + monitor.x * scale, top + monitor.y * scale].map(Math.round);
        const height = Math.round(monitor.height * scale);
        const by = moved.get();
        box.move((x ?? 0) + by.x, (y ?? 0) + by.y, Math.round(monitor.width * scale), height);
        const number = String(options.number(monitor));
        digit.text(number).size(Math.min(32, Math.max(14, height - 8)));
        box.ariaLabel(`${number}: ${monitor.label}`).tooltip(monitor.label);
      }),
    );
    const drag = (event: PointerSample) => {
      const monitor = mine();
      if (!monitor) return;
      if (event.phase === "down" && event.button === 0) {
        box.capturePointer(event.pointerId);
        from = { x: event.clientX, y: event.clientY, id: event.pointerId };
        options.pick(monitor);
        return;
      }
      if (!from || event.pointerId !== from.id) return;
      const by = { x: event.clientX - from.x, y: event.clientY - from.y };
      const { x, y } = moved.get();
      const far = x !== 0 || y !== 0 || Math.hypot(by.x, by.y) >= DRAG_FROM;
      if (event.phase === "move") {
        if (far) moved.set(by);
        return;
      }
      from = null;
      moved.set({ x: 0, y: 0 });
      const { scale } = fit.get();
      if (event.phase === "up" && far)
        options.place(monitor, { x: monitor.x + by.x / scale, y: monitor.y + by.y / scale });
    };
    return box
      .onPointer((event) => {
        drag(event);
      })
      .onKeyDown((event) => {
        const monitor = mine();
        const side = ARROWS.get(event.key);
        const other = monitors.get().find((each_) => each_.name !== name);
        if (!monitor || !side || !other) return;
        event.consume();
        options.pick(monitor);
        options.place(monitor, besideMonitor(monitor, other, side));
      });
  };
  const picture = new Box()
    .relative()
    .w(WIDTH)
    .h(HEIGHT)
    .flexNone()
    .background(accentColor(0.08))
    .border(fg(0.25))
    .overflow("hidden")
    .role("group")
    .ariaLabel("Arrangement of the displays");
  const names = computed(() => monitors.get().map((monitor) => monitor.name));
  return new Box()
    .flexRow()
    .justify("center")
    .child(each(names, monitorBox, picture));
}
