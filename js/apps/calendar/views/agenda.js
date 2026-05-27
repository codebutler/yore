// Agenda view — flat sorted list of events from the focus date forward,
// grouped under a date header per day with events. Past events fall off
// the top automatically as time passes. Useful for "what's coming up?"
// without scrubbing the grid.
//
// Scope: 90 days forward from focus, then stop. Keeps DOM size bounded.

import { startOfDay, addDays, sameDay, formatDateLong, formatTimeRange } from "../util/date.js";
import { categoryColor } from "../categories.js";
import { expandEvents } from "../recurrence.js";
import { now } from "../../../time.js";

const WINDOW_DAYS = 90;

export function render(host, { focusDate, events: rawEvents, onEdit }) {
  host.replaceChildren();
  const root = document.createElement("div");
  root.className = "cal-agenda";

  const winStart = startOfDay(focusDate).getTime();
  const winEnd = startOfDay(addDays(focusDate, WINDOW_DAYS)).getTime();
  const visible = expandEvents(rawEvents, { start: winStart, end: winEnd }).sort(
    (a, b) => a.dtStart - b.dtStart,
  );

  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "cal-agenda-empty";
    empty.textContent = "Nothing scheduled in the next " + WINDOW_DAYS + " days.";
    root.appendChild(empty);
    host.appendChild(root);
    return;
  }

  let currentDayKey = null;
  const today = now();
  for (const ev of visible) {
    const d = new Date(Math.max(ev.dtStart, winStart));
    const key = d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
    if (key !== currentDayKey) {
      currentDayKey = key;
      const head = document.createElement("div");
      head.className = "cal-agenda-dayhead";
      if (sameDay(d, today)) head.dataset.today = "1";
      head.textContent = formatDateLong(d);
      root.appendChild(head);
    }
    const row = document.createElement("button");
    row.type = "button";
    row.className = "cal-agenda-row";
    row.style.setProperty("--cal-chip-color", categoryColor(ev.category));

    const swatch = document.createElement("span");
    swatch.className = "cal-agenda-swatch";
    swatch.style.background = categoryColor(ev.category);

    const timeCell = document.createElement("span");
    timeCell.className = "cal-agenda-time";
    timeCell.textContent = formatTimeRange(new Date(ev.dtStart), new Date(ev.dtEnd), ev.allDay);

    const titleCell = document.createElement("span");
    titleCell.className = "cal-agenda-title";
    titleCell.textContent = ev.title || "(untitled)";

    const locCell = document.createElement("span");
    locCell.className = "cal-agenda-location";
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
