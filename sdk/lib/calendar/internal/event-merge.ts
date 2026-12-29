// An event's file may have been changed by another program since this one read
// it (Mail answers an invitation while Calendar is open). What this program
// changed is laid over the file as it is now, field by field, so neither
// change is lost.

import type { Attendee, CalendarEventRecord } from "./store.ts";

/** When an event is: these change together, or it could end before it starts. */
const TIMES: readonly string[] = ["dtStart", "dtEnd", "allDay", "recur", "exdates", "overrides"];
const SPAN: readonly string[] = ["dtStart", "dtEnd", "allDay"];
/** What a revision of the organizer's does not say. */
const OWN: readonly string[] = ["attendees", "privateNote", "showTitleToBuddies"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The attendees of `current` with what turned `read` into `changed`: those
 *  added, taken off, or changed (an answer). One taken off since stays off. */
function mergeAttendees(
  read: readonly Attendee[],
  changed: readonly Attendee[],
  current: readonly Attendee[],
): Attendee[] {
  const by = (list: readonly Attendee[]) => new Map(list.map((each) => [each.pubkey, each]));
  const before = by(read);
  const after = by(changed);
  const merged = by(current);
  for (const key of before.keys()) if (!after.has(key)) merged.delete(key);
  for (const [key, each] of after)
    if (!same(before.get(key), each) && (merged.has(key) || !before.has(key)))
      merged.set(key, each);
  return [...merged.values()];
}

/** `partial`, made for the event as `read`, as a change to it as it is now
 *  (`current`): a field it left as it was read stays as it is now. An event's
 *  times are one thing, and so is a new revision of the organizer's. */
export function rebaseEventChange(
  read: CalendarEventRecord,
  partial: Partial<CalendarEventRecord>,
  current: CalendarEventRecord,
): Partial<CalendarEventRecord> {
  if (same(read, current)) return partial;
  const differs = (key: string) => key in partial && !same(partial[key], read[key]);
  const revision = partial.sequence !== undefined && differs("sequence");
  const times = TIMES.some(differs);
  const change: Record<string, unknown> = {};
  // A new end alone is an end for the start that was read.
  if (SPAN.some(differs)) for (const key of SPAN) change[key] = read[key];
  for (const [key, value] of Object.entries(partial)) {
    const whole = (revision && !OWN.includes(key)) || (times && TIMES.includes(key));
    if (!whole && !differs(key)) continue;
    change[key] =
      key === "attendees"
        ? mergeAttendees(read.attendees ?? [], partial.attendees ?? [], current.attendees ?? [])
        : value;
  }
  return change;
}
