// Calendar tray icon — shows an attention dot when today has events
// and reports the count via tooltip. Installed on first `show()` (like
// Mail), so booting doesn't pay the cost of scanning /Home/Library/Calendar
// when the user has never opened the calendar.
//
// Count refreshes on store changes (subscribed via onChange) and on a
// daily tick so the day-rollover at midnight updates the badge.
//
// The tray belongs to one app instance: create() makes it and onQuit disposes
// it, so relaunching after a quit or killApp puts the icon back.

import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  onClick as onTrayClick,
} from "../../sdk/system/tray.ts";
import { onChange, getAllSync, getOwnEventsSync, loadAll } from "./store.ts";
import { expandEvents } from "./recurrence.ts";
import { startOfDay, addDays } from "./util/date.ts";
import { now } from "../../sdk/std/time.ts";
import { setCalendarAwareness, setMeeting, clearMeeting } from "../../sdk/system/awareness.ts";
import { notify, type Notification } from "../../sdk/system/notify.ts";
import { buddies } from "../../sdk/system/presence.ts";
import { publicIdentity } from "../../sdk/system/identity.ts";
import { insideText, nextReminder, peopleInside, reminderTiming } from "./meeting.ts";
import { traceCalendar } from "./debug.ts";
import { currentMeeting, nextMeetingBoundary } from "./busy.ts";
import type { CalendarEventRecord } from "./store.ts";

export interface CalendarTray {
  /** Put the icon in the tray and start counting (once per instance). */
  ensure(): void;
  /** Take the icon out and stop counting. */
  dispose(): void;
}

export function createCalendarTray({
  onClick,
  openRoom,
}: {
  onClick: () => void;
  openRoom: (event: CalendarEventRecord) => void;
}): CalendarTray {
  let installed = false;
  let offChange: (() => void) | null = null;
  let dailyTimer: ReturnType<typeof setTimeout> | null = null;
  let meetingTimer: ReturnType<typeof setTimeout> | null = null;
  let busyTimer: ReturnType<typeof setTimeout> | null = null;
  let busyGeneration = 0;
  let reminder: Notification | null = null;
  const fired = new Set<string>();

  async function armBusy(): Promise<void> {
    const generation = ++busyGeneration;
    traceCalendar("busy check", generation);
    if (busyTimer) clearTimeout(busyTimer);
    busyTimer = null;
    const at = now();
    const instances = expandEvents(getOwnEventsSync(), {
      start: at - 24 * 60 * 60_000,
      end: at + 24 * 60 * 60_000,
    }) as CalendarEventRecord[];
    const me = await publicIdentity();
    if (!installed || generation !== busyGeneration) {
      traceCalendar("busy superseded", generation, busyGeneration, installed);
      return;
    }
    const current = currentMeeting(instances, at, me.pubkey);
    if (current) {
      setMeeting(current);
      traceCalendar("busy set", current.until, current.label);
    } else {
      clearMeeting();
      traceCalendar("busy cleared");
    }
    const boundary = nextMeetingBoundary(instances, at, me.pubkey);
    const delay = Math.max(1000, Math.min(60 * 60_000, (boundary ?? at + 60 * 60_000) - now()));
    busyTimer = setTimeout(
      () => void armBusy().catch((e) => console.error("[calendar] busy refresh:", e)),
      delay,
    );
  }

  function armMeetingReminder() {
    if (meetingTimer) clearTimeout(meetingTimer);
    meetingTimer = null;
    const at = now();
    const instances = expandEvents(getAllSync(), {
      start: at - 60 * 60_000,
      end: at + 24 * 60 * 60_000,
    }) as CalendarEventRecord[];
    const next = nextReminder(instances, at, fired);
    if (!next) {
      traceCalendar("reminder skipped", "none due");
      return;
    }
    traceCalendar("reminder armed", next.key, next.at);
    meetingTimer = setTimeout(
      () => {
        meetingTimer = null;
        if (!installed) return;
        fired.add(next.key);
        traceCalendar("reminder fired", next.key, next.at);
        void publicIdentity()
          .then((me) => {
            if (!installed) return;
            const meeting = next.instance.meeting;
            if (!meeting) return;
            const timing = reminderTiming(next.instance, now());
            if (!timing) return;
            const names = peopleInside(buddies.get(), meeting.room, me.pubkey);
            reminder?.dismiss();
            const notice = notify(
              `${next.instance.title || "(untitled event)"} ${timing}. ${insideText(names)}.`,
              { title: "Calendar", timeout: 0, actions: ["Join", "Later"] },
              (label) => {
                if (reminder === notice) reminder = null;
                if (label === "Join") openRoom(next.instance);
              },
            );
            reminder = notice;
          })
          .catch((error: unknown) => console.error("[calendar] meeting reminder failed:", error));
        armMeetingReminder();
      },
      Math.max(0, next.at - now()),
    );
  }

  function refresh() {
    if (meetingTimer) clearTimeout(meetingTimer);
    meetingTimer = null;
    loadAll()
      .then(() => {
        if (!installed) return;
        const { count, nextEvent } = summarizeUpcoming();
        setCalendarAwareness({ eventsToday: count, nextEvent });
        updateTray("calendar", {
          attention: count > 0,
          label:
            count > 0 ? `Calendar — ${count} event${count === 1 ? "" : "s"} today` : "Calendar",
        });
        armMeetingReminder();
        void armBusy().catch((e) => console.error("[calendar] busy refresh:", e));
      })
      .catch((e) => console.error("[calendar] tray refresh:", e));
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

  return {
    ensure() {
      if (installed) return;
      installed = true;
      addTray({ id: "calendar", label: "Calendar", icon: "px-calendar-2" });
      onTrayClick("calendar", onClick);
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
      if (meetingTimer) clearTimeout(meetingTimer);
      meetingTimer = null;
      if (busyTimer) clearTimeout(busyTimer);
      busyTimer = null;
      busyGeneration++;
      clearMeeting();
      traceCalendar("busy cleared", "disposed");
      reminder?.dismiss();
      reminder = null;
      removeTray("calendar");
    },
  };
}

function summarizeUpcoming() {
  const today = new Date(now());
  const start = startOfDay(today).getTime();
  const end = startOfDay(addDays(today, 1)).getTime();
  const instances = expandEvents(getAllSync(), { start, end });
  // Count distinct events (don't double-count multiple instances of the
  // same recurring event landing on today — RRULE plus a one-off rule
  // shouldn't both contribute).
  const seen = new Set();
  for (const inst of instances) seen.add(inst.parentId || inst.id);

  // Next upcoming instance today (Butler derives minutes-until at tip time).
  // Use the era-pinned clock so dtStart (also authored via now()) compares.
  const from = today.getTime();
  let nextEvent: { title: string; dtStart: number } | null = null;
  let bestStart = Infinity;
  for (const inst of instances) {
    const t = inst.dtStart;
    if (t < from) continue;
    if (t >= bestStart) continue;
    bestStart = t;
    nextEvent = {
      title: String(inst.title || "(untitled)"),
      dtStart: t,
    };
  }
  return { count: seen.size, nextEvent };
}
