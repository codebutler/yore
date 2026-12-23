// An event's file may have been changed by another program since this one read
// it (Mail answers an invitation while Calendar is open). What this program
// changed is laid over the file as it is now, field by field, so neither
// change is lost.

import type { Attendee, CalendarEventRecord } from "./store.ts";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The attendees of `current` with what turned `read` into `changed`: those
 *  added, taken off, or changed (an answer). */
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
  for (const [key, each] of after) if (!same(before.get(key), each)) merged.set(key, each);
  return [...merged.values()];
}

/** `partial`, made for the event as `read`, as a change to it as it is now
 *  (`current`): a field it left as it was read stays as it is now. */
export function rebaseEventChange(
  read: CalendarEventRecord,
  partial: Partial<CalendarEventRecord>,
  current: CalendarEventRecord,
): Partial<CalendarEventRecord> {
  if (same(read, current)) return partial;
  const change: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(partial)) {
    if (same(value, read[key])) continue;
    change[key] =
      key === "attendees"
        ? mergeAttendees(read.attendees ?? [], partial.attendees ?? [], current.attendees ?? [])
        : value;
  }
  return change;
}
