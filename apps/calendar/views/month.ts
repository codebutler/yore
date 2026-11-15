import { desktopEnvironment } from "../../../sdk/system/environment.ts";
// Month view — 7×6 grid of day cells built as toolkit widgets. Each cell
// shows the day number + up to N event chips, with "+ K more" overflow.
// Click a chip to edit; click empty space in a cell to create on that day.
// Multi-day events are simplified in Phase 1 to per-day chips (real bars
// land in Phase 3).
//
// Contract: buildMonthView(opts) returns a fresh widget tree for the given
// focus date + events — the caller (view.ts, via a reactive slot) swaps it
// in wholesale on every render, so this module owns no DOM lifecycle of its
// own (no mount/unmount — disposal happens automatically when the caller
// discards the previous widget).

import {
  Menu,
  Box,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  hexColor as hex,
  rgbColor as rgb,
  windowColor as bgWindow,
  fr,
  type Widget,
  Style,
} from "../../../sdk/gui/toolkit.ts";
import {
  monthGridDays,
  sameDay,
  startOfMonth,
  addDays,
  formatDateLong,
  WEEKDAY_LABELS,
  formatTime,
} from "../util/date.ts";
import { categoryColor } from "../categories.ts";
import { expandEvents } from "../recurrence.ts";
import { openContextMenu } from "../../../sdk/gui/menu.ts";
import { now } from "../../../sdk/std/time.ts";
import { brighten, type CalEvent } from "./common.ts";
import { Color } from "../../../sdk/std/color.ts";

const MAX_CHIPS = 3;

export interface MonthViewOpts {
  focusDate: Date;
  events: CalEvent[];
  onCreate: (d: Date) => unknown;
  onEdit: (e: CalEvent) => unknown;
}

export function buildMonthView(opts: MonthViewOpts): Widget {
  const { focusDate, events: rawEvents, onCreate, onEdit } = opts;
  const days = monthGridDays(focusDate);
  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  if (!firstDay || !lastDay) throw new Error("Month grid requires at least one day");
  const windowStart = firstDay.getTime();
  const windowEnd = addDays(lastDay, 1).getTime();
  const events = expandEvents(rawEvents, {
    start: windowStart,
    end: windowEnd,
  });

  const grid = new Box()
    .grow()
    .gridCols(7)
    .gridAutoRows(fr(1))
    .gap(1)
    .background(accent(0.25))
    .minH(0)
    .minW(0);

  for (const lbl of WEEKDAY_LABELS) {
    grid.child(
      new Box().background(accent(0.1)).align("center").size(12).weight(700).padY(3).text(lbl),
    );
  }

  const focusMonth = startOfMonth(focusDate).getMonth();
  const today = new Date(now());
  const byDay = bucketEventsByDay(events, days);

  for (const day of days) {
    const outside = day.getMonth() !== focusMonth;
    const isToday = sameDay(day, today);
    const key = dayKey(day);
    const items = byDay.get(key) || [];
    const shown = items.slice(0, MAX_CHIPS);

    const dayNumBox = new Box().size(13).weight(700).text(String(day.getDate()));
    if (isToday) {
      dayNumBox
        .background(accent(0.85))
        .foreground(rgb(255, 255, 255))
        .rounded(2)
        .padX(4);
    }
    const dayNumRow = new Box().flexRow().justify("end").flexNone().child(dayNumBox);

    const chipsList = new Box().flexCol().gap(2).minH(0).clip();
    for (const ev of shown) chipsList.child(makeChip(ev, onEdit));
    if (items.length > MAX_CHIPS) {
      const firstHidden = items[MAX_CHIPS];
      if (!firstHidden) throw new RangeError("Month overflow event is missing");
      chipsList.child(makeMoreChip(items.length - MAX_CHIPS, firstHidden, onEdit));
    }

    const cell = new Box()
      .flexCol()
      .gap(2)
      .background(bgWindow())
      .padT(2)
      .padX(4)
      .padB(4)
      .minH(0)
      .minW(0)
      .clip()
      .cursor("pointer")
      .tooltip(formatDateLong(day))
      .onClick(() => onCreate(new Date(day)))
      .onRightClick((e) => {
        openContextMenu(
          e.x,
          e.y,
          new Menu().replaceItems([
            new Menu(formatDateLong(day)).header(),
            new Menu("New Event").onClick(() => onCreate(new Date(day))),
          ]),
          desktopEnvironment(),
        );
      })
      .children([dayNumRow, chipsList]);
    if (outside) cell.background(accent(0.04)).foreground(fg(0.45));

    grid.child(cell);
  }

  return grid;
}

