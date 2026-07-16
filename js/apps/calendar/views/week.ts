// Week/day timeline view — a 7- (or 1-) column hourly grid built as toolkit
// widgets. Timed events are absolutely positioned blocks; all-day events sit
// in a header strip above the timeline. Clicking empty space in a column
// creates an event starting at the rounded-down hour for that slot.
//
// buildTimelineView is shared between week (cols=7) and day (cols=1, see
// day.ts) — same contract as month.ts: a pure builder returning a fresh
// widget tree per render, no DOM lifecycle of its own.

import { Box, accent, fg, type Widget, type ClickInfo } from "../../../../sdk/gui/toolkit.ts";
import {
  startOfWeek,
  addDays,
  sameDay,
  startOfDay,
  WEEKDAY_LABELS,
  formatDateShort,
  formatDateLong,
  formatTime,
} from "../util/date.ts";
import { categoryColor } from "../categories.ts";
import { expandEvents } from "../recurrence.ts";
import { openContextMenu } from "../../../../sdk/gui/menu.ts";
import { now } from "../../../time.js";
import { brighten, type CalEvent } from "./common.ts";

const HOUR_PX = 30;
const HOURS = 24;

export interface TimelineViewOpts {
  focusDate: Date;
  events: CalEvent[];
  onCreate: (d: Date) => void;
  onEdit: (e: CalEvent) => void;
}

export function buildWeekView(opts: TimelineViewOpts): Widget {
  return buildTimelineView(opts, 7);
}

// Shared between week + day. cols = 7 → week, 1 → day.
export function buildTimelineView(
  { focusDate, events: rawEvents, onCreate, onEdit }: TimelineViewOpts,
  cols: number,
): Widget {
  const start = cols === 7 ? startOfWeek(focusDate) : startOfDay(focusDate);
  const days: Date[] = [];
  for (let i = 0; i < cols; i++) days.push(addDays(start, i));
  const today = now();
  const winStart = start.getTime();
  const winEnd = addDays(start, cols).getTime();
  const events = expandEvents(rawEvents, { start: winStart, end: winEnd }) as CalEvent[];

  const gridCols = `56px repeat(${cols}, 1fr)`;

  // Header row: blank gutter cell + per-day labels.
  const header = new Box().gridCols(gridCols).bg(accent(0.06)).borderBottom(accent(0.3));
  header.child(gutterCell());
  for (const day of days) header.child(dayHeadCell(day, sameDay(day, today)));

  // All-day strip — one row of chips per day. Hidden when no all-day
  // events fall within the visible range.
  const allDayStrip = new Box().gridCols(gridCols).bg(accent(0.06)).borderBottom(accent(0.3));
  allDayStrip.child(gutterCell("all-day"));
  let anyAllDay = false;
  for (const day of days) {
    const cell = new Box().borderRight(accent(0.15)).p(2).flexCol().gap(2);
    for (const ev of events) {
      if (!ev.allDay) continue;
      if (!eventCoversDay(ev, day)) continue;
      anyAllDay = true;
      cell.child(makeAllDayChip(ev, onEdit));
    }
    allDayStrip.child(cell);
  }

  // Scrollable body: gutter (hour labels) + per-day columns with absolute
  // event blocks.
  const gutter = new Box().relative().borderRight(accent(0.2)).bg(accent(0.03));
  for (let h = 0; h < HOURS; h++) {
    gutter.child(
      new Box()
        .absolute()
        .top(h * HOUR_PX)
        .right(4)
        .size(11)
        .color(fg(0.55))
        .lineHeight("12px")
        .mT(-6)
        .text(hourLabel(h)),
    );
  }

  const grid = new Box()
    .relative()
    .gridCols(`repeat(${cols}, 1fr)`)
    .h(HOURS * HOUR_PX);
  const hourLines = `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX - 1}px, ${accent(0.18)} ${HOUR_PX - 1}px ${HOUR_PX}px)`;
  for (const day of days) {
    const isToday = sameDay(day, today);
    const col = new Box()
      .relative()
      .borderRight(accent(0.12))
      .bg(isToday ? `${hourLines} ${accent(0.04)}` : hourLines)
      .cursor("pointer")
      .onClick((e) => onCreate(hourAt(day, e)))
      .onRightClick((e) => {
        const whenHour = hourAt(day, e);
        const whenDayStart = new Date(day);
        whenDayStart.setHours(9, 0, 0, 0);
        openContextMenu(e.x, e.y, [
          { header: formatDateLong(day) },
          { label: `New Event at ${formatTime(whenHour)}`, action: () => onCreate(whenHour) },
          { label: "New Event at 9:00 AM", action: () => onCreate(whenDayStart) },
        ]);
      });
    for (const ev of events) {
      if (ev.allDay) continue;
      if (!eventCoversDay(ev, day)) continue;
      col.child(makeTimedBlock(ev, day, onEdit));
    }
    grid.child(col);
  }

  const body = new Box().growAuto().relative().gridCols("56px 1fr").scroll();
  body.children([gutter, grid]);

  // Now-marker — only render when "today" is within the visible range.
  if (days.some((d) => sameDay(d, today))) {
    const minutes = today.getHours() * 60 + today.getMinutes();
    body.child(
      new Box()
        .absolute()
        .left(56)
        .right(0)
        .h(1)
        .bg("rgb(201 58 58)")
        .noPointer()
        .z(2)
        .shadow("0 0 4px rgb(201 58 58 / 0.6)")
        .top((minutes / 60) * HOUR_PX),
    );
  }

  const root = new Box().flexCol().growAuto().minH(0).minW(0).w("100%").child(header);
  if (anyAllDay) root.child(allDayStrip);
  root.child(body);
  return root;
}

