// Week view — 7-column timeline, hourly rows from 0:00–23:00. Timed
// events are absolutely positioned blocks; all-day events sit in the
// header strip above the timeline. Clicking empty space in a column
// creates an event starting at the rounded-down hour for that slot.
//
// Phase 2: inline styling (no app stylesheet). Event blocks/all-day
// chips/hourly-rule columns get their styles via the shared style atoms
// below.

import {
  startOfWeek,
  addDays,
  sameDay,
  startOfDay,
  WEEKDAY_LABELS,
  formatDateShort,
  formatDateLong,
  formatTime,
} from "../util/date.js";
import { categoryColor } from "../categories.js";
import { expandEvents } from "../recurrence.js";
import { openContextMenu } from "../../../context-menu.js";
import { now } from "../../../time.js";

const HOUR_PX = 30;
const HOURS = 24;

// ── Style atoms ─────────────────────────────────────────────────────
const ROOT_STYLE = {
  flex: "1 1 auto",
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
  minWidth: 0,
  width: "100%",
};
const HEADER_STYLE = {
  display: "grid",
  background: "rgb(var(--c-accent) / 0.06)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
};
const GUTTER_CELL_STYLE = {
  borderRight: "1px solid rgb(var(--c-accent) / 0.2)",
  fontSize: "11px",
  color: "rgb(var(--c-fg) / 0.6)",
  padding: "2px 4px",
  textAlign: "right",
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
};
const DAYHEAD_STYLE = {
  padding: "4px 6px",
  textAlign: "center",
  borderRight: "1px solid rgb(var(--c-accent) / 0.15)",
  display: "flex",
  flexDirection: "column",
  gap: "1px",
  fontSize: "12px",
};
const DAYHEAD_TODAY_OVERRIDE = {
  background: "rgb(var(--c-accent) / 0.18)",
  fontWeight: "bold",
};
const DOW_LABEL_STYLE = { fontWeight: "bold" };
const DATE_LABEL_STYLE = { fontSize: "11px", color: "rgb(var(--c-fg) / 0.7)" };
const ALLDAY_CELL_STYLE = {
  borderRight: "1px solid rgb(var(--c-accent) / 0.15)",
  padding: "2px",
  display: "flex",
  flexDirection: "column",
  gap: "2px",
};
const ALLDAY_CHIP_STYLE = {
  color: "rgb(255 255 255)",
  border: "none",
  textAlign: "left",
  padding: "1px 4px",
  font: "inherit",
  fontSize: "11px",
  cursor: "var(--cursor-pointer)",
  borderRadius: "2px",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};
const BODY_STYLE = {
  flex: "1 1 auto",
  overflow: "auto",
  position: "relative",
  display: "grid",
  gridTemplateColumns: "56px 1fr",
};
const GUTTER_STYLE = {
  position: "relative",
  borderRight: "1px solid rgb(var(--c-accent) / 0.2)",
  background: "rgb(var(--c-accent) / 0.03)",
};
const HOUR_LABEL_STYLE = {
  position: "absolute",
  right: "4px",
  fontSize: "11px",
  color: "rgb(var(--c-fg) / 0.55)",
  transform: "translateY(-50%)",
};
const COL_STYLE = {
  position: "relative",
  borderRight: "1px solid rgb(var(--c-accent) / 0.12)",
};
const EVENT_STYLE = {
  position: "absolute",
  left: "2px",
  right: "2px",
  color: "rgb(255 255 255)",
  border: "1px solid rgb(0 0 0 / 0.18)",
  borderRadius: "2px",
  font: "inherit",
  fontSize: "11px",
  lineHeight: "1.2",
  padding: "2px 4px",
  textAlign: "left",
  cursor: "var(--cursor-pointer)",
  display: "flex",
  flexDirection: "column",
  gap: "1px",
  overflow: "hidden",
};
const EVENT_TIME_STYLE = { fontSize: "10px", opacity: 0.85 };
const EVENT_TITLE_STYLE = { fontWeight: "bold" };
const NOW_STYLE = {
  position: "absolute",
  left: "56px",
  right: 0,
  height: "1px",
  background: "rgb(201 58 58)",
  pointerEvents: "none",
  zIndex: 2,
  boxShadow: "0 0 4px rgb(201 58 58 / 0.6)",
};

