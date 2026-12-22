// Calendar's background duties while a program has the calendar open: the
// desktop's awareness of today's events and the current meeting (Butler and
// Buzz read them), and the "starting soon" reminders for Buzz-room meetings.
// The tray icon itself belongs to the program (Calendar's form adds it and
// shows `todayCount()` in its label).
//
// Everything refreshes on store changes (subscribed via onChange) and on a
// daily tick so the day-rollover at midnight updates the count.

import { onChange, getAllSync, getOwnEventsSync, loadAll } from "./store.ts";
import { expandEvents } from "./recurrence.ts";
import { startOfDay, addDays } from "./date.ts";
import { now } from "../../../std/time.ts";
import { setCalendarAwareness, setMeeting, clearMeeting } from "../../../system/awareness.ts";
import { notify, type Notification } from "../../../system/notify.ts";
import { publicIdentity } from "../../../system/identity.ts";
import { nextReminder, reminderTiming } from "./meeting.ts";
import { traceCalendar } from "./debug.ts";
import { currentMeeting, nextMeetingBoundary } from "./busy.ts";
import type { CalendarEventRecord } from "./store.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

export interface CalendarReminders {
  /** Start publishing awareness and arming reminders (once). */
  ensure(): void;
  /** Stop, clearing the meeting awareness and any reminder shown. */
  dispose(): void;
}

export function createCalendarReminders({
  openRoom,
}: {
  openRoom: (event: CalendarEventRecord) => void;
}): CalendarReminders {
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
      () => void armBusy().catch((e: unknown) => console.error("[calendar] busy refresh:", e)),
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
        if (!next.instance.meeting) return;
        const timing = reminderTiming(next.instance, now());
        if (!timing) return;
        reminder?.dismiss();
        const notice = notify(
          `${next.instance.title || "(untitled event)"} ${timing}.`,
          { title: "Calendar", timeout: 0, actions: ["Join", "Later"] },
          (label) => {
            if (reminder === notice) reminder = null;
            if (label === "Join") openRoom(next.instance);
          },
        );
        reminder = notice;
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
        armMeetingReminder();
        void armBusy().catch((e: unknown) => console.error("[calendar] busy refresh:", e));
      })
      .catch((e: unknown) => console.error("[calendar] reminders refresh:", e));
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
      refresh();
      offChange = onChange(() => {
        refresh();
      });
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
    },
  };
}

/** How many distinct events fall on today, and the next one still to start. */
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
    const sourceTitle: unknown = inst.title || "(untitled)";
    nextEvent = {
      title: String(sourceTitle),
      dtStart: t,
    };
  }
  return { count: seen.size, nextEvent };
}
