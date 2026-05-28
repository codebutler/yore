// Clock — Lit rendering variant. Analog face (canvas), digital readout,
// month calendar. Side-by-side with js/apps/clock/ (Van), clock-preact, and
// the original vanilla version (git history before eac1c79).
//
// Architecture choice — light-DOM LitElement:
//   We override `createRenderRoot() { return this; }` so the element
//   renders into LIGHT DOM rather than its own shadow root. The cb-body
//   already owns a shadow root for app isolation; pc's app convention is
//   that the existing `clock/style.css` gets adopted into that shadow.
//   If the LitElement opened its own shadow we'd have to either (a) re-
//   adopt the sheet into that inner shadow, or (b) duplicate the CSS via
//   `static styles = css\`...\``. Light DOM sidesteps both — the element
//   lives inside cb-body's shadow, and the adopted styles match its
//   children.
//
// Reactive properties (`static properties = { tick: { state: true } … }`)
// trigger a re-render via Lit's setter intercept; lit-html then diffs
// against the live DOM (no virtual DOM intermediate). `updated()` fires
// after each render — that's where we redraw the canvas.

import { LitElement, html, ref, createRef } from "../../../vendor/lit/lit.mjs";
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

class ClockLitBody extends LitElement {
  // `state: true` marks these as internal reactive state (no attribute
  // reflection). Setters fire Lit's re-render scheduler.
  static properties = {
    tick: { state: true },
    view: { state: true },
  };

  constructor() {
    super();
    const d = now();
    this.tick = d;
    this.view = { year: d.getFullYear(), month: d.getMonth() };
    /** Callback installed from outside via `bodyEl.isVisible = …`. Plain
        field, not a reactive property — we don't want isVisible identity
        churn to re-render. */
    this.isVisible = () => true;
    this._canvasRef = createRef();
    this._intervalId = null;
  }

  createRenderRoot() {
    // Light DOM — see header note.
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    if (!this._intervalId) {
      this._intervalId = setInterval(() => {
        if (this.isVisible()) this.tick = now();
      }, 1000);
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._intervalId) {
      clearInterval(this._intervalId);
      this._intervalId = null;
    }
  }

  // Fires after every render commit; the analog face is uncontrolled
  // (Lit never touches its pixels), so this is where we draw.
  updated() {
    if (this._canvasRef.value) drawFace(this._canvasRef.value, this.tick);
  }

  _navMonth(dir) {
    let m = this.view.month + dir;
    let y = this.view.year;
    while (m < 0) {
      m += 12;
      y -= 1;
    }
    while (m > 11) {
      m -= 12;
      y += 1;
    }
    // Assigning a new object identity triggers the setter → re-render.
    this.view = { year: y, month: m };
  }

  _renderCalendarGrid() {
    const view = this.view;
    const today = this.tick;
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
      cells.push(html`<div class="clock-cal-cell ${isToday ? "is-today" : ""}">${d}</div>`);
    }
    const totalCells = firstDow + daysInMonth;
    const trailing = (7 - (totalCells % 7)) % 7;
    for (let d = 1; d <= trailing; d++) {
      cells.push(html`<div class="clock-cal-cell is-other">${d}</div>`);
    }
    return html`<div class="clock-cal-grid">${cells}</div>`;
  }

  render() {
    const t = this.tick;
    const h24 = t.getHours();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    const ampm = h24 >= 12 ? "PM" : "AM";
    const dateLabel = `${MONTHS[t.getMonth()].slice(0, 3)} ${t.getDate()}, ${t.getFullYear()}`;

    return html`
      <div class="clock-body">
        <canvas ${ref(this._canvasRef)} class="clock-face" width="140" height="140"></canvas>
        <div class="clock-digital">
          <span class="clock-time">
            ${h12}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())} ${ampm}
          </span>
          <span class="clock-date">${dateLabel}</span>
        </div>
        <div class="clock-cal">
          <div class="clock-cal-head">
            <button class="clock-cal-nav" title="Previous month" @click=${() => this._navMonth(-1)}>
              <span class="px-icon px-chevron-left-2"></span>
            </button>
            <span class="clock-cal-title"> ${MONTHS[this.view.month]} ${this.view.year} </span>
            <button class="clock-cal-nav" title="Next month" @click=${() => this._navMonth(+1)}>
              <span class="px-icon px-chevron-right-2"></span>
            </button>
          </div>
          ${this._renderCalendarGrid()}
        </div>
      </div>
    `;
  }
}

if (!customElements.get("clock-lit-body")) {
  customElements.define("clock-lit-body", ClockLitBody);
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
  let bodyEl = /** @type {ClockLitBody|null} */ (null);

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
      app: "clock-lit",
      title: "Clock (Lit)",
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
        bodyEl = /** @type {ClockLitBody} */ (document.createElement("clock-lit-body"));
        bodyEl.isVisible = isVisible;
        return bodyEl;
      },
      setup: (w) => {
        win = w;
        if (typeof win.applyHeight === "function") win.applyHeight(420);
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    // disconnectedCallback handles interval cleanup when the element is
    // removed from the DOM (registry's sweep removes the cb-window).
    win = null;
    bodyEl = null;
  }

  return { show, hide, isVisible, onQuit };
}
