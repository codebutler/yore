// Clock — Solid rendering variant. Analog face (canvas), digital readout,
// month calendar. Side-by-side with js/apps/clock/ (Van), clock-preact,
// clock-lit, and the original vanilla version (git history before eac1c79).
//
// Architecture:
//   * Single Clock function component. Solid components run ONCE — the
//     function body executes at mount only; reactivity flows through
//     signals (createSignal) and effects (createEffect / template
//     thunks). There is no re-render of the component function.
//   * Template uses solid-js/html — tagged-template HTML with `${() => …}`
//     marking reactive boundaries. The thunk re-runs when any signal it
//     reads changes; only that text node / attribute updates, no diff.
//   * Tick interval lives at the component scope; onCleanup ties it to
//     the render root's lifetime (auto-cleared when render() is disposed).
//   * Canvas redraw goes through createEffect — reads tick() inside, so
//     Solid auto-tracks the dep. No deps array to maintain.

import {
  createSignal,
  createEffect,
  onCleanup,
  render,
  html,
} from "../../../vendor/solid/solid.mjs";

import { importCss } from "../../css-import.js";
// Reuses the existing clock CSS adopted into the cb-body shadow.
const styleSheet = importCss(import.meta.url, "../clock/style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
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
const pad2 = (n) => (n < 10 ? "0" + n : String(n));

function Clock(props) {
  const [tick, setTick] = createSignal(now());
  const [view, setView] = createSignal(
    (() => {
      const d = now();
      return { year: d.getFullYear(), month: d.getMonth() };
    })(),
  );
  let canvasRef;

  // Tick interval — gated by visibility so a hidden window doesn't
  // schedule pointless redraws. onCleanup is tied to the parent reactive
  // owner (the render root): when render(...)'s dispose fn is called,
  // this cleanup fires automatically.
  const intervalId = setInterval(() => {
    if (props.isVisible()) setTick(now());
  }, 1000);
  onCleanup(() => clearInterval(intervalId));

  // Auto-tracked: reading tick() inside subscribes to it. No deps array
  // to maintain (compare React's useEffect(fn, [deps])).
  createEffect(() => {
    if (canvasRef) drawFace(canvasRef, tick());
  });

  const navMonth = (dir) => {
    const v = view();
    let m = v.month + dir;
    let y = v.year;
    while (m < 0) {
      m += 12;
      y -= 1;
    }
    while (m > 11) {
      m -= 12;
      y += 1;
    }
    setView({ year: y, month: m });
  };

  // solid-js/html: `${() => expr}` is a reactive boundary — the thunk
  // re-runs when its tracked signals change, and only the affected text
  // node / attribute updates (no virtual DOM diff over the whole subtree).
  return html`
    <div class="clock-body">
      <canvas ref=${(el) => (canvasRef = el)} class="clock-face" width="140" height="140"></canvas>
      <div class="clock-digital">
        <span class="clock-time">${() => digitalTime(tick())}</span>
        <span class="clock-date">${() => dateLabel(tick())}</span>
      </div>
      <div class="clock-cal">
        <div class="clock-cal-head">
          <button class="clock-cal-nav" title="Previous month" onclick=${() => navMonth(-1)}>
            <span class="px-icon px-chevron-left-2"></span>
          </button>
          <span class="clock-cal-title"> ${() => `${MONTHS[view().month]} ${view().year}`} </span>
          <button class="clock-cal-nav" title="Next month" onclick=${() => navMonth(+1)}>
            <span class="px-icon px-chevron-right-2"></span>
          </button>
        </div>
        ${() => CalendarGrid(view(), tick())}
      </div>
    </div>
  `;
}

function digitalTime(t) {
  const h24 = t.getHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ampm = h24 >= 12 ? "PM" : "AM";
  return `${h12}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())} ${ampm}`;
}

function dateLabel(t) {
  return `${MONTHS[t.getMonth()].slice(0, 3)} ${t.getDate()}, ${t.getFullYear()}`;
}

function CalendarGrid(view, today) {
  const firstDow = new Date(view.year, view.month, 1).getDay();
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const daysInPrev = new Date(view.year, view.month, 0).getDate();
  const isCurMonth = today.getFullYear() === view.year && today.getMonth() === view.month;
  const todayDate = today.getDate();

  const cells = [];
  DOW.forEach((d) => cells.push(html`<div class="clock-cal-dow">${d}</div>`));
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push(html`<div class="clock-cal-cell is-other">${daysInPrev - i}</div>`);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday = isCurMonth && d === todayDate;
    cells.push(html`<div class=${"clock-cal-cell" + (isToday ? " is-today" : "")}>${d}</div>`);
  }
  const totalCells = firstDow + daysInMonth;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let d = 1; d <= trailing; d++) {
    cells.push(html`<div class="clock-cal-cell is-other">${d}</div>`);
  }
  return html`<div class="clock-cal-grid">${cells}</div>`;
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
  let disposeSolid = /** @type {(() => void)|null} */ (null);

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
      app: "clock-solid",
      title: "Clock (Solid)",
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
        // render(fn, container) returns a dispose function. We capture it
        // for onQuit so we can tear down the Solid tree explicitly (which
        // runs all onCleanup callbacks, including the setInterval clear).
        disposeSolid = render(() => html`<${Clock} isVisible=${isVisible} />`, container);
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    if (disposeSolid) disposeSolid();
    disposeSolid = null;
    win = null;
    container = null;
  }

  return { show, hide, isVisible, onQuit };
}
