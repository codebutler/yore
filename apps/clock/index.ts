// Clock — analog face + digital readout + month calendar (sdk/gui toolkit).
// Lifecycle-only; all UI lives in view.ts.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildClockView, type ClockView } from "./view.ts";
import { now } from "../../sdk/std/time.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<ClockView>(
    context,
    {
      app: "clock",
      title: "Clock",
      singleton: true,
      minimized: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      utility: true,
      width: 240,
      height: 420,
      minWidth: 240,
      minHeight: 340,
    },
    (window) => buildClockView(window),
    {
      // Every show resets the calendar to the current month (classic show()).
      onShow: (view) => view.resync(),
      onQuit: (view) => view.dispose(),
    },
  );

  // Scripting verb (manifest `verbs:` — docs/cross-app-scripting.md).
  // Named currentTime so it doesn't shadow the imported now() helper;
  // the manifest maps the public `now` verb here via jsMethod.
  function currentTime() {
    const d = now();
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      iso:
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
        `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
      weekday: d.getDay(),
    };
  }

  return { ...app, currentTime };
}
