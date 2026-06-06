// Month view — 7×6 grid (port of v1 apps/calendar/views/month.js). Each cell
// shows the day number + up to MAX_CHIPS category-colored event chips, with a
// "+ K more" overflow. Click a chip → edit; click empty cell space → create on
// that day. Multi-day events occupy every covered day (v1's Phase-1
// simplification; real spanning bars stay deferred in lockstep with v1).
//
// Pure render: returns an inert ElementSpec. `today` is injected (the app owns
// the pinned pc-os/time clock) so this stays free of capability imports.
import { Box, Text } from "pc-ui";
import type { ElementSpec, StyleObject } from "pc-ui";
import { monthGridDays, startOfMonth, addDays, sameDay, formatTime, formatDateLong, WEEKDAY_LABELS } from "./date-util.ts";
import { categoryColor } from "./categories.ts";
import { expandEvents, type CalendarEvent, type EventInstance } from "./recurrence.ts";

const MAX_CHIPS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

const GRID: StyleObject = {
  flex: "1 1 auto",
  display: "grid",
  gridTemplateColumns: "repeat(7, 1fr)",
  gridAutoRows: "1fr",
  gap: "1px",
  background: "rgb(var(--c-accent) / 0.25)",
  minHeight: "0",
  minWidth: "0",
};
const DOW: StyleObject = {
  background: "rgb(var(--c-accent) / 0.1)",
  textAlign: "center",
  fontSize: "12px",
  fontWeight: "bold",
  padding: "3px 0",
};
const CELL: StyleObject = {
  background: "var(--bg-window)",
  padding: "2px 4px 4px",
  minHeight: "0",
  minWidth: "0",
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
  cursor: "var(--cursor-pointer)",
  gap: "2px",
};
const CELL_OUTSIDE: StyleObject = { background: "rgb(var(--c-accent) / 0.04)", color: "rgb(var(--c-fg) / 0.45)" };
const DAYNUM: StyleObject = { fontSize: "13px", fontWeight: "bold", textAlign: "right" };
const DAYNUM_TODAY: StyleObject = {
  background: "rgb(var(--c-accent) / 0.85)",
  color: "rgb(255 255 255)",
  borderRadius: "2px",
  padding: "0 4px",
  alignSelf: "flex-start",
};
const CHIPS: StyleObject = { display: "flex", flexDirection: "column", gap: "2px", minHeight: "0", overflow: "hidden" };
const CHIP: StyleObject = {
  color: "rgb(255 255 255)",
  border: "none",
  textAlign: "left",
  padding: "1px 4px",
  fontSize: "11px",
  lineHeight: "1.3",
  cursor: "var(--cursor-pointer)",
  borderRadius: "2px",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  "&:hover": { filter: "brightness(1.15)" },
};
const MORE: StyleObject = {
  fontSize: "11px",
  color: "rgb(var(--c-fg) / 0.6)",
  cursor: "var(--cursor-pointer)",
  paddingLeft: "2px",
  "&:hover": { color: "rgb(var(--c-fg))" },
};

export interface MonthViewProps {
  focusDate: Date;
  events: CalendarEvent[];
  today: Date;
  onCreate: (day: Date) => void;
  onEdit: (event: EventInstance) => void;
  /** Right-click on a day cell (v1 month.js context menu). */
  onContextMenu?: (day: Date, x: number, y: number) => void;
}

function dayKey(d: Date): string {
  return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
}

