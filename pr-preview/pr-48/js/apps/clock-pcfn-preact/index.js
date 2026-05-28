// Clock on pcfn-preact — single Preact function component.
//
// State via useSignal; tick interval via useEffect(fn, []) for once-on-mount
// setup with cleanup; canvas draw via the Canvas widget's built-in effect.

import { useSignal, useEffect } from "../../../vendor/preact/preact.mjs";
import {
  defineApp,
  VStack,
  HStack,
  Grid,
  Label,
  Button,
  Canvas,
} from "../../lib/pcfn-preact/index.js";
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

function drawFace(ctx, d) {
  const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const W = 140;
  const H = 140;
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(cx, cy) - 3;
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

function buildCalendarCells(view, today) {
  const firstDow = new Date(view.year, view.month, 1).getDay();
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const daysInPrev = new Date(view.year, view.month, 0).getDate();
  const isCurMonth = today.getFullYear() === view.year && today.getMonth() === view.month;
  const todayDate = today.getDate();

  const cells = [];
  for (const d of DOW) cells.push(Label({ text: d, className: "clock-cal-dow" }));
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push(Label({ text: String(daysInPrev - i), className: "clock-cal-cell is-other" }));
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday = isCurMonth && d === todayDate;
    cells.push(
      Label({ text: String(d), className: "clock-cal-cell" + (isToday ? " is-today" : "") }),
    );
  }
  const total = firstDow + daysInMonth;
  const trail = (7 - (total % 7)) % 7;
  for (let d = 1; d <= trail; d++) {
    cells.push(Label({ text: String(d), className: "clock-cal-cell is-other" }));
  }
  return cells;
}

function Clock() {
  const tick = useSignal(now());
  const view = useSignal({ year: now().getFullYear(), month: now().getMonth() });

  // Mount-only interval — useEffect with empty deps. Cleanup returns the
  // dispose fn, just like React.
  useEffect(() => {
    const id = setInterval(() => {
      tick.value = now();
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const fmtTime = () => {
    const t = tick.value;
    const h24 = t.getHours();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())} ${h24 >= 12 ? "PM" : "AM"}`;
  };
  const fmtDate = () => {
    const t = tick.value;
    return `${MONTHS[t.getMonth()].slice(0, 3)} ${t.getDate()}, ${t.getFullYear()}`;
  };

  const navMonth = (dir) => {
    let m = view.value.month + dir;
    let y = view.value.year;
    while (m < 0) {
      m += 12;
      y -= 1;
    }
    while (m > 11) {
      m -= 12;
      y += 1;
    }
    view.value = { year: y, month: m };
  };

  return VStack(
    { padding: 10, gap: 6, className: "clock-body" },
    Canvas({
      width: 140,
      height: 140,
      className: "clock-face",
      // Preact's component re-runs on tick change; draw runs in useEffect
      // after each render (no deps array) so it picks up the new tick.
      draw: (ctx) => drawFace(ctx, tick.value),
    }),
    VStack(
      { gap: 0, className: "clock-digital" },
      Label({ text: fmtTime, className: "clock-time" }),
      Label({ text: fmtDate, className: "clock-date" }),
    ),
    VStack(
      { gap: 4, className: "clock-cal" },
      HStack(
        { className: "clock-cal-head" },
        Button({ label: "‹", className: "clock-cal-nav", onClick: () => navMonth(-1) }),
        Label({
          text: () => `${MONTHS[view.value.month]} ${view.value.year}`,
          className: "clock-cal-title",
        }),
        Button({ label: "›", className: "clock-cal-nav", onClick: () => navMonth(+1) }),
      ),
      // Cells rebuild on each component render — which happens whenever
      // view or tick changes (the component-body signal reads subscribe).
      Grid(
        { className: "clock-cal-grid", cols: 7, gap: 1 },
        ...buildCalendarCells(view.value, tick.value),
      ),
    ),
  );
}

export const { create } = defineApp({
  id: "clock-pcfn-preact",
  title: "Clock (pcfn Preact)",
  size: [240, 420],
  noResize: true,
  utility: true,
  noMaximize: true,
  noMinimize: true,
  minWidth: 240,
  minHeight: 340,
  component: Clock,
});
