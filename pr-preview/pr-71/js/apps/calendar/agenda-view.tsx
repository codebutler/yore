// Agenda view (port of v1 apps/calendar/views/agenda.js) — a flat, date-grouped
// list of events from the focus date forward (90-day window), sorted by start.
// Each row: category swatch + time range + title + optional location; clicking
// a row edits the event. Pure render (today injected) → inert ElementSpec.
import { Box, Text } from "pc-ui";
import type { ElementSpec, StyleObject } from "pc-ui";
import { startOfDay, addDays, sameDay, formatDateLong, formatTimeRange } from "./date-util.ts";
import { categoryColor } from "./categories.ts";
import { expandEvents, type CalendarEvent, type EventInstance } from "./recurrence.ts";

const WINDOW_DAYS = 90;

const ROOT: StyleObject = { flex: "1 1 auto", overflow: "auto", padding: "6px 10px", display: "flex", flexDirection: "column", gap: "2px" };
const EMPTY: StyleObject = { padding: "16px", color: "rgb(var(--c-fg) / 0.55)", textAlign: "center" };
const DAYHEAD: StyleObject = { marginTop: "10px", padding: "4px 0", borderBottom: "1px solid rgb(var(--c-accent) / 0.3)", fontSize: "13px", fontWeight: "bold", color: "rgb(var(--c-fg) / 0.85)" };
const DAYHEAD_FIRST: StyleObject = { ...DAYHEAD, marginTop: "0" };
const DAYHEAD_TODAY: StyleObject = { color: "rgb(var(--c-accent))" };
const ROW: StyleObject = {
  display: "grid",
  gridTemplateColumns: "10px 110px 1fr auto",
  alignItems: "center",
  gap: "6px",
  padding: "3px 4px",
  fontSize: "13px",
  cursor: "var(--cursor-pointer)",
  borderRadius: "2px",
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
};
const SWATCH: StyleObject = { width: "8px", height: "8px", borderRadius: "2px" };
const TIME: StyleObject = { color: "rgb(var(--c-fg) / 0.75)", fontSize: "12px" };
const TITLE: StyleObject = { fontWeight: "bold" };
const LOCATION: StyleObject = { color: "rgb(var(--c-fg) / 0.6)", fontSize: "12px" };

export interface AgendaViewProps {
  focusDate: Date;
  events: CalendarEvent[];
  today: Date;
  onEdit: (event: EventInstance) => void;
}

function row(ev: EventInstance, onEdit: (e: EventInstance) => void): ElementSpec {
  const category = typeof ev.category === "string" ? ev.category : "other";
  const title = typeof ev.title === "string" && ev.title ? ev.title : "(untitled)";
  const location = typeof ev.location === "string" ? ev.location : "";
  return (
    <Box style={ROW} data-cal-agenda-row="" data-cal-category={category} onClick={() => onEdit(ev)}>
      <Box style={{ ...SWATCH, background: categoryColor(category) }} />
      <Text style={TIME}>{formatTimeRange(new Date(ev.dtStart), new Date(ev.dtEnd), ev.allDay === true)}</Text>
      <Text style={TITLE}>{title}</Text>
      <Text style={LOCATION}>{location ? " @ " + location : ""}</Text>
    </Box>
  );
}

/** Render the agenda list for the 90 days from `focusDate` as an inert ElementSpec. */
export function renderAgenda(props: AgendaViewProps): ElementSpec {
  const winStart = startOfDay(props.focusDate).getTime();
  const winEnd = startOfDay(addDays(props.focusDate, WINDOW_DAYS)).getTime();
  const visible = expandEvents(props.events, { start: winStart, end: winEnd }).sort((a, b) => a.dtStart - b.dtStart);

  if (visible.length === 0) {
    return (
      <Box style={ROOT} data-cal-agenda="">
        <Box style={EMPTY}>{"Nothing scheduled in the next " + WINDOW_DAYS + " days."}</Box>
      </Box>
    );
  }

  const children: ElementSpec[] = [];
  let currentKey: string | null = null;
  let firstHead = true;
  for (const ev of visible) {
    const d = new Date(Math.max(ev.dtStart, winStart));
    const key = d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
    if (key !== currentKey) {
      currentKey = key;
      const base = firstHead ? DAYHEAD_FIRST : DAYHEAD;
      firstHead = false;
      children.push(
        <Box style={sameDay(d, props.today) ? { ...base, ...DAYHEAD_TODAY } : base} data-cal-agenda-day="">{formatDateLong(d)}</Box>,
      );
    }
    children.push(row(ev, props.onEdit));
  }
  return <Box style={ROOT} data-cal-agenda="">{children}</Box>;
}
