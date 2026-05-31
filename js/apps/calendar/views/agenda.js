// Agenda view — flat sorted list of events from the focus date forward,
// grouped under a date header per day with events. Past events fall off
// the top automatically as time passes. Useful for "what's coming up?"
// without scrubbing the grid.
//
// Scope: 90 days forward from focus, then stop. Keeps DOM size bounded.
//
// Phase 2: inline styling (no app stylesheet). Style atoms shared at
// module scope.

import { startOfDay, addDays, sameDay, formatDateLong, formatTimeRange } from "../util/date.js";
import { categoryColor } from "../categories.js";
import { expandEvents } from "../recurrence.js";
import { now } from "../../../time.js";

const WINDOW_DAYS = 90;

const ROOT_STYLE = {
  flex: "1 1 auto",
  overflow: "auto",
  padding: "6px 10px",
  display: "flex",
  flexDirection: "column",
  gap: "2px",
};
const EMPTY_STYLE = {
  padding: "16px",
  color: "rgb(var(--c-fg) / 0.55)",
  textAlign: "center",
};
const DAYHEAD_STYLE = {
  marginTop: "10px",
  padding: "4px 0",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
  fontSize: "13px",
  fontWeight: "bold",
  color: "rgb(var(--c-fg) / 0.85)",
};
const ROW_STYLE = {
  display: "grid",
  gridTemplateColumns: "10px 110px 1fr auto",
  alignItems: "center",
  gap: "6px",
  padding: "3px 4px",
  background: "transparent",
  border: "none",
  color: "inherit",
  font: "inherit",
  fontSize: "13px",
  cursor: "var(--cursor-pointer)",
  textAlign: "left",
  borderRadius: "2px",
};
const SWATCH_STYLE = {
  width: "8px",
  height: "8px",
  borderRadius: "2px",
};
const TIME_STYLE = { color: "rgb(var(--c-fg) / 0.75)", fontSize: "12px" };
const TITLE_STYLE = { fontWeight: "bold" };
const LOCATION_STYLE = { color: "rgb(var(--c-fg) / 0.6)", fontSize: "12px" };

function applyStyle(el, style) {
  for (const [k, v] of Object.entries(style)) {
    el.style.setProperty(camelToKebab(k), String(v));
  }
}
function camelToKebab(s) {
  return s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

export function render(host, { focusDate, events: rawEvents, onEdit }) {
  host.replaceChildren();
  const root = document.createElement("div");
  applyStyle(root, ROOT_STYLE);

  const winStart = startOfDay(focusDate).getTime();
  const winEnd = startOfDay(addDays(focusDate, WINDOW_DAYS)).getTime();
  const visible = expandEvents(rawEvents, { start: winStart, end: winEnd }).sort(
    (a, b) => a.dtStart - b.dtStart,
  );

  if (visible.length === 0) {
    const empty = document.createElement("div");
    applyStyle(empty, EMPTY_STYLE);
    empty.textContent = "Nothing scheduled in the next " + WINDOW_DAYS + " days.";
    root.appendChild(empty);
    host.appendChild(root);
    return;
  }

  let currentDayKey = null;
  let firstDayheadDone = false;
  const today = now();
  for (const ev of visible) {
    const d = new Date(Math.max(ev.dtStart, winStart));
    const key = d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
    if (key !== currentDayKey) {
      currentDayKey = key;
      const head = document.createElement("div");
      applyStyle(head, DAYHEAD_STYLE);
      // The first day header should not have the leading margin (which
      // the legacy `:first-child` rule cleared); skip it explicitly.
      if (!firstDayheadDone) {
        head.style.marginTop = "0";
        firstDayheadDone = true;
      }
      if (sameDay(d, today)) {
        head.dataset.today = "1";
        head.style.color = "rgb(var(--c-accent))";
      }
      head.textContent = formatDateLong(d);
      root.appendChild(head);
    }
    const row = document.createElement("button");
    row.type = "button";
    applyStyle(row, ROW_STYLE);
    row.addEventListener("mouseenter", () => {
      row.style.background = "rgb(var(--c-accent) / 0.08)";
    });
    row.addEventListener("mouseleave", () => {
      row.style.background = "transparent";
    });

    const swatch = document.createElement("span");
    applyStyle(swatch, SWATCH_STYLE);
    swatch.style.background = categoryColor(ev.category);

    const timeCell = document.createElement("span");
    applyStyle(timeCell, TIME_STYLE);
    timeCell.textContent = formatTimeRange(new Date(ev.dtStart), new Date(ev.dtEnd), ev.allDay);

    const titleCell = document.createElement("span");
    applyStyle(titleCell, TITLE_STYLE);
    titleCell.textContent = ev.title || "(untitled)";

    const locCell = document.createElement("span");
    applyStyle(locCell, LOCATION_STYLE);
    if (ev.location) locCell.textContent = " @ " + ev.location;

    row.appendChild(swatch);
    row.appendChild(timeCell);
    row.appendChild(titleCell);
    if (ev.location) row.appendChild(locCell);
    row.addEventListener("click", () => onEdit(ev));
    root.appendChild(row);
  }

  host.appendChild(root);
}

export function unmount() {}
