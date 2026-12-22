// The Monitors page: each connected monitor's mode, scale and place.

import { Box, Checkbox, Frame, FormRow, Select, Text, type Widget } from "../../sdk/gui/toolkit.ts";
import type { ViewCx } from "../../sdk/gui/view.ts";
import { computed, onCleanup, signal } from "../../sdk/std/signal.ts";
import { confirmDialog } from "../../sdk/system/dialog.ts";
import {
  monitors,
  onMonitorsChange,
  sideOf,
  type Monitor,
  type MonitorChange,
  type MonitorMode,
  type MonitorSide,
} from "../../sdk/system/monitors.ts";
import { monitorTrial, TRIAL_MS } from "./monitor-trial.ts";

const SCALES = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const SIDES: ReadonlyArray<{ value: MonitorSide; label: string }> = [
  { value: "left", label: "Left of the main one" },
  { value: "right", label: "Right of the main one" },
  { value: "above", label: "Above the main one" },
  { value: "below", label: "Below the main one" },
];

const modeId = (mode: MonitorMode) => [mode.width, mode.height, mode.refresh].join(" ");
const modeLabel = (mode: MonitorMode) =>
  `${String(mode.width)} × ${String(mode.height)}, ${String(Number((mode.refresh / 1000).toFixed(2)))} Hz`;
const percent = (scale: number) => `${String(Math.round(scale * 100))}%`;

/** The page, or null where the desktop does not drive the monitors. */
export function monitorsPage(cx: ViewCx): Widget | null {
  if (!monitors().length) return null;
  const list = signal(monitors());
  onCleanup(
    onMonitorsChange(() => {
      list.set(monitors());
    }),
  );
  const picked = signal("");
  const main = computed(() => list.get().find((monitor) => monitor.enabled) ?? null);
  const current = computed<Monitor | null>(
    () => list.get().find((monitor) => monitor.name === picked.get()) ?? main.get(),
  );
  const lit = computed(() => list.get().filter((monitor) => monitor.enabled).length);
  const attempt = monitorTrial((stop) =>
    confirmDialog(
      `Keep this monitor setting? It goes back by itself in ${String(TRIAL_MS / 1000)} seconds.`,
      {
        title: "Monitors",
        okLabel: "Keep",
        cancelLabel: "Go Back",
        parent: cx.window,
        signal: stop,
      },
    ),
  );
  const change = (what: MonitorChange) => {
    const monitor = current.get();
    if (monitor) void attempt(monitor.name, what);
  };

  const which = new Select()
    .grow()
    .minW(0)
    .ariaLabel("Monitor")
    .bindEntries(
      computed(() =>
        list.get().map((monitor) => ({
          value: monitor.name,
          label:
            monitor === main.get()
              ? `${monitor.label} (main)`
              : monitor.enabled
                ? monitor.label
                : `${monitor.label} (off)`,
        })),
      ),
    )
    .bindValue(computed(() => current.get()?.name ?? ""))
    .onChange((name) => {
      picked.set(name);
    });
  // The last one that is on stays on: there would be no way back.
  const on = new Checkbox("Use this monitor")
    .bindChecked(computed(() => current.get()?.enabled === true))
    .bindEnabled(computed(() => !current.get()?.enabled || lit.get() > 1))
    .onChange((enabled) => {
      change({ enabled });
    });
  const usable = computed(() => current.get()?.enabled === true);
  const mode = new Select()
    .grow()
    .minW(0)
    .ariaLabel("Resolution")
    .bindEnabled(usable)
    .bindEntries(
      computed(() => {
        const modes = new Map((current.get()?.modes ?? []).map((each) => [modeId(each), each]));
        return [...modes].map(([value, each]) => ({ value, label: modeLabel(each) }));
      }),
    )
    .bindValue(
      computed(() => {
        const shown = current.get()?.mode;
        return shown ? modeId(shown) : "";
      }),
    )
    .onChange((id) => {
      const chosen = current.get()?.modes.find((each) => modeId(each) === id);
      if (chosen) change({ mode: chosen });
    });
  const scale = new Select()
    .w(126)
    .ariaLabel("Scale")
    .bindEnabled(usable)
    .bindEntries(
      computed(() => {
        const now = current.get()?.scale ?? 1;
        const all = SCALES.includes(now) ? SCALES : [...SCALES, now].sort((a, b) => a - b);
        return all.map((value) => ({ value: String(value), label: percent(value) }));
      }),
    )
    .bindValue(computed(() => String(current.get()?.scale ?? 1)))
    .onChange((value) => {
      change({ scale: Number(value) });
    });
  const beside = computed(() => usable.get() && current.get() !== main.get());
  const place = new Select(SIDES)
    .grow()
    .minW(0)
    .ariaLabel("Place")
    .bindValue(
      computed(() => {
        const [monitor, first] = [current.get(), main.get()];
        return monitor && first && monitor !== first ? sideOf(monitor, first) : "right";
      }),
    )
    .onChange((value) => {
      const side = SIDES.find((each) => each.value === value)?.value;
      if (side) change({ side });
    });
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 84, gap: 8, labelAlign: "left" });
  return new Frame("Monitors")
    .gap(10)
    .child(row("Monitor", which))
    .child(on)
    .child(row("Resolution", mode))
    .child(row("Scale", scale))
    .child(new Box().flexCol().minW(0).bindVisible(beside).child(row("Place", place)))
    .child(
      new Text()
        .size(14)
        .opacity(0.65)
        .lineHeight(1.3)
        .text("The taskbar and the desktop icons are on the main monitor."),
    );
}
