// Month view — 7×6 grid. Each cell shows day number + up to N event
// chips, with "+ K more" overflow. Click a chip to edit; click empty
// space in a cell to create on that day. Multi-day events are simplified
// in Phase 1 to per-day chips (real bars land in Phase 3).
//
// Render signature follows the views/ contract:
//   render(host, { focusDate, events, onCreate, onEdit })
//   unmount()    — torn down by index when switching views
//
// Phase 2: all styling inline (no app stylesheet). Per-element style
// objects are shared module-level so re-render isn't allocating new
// shapes per cell. Chips/cells/more are tagged with `data-role` so the
// cell's click delegation can distinguish "new event" vs "edit chip".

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
import { openContextMenu } from "../../../context-menu.js";
import { now } from "../../../time.js";

const MAX_CHIPS = 3;

// Style atoms shared across renders.
const GRID_STYLE = {
  flex: "1 1 auto",
  display: "grid",
  gridTemplateColumns: "repeat(7, 1fr)",
  gridAutoRows: "1fr",
  gap: "1px",
  background: "rgb(var(--c-accent) / 0.25)",
  minHeight: 0,
  minWidth: 0,
};
const DOW_STYLE = {
  background: "rgb(var(--c-accent) / 0.1)",
  textAlign: "center",
  fontSize: "12px",
  fontWeight: "bold",
  padding: "3px 0",
};
const CELL_STYLE = {
  background: "var(--bg-window)",
  padding: "2px 4px 4px",
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
  cursor: "var(--cursor-pointer)",
  gap: "2px",
};
const CELL_OUTSIDE_OVERRIDE = {
  background: "rgb(var(--c-accent) / 0.04)",
  color: "rgb(var(--c-fg) / 0.45)",
};
const DAYNUM_STYLE = {
  fontSize: "13px",
  fontWeight: "bold",
  textAlign: "right",
};
// When the cell is "today", the day number gets the accent pill chrome.
const DAYNUM_TODAY_OVERRIDE = {
  background: "rgb(var(--c-accent) / 0.85)",
  color: "rgb(255 255 255)",
  borderRadius: "2px",
  padding: "0 4px",
  alignSelf: "flex-start",
};
const CHIPS_STYLE = {
  display: "flex",
  flexDirection: "column",
  gap: "2px",
  minHeight: 0,
  overflow: "hidden",
};
const CHIP_STYLE = {
  color: "rgb(255 255 255)",
  border: "none",
  textAlign: "left",
  padding: "1px 4px",
  font: "inherit",
  fontSize: "11px",
  lineHeight: "1.3",
  cursor: "var(--cursor-pointer)",
  borderRadius: "2px",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};
const MORE_STYLE = {
  fontSize: "11px",
  color: "rgb(var(--c-fg) / 0.6)",
  cursor: "var(--cursor-pointer)",
  paddingLeft: "2px",
};

function applyStyle(el, style) {
  for (const [k, v] of Object.entries(style)) {
    el.style.setProperty(camelToKebab(k), String(v));
  }
}
function camelToKebab(s) {
  return s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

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
  applyStyle(grid, GRID_STYLE);

  // Day-of-week header row.
  for (const lbl of WEEKDAY_LABELS) {
    const head = document.createElement("div");
    applyStyle(head, DOW_STYLE);
    head.textContent = lbl;
    grid.appendChild(head);
  }

  const focusMonth = startOfMonth(focusDate).getMonth();
  const today = now();
  const byDay = bucketEventsByDay(events, days);

  for (const day of days) {
    const cell = document.createElement("div");
    applyStyle(cell, CELL_STYLE);
    const outside = day.getMonth() !== focusMonth;
    const isToday = sameDay(day, today);
    if (outside) {
      cell.dataset.outside = "1";
      applyStyle(cell, CELL_OUTSIDE_OVERRIDE);
    }
    if (isToday) cell.dataset.today = "1";
    cell.title = formatDateLong(day);

    const dayNum = document.createElement("div");
    applyStyle(dayNum, DAYNUM_STYLE);
    if (isToday) applyStyle(dayNum, DAYNUM_TODAY_OVERRIDE);
    dayNum.textContent = String(day.getDate());
    cell.appendChild(dayNum);

    const list = document.createElement("div");
    applyStyle(list, CHIPS_STYLE);
    const key = dayKey(day);
    const items = byDay.get(key) || [];
    const shown = items.slice(0, MAX_CHIPS);
    for (const ev of shown) {
      list.appendChild(makeChip(ev, onEdit));
    }
    if (items.length > MAX_CHIPS) {
      const more = document.createElement("div");
      applyStyle(more, MORE_STYLE);
      more.dataset.role = "more";
      more.textContent = "+ " + (items.length - MAX_CHIPS) + " more";
      more.addEventListener("mouseenter", () => {
        more.style.color = "rgb(var(--c-fg))";
      });
      more.addEventListener("mouseleave", () => {
        more.style.color = "rgb(var(--c-fg) / 0.6)";
      });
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
      // Empty-cell click creates; chip/more clicks are handled by their
      // own listeners and stopPropagation, but defend with data-role
      // matches in case the target is nested deeper.
      if (t.closest('[data-role="chip"]')) return;
      if (t.closest('[data-role="more"]')) return;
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
  applyStyle(chip, CHIP_STYLE);
  chip.dataset.role = "chip";
  chip.style.background = categoryColor(event.category);
  chip.dataset.category = event.category || "other";
  chip.addEventListener("mouseenter", () => {
    chip.style.filter = "brightness(1.15)";
  });
  chip.addEventListener("mouseleave", () => {
    chip.style.filter = "";
  });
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
