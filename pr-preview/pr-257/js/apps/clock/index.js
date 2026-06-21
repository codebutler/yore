// Clock — analog face + digital readout + month calendar. The year is
// pinned to 2003 via js/time.js (same source the taskbar clock uses),
// so "today" in the calendar reflects whatever real-world month/day the
// browser reports, with the year forced.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { now } from "../../time.js";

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

// Factory: registry calls this on first launch and holds the returned
// instance until all of the app's windows close and its tray icons
// clear. Closure-local state inside create() is released for GC at
// that point — next launch builds a fresh instance.
export function create() {
  let win = null;
  let canvas = null;
  let timeEl = null;
  let dateEl = null;
  let calTitleEl = null;
  let calGridEl = null;
  let tickInterval = null;
  let viewYear = 0;
  let viewMonth = 0; // 0-11
  let _lastDay = -1,
    _lastMonth = -1,
    _lastYear = -1;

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
    win = canvas = timeEl = dateEl = calTitleEl = calGridEl = null;
  }

  async function show() {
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
      body: () => loadTemplate("js/apps/clock/template.html", "tpl-clock"),
      setup: wireUp,
    });
    showWindowGroup(win);
    const d = now();
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();
    renderAll();
    startTicking();
  }

  function hide() {
    if (win) hideWindowGroup(win);
    stopTicking();
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    if (typeof win.applyHeight === "function") win.applyHeight(420);

    canvas = root.querySelector(".clock-face");
    timeEl = root.querySelector(".clock-time");
    dateEl = root.querySelector(".clock-date");
    calTitleEl = root.querySelector(".clock-cal-title");
    calGridEl = root.querySelector(".clock-cal-grid");

    root.querySelectorAll(".clock-cal-nav").forEach((/** @type {HTMLElement} */ btn) => {
      btn.addEventListener("click", () => {
        const dir = parseInt(btn.dataset.dir, 10) || 0;
        viewMonth += dir;
        while (viewMonth < 0) {
          viewMonth += 12;
          viewYear -= 1;
        }
        while (viewMonth > 11) {
          viewMonth -= 12;
          viewYear += 1;
        }
        renderCalendar();
      });
    });

    // Pause ticking when minimized/hidden; resume on visible.
    const obs = new MutationObserver(() => {
      if (isVisible()) startTicking();
      else stopTicking();
    });
    obs.observe(win, { attributes: true, attributeFilter: ["class", "data-closed"] });
  }

  function startTicking() {
    if (tickInterval) return;
    tick();
    tickInterval = setInterval(tick, 1000);
  }

  function stopTicking() {
    if (tickInterval) {
      clearInterval(tickInterval);
      tickInterval = null;
    }
  }

  function tick() {
    if (!isVisible()) return;
    renderClock();
    // Calendar only needs redraw if the calendar day changed.
    const d = now();
    if (d.getDate() !== _lastDay || d.getMonth() !== _lastMonth || d.getFullYear() !== _lastYear) {
      _lastDay = d.getDate();
      _lastMonth = d.getMonth();
      _lastYear = d.getFullYear();
      renderCalendar();
    }
  }

  function renderAll() {
    renderClock();
    renderCalendar();
  }

  function renderClock() {
    const d = now();
    // Digital readout.
    let h = d.getHours();
    const m = d.getMinutes();
    const s = d.getSeconds();
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12;
    if (h === 0) h = 12;
    const mm = m < 10 ? "0" + m : m;
    const ss = s < 10 ? "0" + s : s;
    if (timeEl) timeEl.textContent = `${h}:${mm}:${ss} ${ampm}`;
    if (dateEl)
      dateEl.textContent = `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}`;
    // Analog face.
    drawFace(d);
  }

  function drawFace(d) {
    if (!canvas) return;
    const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const W = canvas.width;
    const H = canvas.height;
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(cx, cy) - 3;
    const ctx = canvas.getContext("2d");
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

    const h = d.getHours() % 12;
    const m = d.getMinutes();
    const s = d.getSeconds();
    const hourA = ((h + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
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

  function renderCalendar() {
    if (!calGridEl || !calTitleEl) return;
    calTitleEl.textContent = `${MONTHS[viewMonth]} ${viewYear}`;

    while (calGridEl.firstChild) calGridEl.removeChild(calGridEl.firstChild);
    // Day-of-week header row.
    for (const d of DOW) {
      const el = document.createElement("div");
      el.className = "clock-cal-dow";
      el.textContent = d;
      calGridEl.appendChild(el);
    }

    const firstDow = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const daysInPrev = new Date(viewYear, viewMonth, 0).getDate();
    const today = now();
    const isCurrentMonth = today.getFullYear() === viewYear && today.getMonth() === viewMonth;
    const todayDate = today.getDate();

    // Leading days from previous month.
    for (let i = firstDow - 1; i >= 0; i--) {
      const el = document.createElement("div");
      el.className = "clock-cal-cell is-other";
      el.textContent = String(daysInPrev - i);
      calGridEl.appendChild(el);
    }
    // Current month.
    for (let d = 1; d <= daysInMonth; d++) {
      const el = document.createElement("div");
      el.className = "clock-cal-cell";
      if (isCurrentMonth && d === todayDate) el.classList.add("is-today");
      el.textContent = String(d);
      calGridEl.appendChild(el);
    }
    // Trailing days from next month to round out the last week.
    const totalCells = firstDow + daysInMonth;
    const trailing = (7 - (totalCells % 7)) % 7;
    for (let d = 1; d <= trailing; d++) {
      const el = document.createElement("div");
      el.className = "clock-cal-cell is-other";
      el.textContent = String(d);
      calGridEl.appendChild(el);
    }
  }

  // Scripting verb (manifest `verbs:` — docs/cross-app-scripting.md).
  // Named currentTime so it doesn't shadow the imported now() helper;
  // the manifest maps the public `now` verb here via jsMethod.
  function currentTime() {
    const d = now();
    const pad = (n) => String(n).padStart(2, "0");
    return {
      iso:
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
        `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
      weekday: d.getDay(),
    };
  }

  return { show, hide, isVisible, onQuit, currentTime };
}
