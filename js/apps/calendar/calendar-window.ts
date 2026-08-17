// calendar-window.ts — Calendar's main-window driver. The toolkit view
// (view.ts) owns the toolbar / rail chrome / SplitView / category checklist
// AND (via a reactive bindWidget slot) the grid/list content itself — the
// month/week/day/agenda views are toolkit widgets built by views/index.ts,
// not DOM this driver renders into. This file owns the one remaining
// irreducibly-DOM region handed over via `.hostEl()`: the mini-month picker
// (ported from the classic sidebar.js). It also adopts the mini-month content
// CSS (the classic style.css rules that PAINTED) into the window's shadow
// root. DOM-free (#627 Phase 3): checked with the no-DOM lib by
// tsconfig.nodom.json, built entirely on the `sdk/platform/dom.ts` `HTMLElement`
// handle — the `.hostEl()` element arrives as a `Host`.

import { type Host, adoptElementWhenRooted } from "../../../sdk/platform/dom.ts";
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

export function createCalendarDriver(miniHostEl: Host, opts: CalendarDriverOpts): CalendarDriver {
  let browsing = startOfMonth(opts.getFocus());

  // ── mini-month (ported from sidebar.js) ──────────────────────────────────
  const mm = document.createElement("div");
  mm.classList.add("cal-minimonth");
  const head = document.createElement("div");
  head.classList.add("cal-mm-head");
  const prev = document.createElement("button");
  prev.setAttribute("type", "button");
  prev.classList.add("cal-mm-prev");
  prev.setAttribute("title", "Previous month");
  prev.append(pxIcon("px-chevron-left"));
  const label = document.createElement("span");
  label.classList.add("cal-mm-label");
  const next = document.createElement("button");
  next.setAttribute("type", "button");
  next.classList.add("cal-mm-next");
  next.setAttribute("title", "Next month");
  next.append(pxIcon("px-chevron-right"));
  head.append(prev);
  head.append(label);
  head.append(next);
  const grid = document.createElement("div");
  grid.classList.add("cal-mm-grid");
  mm.append(head);
  mm.append(grid);
  adoptElementWhenRooted(mm, MAIN_CONTENT_CSS);
  miniHostEl.mount(mm);

  (() => {
    const controller = new AbortController();
    prev.addEventListener(
      "click",
      () => {
        browsing = addMonths(browsing, -1);
        renderMini();
      },
      { signal: controller.signal },
    );
    return () => controller.abort();
  })();
  (() => {
    const controller = new AbortController();
    next.addEventListener(
      "click",
      () => {
        browsing = addMonths(browsing, 1);
        renderMini();
      },
      { signal: controller.signal },
    );
    return () => controller.abort();
  })();

  function renderMini(): void {
    label.textContent = formatMonthYear(browsing);
    grid.replaceChildren();
    for (const lbl of WEEKDAY_SHORT) {
      const h = document.createElement("span");
      h.classList.add("cal-mm-dow");
      h.textContent = lbl;
      grid.append(h);
    }
    const days = monthGridDays(browsing);
    const today = now();
    const focus = opts.getFocus();
    for (const day of days) {
      const cell = document.createElement("button");
      cell.setAttribute("type", "button");
      cell.classList.add("cal-mm-day");
      cell.textContent = String(day.getDate());
      cell.setAttribute(
        "title",
        WEEKDAY_LABELS[day.getDay()] + ", " + MONTH_LABELS[day.getMonth()] + " " + day.getDate(),
      );
      if (day.getMonth() !== browsing.getMonth()) cell.dataset["outside"] = "1";
      if (sameDay(day, today)) cell.dataset["today"] = "1";
      if (sameDay(day, focus)) cell.dataset["focus"] = "1";
      (() => {
        const controller = new AbortController();
        cell.addEventListener(
          "click",
          () => {
            browsing = startOfMonth(day);
            opts.onPickDay(new Date(day));
            renderMini();
          },
          { signal: controller.signal },
        );
        return () => controller.abort();
      })();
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

function pxIcon(cls: string): HTMLElement {
  const span = document.createElement("span");
  span.classList.add("px-icon");
  span.classList.add(cls);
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
