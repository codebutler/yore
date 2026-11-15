// The small iCalendar subset understood by Calendar. Keep this module pure:
// published snapshots contain only the fields explicitly written below.
import { Color } from "../../sdk/std/color.ts";
import { isRecurRule } from "./invite-protocol.ts";
import type { CalEvent } from "./views/common.ts";

export interface IcsEvent extends CalEvent {
  id: string;
  notes?: string;
  organizer?: string;
}
export interface IcsOptions {
  detail: "full" | "busy";
  notes: boolean;
  horizon: { start: number; end: number };
  ownerPubkey?: string;
}

const stamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
const localDate = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getFullYear())}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
};
const escapeText = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
const unescapeText = (s: string) =>
  s.replace(/\\([nN\\;,])/g, (_m, c: string) => (c.toLowerCase() === "n" ? "\n" : c));
const encoder = new TextEncoder();

function fold(line: string): string {
  const pieces: string[] = [];
  let part = "";
  let bytes = 0;
  for (const point of line) {
    const size = encoder.encode(point).length;
    if (bytes + size > 75) {
      pieces.push(part);
      part = " ";
      bytes = 1;
    }
    part += point;
    bytes += size;
  }
  pieces.push(part);
  return pieces.join("\r\n");
}

// Override payloads can contain legacy foreign values; preserve their original
// String normalization only when full details are requested.
function overrideText(value: unknown): string {
  return String(value);
}

function eventLines(
  event: IcsEvent,
  options: IcsOptions,
  originalStart?: number,
  patch?: Record<string, unknown>,
): string[] {
  const occurrenceStart = originalStart ?? event.dtStart;
  const occurrenceEnd = occurrenceStart + (event.dtEnd - event.dtStart);
  const start = typeof patch?.dtStart === "number" ? patch.dtStart : occurrenceStart;
  const end = typeof patch?.dtEnd === "number" ? patch.dtEnd : occurrenceEnd;
  const title =
    options.detail === "busy" ? "Busy" : overrideText(patch?.title ?? event.title ?? "");
  const location =
    options.detail === "busy" ? "" : overrideText(patch?.location ?? event.location ?? "");
  const datePrefix = event.allDay ? ";VALUE=DATE" : "";
  const dateValue = event.allDay ? localDate : stamp;
  const modified =
    typeof event.updatedAt === "number" && Number.isFinite(event.updatedAt)
      ? event.updatedAt
      : event.dtStart;
  const lines = ["BEGIN:VEVENT", `UID:${escapeText(event.id)}`, `DTSTAMP:${stamp(modified)}`];
  if (originalStart !== undefined)
    lines.push(`RECURRENCE-ID${datePrefix}:${dateValue(originalStart)}`);
  lines.push(
    `DTSTART${datePrefix}:${dateValue(start)}`,
    `DTEND${datePrefix}:${dateValue(end)}`,
    `SUMMARY:${escapeText(title)}`,
  );
  if (location) lines.push(`LOCATION:${escapeText(location)}`);
  if (originalStart === undefined) {
    if (options.detail === "full" && options.notes && event.notes)
      lines.push(`DESCRIPTION:${escapeText(event.notes)}`);
    const recur = event.recur;
    if (isRecurRule(recur) && recur) {
      const parts = [`FREQ=${String(recur.freq)}`];
      if (recur.interval) parts.push(`INTERVAL=${String(recur.interval)}`);
      if (recur.count) parts.push(`COUNT=${String(recur.count)}`);
      if (typeof recur.until === "number") parts.push(`UNTIL=${stamp(recur.until)}`);
      if (Array.isArray(recur.byday)) parts.push(`BYDAY=${recur.byday.join(",")}`);
      if (recur.bymonthday) parts.push(`BYMONTHDAY=${String(recur.bymonthday)}`);
      lines.push(`RRULE:${parts.join(";")}`);
    }
    if (event.exdates?.length)
      lines.push(`EXDATE${datePrefix}:${event.exdates.map(dateValue).join(",")}`);
  }
  lines.push("END:VEVENT");
  return lines;
}

