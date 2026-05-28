// Clock — Van/VanX rendering. Analog face (canvas), digital readout, and
// month calendar. Year pinned to 2003 via js/time.js (same source the
// taskbar clock uses), so "today" in the calendar reflects whatever
// real-world month/day the browser reports with the year forced.
//
// Reactive shape:
//   * tick fields (h/m/s — 24-hour, the digital binding maps to 12-hour
//     + AM/PM) — written every second
//   * day fields (todayY/todayM/todayD, dateLabel) — only re-assigned when
//     the calendar day actually flips, so the calendar grid binding stays
//     idle 86,399 of every 86,400 ticks (van.state skips writes of equal
//     values, which is the natural replacement for the old _lastDay /
//     _lastMonth / _lastYear dedup).
//   * view fields (viewYear/viewMonth) — user-driven navigation
//
// Bindings:
//   * digital time / date spans — function-children reading tick + day fields
//   * calendar title — function-child reading view fields
//   * calendar grid — function-child reading view + day fields; re-runs only
//     on month navigation or day-flip
//   * canvas — drawn imperatively, but wrapped in a van.derive so the
//     redraw fires whenever a tick field changes, no manual call site

import { van, vanX } from "../../../vendor/van/van.mjs";
import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { now } from "../../time.js";

const { div, span, button, canvas } = van.tags;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DOW = ["S", "M", "T", "W", "T", "F", "S"];
const pad2 = (n) => (n < 10 ? "0" + n : String(n));

