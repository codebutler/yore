import { Color } from "../../sdk/std/color.ts";

export const CALENDAR_ROOT = "/Home/Library/Calendar";
export const MINE = "mine";

/** Free/busy may publish only My Calendar: a shared folder has every member's events. */
export function ownCalendarEvents<T extends { calendarId?: string }>(events: readonly T[]): T[] {
  return events.filter((event) => event.calendarId === MINE);
}

/** Preserve a local hide choice when a joined folder receives calendar.json. */
export function reconcileHiddenCalendars(
  hidden: ReadonlySet<string>,
  folders: readonly { id: string; path: string; pending?: boolean }[],
): Set<string> {
  const next = new Set(hidden);
  for (const folder of folders) {
    const pendingId = `pending:${folder.path}`;
    if (!folder.pending && next.delete(pendingId)) next.add(folder.id);
  }
  return next;
}

export interface CalendarInfo {
  v: 1;
  id: string;
  name: string;
  color: string;
}

export function parseCalendarInfo(text: string): CalendarInfo | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return null;
    const info = value as Partial<CalendarInfo>;
    if (
      info.v !== 1 ||
      typeof info.id !== "string" ||
      !info.id ||
      typeof info.name !== "string" ||
      !info.name ||
      typeof info.color !== "string" ||
      !Color.parse(info.color)
    )
      return null;
    return { v: 1, id: info.id, name: info.name, color: info.color };
  } catch {
    return null;
  }
}

export function eventFromText(text: string): (Record<string, unknown> & { id: string }) | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const event = value as Record<string, unknown>;
    return typeof event.id === "string" &&
      event.id &&
      typeof event.dtStart === "number" &&
      typeof event.dtEnd === "number"
      ? (event as Record<string, unknown> & { id: string })
      : null;
  } catch {
    return null;
  }
}

const persistedKeys = new Set([
  "id",
  "title",
  "location",
  "notes",
  "privateNote",
  "showTitleToBuddies",
  "category",
  "allDay",
  "dtStart",
  "dtEnd",
  "recur",
  "exdates",
  "overrides",
  "sequence",
  "organizer",
  "organizerName",
  "attendees",
  "meeting",
  "createdAt",
  "updatedAt",
]);

export function serializeEvent(event: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(event).filter(([key]) => persistedKeys.has(key))),
  );
}

export function fileNameFor(title: string | undefined, id: string, shared: boolean): string {
  const safe =
    String(title || "event")
      .replace(/[/\\:*?"<>|\n\r\t]+/g, " ")
      .trim() || "event";
  return shared ? `${safe} ${id.slice(0, 8)}` : safe;
}

export function filterByCalendars<T extends { calendarId?: string }>(
  events: T[],
  hidden: ReadonlySet<string>,
): T[] {
  return hidden.size ? events.filter((event) => !hidden.has(event.calendarId || MINE)) : events;
}
