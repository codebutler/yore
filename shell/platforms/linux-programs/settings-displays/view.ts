// Where the displays stand, and each one's mode, scale and rotation. The
// desktop lays them out (scripts/native/linux/desktop.ts); this shows what is
// chosen, and tries a change.

import {
  Box,
  Checkbox,
  FormRow,
  Select,
  Text,
  type Widget,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../../sdk/gui/view.ts";
import { computed, onCleanup, signal } from "../../../../sdk/std/signal.ts";
import {
  MONITOR_ROTATIONS,
  monitors,
  monitorScales,
  onMonitorsChange,
  type Monitor,
  type MonitorChange,
  type MonitorMode,
  type MonitorRotation,
} from "../../../../sdk/system/monitors.ts";
import { note } from "../panel-parts.ts";
import { arrangement } from "./arrangement.ts";
import { askToKeep } from "./keep-question.ts";
import { monitorTrial } from "./monitor-trial.ts";
import { screenReaderSwitch } from "./screen-reader-switch.ts";

const ROTATIONS: Readonly<Record<MonitorRotation, string>> = {
  0: "None",
  90: "90° right",
  180: "Upside down",
  270: "90° left",
};

const sizeId = (mode: MonitorMode) => `${String(mode.width)} × ${String(mode.height)}`;
const hertz = (refresh: number) => `${String(Number((refresh / 1000).toFixed(2)))} Hz`;
const percent = (scale: number) => `${String(Math.round(scale * 100))}%`;

export function buildDisplaysView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, displaysView);
  return { dispose };
}

