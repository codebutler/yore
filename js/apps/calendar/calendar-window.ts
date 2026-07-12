// calendar-window.ts — Calendar's main-window DOM driver. The toolkit view
// (view.ts) owns the toolbar / rail chrome / SplitView / category checklist;
// this file owns the two irreducibly-DOM regions handed over via `.hostEl()`:
// the mini-month picker (ported from the classic sidebar.js) and the view host
// where the classic views/*.js grids render. It also adopts the grid + mini-
// month content CSS (the classic style.css rules that PAINTED, minus the
// toolbar/sidebar/editor chrome now expressed as widgets) into the window's
// shadow root. DOM-typed driver: checked with the real `dom` lib by
// tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — the `.hostEl()` elements are cast once at entry.

import * as monthView from "./views/month.js";
import * as weekView from "./views/week.js";
import * as dayView from "./views/day.js";
import * as agendaView from "./views/agenda.js";
import {
  addMonths,
  monthGridDays,
  sameDay,
  startOfMonth,
  formatMonthYear,
  WEEKDAY_SHORT,
  WEEKDAY_LABELS,
  MONTH_LABELS,
} from "./util/date.js";
import { now } from "../../time.js";
import type { ViewName } from "./calendar-model.ts";

interface ViewModule {
  render: (host: HTMLElement, args: RenderArgs) => void;
  unmount?: () => void;
}
const VIEWS: Record<ViewName, ViewModule> = {
  month: monthView as unknown as ViewModule,
  week: weekView as unknown as ViewModule,
  day: dayView as unknown as ViewModule,
  agenda: agendaView as unknown as ViewModule,
};

export interface RenderArgs {
  focusDate: Date;
  events: unknown[];
  onCreate: (d: Date) => void;
  onEdit: (e: unknown) => void;
}

export interface CalendarDriverOpts {
  onPickDay: (d: Date) => void;
  getFocus: () => Date;
}

export interface CalendarDriver {
  renderView(name: ViewName, args: RenderArgs): void;
  setBrowsing(d: Date): void;
  refreshMini(): void;
}