export function serializeCalendar(
  info: { name: string; color: string },
  events: readonly IcsEvent[],
  options: IcsOptions,
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Yore//Calendar//EN",
    `X-WR-CALNAME:${escapeText(info.name)}`,
    `X-YORE-COLOR:${escapeText(info.color)}`,
  ];
  for (const event of events) {
    if (event.organizer && event.organizer !== options.ownerPubkey) continue;
    if (!Number.isFinite(event.dtStart) || !Number.isFinite(event.dtEnd)) continue;
    if (event.recur) {
      const recur = event.recur as { until?: number };
      if (
        event.dtStart >= options.horizon.end ||
        (typeof recur.until === "number" && recur.until < options.horizon.start)
      )
        continue;
    } else if (event.dtEnd <= options.horizon.start || event.dtStart >= options.horizon.end)
      continue;
    lines.push(...eventLines(event, options));
    for (const [original, patch] of Object.entries(event.overrides || {})) {
      if (patch && typeof patch === "object" && Number.isFinite(Number(original)))
        lines.push(
          ...eventLines(event, options, Number(original), patch as Record<string, unknown>),
        );
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

function parseDate(value: string, allDay: boolean): number | null {
  const m = allDay
    ? /^(\d{4})(\d{2})(\d{2})$/.exec(value)
    : /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!m) return null;
  const yearPart = m[1];
  const monthPart = m[2];
  const dayPart = m[3];
  if (yearPart === undefined || monthPart === undefined || dayPart === undefined) return null;
  const year = +yearPart,
    month = +monthPart,
    day = +dayPart;
  const hourPart = allDay ? "0" : m[4];
  const minutePart = allDay ? "0" : m[5];
  const secondPart = allDay ? "0" : m[6];
  if (hourPart === undefined || minutePart === undefined || secondPart === undefined) return null;
  const ms = allDay
    ? new Date(year, month - 1, day).getTime()
    : Date.UTC(year, month - 1, day, +hourPart, +minutePart, +secondPart);
  const d = new Date(ms);
  const valid = allDay
    ? d.getFullYear() === year && d.getMonth() + 1 === month && d.getDate() === day
    : d.getUTCFullYear() === year &&
      d.getUTCMonth() + 1 === month &&
      d.getUTCDate() === day &&
      d.getUTCHours() === +hourPart &&
      d.getUTCMinutes() === +minutePart &&
      d.getUTCSeconds() === +secondPart;
  return valid ? ms : null;
}

function parseRule(value: string): Record<string, unknown> | null {
  const result: Record<string, unknown> = {};
  for (const field of value.split(";")) {
    const [key, raw] = field.split("=", 2);
    if (!raw) return null;
    if (key === "FREQ") result.freq = raw;
    else if (key === "INTERVAL" || key === "COUNT" || key === "BYMONTHDAY")
      result[key.toLowerCase()] = Number(raw);
    else if (key === "UNTIL") result.until = parseDate(raw, false);
    else if (key === "BYDAY") result.byday = raw.split(",");
    else return null;
  }
  return isRecurRule(result) ? result : null;
}

export function parseCalendar(
  input: string,
): { name: string; color: string; events: IcsEvent[] } | null {
  try {
    if (
      encoder.encode(input).length > 1024 * 1024 ||
      !input.includes("BEGIN:VCALENDAR") ||
      !input.includes("END:VCALENDAR")
    )
      return null;
    const lines = input.replace(/(?:\r\n|\n)[ \t]/g, "").split(/\r\n|\n/);
    type ParsedEvent = IcsEvent & { overrides: Record<string, unknown> };
    const events: ParsedEvent[] = [];
    const overrides: Array<{ uid: string; original: number; event: ParsedEvent }> = [];
    let current: Partial<Record<string, { value: string; allDay: boolean }>> | null = null;
    let name = "Subscribed Calendar",
      color = "share";
    for (const line of lines) {
      if (line === "BEGIN:VEVENT") {
        current = {};
        continue;
      }
      if (line === "END:VEVENT") {
        if (!current) continue;
        const uid = unescapeText(current.UID?.value || "");
        const startProperty = current.DTSTART;
        const start = startProperty && parseDate(startProperty.value, startProperty.allDay);
        if (uid && start !== null && start !== undefined && uid.length <= 240) {
          if (!startProperty) throw new Error("Calendar event start disappeared while parsing");
          const allDay = startProperty.allDay;
          const end = current.DTEND ? parseDate(current.DTEND.value, current.DTEND.allDay) : null;
          const nextDay = new Date(start);
          nextDay.setDate(nextDay.getDate() + 1);
          const event: ParsedEvent = {
            id: uid,
            dtStart: start,
            dtEnd: end ?? (allDay ? nextDay.getTime() : start + 3600000),
            allDay,
            title: unescapeText(current.SUMMARY?.value || "").slice(0, 120),
            location: unescapeText(current.LOCATION?.value || "").slice(0, 200),
            notes: unescapeText(current.DESCRIPTION?.value || "").slice(0, 2000),
            recur: current.RRULE ? parseRule(current.RRULE.value) : null,
            exdates:
              current.EXDATE?.value
                .split(",")
                .map((x) => parseDate(x, allDay))
                .filter((x): x is number => x !== null) || [],
            overrides: {},
          };
          const recurrenceId = current["RECURRENCE-ID"];
          const original = recurrenceId ? parseDate(recurrenceId.value, allDay) : null;
          if (original !== null) overrides.push({ uid, original, event });
          else events.push(event);
          if (events.length + overrides.length > 2000) return null;
        }
        current = null;
        continue;
      }
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const key = line.slice(0, colon);
      const value = line.slice(colon + 1);
      if (current) {
        const prop = key.split(";")[0];
        if (prop === undefined) continue;
        if (!(prop in current)) current[prop] = { value, allDay: key.includes(";VALUE=DATE") };
      } else if (key === "X-WR-CALNAME") name = unescapeText(value).slice(0, 60);
      else if (key === "X-YORE-COLOR")
        color = Color.parse(unescapeText(value)) ? unescapeText(value) : "share";
    }
    if (current) return null;
    for (const override of overrides) {
      const parent = events.find((e) => e.id === override.uid);
      if (parent) {
        parent.overrides ??= {};
        parent.overrides[String(override.original)] = {
          dtStart: override.event.dtStart,
          dtEnd: override.event.dtEnd,
          title: override.event.title,
          location: override.event.location,
        };
      }
    }
    return { name, color, events };
  } catch {
    return null;
  }
}
