// Agenda view — flat sorted list of events from the focus date forward,
// grouped under a date header per day with events, built as toolkit widgets.
// Past events fall off the top automatically as time passes. Useful for
// "what's coming up?" without scrubbing the grid.
//
// Scope: 90 days forward from focus, then stop. Keeps the widget tree size
// bounded.

import {
  Box,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  hexColor as hex,
  fr,
  px,
  autoLength,
  type Widget,
  Style,
} from "../../../sdk/gui/toolkit.ts";
import { startOfDay, addDays, sameDay, formatDateLong, formatTimeRange } from "../util/date.ts";
import { categoryColor } from "../categories.ts";
import { expandEvents } from "../recurrence.ts";
import { now } from "../../../sdk/std/time.ts";
import type { CalEvent } from "./common.ts";
import { Color } from "../../../sdk/std/color.ts";

const WINDOW_DAYS = 90;

export interface AgendaViewOpts {
  focusDate: Date;
  events: CalEvent[];
  onEdit: (e: CalEvent) => unknown;
}

export function buildAgendaView({ focusDate, events: rawEvents, onEdit }: AgendaViewOpts): Widget {
  const root = new Box().growAuto().scroll().padY(6).padX(10).flexCol().gap(2);

  const winStart = startOfDay(focusDate).getTime();
  const winEnd = startOfDay(addDays(focusDate, WINDOW_DAYS)).getTime();
  const visible = expandEvents(rawEvents, { start: winStart, end: winEnd }).sort(
    (a, b) => a.dtStart - b.dtStart,
  );

  if (visible.length === 0) {
    return root.child(
      new Box()
        .p(16)
        .foreground(fg(0.55))
        .align("center")
        .text("Nothing scheduled in the next " + String(WINDOW_DAYS) + " days."),
    );
  }

  let currentDayKey: string | null = null;
  const today = new Date(now());
  let firstHead = true;
  for (const ev of visible) {
    const d = new Date(Math.max(ev.dtStart, winStart));
    const key = String(d.getFullYear()) + "-" + String(d.getMonth()) + "-" + String(d.getDate());
    if (key !== currentDayKey) {
      currentDayKey = key;
      const head = new Box()
        .mT(firstHead ? 0 : 10)
        .padY(4)
        .borderBottom(accent(0.3))
        .size(13)
        .weight(700)
        .foreground(fg(0.85))
        .text(formatDateLong(d));
      if (sameDay(d, today)) head.foreground(accent());
      root.child(head);
      firstHead = false;
    }
    root.child(makeRow(ev, onEdit));
  }

  return root;
}

function makeRow(ev: CalEvent, onEdit: (e: CalEvent) => unknown): Widget {
  const color = categoryColor(ev.category ?? "other");
  const swatch = new Box().w(8).h(8).rounded(2).flexNone().background(hex(color)).noPointer();
  const timeCell = new Box()
    .foreground(fg(0.75))
    .size(12)
    .text(formatTimeRange(new Date(ev.dtStart), new Date(ev.dtEnd), !!ev.allDay))
    .noPointer();
  const titleCell = new Box()
    .weight(700)
    .text(ev.title || "(untitled)")
    .noPointer();
  const children: Widget[] = [swatch, timeCell, titleCell];
  if (ev.conflict) children.push(new Icon("warning-diamond").size(12).noPointer());
  if (ev.location) {
    children.push(
      new Box()
        .foreground(fg(0.6))
        .size(12)
        .text(" @ " + ev.location)
        .noPointer(),
    );
  }
  const row = new Box()
    .gridTracks([px(10), px(110), fr(1), autoLength()])
    .items("center")
    .gap(6)
    .padX(4)
    .padY(3)
    .size(13)
    .cursor("pointer")
    .noDrag()
    .rounded(2)
    .hover(new Style().background(accent(0.08)))
    .children(children)
    .onClick(() => onEdit(ev));
  if (ev.calendarId && ev.calendarId !== "mine")
    row.borderLeft(Color.parse(String(ev.calendarColor)) ?? Color.share, 3);
  return row;
}