const adoptedRoots = new WeakSet<Node>();
function adoptContentSheet(hostEl: HTMLElement): void {
  const root = hostEl.getRootNode() as ShadowRoot | Document;
  if (adoptedRoots.has(root)) return;
  adoptedRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(MAIN_CONTENT_CSS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

export function createCalendarDriver(
  miniHostEl: unknown,
  viewHostEl: unknown,
  opts: CalendarDriverOpts,
): CalendarDriver {
  const miniHost = miniHostEl as HTMLElement;
  const viewHost = viewHostEl as HTMLElement;
  adoptContentSheet(miniHost);

  let browsing = startOfMonth(opts.getFocus());
  let currentModule: ViewModule | null = null;

  // ── mini-month (ported from sidebar.js) ──────────────────────────────────
  const mm = document.createElement("div");
  mm.className = "cal-minimonth";
  const head = document.createElement("div");
  head.className = "cal-mm-head";
  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "cal-mm-prev";
  prev.title = "Previous month";
  prev.appendChild(pxIcon("px-chevron-left"));
  const label = document.createElement("span");
  label.className = "cal-mm-label";
  const next = document.createElement("button");
  next.type = "button";
  next.className = "cal-mm-next";
  next.title = "Next month";
  next.appendChild(pxIcon("px-chevron-right"));
  head.append(prev, label, next);
  const grid = document.createElement("div");
  grid.className = "cal-mm-grid";
  mm.append(head, grid);
  miniHost.appendChild(mm);

  prev.addEventListener("click", () => {
    browsing = addMonths(browsing, -1);
    renderMini();
  });
  next.addEventListener("click", () => {
    browsing = addMonths(browsing, 1);
    renderMini();
  });

  function renderMini(): void {
    label.textContent = formatMonthYear(browsing);
    grid.replaceChildren();
    for (const lbl of WEEKDAY_SHORT) {
      const h = document.createElement("span");
      h.className = "cal-mm-dow";
      h.textContent = lbl;
      grid.appendChild(h);
    }
    const days = monthGridDays(browsing);
    const today = now();
    const focus = opts.getFocus();
    for (const day of days) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cal-mm-day";
      cell.textContent = String(day.getDate());
      cell.title =
        WEEKDAY_LABELS[day.getDay()] + ", " + MONTH_LABELS[day.getMonth()] + " " + day.getDate();
      if (day.getMonth() !== browsing.getMonth()) cell.dataset.outside = "1";
      if (sameDay(day, today)) cell.dataset.today = "1";
      if (sameDay(day, focus)) cell.dataset.focus = "1";
      cell.addEventListener("click", () => {
        browsing = startOfMonth(day);
        opts.onPickDay(new Date(day));
        renderMini();
      });
      grid.appendChild(cell);
    }
  }

  renderMini();

  return {
    renderView(name, args) {
      const mod = VIEWS[name] || VIEWS.month;
      if (currentModule && currentModule !== mod && typeof currentModule.unmount === "function") {
        currentModule.unmount();
      }
      currentModule = mod;
      mod.render(viewHost, args);
    },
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
  span.className = "px-icon " + cls;
  return span;
}

// The classic style.css rules that PAINT the mini-month + the four grids. The
// toolbar / sidebar-frame / editor rules are dropped — those regions are now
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

  /* Month view */
  .cal-month-grid {
    flex: 1 1 auto;
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    grid-auto-rows: 1fr;
    gap: 1px;
    background: rgb(var(--c-accent) / 0.25);
    min-height: 0;
    min-width: 0;
  }
  .cal-month-dow {
    background: rgb(var(--c-accent) / 0.1);
    text-align: center;
    font-size: 12px;
    font-weight: bold;
    padding: 3px 0;
  }
  .cal-month-cell {
    background: var(--bg-window);
    padding: 2px 4px 4px;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    cursor: var(--cursor-pointer);
    gap: 2px;
  }
  .cal-month-cell[data-outside="1"] { background: rgb(var(--c-accent) / 0.04); color: rgb(var(--c-fg) / 0.45); }
  .cal-month-cell[data-today="1"] .cal-month-daynum {
    background: rgb(var(--c-accent) / 0.85);
    color: rgb(255 255 255);
    border-radius: 2px;
    padding: 0 4px;
    align-self: flex-start;
  }
  .cal-month-daynum { font-size: 13px; font-weight: bold; text-align: right; }
  .cal-month-chips {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-height: 0;
    overflow: hidden;
  }
  .cal-month-chip {
    --cal-chip-color: #6a7a85;
    background: var(--cal-chip-color);
    color: rgb(255 255 255);
    border: none;
    text-align: left;
    padding: 1px 4px;
    font: inherit;
    font-size: 11px;
    line-height: 1.3;
    cursor: var(--cursor-pointer);
    border-radius: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cal-month-chip:hover { filter: brightness(1.15); }
  .cal-month-more {
    font-size: 11px;
    color: rgb(var(--c-fg) / 0.6);
    cursor: var(--cursor-pointer);
    padding-left: 2px;
  }
  .cal-month-more:hover { color: rgb(var(--c-fg)); }

  /* Timeline (week + day) */
  .cal-tl {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    width: 100%;
  }
  .cal-tl-header,
  .cal-tl-allday {
    display: grid;
    grid-template-columns: 56px repeat(var(--cal-tl-cols), 1fr);
    background: rgb(var(--c-accent) / 0.06);
    border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
  }
  .cal-tl-gutter-cell {
    border-right: 1px solid rgb(var(--c-accent) / 0.2);
    font-size: 11px;
    color: rgb(var(--c-fg) / 0.6);
    padding: 2px 4px;
    text-align: right;
    display: flex;
    align-items: center;
    justify-content: flex-end;
  }
  .cal-tl-dayhead {
    padding: 4px 6px;
    text-align: center;
    border-right: 1px solid rgb(var(--c-accent) / 0.15);
    display: flex;
    flex-direction: column;
    gap: 1px;
    font-size: 12px;
  }
  .cal-tl-dayhead[data-today="1"] { background: rgb(var(--c-accent) / 0.18); font-weight: bold; }
  .cal-tl-dow { font-weight: bold; }
  .cal-tl-date { font-size: 11px; color: rgb(var(--c-fg) / 0.7); }
  .cal-tl-allday-cell {
    border-right: 1px solid rgb(var(--c-accent) / 0.15);
    padding: 2px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .cal-tl-allday-chip {
    --cal-chip-color: #6a7a85;
    background: var(--cal-chip-color);
    color: rgb(255 255 255);
    border: none;
    text-align: left;
    padding: 1px 4px;
    font: inherit;
    font-size: 11px;
    cursor: var(--cursor-pointer);
    border-radius: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cal-tl-body {
    flex: 1 1 auto;
    overflow: auto;
    position: relative;
    display: grid;
    grid-template-columns: 56px 1fr;
  }
  .cal-tl-gutter {
    position: relative;
    border-right: 1px solid rgb(var(--c-accent) / 0.2);
    background: rgb(var(--c-accent) / 0.03);
  }
  .cal-tl-hour-label {
    position: absolute;
    right: 4px;
    font-size: 11px;
    color: rgb(var(--c-fg) / 0.55);
    transform: translateY(-50%);
  }
  .cal-tl-grid {
    position: relative;
    display: grid;
    grid-template-columns: repeat(var(--cal-tl-cols), 1fr);
  }
  .cal-tl-col {
    position: relative;
    border-right: 1px solid rgb(var(--c-accent) / 0.12);
    background-image: repeating-linear-gradient(
      to bottom,
      transparent 0 calc(var(--cal-tl-hour-px) - 1px),
      rgb(var(--c-accent) / 0.18) calc(var(--cal-tl-hour-px) - 1px) var(--cal-tl-hour-px)
    );
  }
  .cal-tl-col[data-today="1"] { background-color: rgb(var(--c-accent) / 0.04); }
  .cal-tl-event {
    --cal-chip-color: #6a7a85;
    position: absolute;
    left: 2px;
    right: 2px;
    background: var(--cal-chip-color);
    color: rgb(255 255 255);
    border: 1px solid rgb(0 0 0 / 0.18);
    border-radius: 2px;
    font: inherit;
    font-size: 11px;
    line-height: 1.2;
    padding: 2px 4px;
    text-align: left;
    cursor: var(--cursor-pointer);
    display: flex;
    flex-direction: column;
    gap: 1px;
    overflow: hidden;
  }
  .cal-tl-event:hover { filter: brightness(1.15); }
  .cal-tl-event-time { font-size: 10px; opacity: 0.85; }
  .cal-tl-event-title { font-weight: bold; }
  .cal-tl-now {
    position: absolute;
    left: 56px;
    right: 0;
    height: 1px;
    background: rgb(201 58 58);
    pointer-events: none;
    z-index: 2;
    box-shadow: 0 0 4px rgb(201 58 58 / 0.6);
  }

  /* Agenda */
  .cal-agenda {
    flex: 1 1 auto;
    overflow: auto;
    padding: 6px 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .cal-agenda-empty {
    padding: 16px;
    color: rgb(var(--c-fg) / 0.55);
    text-align: center;
  }
  .cal-agenda-dayhead {
    margin-top: 10px;
    padding: 4px 0;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
    font-size: 13px;
    font-weight: bold;
    color: rgb(var(--c-fg) / 0.85);
  }
  .cal-agenda-dayhead[data-today="1"] { color: rgb(var(--c-accent)); }
  .cal-agenda-dayhead:first-child { margin-top: 0; }
  .cal-agenda-row {
    display: grid;
    grid-template-columns: 10px 110px 1fr auto;
    align-items: center;
    gap: 6px;
    padding: 3px 4px;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    font-size: 13px;
    cursor: var(--cursor-pointer);
    text-align: left;
    border-radius: 2px;
  }
  .cal-agenda-row:hover { background: rgb(var(--c-accent) / 0.08); }
  .cal-agenda-swatch { width: 8px; height: 8px; border-radius: 2px; }
  .cal-agenda-time { color: rgb(var(--c-fg) / 0.75); font-size: 12px; }
  .cal-agenda-title { font-weight: bold; }
  .cal-agenda-location { color: rgb(var(--c-fg) / 0.6); font-size: 12px; }
`;
