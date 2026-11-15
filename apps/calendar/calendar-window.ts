// Calendar mini-month, built as one retained widget tree.

import {
  Box,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  transparentColor as transparent,
  Style,
  Text,
  type Widget,
  Button,
} from "../../sdk/gui/toolkit.ts";
import {
  addMonths,
  monthGridDays,
  sameDay,
  startOfMonth,
  formatMonthYear,
  WEEKDAY_SHORT,
  WEEKDAY_LABELS,
  MONTH_LABELS,
} from "./util/date.ts";
import { now } from "../../sdk/std/time.ts";

export interface CalendarDriverOpts {
  onPickDay: (d: Date) => void;
  getFocus: () => Date;
}

export interface CalendarDriver {
  root: Box;
  setBrowsing(d: Date): void;
  refreshMini(): void;
}

export function createCalendarDriver(opts: CalendarDriverOpts): CalendarDriver {
  let browsing = startOfMonth(opts.getFocus());

  const label = new Text().style("inline").grow().align("center").weight(700).size(13);
  const grid = new Box().flow("grid").gridColumns(7).gap(1);
  const previous = new Button()
    .look("ghost")
    .tooltip("Previous month")
    .minW(0)
    .size(12)
    .lineHeight(1.2)
    .padX(4)
    .padY(0)
    .foreground(fg())
    .border(accent(0.4))
    .child(new Icon("chevron-left").w(12).h(12))
    .onClick(() => {
      browsing = addMonths(browsing, -1);
      renderMini();
    });
  const next = new Button()
    .look("ghost")
    .tooltip("Next month")
    .minW(0)
    .size(12)
    .lineHeight(1.2)
    .padX(4)
    .padY(0)
    .foreground(fg())
    .border(accent(0.4))
    .child(new Icon("chevron-right").w(12).h(12))
    .onClick(() => {
      browsing = addMonths(browsing, 1);
      renderMini();
    });
  const root = new Box()
    .flexCol()
    .size(12)
    .child(new Box().flexRow().items("center").gap(4).mB(4).children([previous, label, next]))
    .child(grid);

  function renderMini(): void {
    label.text(formatMonthYear(browsing));
    const cells: Widget[] = WEEKDAY_SHORT.map((weekday) =>
      new Text().style("inline").align("center").size(11).foreground(fg(0.6)).text(weekday),
    );
    const today = new Date(now());
    const focus = opts.getFocus();
    for (const day of monthGridDays(browsing)) {
      const outside = day.getMonth() !== browsing.getMonth();
      const isToday = sameDay(day, today);
      const isFocus = sameDay(day, focus);
      const cell = new Button()
        .look("ghost")
        .text(String(day.getDate()))
        .tooltip(
          `${String(WEEKDAY_LABELS[day.getDay()])}, ${String(MONTH_LABELS[day.getMonth()])} ${String(day.getDate())}`,
        )
        .minW(0)
        .wFull()
        .padX(0)
        .padY(1)
        .size(12)
        .lineHeight(1.4)
        .align("center")
        .foreground(outside ? fg(0.35) : fg())
        .border(isToday ? accent(0.6) : transparent())
        .background(isToday ? accent(0.18) : transparent())
        .hover(new Style().background(accent(0.18)))
        .onClick(() => {
          browsing = startOfMonth(day);
          opts.onPickDay(new Date(day));
          renderMini();
        });
      if (isFocus) cell.outline(accent(), 1).weight(700);
      cells.push(cell);
    }
    for (const child of grid.childNodes.slice()) child.dispose();
    grid.replaceChildren(cells);
  }

  renderMini();

  return {
    root,
    setBrowsing(d) {
      browsing = startOfMonth(d);
      renderMini();
    },
    refreshMini: renderMini,
  };
}
