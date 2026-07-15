// Month view — 7×6 grid. Each cell shows day number + up to N event
// chips, with "+ K more" overflow. Click a chip to edit; click empty
// space in a cell to create on that day. Multi-day events are simplified
// in Phase 1 to per-day chips (real bars land in Phase 3).
//
// Render signature follows the views/ contract:
//   render(host, { focusDate, events, onCreate, onEdit })
//   unmount()    — torn down by index when switching views

import {
  monthGridDays,
  sameDay,
  startOfMonth,
  addDays,
  formatDateLong,
  WEEKDAY_LABELS,
  formatTime,
} from "../util/date.js";
import { categoryColor } from "../categories.js";
import { expandEvents } from "../recurrence.js";
import { openContextMenu } from "../../../../sdk/gui/menu.ts";
import { now } from "../../../time.js";

const MAX_CHIPS = 3;

export function render(host, { focusDate, events, onCreate, onEdit }) {
  const days = monthGridDays(focusDate);
  const windowStart = days[0].getTime();
  const windowEnd = addDays(days[days.length - 1], 1).getTime();
  const expanded = expandEvents(events, { start: windowStart, end: windowEnd });
  renderInternal(host, days, expanded, focusDate, onCreate, onEdit);
}

function renderInternal(host, days, events, focusDate, onCreate, onEdit) {
  host.replaceChildren();

  const grid = document.createElement("div");
  grid.className = "cal-month-grid";

  // Day-of-week header row.
  for (const lbl of WEEKDAY_LABELS) {
    const head = document.createElement("div");
    head.className = "cal-month-dow";
    head.textContent = lbl;
    grid.appendChild(head);
  }

  const focusMonth = startOfMonth(focusDate).getMonth();
  const today = now();
  const byDay = bucketEventsByDay(events, days);

  for (const day of days) {
    const cell = document.createElement("div");
    cell.className = "cal-month-cell";
    if (day.getMonth() !== focusMonth) cell.dataset.outside = "1";
    if (sameDay(day, today)) cell.dataset.today = "1";
    cell.title = formatDateLong(day);

    const dayNum = document.createElement("div");
    dayNum.className = "cal-month-daynum";
    dayNum.textContent = String(day.getDate());
    cell.appendChild(dayNum);

    const list = document.createElement("div");
    list.className = "cal-month-chips";
    const key = dayKey(day);
    const items = byDay.get(key) || [];
    const shown = items.slice(0, MAX_CHIPS);
    for (const ev of shown) {
      list.appendChild(makeChip(ev, onEdit));
    }
    if (items.length > MAX_CHIPS) {
      const more = document.createElement("div");
      more.className = "cal-month-more";
      more.textContent = "+ " + (items.length - MAX_CHIPS) + " more";
      // Click "+ N more" → open the topmost overflow event for now.
      // A proper day-detail popover lands with the day view in Phase 2.
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        onEdit(items[MAX_CHIPS]);
      });
      list.appendChild(more);
    }
    cell.appendChild(list);

    cell.addEventListener("click", (e) => {
      const t = /** @type {Element} */ (e.target);
      if (t.closest(".cal-month-chip")) return;
      if (t.closest(".cal-month-more")) return;
      onCreate(new Date(day));
    });
    cell.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY, [
        { header: formatDateLong(day) },
        { label: "New Event", action: () => onCreate(new Date(day)) },
      ]);
    });

    grid.appendChild(cell);
  }

  host.appendChild(grid);
}

export function unmount() {
  // Nothing to release in Phase 1 — render() owns no timers or listeners
  // that survive its DOM. Future drag-to-create work will need to hook
  // here.
}

function makeChip(event, onEdit) {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "cal-month-chip";
  chip.style.setProperty("--cal-chip-color", categoryColor(event.category));
  chip.dataset.category = event.category || "other";
  const label = event.allDay
    ? event.title || "(untitled)"
    : formatTime(new Date(event.dtStart)) + " " + (event.title || "(untitled)");
  chip.textContent = label;
  chip.title = label + (event.location ? ` — ${event.location}` : "");
  chip.addEventListener("click", (e) => {
    e.stopPropagation();
    onEdit(event);
  });
  return chip;
}

function dayKey(d) {
  return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
}

// Bucket events into per-day arrays. Phase-1 simplification: multi-day
// events occupy every day they cover. Phase 3 will replace this with a
// proper multi-day bar that spans cells.
function bucketEventsByDay(events, days) {
  const out = new Map();
  for (const day of days) out.set(dayKey(day), []);
  const minMs = days[0].getTime();
  const maxMs = days[days.length - 1].getTime() + 24 * 60 * 60 * 1000;
  for (const ev of events) {
    if (ev.dtEnd <= minMs) continue;
    if (ev.dtStart >= maxMs) continue;
    const start = new Date(Math.max(ev.dtStart, minMs));
    start.setHours(0, 0, 0, 0);
    const endExcl = ev.allDay ? ev.dtEnd : ev.dtEnd;
    let cursor = new Date(start);
    while (cursor.getTime() < endExcl && cursor.getTime() <= maxMs) {
      const k = dayKey(cursor);
      const bucket = out.get(k);
      if (bucket) bucket.push(ev);
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  for (const arr of out.values()) {
    arr.sort((a, b) => {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return a.dtStart - b.dtStart;
    });
  }
  return out;
}
