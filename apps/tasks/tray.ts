// Tasks tray icon — shows an attention dot when active tasks are due today
// or overdue, and reports counts via the tooltip. Installed on first
// `show()` (like Calendar/Mail) so booting doesn't scan the store until the
// user has opened Tasks at least once.
//
// Counts refresh on store changes (onChange) and on a daily tick so the
// midnight day-rollover flips due-today → overdue.
//
// The tray belongs to one app instance: create() makes it and onQuit disposes
// it, so relaunching after a quit or killApp puts the icon back.

import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  onClick as onTrayClick,
} from "../../sdk/system/tray.ts";
import { onChange, getAllSync, loadAll } from "./store.ts";
import { isDue, toDateStr, addDays } from "./dates.ts";
import { now } from "../../sdk/std/time.ts";
import { setTasksDueToday } from "../../sdk/system/awareness.ts";

export interface TasksTray {
  /** Put the icon in the tray and start counting (once per instance). */
  ensure(): void;
  /** Take the icon out and stop counting. */
  dispose(): void;
}

export function createTasksTray({ onClick }: { onClick: () => void }): TasksTray {
  let installed = false;
  let offChange: (() => void) | null = null;
  let dailyTimer: ReturnType<typeof setTimeout> | null = null;

  function refresh(): void {
    loadAll()
      .then(() => {
        if (!installed) return;
        const today = toDateStr(new Date(now()));
        const active = getAllSync().filter((t) => !t.done);
        const due = active.filter((t) => isDue(t.due, today)).length;
        const remaining = active.length;
        setTasksDueToday(due);
        updateTray("tasks", {
          attention: due > 0,
          label:
            due > 0 ? `Tasks — ${due} due` : remaining > 0 ? `Tasks — ${remaining} to do` : "Tasks",
        });
      })
      .catch((e) => console.error("[tasks] tray refresh:", e));
  }

  // One-shot timer for the next local midnight so the badge flips at the
  // day rollover. Recursive so a single ~24h timer stays alive over time.
  function scheduleDailyTick(): void {
    if (dailyTimer) clearTimeout(dailyTimer);
    const next = addDays(new Date(), 1);
    next.setHours(0, 0, 0, 0);
    const wait = Math.max(60_000, next.getTime() - Date.now());
    dailyTimer = setTimeout(() => {
      dailyTimer = null;
      refresh();
      scheduleDailyTick();
    }, wait);
  }

  return {
    ensure() {
      if (installed) return;
      installed = true;
      addTray({ id: "tasks", label: "Tasks", icon: "px-list-box" });
      onTrayClick("tasks", onClick);
      refresh();
      offChange = onChange(() => refresh());
      scheduleDailyTick();
    },
    dispose() {
      if (!installed) return;
      installed = false;
      offChange?.();
      offChange = null;
      if (dailyTimer) clearTimeout(dailyTimer);
      dailyTimer = null;
      removeTray("tasks");
    },
  };
}