// Bucket expanded instances into per-day arrays. A multi-day event lands in every
// day it covers (v1 Phase-1 simplification). Each day's chips sort all-day-first,
// then by start (v1 ordering).
function bucketByDay(events: EventInstance[], days: Date[]): Map<string, EventInstance[]> {
  const out = new Map<string, EventInstance[]>();
  for (const day of days) out.set(dayKey(day), []);
  const minMs = days[0].getTime();
  const maxMs = days[days.length - 1].getTime() + DAY_MS;
  for (const ev of events) {
    if (ev.dtEnd <= minMs) continue;
    if (ev.dtStart >= maxMs) continue;
    const cursor = new Date(Math.max(ev.dtStart, minMs));
    cursor.setHours(0, 0, 0, 0);
    while (cursor.getTime() < ev.dtEnd && cursor.getTime() <= maxMs) {
      out.get(dayKey(cursor))?.push(ev);
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  for (const arr of out.values()) {
    arr.sort((a, b) => {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return a.dtStart - b.dtStart;
    });
  }
  return out;
}

function chipLabel(ev: EventInstance): string {
  const title = typeof ev.title === "string" && ev.title ? ev.title : "(untitled)";
  return ev.allDay ? title : formatTime(new Date(ev.dtStart)) + " " + title;
}

function chip(ev: EventInstance, onEdit: (e: EventInstance) => void): ElementSpec {
  const category = typeof ev.category === "string" ? ev.category : "other";
  const location = typeof ev.location === "string" && ev.location ? ev.location : "";
  const spec = (
    <Box
      style={{ ...CHIP, background: categoryColor(category) }}
      data-cal-chip=""
      data-cal-category={category}
      onClick={(e: MouseEvent) => { e.stopPropagation(); onEdit(ev); }}
    >{chipLabel(ev)}</Box>
  );
  // Hover tooltip (v1 month.js chip.title): the label + " — location".
  spec.host = { ...spec.host, tooltip: { text: chipLabel(ev) + (location ? " — " + location : "") } };
  return spec;
}

function cell(day: Date, focusMonth: number, today: Date, items: EventInstance[], props: MonthViewProps): ElementSpec {
  const outside = day.getMonth() !== focusMonth;
  const isToday = sameDay(day, today);
  const shown = items.slice(0, MAX_CHIPS);
  const overflow = items.length - MAX_CHIPS;
  const spec = (
    <Box
      style={outside ? { ...CELL, ...CELL_OUTSIDE } : CELL}
      data-cal-day={dayKey(day)}
      {...(isToday ? { "data-cal-today": "" } : {})}
      {...(outside ? { "data-cal-outside": "" } : {})}
      onClick={() => props.onCreate(new Date(day))}
      onContextMenu={(e: MouseEvent) => { e.preventDefault(); props.onContextMenu?.(new Date(day), e.clientX, e.clientY); }}
    >
      <Text style={isToday ? { ...DAYNUM, ...DAYNUM_TODAY } : DAYNUM}>{String(day.getDate())}</Text>
      <Box style={CHIPS}>
        {shown.map((ev) => chip(ev, props.onEdit))}
        {overflow > 0 ? (
          <Box style={MORE} onClick={(e: MouseEvent) => { e.stopPropagation(); props.onEdit(items[MAX_CHIPS]); }}>
            {"+ " + overflow + " more"}
          </Box>
        ) : null}
      </Box>
    </Box>
  );
  spec.host = { ...spec.host, tooltip: { text: formatDateLong(day) } }; // v1 cell.title
  return spec;
}

/** Render the month grid for `focusDate` as an inert ElementSpec. */
export function renderMonth(props: MonthViewProps): ElementSpec {
  const days = monthGridDays(props.focusDate);
  const windowStart = days[0].getTime();
  const windowEnd = addDays(days[days.length - 1], 1).getTime();
  const expanded = expandEvents(props.events, { start: windowStart, end: windowEnd });
  const byDay = bucketByDay(expanded, days);
  const focusMonth = startOfMonth(props.focusDate).getMonth();
  return (
    <Box style={GRID} data-cal-month="">
      {WEEKDAY_LABELS.map((lbl) => <Text style={DOW}>{lbl}</Text>)}
      {days.map((day) => cell(day, focusMonth, props.today, byDay.get(dayKey(day)) ?? [], props))}
    </Box>
  );
}