function applyStyle(el, style) {
  for (const [k, v] of Object.entries(style)) {
    el.style.setProperty(camelToKebab(k), String(v));
  }
}
function camelToKebab(s) {
  return s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

export function render(host, opts) {
  renderTimeline(host, opts, 7);
}

export function unmount() {}

// Shared between week + day. cols = 7 → week, 1 → day.
export function renderTimeline(host, { focusDate, events: rawEvents, onCreate, onEdit }, cols) {
  host.replaceChildren();
  const root = document.createElement("div");
  applyStyle(root, ROOT_STYLE);

  const start = cols === 7 ? startOfWeek(focusDate) : startOfDay(focusDate);
  const days = [];
  for (let i = 0; i < cols; i++) days.push(addDays(start, i));
  const today = now();
  const winStart = start.getTime();
  const winEnd = addDays(start, cols).getTime();
  const events = expandEvents(rawEvents, { start: winStart, end: winEnd });

  // Hour-rule background (every HOUR_PX px) shared by all columns. We
  // bake the gradient string once.
  const colHourBg = `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX - 1}px, rgb(var(--c-accent) / 0.18) ${HOUR_PX - 1}px ${HOUR_PX}px)`;

  // Header row: blank gutter cell + per-day labels.
  const header = document.createElement("div");
  applyStyle(header, HEADER_STYLE);
  header.style.gridTemplateColumns = `56px repeat(${cols}, 1fr)`;
  const gutterHead = document.createElement("div");
  applyStyle(gutterHead, GUTTER_CELL_STYLE);
  header.appendChild(gutterHead);
  for (const day of days) {
    const cell = document.createElement("div");
    applyStyle(cell, DAYHEAD_STYLE);
    if (sameDay(day, today)) {
      cell.dataset.today = "1";
      applyStyle(cell, DAYHEAD_TODAY_OVERRIDE);
    }
    const dow = document.createElement("span");
    applyStyle(dow, DOW_LABEL_STYLE);
    dow.textContent = WEEKDAY_LABELS[day.getDay()];
    const dateLbl = document.createElement("span");
    applyStyle(dateLbl, DATE_LABEL_STYLE);
    dateLbl.textContent = formatDateShort(day);
    cell.appendChild(dow);
    cell.appendChild(dateLbl);
    header.appendChild(cell);
  }
  root.appendChild(header);

  // All-day strip — one row of chips per day. Hidden when no all-day
  // events fall within the visible range.
  const allDayStrip = document.createElement("div");
  applyStyle(allDayStrip, HEADER_STYLE);
  allDayStrip.style.gridTemplateColumns = `56px repeat(${cols}, 1fr)`;
  const gutterAd = document.createElement("div");
  applyStyle(gutterAd, GUTTER_CELL_STYLE);
  gutterAd.textContent = "all-day";
  allDayStrip.appendChild(gutterAd);
  let anyAllDay = false;
  for (const day of days) {
    const cell = document.createElement("div");
    applyStyle(cell, ALLDAY_CELL_STYLE);
    for (const ev of events) {
      if (!ev.allDay) continue;
      if (!eventCoversDay(ev, day)) continue;
      anyAllDay = true;
      cell.appendChild(makeAllDayChip(ev, onEdit));
    }
    allDayStrip.appendChild(cell);
  }
  if (anyAllDay) root.appendChild(allDayStrip);

  // Scrollable body: gutter (hour labels) + per-day columns with absolute
  // event blocks.
  const body = document.createElement("div");
  applyStyle(body, BODY_STYLE);
  const gutter = document.createElement("div");
  applyStyle(gutter, GUTTER_STYLE);
  for (let h = 0; h < HOURS; h++) {
    const hr = document.createElement("div");
    applyStyle(hr, HOUR_LABEL_STYLE);
    hr.style.top = h * HOUR_PX + "px";
    hr.textContent = hourLabel(h);
    gutter.appendChild(hr);
  }
  body.appendChild(gutter);

  const grid = document.createElement("div");
  grid.style.position = "relative";
  grid.style.display = "grid";
  grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  grid.style.height = HOURS * HOUR_PX + "px";
  for (const day of days) {
    const col = document.createElement("div");
    applyStyle(col, COL_STYLE);
    col.style.backgroundImage = colHourBg;
    if (sameDay(day, today)) {
      col.dataset.today = "1";
      col.style.backgroundColor = "rgb(var(--c-accent) / 0.04)";
    }
    col.addEventListener("click", (e) => {
      if (/** @type {Element} */ (e.target).closest('[data-role="tl-event"]')) return;
      const rect = col.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const hour = Math.max(0, Math.min(23, Math.floor(y / HOUR_PX)));
      const when = new Date(day);
      when.setHours(hour, 0, 0, 0);
      onCreate(when);
    });
    col.addEventListener("contextmenu", (e) => {
      if (/** @type {Element} */ (e.target).closest('[data-role="tl-event"]')) return;
      e.preventDefault();
      const rect = col.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const hour = Math.max(0, Math.min(23, Math.floor(y / HOUR_PX)));
      const whenHour = new Date(day);
      whenHour.setHours(hour, 0, 0, 0);
      const whenDayStart = new Date(day);
      whenDayStart.setHours(9, 0, 0, 0);
      openContextMenu(e.clientX, e.clientY, [
        { header: formatDateLong(day) },
        { label: `New Event at ${formatTime(whenHour)}`, action: () => onCreate(whenHour) },
        { label: "New Event at 9:00 AM", action: () => onCreate(whenDayStart) },
      ]);
    });

    for (const ev of events) {
      if (ev.allDay) continue;
      if (!eventCoversDay(ev, day)) continue;
      col.appendChild(makeTimedBlock(ev, day, onEdit));
    }
    grid.appendChild(col);
  }
  body.appendChild(grid);

  // Now-marker — only render when "today" is within the visible range.
  if (days.some((d) => sameDay(d, today))) {
    const marker = document.createElement("div");
    applyStyle(marker, NOW_STYLE);
    const minutes = today.getHours() * 60 + today.getMinutes();
    marker.style.top = (minutes / 60) * HOUR_PX + "px";
    body.appendChild(marker);
  }

  root.appendChild(body);
  host.appendChild(root);
}

function eventCoversDay(ev, day) {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  return ev.dtStart < dayEnd && ev.dtEnd > dayStart;
}

function makeAllDayChip(ev, onEdit) {
  const chip = document.createElement("button");
  chip.type = "button";
  applyStyle(chip, ALLDAY_CHIP_STYLE);
  chip.dataset.role = "tl-event";
  chip.style.background = categoryColor(ev.category);
  chip.textContent = ev.title || "(untitled)";
  chip.addEventListener("mouseenter", () => {
    chip.style.filter = "brightness(1.15)";
  });
  chip.addEventListener("mouseleave", () => {
    chip.style.filter = "";
  });
  chip.addEventListener("click", (e) => {
    e.stopPropagation();
    onEdit(ev);
  });
  return chip;
}

function makeTimedBlock(ev, day, onEdit) {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  const startInDay = Math.max(ev.dtStart, dayStart);
  const endInDay = Math.min(ev.dtEnd, dayEnd);
  const topMin = (startInDay - dayStart) / 60_000;
  const heightMin = Math.max(15, (endInDay - startInDay) / 60_000);

  const block = document.createElement("button");
  block.type = "button";
  applyStyle(block, EVENT_STYLE);
  block.dataset.role = "tl-event";
  block.style.background = categoryColor(ev.category);
  block.style.top = (topMin / 60) * HOUR_PX + "px";
  block.style.height = (heightMin / 60) * HOUR_PX + "px";
  block.title =
    (ev.title || "(untitled)") +
    "\n" +
    formatTime(new Date(ev.dtStart)) +
    " – " +
    formatTime(new Date(ev.dtEnd));
  const timeLbl = document.createElement("span");
  applyStyle(timeLbl, EVENT_TIME_STYLE);
  timeLbl.textContent = formatTime(new Date(ev.dtStart));
  const titleLbl = document.createElement("span");
  applyStyle(titleLbl, EVENT_TITLE_STYLE);
  titleLbl.textContent = ev.title || "(untitled)";
  block.appendChild(timeLbl);
  block.appendChild(titleLbl);
  block.addEventListener("mouseenter", () => {
    block.style.filter = "brightness(1.15)";
  });
  block.addEventListener("mouseleave", () => {
    block.style.filter = "";
  });
  block.addEventListener("click", (e) => {
    e.stopPropagation();
    onEdit(ev);
  });
  return block;
}

function hourLabel(h) {
  if (h === 0) return "12 AM";
  if (h === 12) return "12 PM";
  if (h < 12) return h + " AM";
  return h - 12 + " PM";
}
