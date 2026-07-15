// Week view — 7-column timeline, hourly rows from 0:00–23:00. Timed
// events are absolutely positioned blocks; all-day events sit in the
// header strip above the timeline. Clicking empty space in a column
// creates an event starting at the rounded-down hour for that slot.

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
import { openContextMenu } from "../../../../sdk/gui/menu.ts";
import { now } from "../../../time.js";

const HOUR_PX = 30;
const HOURS = 24;

export function render(host, opts) {
  renderTimeline(host, opts, 7);
}

export function unmount() {}

// Shared between week + day. cols = 7 → week, 1 → day.
export function renderTimeline(host, { focusDate, events: rawEvents, onCreate, onEdit }, cols) {
  host.replaceChildren();
  const root = document.createElement("div");
  root.className = "cal-tl";
  root.style.setProperty("--cal-tl-hour-px", HOUR_PX + "px");
  root.style.setProperty("--cal-tl-cols", String(cols));

  const start = cols === 7 ? startOfWeek(focusDate) : startOfDay(focusDate);
  const days = [];
  for (let i = 0; i < cols; i++) days.push(addDays(start, i));
  const today = now();
  const winStart = start.getTime();
  const winEnd = addDays(start, cols).getTime();
  const events = expandEvents(rawEvents, { start: winStart, end: winEnd });

  // Header row: blank gutter cell + per-day labels.
  const header = document.createElement("div");
  header.className = "cal-tl-header";
  const gutterHead = document.createElement("div");
  gutterHead.className = "cal-tl-gutter-cell";
  header.appendChild(gutterHead);
  for (const day of days) {
    const cell = document.createElement("div");
    cell.className = "cal-tl-dayhead";
    if (sameDay(day, today)) cell.dataset.today = "1";
    const dow = document.createElement("span");
    dow.className = "cal-tl-dow";
    dow.textContent = WEEKDAY_LABELS[day.getDay()];
    const dateLbl = document.createElement("span");
    dateLbl.className = "cal-tl-date";
    dateLbl.textContent = formatDateShort(day);
    cell.appendChild(dow);
    cell.appendChild(dateLbl);
    header.appendChild(cell);
  }
  root.appendChild(header);

  // All-day strip — one row of chips per day. Hidden when no all-day
  // events fall within the visible range.
  const allDayStrip = document.createElement("div");
  allDayStrip.className = "cal-tl-allday";
  const gutterAd = document.createElement("div");
  gutterAd.className = "cal-tl-gutter-cell";
  gutterAd.textContent = "all-day";
  allDayStrip.appendChild(gutterAd);
  let anyAllDay = false;
  for (const day of days) {
    const cell = document.createElement("div");
    cell.className = "cal-tl-allday-cell";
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
  body.className = "cal-tl-body";
  const gutter = document.createElement("div");
  gutter.className = "cal-tl-gutter";
  for (let h = 0; h < HOURS; h++) {
    const hr = document.createElement("div");
    hr.className = "cal-tl-hour-label";
    hr.style.top = h * HOUR_PX + "px";
    hr.textContent = hourLabel(h);
    gutter.appendChild(hr);
  }
  body.appendChild(gutter);

  const grid = document.createElement("div");
  grid.className = "cal-tl-grid";
  grid.style.height = HOURS * HOUR_PX + "px";
  for (const day of days) {
    const col = document.createElement("div");
    col.className = "cal-tl-col";
    if (sameDay(day, today)) col.dataset.today = "1";
    col.addEventListener("click", (e) => {
      if (/** @type {Element} */ (e.target).closest(".cal-tl-event")) return;
      const rect = col.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const hour = Math.max(0, Math.min(23, Math.floor(y / HOUR_PX)));
      const when = new Date(day);
      when.setHours(hour, 0, 0, 0);
      onCreate(when);
    });
    col.addEventListener("contextmenu", (e) => {
      if (/** @type {Element} */ (e.target).closest(".cal-tl-event")) return;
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
    marker.className = "cal-tl-now";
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
  chip.className = "cal-tl-allday-chip";
  chip.style.setProperty("--cal-chip-color", categoryColor(ev.category));
  chip.textContent = ev.title || "(untitled)";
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
  block.className = "cal-tl-event";
  block.style.setProperty("--cal-chip-color", categoryColor(ev.category));
  block.style.top = (topMin / 60) * HOUR_PX + "px";
  block.style.height = (heightMin / 60) * HOUR_PX + "px";
  block.title =
    (ev.title || "(untitled)") +
    "\n" +
    formatTime(new Date(ev.dtStart)) +
    " – " +
    formatTime(new Date(ev.dtEnd));
  const timeLbl = document.createElement("span");
  timeLbl.className = "cal-tl-event-time";
  timeLbl.textContent = formatTime(new Date(ev.dtStart));
  const titleLbl = document.createElement("span");
  titleLbl.className = "cal-tl-event-title";
  titleLbl.textContent = ev.title || "(untitled)";
  block.appendChild(timeLbl);
  block.appendChild(titleLbl);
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
