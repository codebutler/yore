// Calendar tray icon — shows an attention dot when today has events
// and reports the count via tooltip. Installed on first `show()` (like
// Mail), so booting doesn't pay the cost of scanning /Home/Library/Calendar
// when the user has never opened the calendar.
//
// Count refreshes on store changes (subscribed via onChange) and on a
// daily tick so the day-rollover at midnight updates the badge.

import { add as addTray, update as updateTray } from "../../taskbar/tray.js";
import { onChange, getAllSync, loadAll } from "./store.ts";
import { expandEvents } from "./recurrence.ts";
import { startOfDay, addDays } from "./util/date.ts";
import { now } from "../../time.js";

let registered = false;
let dailyTimer: number | null = null;

/** @param {{ onClick?: () => void }} [opts] */
export function ensureTray({ onClick }: { onClick?: () => void; } = {}) {
  if (registered) return;
  registered = true;
  addTray({
    id: "calendar",
    label: "Calendar",
    icon: "px-calendar-2",
    onClick: onClick || (() => {}),
  });
  refresh();
  onChange(() => refresh());
  scheduleDailyTick();
}

function refresh() {
  loadAll()
    .then(() => {
      const count = countToday();
      updateTray("calendar", {
        attention: count > 0,
        label: count > 0 ? `Calendar — ${count} event${count === 1 ? "" : "s"} today` : "Calendar",
      });
    })
    .catch((e) => console.error("[calendar] tray refresh:", e));
}

function countToday() {
  const today = now();
  const start = startOfDay(today).getTime();
  const end = startOfDay(addDays(today, 1)).getTime();
  const instances = expandEvents(getAllSync(), { start, end });
  // Count distinct events (don't double-count multiple instances of the
  // same recurring event landing on today — RRULE plus a one-off rule
  // shouldn't both contribute).
  const seen = new Set();
  for (const inst of instances) seen.add(inst.parentId || inst.id);
  return seen.size;
}

// Set a one-shot timer for the next local-midnight so the badge flips
// when the calendar day changes. After firing, scheduleDailyTick is
// recursive so it keeps a single ~24h timer alive over time.
function scheduleDailyTick() {
  if (dailyTimer) clearTimeout(dailyTimer);
  const next = startOfDay(addDays(new Date(), 1));
  const wait = Math.max(60_000, next.getTime() - Date.now());
  dailyTimer = setTimeout(() => {
    dailyTimer = null;
    refresh();
    scheduleDailyTick();
  }, wait);
}