export function create() {
  let win = /** @type {HTMLElement|null} */ (null);
  let tickInterval = /** @type {ReturnType<typeof setInterval>|null} */ (null);

  const state = vanX.reactive({
    // 24-hour clock for hand math; the digital binding maps to 12-hour + ampm.
    h: 0,
    m: 0,
    s: 0,
    dateLabel: "—",
    todayY: 0,
    todayM: 0,
    todayD: 0,
    viewYear: 0,
    viewMonth: 0,
  });

  function isVisible() {
    return !!(
      win &&
      win.isConnected &&
      !win.classList.contains("minimized") &&
      !win.dataset.closed
    );
  }

  function onQuit() {
    stopTicking();
    win = null;
  }

  async function show() {
    // Seed state from the wall clock BEFORE buildBody runs so the first
    // render lands with real values (no "12:00:00 AM" flash).
    syncFromNow();
    const d = now();
    state.viewYear = d.getFullYear();
    state.viewMonth = d.getMonth();

    await mountWindow({
      app: "clock",
      title: "Clock",
      singleton: true,
      minimized: true,
      noMinimize: true,
      noMaximize: true,
      utility: true,
      minWidth: 240,
      minHeight: 340,
      width: 240,
      height: 420,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      setup: wireUp,
    });
    showWindowGroup(win);
    startTicking();
  }

  function hide() {
    if (win) hideWindowGroup(win);
    stopTicking();
  }

  function wireUp(mountedWin) {
    win = mountedWin;
    if (typeof win.applyHeight === "function") win.applyHeight(420);
    // Pause ticking when minimized/hidden; resume on visible.
    const obs = new MutationObserver(() => {
      if (isVisible()) startTicking();
      else stopTicking();
    });
    obs.observe(win, { attributes: true, attributeFilter: ["class", "data-closed"] });
  }

  function buildBody() {
    const canvasEl = canvas({ class: "clock-face", width: 140, height: 140 });
    // Tie the canvas redraw to tick state via van.derive: the function
    // re-runs whenever any read state (h/m/s) changes, no explicit call
    // from tick() needed. Run once now so the initial face appears before
    // the first interval fires.
    van.derive(() => drawFace(canvasEl, state.h, state.m, state.s));

    return div(
      { class: "clock-body" },
      canvasEl,
      div(
        { class: "clock-digital" },
        span({ class: "clock-time" }, () => {
          const h12 = state.h % 12 === 0 ? 12 : state.h % 12;
          const ampm = state.h >= 12 ? "PM" : "AM";
          return `${h12}:${pad2(state.m)}:${pad2(state.s)} ${ampm}`;
        }),
        span({ class: "clock-date" }, () => state.dateLabel),
      ),
      div(
        { class: "clock-cal" },
        div(
          { class: "clock-cal-head" },
          button(
            { class: "clock-cal-nav", title: "Previous month", onclick: () => navMonth(-1) },
            span({ class: "px-icon px-chevron-left-2" }),
          ),
          span({ class: "clock-cal-title" }, () => `${MONTHS[state.viewMonth]} ${state.viewYear}`),
          button(
            { class: "clock-cal-nav", title: "Next month", onclick: () => navMonth(+1) },
            span({ class: "px-icon px-chevron-right-2" }),
          ),
        ),
        // Function-child must return ONE Node — return the .clock-cal-grid
        // div (containing all cells) and let Van swap the whole grid on
        // re-render. The grid is small (~40 cells) + only rebuilds on
        // month-navigation or day-flip, so a wholesale swap is fine.
        () => buildCalendarGrid(),
      ),
    );
  }

  function buildCalendarGrid() {
    const vy = state.viewYear;
    const vm = state.viewMonth;
    const firstDow = new Date(vy, vm, 1).getDay();
    const daysInMonth = new Date(vy, vm + 1, 0).getDate();
    const daysInPrev = new Date(vy, vm, 0).getDate();
    const isCurrentMonth = state.todayY === vy && state.todayM === vm;
    const todayDate = state.todayD;

    const cells = [];
    for (const d of DOW) cells.push(div({ class: "clock-cal-dow" }, d));
    // Leading days from previous month.
    for (let i = firstDow - 1; i >= 0; i--) {
      cells.push(div({ class: "clock-cal-cell is-other" }, String(daysInPrev - i)));
    }
    // Current month.
    for (let d = 1; d <= daysInMonth; d++) {
      const isToday = isCurrentMonth && d === todayDate;
      cells.push(div({ class: "clock-cal-cell" + (isToday ? " is-today" : "") }, String(d)));
    }
    // Trailing days from next month to round out the last week.
    const totalCells = firstDow + daysInMonth;
    const trailing = (7 - (totalCells % 7)) % 7;
    for (let d = 1; d <= trailing; d++) {
      cells.push(div({ class: "clock-cal-cell is-other" }, String(d)));
    }
    return div({ class: "clock-cal-grid" }, cells);
  }

  function navMonth(dir) {
    let vm = state.viewMonth + dir;
    let vy = state.viewYear;
    while (vm < 0) {
      vm += 12;
      vy -= 1;
    }
    while (vm > 11) {
      vm -= 12;
      vy += 1;
    }
    state.viewMonth = vm;
    state.viewYear = vy;
  }

  function startTicking() {
    if (tickInterval) return;
    syncFromNow();
    tickInterval = setInterval(syncFromNow, 1000);
  }

  function stopTicking() {
    if (tickInterval) {
      clearInterval(tickInterval);
      tickInterval = null;
    }
  }

  // Pull the wall clock into reactive state. van.state writes that don't
  // change the value are no-ops, so the day fields stay quiet across the
  // 86,400 ticks per day where they DON'T flip — the calendar binding
  // only re-runs on actual day changes (replaces the old _lastDay /
  // _lastMonth / _lastYear dedup).
  function syncFromNow() {
    const d = now();
    state.h = d.getHours();
    state.m = d.getMinutes();
    state.s = d.getSeconds();

    const dy = d.getFullYear();
    const dm = d.getMonth();
    const dd = d.getDate();
    if (state.todayD !== dd || state.todayM !== dm || state.todayY !== dy) {
      state.todayY = dy;
      state.todayM = dm;
      state.todayD = dd;
      state.dateLabel = `${MONTHS[dm].slice(0, 3)} ${dd}, ${dy}`;
    }
  }

  function drawFace(canvasEl, h24, m, s) {
    const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const W = canvasEl.width;
    const H = canvasEl.height;
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(cx, cy) - 3;
    const ctx = canvasEl.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = "butt";

    const ink = isDark ? "rgba(230,240,255,0.95)" : "rgba(20,40,90,0.95)";
    const second = isDark ? "rgba(255,120,120,0.95)" : "rgba(170,30,30,0.95)";

    // Outer circle.
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    // 12 hour ticks.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
      ctx.lineTo(cx + Math.cos(a) * (r - 2), cy + Math.sin(a) * (r - 2));
      ctx.stroke();
    }

    // 12-hour position for the hand sweep.
    const h12 = h24 % 12;
    const hourA = ((h12 + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
    const minA = ((m + s / 60) / 60) * Math.PI * 2 - Math.PI / 2;
    const secA = (s / 60) * Math.PI * 2 - Math.PI / 2;

    // Hour hand.
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(hourA) * (r * 0.5), cy + Math.sin(hourA) * (r * 0.5));
    ctx.stroke();

    // Minute hand.
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(minA) * (r * 0.78), cy + Math.sin(minA) * (r * 0.78));
    ctx.stroke();

    // Second hand.
    ctx.strokeStyle = second;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(secA) * (r * 0.85), cy + Math.sin(secA) * (r * 0.85));
    ctx.stroke();

    // Center hub.
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  return { show, hide, isVisible, onQuit };
}