function displaysView(cx: ViewCx): { root: Window } {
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
  const lit = computed(() => list.get().filter((monitor) => monitor.enabled));
  // By their names, which stay when another one becomes the main one.
  const number = (monitor: Monitor) =>
    list
      .get()
      .map(({ name }) => name)
      .sort()
      .indexOf(monitor.name) + 1;
  const attempt = monitorTrial((over) => askToKeep(cx.window, over));
  const change = (what: MonitorChange) => {
    const monitor = current.get();
    if (monitor) void attempt(monitor.name, what);
  };

  const usable = computed(() => current.get()?.enabled === true);
  const several = computed(() => list.get().length > 1);
  const which = new Select()
    .grow()
    .minW(0)
    .ariaLabel("Display")
    .bindEntries(
      computed(() =>
        list.get().map((monitor) => ({
          value: monitor.name,
          label:
            (several.get() ? `${String(number(monitor))}: ` : "") +
            monitor.label +
            (monitor.enabled ? "" : " (off)"),
        })),
      ),
    )
    .bindValue(computed(() => current.get()?.name ?? ""))
    .onChange((name) => {
      picked.set(name);
    });
  // The last one that is on stays on: there would be no way back.
  const on = new Checkbox("Use this display")
    .bindChecked(computed(() => current.get()?.enabled === true))
    .bindEnabled(computed(() => !current.get()?.enabled || lit.get().length > 1))
    .onChange((enabled) => {
      change({ enabled });
    });
  const first = new Checkbox("Taskbar and desktop icons on this display")
    .bindChecked(computed(() => current.get() === main.get()))
    .bindEnabled(computed(() => usable.get() && current.get() !== main.get()))
    .onChange(() => {
      change({ main: true });
    });
  const modes = computed(() => current.get()?.modes ?? []);
  const mode = new Select()
    .grow()
    .minW(0)
    .ariaLabel("Resolution")
    .bindEnabled(usable)
    .bindEntries(
      computed(() =>
        [...new Set(modes.get().map(sizeId))].map((value) => ({ value, label: value })),
      ),
    )
    .bindValue(
      computed(() => {
        const shown = current.get()?.mode;
        return shown ? sizeId(shown) : "";
      }),
    )
    .onChange((id) => {
      const now = current.get()?.mode?.refresh ?? 0;
      const [best] = modes
        .get()
        .filter((each) => sizeId(each) === id)
        .sort((a, b) => Math.abs(a.refresh - now) - Math.abs(b.refresh - now));
      if (best) change({ mode: best });
    });
  const rates = computed(() => {
    const shown = current.get()?.mode;
    const same = modes.get().filter((each) => shown && sizeId(each) === sizeId(shown));
    return [...new Set([shown?.refresh ?? 0, ...same.map((each) => each.refresh)])]
      .filter(Boolean)
      .sort((a, b) => b - a);
  });
  const rate = new Select()
    .w(118)
    .ariaLabel("Refresh rate")
    .bindEnabled(computed(() => usable.get() && rates.get().length > 1))
    .bindEntries(
      computed(() => rates.get().map((value) => ({ value: String(value), label: hertz(value) }))),
    )
    .bindValue(computed(() => String(current.get()?.mode?.refresh ?? "")))
    .onChange((value) => {
      const shown = current.get()?.mode;
      if (shown) change({ mode: { ...shown, refresh: Number(value) } });
    });
  const scale = new Select()
    .w(118)
    .ariaLabel("Scale")
    .tooltip("Ctrl+Alt with + or - changes it for the display under the pointer")
    .bindEnabled(usable)
    .bindEntries(
      computed(() => {
        const monitor = current.get();
        return (monitor ? monitorScales(monitor) : []).map((value) => ({
          value: String(value),
          label: percent(value),
        }));
      }),
    )
    .bindValue(computed(() => String(current.get()?.scale ?? 1)))
    .onChange((value) => {
      change({ scale: Number(value) });
    });
  const rotation = new Select(
    MONITOR_ROTATIONS.map((value) => ({ value: String(value), label: ROTATIONS[value] })),
  )
    .w(118)
    .ariaLabel("Rotation")
    .bindEnabled(computed(() => usable.get() && !current.get()?.cannotTurn))
    .bindValue(computed(() => String(current.get()?.rotation ?? 0)))
    .onChange((value) => {
      const turned = MONITOR_ROTATIONS.find((each) => String(each) === value);
      if (turned !== undefined) change({ rotation: turned });
    });
  const row = (label: string, control: Widget, labelWidth = 74) =>
    new FormRow(label, control, { labelWidth, gap: 8, labelAlign: "left" }).minW(0);
  const pair = (left: Widget, right: Widget) =>
    new Box().flexRow().gap(12).minW(0).children([left, right.flexNone()]);
  const beside = arrangement({
    monitors: lit,
    number,
    picked: current,
    pick(monitor) {
      picked.set(monitor.name);
    },
    place(monitor, at) {
      void attempt(monitor.name, { at });
    },
  });
  const choose = new Box()
    .flexCol()
    .gap(10)
    .minW(0)
    .bindVisible(several)
    .children([
      new Box()
        .minW(0)
        .bindVisible(computed(() => lit.get().length > 1))
        .child(beside),
      row("Display", which),
      on,
      first,
    ]);
  const controlled = computed(() => list.get().length > 0);
  return {
    root: cx.window
      .title("Displays")
      .flexCol()
      .gap(10)
      .p(12)
      .w(460)
      .child(
        // The desktop is a window of another one, or shown on another computer.
        new Text("The desktop does not control this display.").bindVisible(
          computed(() => !controlled.get()),
        ),
      )
      .child(
        new Box()
          .flexCol()
          .gap(10)
          .minW(0)
          .bindVisible(controlled)
          .child(choose)
          .child(
            new Text()
              .bindText(computed(() => current.get()?.label ?? ""))
              .bindVisible(computed(() => !several.get())),
          )
          .child(pair(row("Resolution", mode).grow(), row("Refresh", rate, 58)))
          .child(pair(row("Scale", scale).grow(), row("Rotation", rotation, 58)))
          .child(
            note("This computer's graphics cannot turn the picture.").bindVisible(
              computed(() => current.get()?.cannotTurn === true),
            ),
          )
          .child(screenReaderSwitch(cx.window)),
      ),
  };
}
