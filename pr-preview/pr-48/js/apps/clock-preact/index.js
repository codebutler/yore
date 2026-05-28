// Clock — Preact + htm rendering variant. Analog face (canvas), digital
// readout, month calendar. Side-by-side with js/apps/clock/ (Van) and the
// original vanilla version (see git history before eac1c79) for a
// framework comparison during the exploration.
//
// Architecture:
//   * Single <Clock/> function component owns all state via hooks.
//   * Tick → useEffect with setInterval, gated by an isVisible callback
//     passed in from the app-mount integration (so the timer pauses when
//     the window is minimized).
//   * Canvas redraw → useEffect with [now] dep; the canvas is uncontrolled
//     (Preact owns the <canvas> element via a ref, draws are imperative).
//   * Calendar nav → setView callback with the function-updater form so
//     we don't re-close over a stale view.
//
// Mounting:
//   * body() returns an empty wrapper div; setup() captures `win` and
//     THEN calls render(...) into the wrapper. Doing render in setup (not
//     body) ensures isVisible() sees a non-null win on the first tick.

import { h, render, useState, useEffect, useRef, htm } from "../../../vendor/preact/preact.mjs";

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`).
// We reuse the existing clock style.css so the visual matches the other variants.
const styleSheet = importCss(import.meta.url, "../clock/style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { now } from "../../time.js";

const html = htm.bind(h);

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

function CalendarGrid({ view, today }) {
  const firstDow = new Date(view.year, view.month, 1).getDay();
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const daysInPrev = new Date(view.year, view.month, 0).getDate();
  const isCurMonth = today.getFullYear() === view.year && today.getMonth() === view.month;
  const todayDate = today.getDate();

  const cells = [];
  DOW.forEach((d, i) => cells.push(html`<div key=${"dow-" + i} class="clock-cal-dow">${d}</div>`));
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push(
      html`<div key=${"prev-" + i} class="clock-cal-cell is-other">${daysInPrev - i}</div>`,
    );
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday = isCurMonth && d === todayDate;
    cells.push(
      html`<div key=${"d-" + d} class=${"clock-cal-cell" + (isToday ? " is-today" : "")}>
        ${d}
      </div>`,
    );
  }
  const totalCells = firstDow + daysInMonth;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let d = 1; d <= trailing; d++) {
    cells.push(html`<div key=${"next-" + d} class="clock-cal-cell is-other">${d}</div>`);
  }
  return html`<div class="clock-cal-grid">${cells}</div>`;
}

function Clock({ isVisible }) {
  const [tick, setTick] = useState(() => now());
  const [view, setView] = useState(() => {
    const d = now();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const canvasRef = useRef(null);

  // Tick interval — gated by visibility so a hidden/minimized window
  // doesn't schedule pointless redraws.
  useEffect(() => {
    const id = setInterval(() => {
      if (isVisible()) setTick(now());
    }, 1000);
    return () => clearInterval(id);
  }, [isVisible]);

  // Redraw the analog face whenever `tick` changes. The <canvas> itself is
  // uncontrolled — Preact never touches its contents, only the ref.
  useEffect(() => {
    if (canvasRef.current) drawFace(canvasRef.current, tick);
  }, [tick]);

  const h24 = tick.getHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ampm = h24 >= 12 ? "PM" : "AM";
  const dateLabel = `${MONTHS[tick.getMonth()].slice(0, 3)} ${tick.getDate()}, ${tick.getFullYear()}`;

  const navMonth = (dir) => {
    setView(({ year, month }) => {
      let m = month + dir;
      let y = year;
      while (m < 0) {
        m += 12;
        y -= 1;
      }
      while (m > 11) {
        m -= 12;
        y += 1;
      }
      return { year: y, month: m };
    });
  };

  return html`
    <div class="clock-body">
      <canvas ref=${canvasRef} class="clock-face" width="140" height="140"></canvas>
      <div class="clock-digital">
        <span class="clock-time">
          ${h12}:${pad2(tick.getMinutes())}:${pad2(tick.getSeconds())} ${ampm}
        </span>
        <span class="clock-date">${dateLabel}</span>
      </div>
      <div class="clock-cal">
        <div class="clock-cal-head">
          <button class="clock-cal-nav" title="Previous month" onClick=${() => navMonth(-1)}>
            <span class="px-icon px-chevron-left-2"></span>
          </button>
          <span class="clock-cal-title">${MONTHS[view.month]} ${view.year}</span>
          <button class="clock-cal-nav" title="Next month" onClick=${() => navMonth(+1)}>
            <span class="px-icon px-chevron-right-2"></span>
          </button>
        </div>
        <${CalendarGrid} view=${view} today=${tick} />
      </div>
    </div>
  `;
}

function drawFace(canvasEl, d) {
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

  ctx.strokeStyle = ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
    ctx.lineTo(cx + Math.cos(a) * (r - 2), cy + Math.sin(a) * (r - 2));
    ctx.stroke();
  }

  const h12 = d.getHours() % 12;
  const m = d.getMinutes();
  const s = d.getSeconds();
  const hourA = ((h12 + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
  const minA = ((m + s / 60) / 60) * Math.PI * 2 - Math.PI / 2;
  const secA = (s / 60) * Math.PI * 2 - Math.PI / 2;

  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(hourA) * (r * 0.5), cy + Math.sin(hourA) * (r * 0.5));
  ctx.stroke();

  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(minA) * (r * 0.78), cy + Math.sin(minA) * (r * 0.78));
  ctx.stroke();

  ctx.strokeStyle = second;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(secA) * (r * 0.85), cy + Math.sin(secA) * (r * 0.85));
  ctx.stroke();

  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(cx, cy, 2, 0, Math.PI * 2);
  ctx.fill();
}

export function create() {
  let win = /** @type {HTMLElement|null} */ (null);
  let container = /** @type {HTMLElement|null} */ (null);

  function isVisible() {
    return !!(
      win &&
      win.isConnected &&
      !win.classList.contains("minimized") &&
      !win.dataset.closed
    );
  }

  async function show() {
    await mountWindow({
      app: "clock-preact",
      title: "Clock (Preact)",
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
      body: () => {
        container = document.createElement("div");
        return container;
      },
      setup: (w) => {
        win = w;
        if (typeof win.applyHeight === "function") win.applyHeight(420);
        // Render AFTER win is set so the Clock's first tick effect sees a
        // valid isVisible(). The Preact tree persists across show/hide
        // (singleton window); we tear it down in onQuit.
        render(html`<${Clock} isVisible=${isVisible} />`, container);
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    // Unmounts the Preact tree and runs effect cleanups (clearInterval).
    if (container) render(null, container);
    win = null;
    container = null;
  }

  return { show, hide, isVisible, onQuit };
}
