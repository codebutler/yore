import { shownName } from "../../../std/shown-name.ts";
import { Color } from "../../../std/color.ts";
import { appDataFolder } from "../../../system/files.ts";

/** Where the calendars live: Calendar's data folder. */
export function calendarRoot(): string {
  return appDataFolder("calendar");
}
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
  subscription?: { source: string; host: string; fetchedAt: number; error?: string };
}

export function isSubscription(value: unknown): value is NonNullable<CalendarInfo["subscription"]> {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  const source = typeof item.source === "string" ? item.source : "";
  const match = /^\/Neighbors\/[^/]+\/.+\.ics$/i.test(source);
  return (
    match &&
    typeof item.host === "string" &&
    item.host === source.split("/")[2] &&
    typeof item.fetchedAt === "number" &&
    Number.isFinite(item.fetchedAt) &&
    (item.error === undefined || typeof item.error === "string")
  );
}

export function assertWritableCalendar(info: Pick<CalendarInfo, "subscription">): void {
  if (info.subscription) throw new Error("Subscribed calendars are read-only");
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
    return {
      v: 1,
      id: info.id,
      // Whoever shares the calendar can write it.
      name: shownName(info.name, 200) || "Calendar",
      color: info.color,
      ...(isSubscription(info.subscription) ? { subscription: info.subscription } : {}),
    };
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

export function fileNameFor(title: unknown, id: string, shared: boolean): string {
  const importedTitle: unknown = title || "event";
  const safe =
    String(importedTitle)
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