function makeChip(event: CalEvent, onEdit: (e: CalEvent) => unknown): Widget {
  const color = categoryColor(event.category ?? "other");
  const label = event.allDay
    ? event.title || "(untitled)"
    : formatTime(new Date(event.dtStart)) + " " + (event.title || "(untitled)");
  const tip = label + (event.location ? ` — ${event.location}` : "");
  const chip = new Box()
    .background(hex(color))
    .foreground(rgb(255, 255, 255))
    .padX(4)
    .padY(1)
    .size(11)
    .lineHeight(1.3)
    .rounded(2)
    .cursor("pointer")
    .noDrag()
    .ellipsis()
    .hover(new Style().background(hex(brighten(color))))
    .tooltip(tip)
    .flexRow()
    .gap(3)
    .children([
      ...(event.conflict ? [new Icon("warning-diamond").size(10).noPointer()] : []),
      new Box().ellipsis().text(label).noPointer(),
    ])
    .onClick((click) => {
      click.consume();
      onEdit(event);
    });
  if (event.calendarId && event.calendarId !== "mine")
    chip.borderLeft(Color.parse(String(event.calendarColor)) ?? Color.share, 3);
  return chip;
}

function makeMoreChip(count: number, extra: CalEvent, onEdit: (e: CalEvent) => unknown): Widget {
  // Click "+ N more" → open the topmost overflow event for now. A proper
  // day-detail popover lands with the day view in Phase 2.
  return new Box()
    .size(11)
    .foreground(fg(0.6))
    .cursor("pointer")
    .noDrag()
    .padL(2)
    .hover(new Style().foreground(fg()))
    .text("+ " + String(count) + " more")
    .onClick((event) => {
      event.consume();
      onEdit(extra);
    });
}

function dayKey(d: Date): string {
  return String(d.getFullYear()) + "-" + String(d.getMonth()) + "-" + String(d.getDate());
}

// Bucket events into per-day arrays. Phase-1 simplification: multi-day
// events occupy every day they cover. Phase 3 will replace this with a
// proper multi-day bar that spans cells.
function bucketEventsByDay(events: CalEvent[], days: Date[]): Map<string, CalEvent[]> {
  const out = new Map<string, CalEvent[]>();
  for (const day of days) out.set(dayKey(day), []);
  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  if (!firstDay || !lastDay) throw new Error("Month event buckets require at least one day");
  const minMs = firstDay.getTime();
  const maxMs = lastDay.getTime() + 24 * 60 * 60 * 1000;
  for (const ev of events) {
    if (ev.dtEnd <= minMs) continue;
    if (ev.dtStart >= maxMs) continue;
    const start = new Date(Math.max(ev.dtStart, minMs));
    start.setHours(0, 0, 0, 0);
    const endExcl = ev.dtEnd;
    const cursor = new Date(start);
    while (cursor.getTime() < endExcl && cursor.getTime() <= maxMs) {
      const k = dayKey(cursor);
      const bucket = out.get(k);
      if (bucket) bucket.push(ev);
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  for (const arr of out.values()) {
    arr.sort((a, b) => {
      if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
      return a.dtStart - b.dtStart;
    });
  }
  return out;
}
