// Calendar mini-month, built as one retained widget tree. The legacy Box is
// only the temporary mount slot required by Calendar's not-yet-retained shell.

import { Box as LegacyBox } from "../../../sdk/gui/toolkit.ts";
import {
  RBox as Box,
  RGhostButton as GhostButton,
  RGrid as Grid,
  RIcon as Icon,
  RSpan as Span,
  rAccent as accent,
  rForeground as fg,
  rTransparent as transparent,
} from "../../../sdk/gui/toolkit.ts";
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
import { now } from "../../time.ts";

export interface CalendarDriverOpts {
  onPickDay: (d: Date) => void;
  getFocus: () => Date;
}

export interface CalendarDriver {
  root: LegacyBox;
  setBrowsing(d: Date): void;
  refreshMini(): void;
}

export function createCalendarDriver(opts: CalendarDriverOpts): CalendarDriver {
  let browsing = startOfMonth(opts.getFocus());

  const label = new Span().grow().align("center").weight(700).size(13);
  const grid = new Grid(7).gap(1);
  const previous = new GhostButton()
    .tooltip("Previous month")
    .minW(0)
    .size(12)
    .lineHeight(1.2)
    .padX(4)
    .padY(0)
    .color(fg())
    .border(accent(0.4))
    .child(new Icon("chevron-left").w(12).h(12))
    .onClick(() => {
      browsing = addMonths(browsing, -1);
      renderMini();
    });
  const next = new GhostButton()
    .tooltip("Next month")
    .minW(0)
    .size(12)
    .lineHeight(1.2)
    .padX(4)
    .padY(0)
    .color(fg())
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
    const cells = WEEKDAY_SHORT.map((weekday) =>
      new Span().align("center").size(11).color(fg(0.6)).text(weekday),
    );
    const today = now();
    const focus = opts.getFocus();
    for (const day of monthGridDays(browsing)) {
      const outside = day.getMonth() !== browsing.getMonth();
      const isToday = sameDay(day, today);
      const isFocus = sameDay(day, focus);
      const cell = new GhostButton()
        .text(String(day.getDate()))
        .tooltip(
          `${WEEKDAY_LABELS[day.getDay()]}, ${MONTH_LABELS[day.getMonth()]} ${day.getDate()}`,
        )
        .minW(0)
        .wFull()
        .padX(0)
        .padY(1)
        .size(12)
        .lineHeight(1.4)
        .align("center")
        .color(outside ? fg(0.35) : fg())
        .border(isToday ? accent(0.6) : transparent())
        .bg(isToday ? accent(0.18) : transparent())
        .hover((button) => button.bg(accent(0.18)))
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

  const mount = new LegacyBox();
  mount.child(root);

  return {
    root: mount,
    setBrowsing(d) {
      browsing = startOfMonth(d);
      renderMini();
    },
    refreshMini: renderMini,
  };
}
