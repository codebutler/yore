// Calendar tray icon — shows an attention dot when today has events and reports
// the count via tooltip (v1 parity: legacy/apps/calendar/tray.js). Clicking the
// icon raises the calendar window (pc-os/lifecycle.show). The count refreshes on
// store changes and on a daily tick so the day-rollover at midnight re-badges.
//
// Pure controller (no JSX) — installed once from index.tsx's App() and torn down
// via the returned disposer on window cleanup.
import { addTrayIcon, updateTrayIcon, removeTrayIcon, hasTrayIcon } from "pc-os/tray";
import { now, timeout } from "pc-os/time";
import { show } from "pc-os/lifecycle";
import { onChange, getAllSync, loadAll } from "./store.ts";
import { expandEvents } from "./recurrence.ts";
import { startOfDay, addDays } from "./date-util.ts";

const TRAY_ID = "calendar";

/** Count distinct events occurring today (a recurring series landing on today
 *  counts once, not once per instance — dedupe on the parent series id). */
function countToday(): number {
  const today = new Date(now());
  const start = startOfDay(today).getTime();
  const end = startOfDay(addDays(today, 1)).getTime();
  const seen = new Set<string>();
  for (const inst of expandEvents(getAllSync(), { start, end })) seen.add(inst.parentId);
  return seen.size;
}

async function refresh(): Promise<void> {
  try {
    await loadAll();
    const count = countToday();
    updateTrayIcon(TRAY_ID, {
      attention: count > 0,
      tooltip: count > 0 ? `Calendar — ${count} event${count === 1 ? "" : "s"} today` : "Calendar",
    });
  } catch (e: unknown) {
    console.error("[calendar] tray refresh:", e);
  }
}

/**
 * Register the Calendar tray icon and keep its today-count badge live. Idempotent
 * (a re-mount of the singleton window won't double-register). Returns a disposer
 * that cancels the daily tick + store subscription and removes the icon.
 */
export function installCalendarTray(): () => void {
  if (hasTrayIcon(TRAY_ID)) return () => {};
  addTrayIcon({ id: TRAY_ID, icon: "px-calendar-2", tooltip: "Calendar", onClick: () => { show(); } });
  void refresh();
  const offChange = onChange(() => { void refresh(); });

  // One-shot timer to the next local midnight, re-armed after each fire so the
  // badge flips at the day boundary. (No setTimeout in the compartment — the
  // pc-os/time timeout runs host-side and hands back a cancel fn.)
  let cancelTick: (() => void) | null = null;
  const scheduleDailyTick = (): void => {
    const next = startOfDay(addDays(new Date(now()), 1)).getTime();
    const wait = Math.max(60_000, next - now());
    cancelTick = timeout(wait, () => {
      refresh();
      scheduleDailyTick();
    });
  };
  scheduleDailyTick();

  return () => {
    offChange();
    if (cancelTick) cancelTick();
    removeTrayIcon(TRAY_ID);
  };
}
