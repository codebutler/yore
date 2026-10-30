import type { CalendarEventRecord } from "./store.ts";

type Instance = Pick<
  CalendarEventRecord,
  | "calendarId"
  | "readOnly"
  | "allDay"
  | "dtStart"
  | "dtEnd"
  | "attendees"
  | "organizer"
  | "meeting"
  | "title"
  | "showTitleToBuddies"
>;

/** Whether this desktop can announce an instance as its own meeting. */
export function countsAsMeeting(instance: Instance, me: string): boolean {
  if (instance.readOnly) return false;
  if (instance.calendarId && instance.calendarId !== "mine") return false;
  if (instance.allDay || instance.dtEnd <= instance.dtStart) return false;
  if (instance.attendees?.some((person) => person.pubkey === me && person.rsvp === "declined"))
    return false;
  return (
    !!instance.meeting ||
    !!instance.attendees?.some((person) => person.pubkey !== me) ||
    !!(
      instance.organizer &&
      instance.organizer !== me &&
      instance.attendees?.some((person) => person.pubkey === me)
    )
  );
}

export function currentMeeting(
  instances: readonly Instance[],
  at: number,
  me: string,
): { until: number; label: string | null } | null {
  let current: Instance | null = null;
  for (const instance of instances) {
    if (!countsAsMeeting(instance, me) || instance.dtStart > at || instance.dtEnd <= at) continue;
    if (!current || instance.dtStart > current.dtStart) current = instance;
  }
  if (!current) return null;
  return {
    until: current.dtEnd,
    label: current.showTitleToBuddies ? current.title?.trim().slice(0, 80) || null : null,
  };
}

export function nextMeetingBoundary(
  instances: readonly Instance[],
  at: number,
  me: string,
): number | null {
  let next = Infinity;
  for (const instance of instances) {
    if (!countsAsMeeting(instance, me)) continue;
    if (instance.dtStart > at) next = Math.min(next, instance.dtStart);
    if (instance.dtEnd > at) next = Math.min(next, instance.dtEnd);
  }
  return Number.isFinite(next) ? next : null;
}
