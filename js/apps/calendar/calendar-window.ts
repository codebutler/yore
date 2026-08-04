// calendar-window.ts — Calendar's main-window driver. The toolkit view
// (view.ts) owns the toolbar / rail chrome / SplitView / category checklist
// AND (via a reactive bindWidget slot) the grid/list content itself — the
// month/week/day/agenda views are toolkit widgets built by views/index.ts,
// not DOM this driver renders into. This file owns the one remaining
// irreducibly-DOM region handed over via `.hostEl()`: the mini-month picker
// (ported from the classic sidebar.js). It also adopts the mini-month content
// CSS (the classic style.css rules that PAINTED) into the window's shadow
// root. DOM-free (#627 Phase 3): checked with the no-DOM lib by
// tsconfig.nodom.json, built entirely on the `sdk/platform/dom.ts` `El`
// handle — the `.hostEl()` element arrives as `unknown` and is wrapped once
// via `wrapUnknown`, never cast to a DOM type directly.

import { wrapUnknown, createEl, type El } from "../../../sdk/platform/dom.ts";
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
  setBrowsing(d: Date): void;
  refreshMini(): void;
}

export function createCalendarDriver(
  miniHostEl: unknown,
  opts: CalendarDriverOpts,
): CalendarDriver {
  const miniHost = wrapUnknown(miniHostEl);
  miniHost.adopt(MAIN_CONTENT_CSS);

  let browsing = startOfMonth(opts.getFocus());

  // ── mini-month (ported from sidebar.js) ──────────────────────────────────
  const mm = createEl("div");
  mm.addClass("cal-minimonth");
  const head = createEl("div");
  head.addClass("cal-mm-head");
  const prev = createEl("button");
  prev.attr("type", "button");
  prev.addClass("cal-mm-prev");
  prev.attr("title", "Previous month");
  prev.append(pxIcon("px-chevron-left"));
  const label = createEl("span");
  label.addClass("cal-mm-label");
  const next = createEl("button");
  next.attr("type", "button");
  next.addClass("cal-mm-next");
  next.attr("title", "Next month");
  next.append(pxIcon("px-chevron-right"));
  head.append(prev);
  head.append(label);
  head.append(next);
  const grid = createEl("div");
  grid.addClass("cal-mm-grid");
  mm.append(head);
  mm.append(grid);
  miniHost.append(mm);

  prev.on("click", () => {
    browsing = addMonths(browsing, -1);
    renderMini();
  });
  next.on("click", () => {
    browsing = addMonths(browsing, 1);
    renderMini();
  });

  function renderMini(): void {
    label.text(formatMonthYear(browsing));
    grid.clearChildren();
    for (const lbl of WEEKDAY_SHORT) {
      const h = createEl("span");
      h.addClass("cal-mm-dow");
      h.text(lbl);
      grid.append(h);
    }
    const days = monthGridDays(browsing);
    const today = now();
    const focus = opts.getFocus();
    for (const day of days) {
      const cell = createEl("button");
      cell.attr("type", "button");
      cell.addClass("cal-mm-day");
      cell.text(String(day.getDate()));
      cell.attr(
        "title",
        WEEKDAY_LABELS[day.getDay()] + ", " + MONTH_LABELS[day.getMonth()] + " " + day.getDate(),
      );
      if (day.getMonth() !== browsing.getMonth()) cell.setData("outside", "1");
      if (sameDay(day, today)) cell.setData("today", "1");
      if (sameDay(day, focus)) cell.setData("focus", "1");
      cell.on("click", () => {
        browsing = startOfMonth(day);
        opts.onPickDay(new Date(day));
        renderMini();
      });
      grid.append(cell);
    }
  }

  renderMini();

  return {
    setBrowsing(d) {
      browsing = startOfMonth(d);
      renderMini();
    },
    refreshMini() {
      renderMini();
    },
  };
}

function pxIcon(cls: string): El {
  const span = createEl("span");
  span.addClass("px-icon");
  span.addClass(cls);
  return span;
}

// The classic style.css rules that PAINT the mini-month. The toolbar /
// sidebar-frame / editor / grid rules are dropped — those regions are now
// toolkit widgets. Adopted into the main window's shadow root.
const MAIN_CONTENT_CSS = `
  /* Mini-month */
  .cal-minimonth { font-size: 12px; }
  .cal-mm-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
  }
  .cal-mm-label { font-weight: bold; font-size: 13px; }
  .cal-mm-prev, .cal-mm-next {
    background: transparent;
    border: 1px solid rgb(var(--c-accent) / 0.4);
    color: inherit;
    font: inherit;
    font-size: 12px;
    padding: 0 4px;
    cursor: var(--cursor-pointer);
    line-height: 1.2;
  }
  .cal-mm-prev:hover, .cal-mm-next:hover { background: rgb(var(--c-accent) / 0.18); }
  .cal-mm-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 1px; }
  .cal-mm-dow {
    text-align: center;
    font-size: 11px;
    color: rgb(var(--c-fg) / 0.6);
  }
  .cal-mm-day {
    background: transparent;
    border: 1px solid transparent;
    color: inherit;
    font: inherit;
    font-size: 12px;
    padding: 1px 0;
    cursor: var(--cursor-pointer);
    text-align: center;
    line-height: 1.4;
  }
  .cal-mm-day:hover { background: rgb(var(--c-accent) / 0.18); }
  .cal-mm-day[data-outside="1"] { color: rgb(var(--c-fg) / 0.35); }
  .cal-mm-day[data-today="1"] {
    background: rgb(var(--c-accent) / 0.18);
    border-color: rgb(var(--c-accent) / 0.6);
  }
  .cal-mm-day[data-focus="1"] { outline: 1px solid rgb(var(--c-accent)); font-weight: bold; }
`;
