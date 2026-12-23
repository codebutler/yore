// Ctrl+Alt with + and -: the monitor under the pointer is drawn larger or
// smaller. Nothing asks whether to keep it, for the other key undoes it. While
// Settings asks about another change ("Keep this setting?") the keys go back on
// that one instead: whoever presses them may see nothing.
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import {
  changeMonitor,
  endMonitorTrial,
  monitorChoices,
  monitors,
  monitorScales,
  setMonitorChoices,
} from "../../../sdk/system/monitors.ts";

/** 1 for the next larger scale, -1 for the next smaller, 0 for another key. */
export function scaleStep(key: KeyInput): 1 | -1 | 0 {
  if (key.kind !== "down" || key.repeat || !key.ctrl || !key.alt || key.meta) return 0;
  // The keypad types no sign with these held (its keys are the X server's).
  if (key.code === "NumpadAdd" || key.key === "+" || key.key === "=") return 1;
  if (key.code === "NumpadSubtract" || key.key === "-" || key.key === "_") return -1;
  return 0;
}

/** Another scale for the monitor the pointer is on; with none, the main one. */
export function stepScale(
  step: 1 | -1,
  at: { readonly x: number; readonly y: number } | null,
): void {
  if (endMonitorTrial()) return;
  const list = monitors().filter((monitor) => monitor.enabled);
  const under = list.find(
    ({ x, y, width, height }) =>
      at !== null && at.x >= x && at.y >= y && at.x < x + width && at.y < y + height,
  );
  const monitor = under ?? list[0];
  if (!monitor) return;
  const all = monitorScales(monitor);
  const scale = all[all.indexOf(monitor.scale) + step];
  if (scale === undefined) return;
  setMonitorChoices(changeMonitor(monitors(), monitorChoices(), monitor.name, { scale }));
}