function hourAt(day: Date, click: ClickInfo): Date {
  const y = click.y - click.top;
  const hour = Math.max(0, Math.min(23, Math.floor(y / HOUR_PX)));
  const when = new Date(day);
  when.setHours(hour, 0, 0, 0);
  return when;
}

function gutterCell(text = ""): Widget {
  return new Box()
    .flexRow()
    .items("center")
    .justify("end")
    .borderRight(accent(0.2))
    .size(11)
    .color(fg(0.6))
    .padX(4)
    .padY(2)
    .text(text);
}

function dayHeadCell(day: Date, isToday: boolean): Widget {
  const dow = new Box().weight(700).text(WEEKDAY_LABELS[day.getDay()]);
  const date = new Box().size(11).color(fg(0.7)).text(formatDateShort(day));
  const cell = new Box()
    .flexCol()
    .gap(1)
    .padX(6)
    .padY(4)
    .borderRight(accent(0.15))
    .align("center")
    .size(12)
    .children([dow, date]);
  if (isToday) cell.bg(accent(0.18)).weight(700);
  return cell;
}

function eventCoversDay(ev: CalEvent, day: Date): boolean {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  return ev.dtStart < dayEnd && ev.dtEnd > dayStart;
}

function makeAllDayChip(ev: CalEvent, onEdit: (e: CalEvent) => void): Widget {
  const color = categoryColor(ev.category || "other");
  const label = ev.title || "(untitled)";
  return new Box()
    .bg(color)
    .color("rgb(255 255 255)")
    .padX(4)
    .padY(1)
    .size(11)
    .rounded(2)
    .cursor("pointer")
    .ellipsis()
    .hover((s) => s.bg(brighten(color)))
    .tooltip(label)
    .text(label)
    .on("click", (e) => {
      e.stopPropagation();
      onEdit(ev);
    });
}

function makeTimedBlock(ev: CalEvent, day: Date, onEdit: (e: CalEvent) => void): Widget {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  const startInDay = Math.max(ev.dtStart, dayStart);
  const endInDay = Math.min(ev.dtEnd, dayEnd);
  const topMin = (startInDay - dayStart) / 60_000;
  const heightMin = Math.max(15, (endInDay - startInDay) / 60_000);
  const color = categoryColor(ev.category || "other");
  const title = ev.title || "(untitled)";
  const tip =
    title + "\n" + formatTime(new Date(ev.dtStart)) + " – " + formatTime(new Date(ev.dtEnd));

  const timeLbl = new Box()
    .size(10)
    .opacity(0.85)
    .text(formatTime(new Date(ev.dtStart)));
  const titleLbl = new Box().weight(700).ellipsis().text(title);

  return new Box()
    .absolute()
    .left(2)
    .right(2)
    .top((topMin / 60) * HOUR_PX)
    .h((heightMin / 60) * HOUR_PX)
    .bg(color)
    .color("rgb(255 255 255)")
    .border("rgb(0 0 0 / 0.18)")
    .rounded(2)
    .size(11)
    .lineHeight(1.2)
    .padX(4)
    .padY(2)
    .cursor("pointer")
    .flexCol()
    .items("stretch")
    .gap(1)
    .clip()
    .hover((s) => s.bg(brighten(color)))
    .tooltip(tip)
    .children([timeLbl, titleLbl])
    .on("click", (e) => {
      e.stopPropagation();
      onEdit(ev);
    });
}

function hourLabel(h: number): string {
  if (h === 0) return "12 AM";
  if (h === 12) return "12 PM";
  if (h < 12) return h + " AM";
  return h - 12 + " PM";
}
