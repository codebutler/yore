// Week / Day timeline (port of v1 apps/calendar/views/week.js renderTimeline).
// A 7-column (week) or 1-column (day) hourly grid: timed events are absolutely
// positioned blocks, all-day events sit in a header strip, a red now-marker
// shows the current time. Clicking empty column space creates an event at the
// clicked hour; clicking a block edits it. Pure render (today injected) — the
// click-to-hour reads each column's rect via a captured BoxHandle.
import { Box, Text } from "pc-ui";
import type { ElementSpec, StyleObject, BoxHandle } from "pc-ui";
import { startOfWeek, startOfDay, addDays, sameDay, WEEKDAY_LABELS, formatDateShort, formatTime } from "./date-util.ts";
import { categoryColor } from "./categories.ts";
import { expandEvents, type CalendarEvent, type EventInstance } from "./recurrence.ts";

const HOUR_PX = 30;
const HOURS = 24;
const DAY_MS = 24 * 60 * 60 * 1000;
const GUTTER = "56px";

const ROOT: StyleObject = { flex: "1 1 auto", display: "flex", flexDirection: "column", minHeight: "0", minWidth: "0", width: "100%" };
const HEADER_BG: StyleObject = { background: "rgb(var(--c-accent) / 0.06)", borderBottom: "1px solid rgb(var(--c-accent) / 0.3)" };
const GUTTER_CELL: StyleObject = { borderRight: "1px solid rgb(var(--c-accent) / 0.2)", fontSize: "11px", color: "rgb(var(--c-fg) / 0.6)", padding: "2px 4px", textAlign: "right", display: "flex", alignItems: "center", justifyContent: "flex-end" };
const DAYHEAD: StyleObject = { padding: "4px 6px", textAlign: "center", borderRight: "1px solid rgb(var(--c-accent) / 0.15)", display: "flex", flexDirection: "column", gap: "1px", fontSize: "12px" };
const DAYHEAD_TODAY: StyleObject = { background: "rgb(var(--c-accent) / 0.18)", fontWeight: "bold" };
const DOW: StyleObject = { fontWeight: "bold" };
const DATE_LBL: StyleObject = { fontSize: "11px", color: "rgb(var(--c-fg) / 0.7)" };
const ALLDAY_CELL: StyleObject = { borderRight: "1px solid rgb(var(--c-accent) / 0.15)", padding: "2px", display: "flex", flexDirection: "column", gap: "2px" };
const ALLDAY_CHIP: StyleObject = { color: "rgb(255 255 255)", border: "none", textAlign: "left", padding: "1px 4px", fontSize: "11px", cursor: "var(--cursor-pointer)", borderRadius: "2px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
const BODY: StyleObject = { flex: "1 1 auto", overflow: "auto", position: "relative", display: "grid", gridTemplateColumns: GUTTER + " 1fr" };
const GUTTER_COL: StyleObject = { position: "relative", borderRight: "1px solid rgb(var(--c-accent) / 0.2)", background: "rgb(var(--c-accent) / 0.03)" };
const HOUR_LABEL: StyleObject = { position: "absolute", right: "4px", fontSize: "11px", color: "rgb(var(--c-fg) / 0.55)", transform: "translateY(-50%)" };
const HOUR_RULE = `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX - 1}px, rgb(var(--c-accent) / 0.18) ${HOUR_PX - 1}px ${HOUR_PX}px)`;
const COL: StyleObject = { position: "relative", borderRight: "1px solid rgb(var(--c-accent) / 0.12)", backgroundImage: HOUR_RULE, cursor: "var(--cursor-pointer)" };
const EVENT: StyleObject = { position: "absolute", left: "2px", right: "2px", color: "rgb(255 255 255)", border: "1px solid rgb(0 0 0 / 0.18)", borderRadius: "2px", fontSize: "11px", lineHeight: "1.2", padding: "2px 4px", textAlign: "left", cursor: "var(--cursor-pointer)", display: "flex", flexDirection: "column", gap: "1px", overflow: "hidden", "&:hover": { filter: "brightness(1.15)" } };
const EVENT_TIME: StyleObject = { fontSize: "10px", opacity: "0.85" };
const EVENT_TITLE: StyleObject = { fontWeight: "bold" };
const NOW: StyleObject = { position: "absolute", left: GUTTER, right: "0", height: "1px", background: "rgb(201 58 58)", pointerEvents: "none", zIndex: "2", boxShadow: "0 0 4px rgb(201 58 58 / 0.6)" };

export interface TimelineViewProps {
  focusDate: Date;
  events: CalendarEvent[];
  today: Date;
  cols: number; // 7 = week, 1 = day
  onCreate: (when: Date) => void;
  onEdit: (event: EventInstance) => void;
  /** Right-click on a column at a given hour (v1 week.js context menu). */
  onContextMenu?: (day: Date, hour: number, x: number, y: number) => void;
}

function eventCoversDay(ev: EventInstance, day: Date): boolean {
  const dayStart = startOfDay(day).getTime();
  return ev.dtStart < dayStart + DAY_MS && ev.dtEnd > dayStart;
}

function hourLabel(h: number): string {
  if (h === 0) return "12 AM";
  if (h === 12) return "12 PM";
  return h < 12 ? h + " AM" : (h - 12) + " PM";
}

function title(ev: EventInstance): string {
  return typeof ev.title === "string" && ev.title ? ev.title : "(untitled)";
}

function timedBlock(ev: EventInstance, day: Date, onEdit: (e: EventInstance) => void): ElementSpec {
  const dayStart = startOfDay(day).getTime();
  const startInDay = Math.max(ev.dtStart, dayStart);
  const endInDay = Math.min(ev.dtEnd, dayStart + DAY_MS);
  const topMin = (startInDay - dayStart) / 60_000;
  const heightMin = Math.max(15, (endInDay - startInDay) / 60_000);
  const category = typeof ev.category === "string" ? ev.category : "other";
  const spec = (
    <Box
      style={{ ...EVENT, background: categoryColor(category), top: (topMin / 60) * HOUR_PX + "px", height: (heightMin / 60) * HOUR_PX + "px" }}
      data-cal-tl-event=""
      data-cal-category={category}
      onClick={(e: MouseEvent) => { e.stopPropagation(); onEdit(ev); }}
    >
      <Text style={EVENT_TIME}>{formatTime(new Date(ev.dtStart))}</Text>
      <Text style={EVENT_TITLE}>{title(ev)}</Text>
    </Box>
  );
  // Hover tooltip (v1 week.js block.title): "title\nstart – end".
  spec.host = { ...spec.host, tooltip: { text: title(ev) + "\n" + formatTime(new Date(ev.dtStart)) + " – " + formatTime(new Date(ev.dtEnd)) } };
  return spec;
}

/** Render the week (cols 7) or day (cols 1) timeline as an inert ElementSpec. */
export function renderTimeline(props: TimelineViewProps): ElementSpec {
  const cols = props.cols;
  const start = cols === 7 ? startOfWeek(props.focusDate) : startOfDay(props.focusDate);
  const days: Date[] = [];
  for (let i = 0; i < cols; i++) days.push(addDays(start, i));
  const winStart = start.getTime();
  const winEnd = addDays(start, cols).getTime();
  const events = expandEvents(props.events, { start: winStart, end: winEnd });
  const headerCols = GUTTER + " repeat(" + cols + ", 1fr)";
  const colHandles: (BoxHandle | null)[] = days.map(() => null);

  const anyAllDay = events.some((ev) => ev.allDay === true && days.some((d) => eventCoversDay(ev, d)));
  const todayVisible = days.some((d) => sameDay(d, props.today));
  const nowMinutes = props.today.getHours() * 60 + props.today.getMinutes();

  const hourAt = (i: number, clientY: number): number => {
    const rect = colHandles[i]?.getBoundingClientRect();
    const y = rect ? clientY - rect.top : 0;
    return Math.max(0, Math.min(23, Math.floor(y / HOUR_PX)));
  };
  const colClick = (i: number, day: Date, e: MouseEvent): void => {
    const when = new Date(day);
    when.setHours(hourAt(i, e.clientY), 0, 0, 0);
    props.onCreate(when);
  };

  return (
    <Box style={ROOT} data-cal-timeline="">
      <Box style={{ ...HEADER_BG, display: "grid", gridTemplateColumns: headerCols }}>
        <Box style={GUTTER_CELL} />
        {days.map((day) => (
          <Box style={sameDay(day, props.today) ? { ...DAYHEAD, ...DAYHEAD_TODAY } : DAYHEAD}>
            <Text style={DOW}>{WEEKDAY_LABELS[day.getDay()]}</Text>
            <Text style={DATE_LBL}>{formatDateShort(day)}</Text>
          </Box>
        ))}
      </Box>
      {anyAllDay ? (
        <Box style={{ ...HEADER_BG, display: "grid", gridTemplateColumns: headerCols }}>
          <Box style={GUTTER_CELL}>all-day</Box>
          {days.map((day) => (
            <Box style={ALLDAY_CELL}>
              {events.filter((ev) => ev.allDay === true && eventCoversDay(ev, day)).map((ev) => (
                <Box style={{ ...ALLDAY_CHIP, background: categoryColor(typeof ev.category === "string" ? ev.category : "other") }} data-cal-tl-allday="" onClick={(e: MouseEvent) => { e.stopPropagation(); props.onEdit(ev); }}>{title(ev)}</Box>
              ))}
            </Box>
          ))}
        </Box>
      ) : null}
      <Box style={BODY}>
        <Box style={{ ...GUTTER_COL, height: HOURS * HOUR_PX + "px" }}>
          {Array.from({ length: HOURS }, (_unused, h) => (
            <Text style={{ ...HOUR_LABEL, top: h * HOUR_PX + "px" }}>{hourLabel(h)}</Text>
          ))}
        </Box>
        <Box style={{ position: "relative", display: "grid", gridTemplateColumns: "repeat(" + cols + ", 1fr)", height: HOURS * HOUR_PX + "px" }}>
          {days.map((day, i) => (
            <Box
              style={sameDay(day, props.today) ? { ...COL, backgroundColor: "rgb(var(--c-accent) / 0.04)" } : COL}
              data-cal-tl-col=""
              controllerRef={(h: BoxHandle) => { colHandles[i] = h; }}
              onClick={(e: MouseEvent) => colClick(i, day, e)}
              onContextMenu={(e: MouseEvent) => { e.preventDefault(); props.onContextMenu?.(new Date(day), hourAt(i, e.clientY), e.clientX, e.clientY); }}
            >
              {events.filter((ev) => ev.allDay !== true && eventCoversDay(ev, day)).map((ev) => timedBlock(ev, day, props.onEdit))}
            </Box>
          ))}
          {todayVisible ? <Box style={{ ...NOW, left: "0", top: (nowMinutes / 60) * HOUR_PX + "px" }} data-cal-tl-now="" /> : null}
        </Box>
      </Box>
    </Box>
  );
}
