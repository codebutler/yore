// Clock — analog face + digital time + month calendar with prev/next
// nav. The face uses a Canvas widget with a draw callback that
// retriggers on a 1-second tick; the calendar grid re-runs its cell
// builder when the month or "today" changes.

import { createMutable, onMount, onCleanup } from "solid-js";
import { defineApp, VStack, HStack, Grid, Label, Button, Canvas } from "pc-ui";
import { now } from "../../time.js";
import { isMobile } from "../../mobile.js";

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

// Mobile flag is set once at boot (see js/mobile.js — pointer:coarse or
// ?mobile=1) and doesn't flip live, so reading it at module load is fine.
// All clock styles fork on this flag instead of leaning on a per-window
// `:host([mobile]) …` sheet (emotion's nested `:host()` doesn't compose
// correctly with the `&` parent reference inside a shadow).
const MOBILE = isMobile();

// CSS display dimensions for the canvas face (bitmap stays 140×140 so
// drawFace's hard-coded W/H math doesn't need to scale; CSS just stretches
// the bitmap up to 180px on desktop / fluid on mobile).
const FACE_CSS = MOBILE ? "min(78vw, 320px)" : "180px";
const applyFaceStyle = (el) => {
  el.style.width = FACE_CSS;
  el.style.height = FACE_CSS;
  el.style.alignSelf = "center";
};

const timeStyle = {
  fontFamily: "'Bitcount Single Ink', 'VT323', monospace",
  fontSize: MOBILE ? 32 : 22,
  textAlign: "center",
  color: "rgb(var(--c-accent) / 0.95)",
  letterSpacing: "0.05em",
};

const dateStyle = {
  textAlign: "center",
  fontSize: MOBILE ? 18 : 14,
  color: "rgb(var(--c-fg) / 0.7)",
  letterSpacing: "0.04em",
};

const calDowStyle = {
  textAlign: "center",
  fontSize: MOBILE ? 14 : 11,
  letterSpacing: "0.05em",
  padding: "2px 0",
  color: "rgb(var(--c-accent) / 0.8)",
};

const calCellBase = {
  textAlign: "center",
  fontSize: MOBILE ? 16 : 13,
  padding: MOBILE ? "8px 0" : "2px 0",
};
const calCellOther = { ...calCellBase, color: "rgb(var(--c-fg) / 0.3)" };
const calCellToday = {
  ...calCellBase,
  background: "rgb(var(--c-accent) / 0.25)",
  color: "rgb(var(--c-accent) / 1)",
  outline: "1px dashed rgb(var(--c-accent) / 0.6)",
};

const calTitleStyle = {
  flex: "1 1 auto",
  textAlign: "center",
  fontSize: 14,
  letterSpacing: "0.06em",
  color: "rgb(var(--c-accent) / 0.9)",
};

// Compact icon-only month nav (the < > buttons next to the calendar title).
const navButtonStyle = {
  fontSize: 14,
  lineHeight: 1,
  padding: "1px 6px",
  flex: "0 0 auto",
};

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
  for (const d of DOW) {
    cells.push(Label({ text: d, style: calDowStyle }));
  }
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push(Label({ text: String(daysInPrev - i), style: calCellOther }));
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday = isCurMonth && d === todayDate;
    cells.push(Label({ text: String(d), style: isToday ? calCellToday : calCellBase }));
  }
  const total = firstDow + daysInMonth;
  const trail = (7 - (total % 7)) % 7;
  for (let d = 1; d <= trail; d++) {
    cells.push(Label({ text: String(d), style: calCellOther }));
  }
  return cells;
}

function Clock() {
  const state = createMutable({
    tick: now(),
    view: { year: now().getFullYear(), month: now().getMonth() },
  });

  onMount(() => {
    const id = setInterval(() => {
      state.tick = now();
    }, 1000);
    onCleanup(() => clearInterval(id));
  });

  const fmtTime = () => {
    const t = state.tick;
    const h24 = t.getHours();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())} ${h24 >= 12 ? "PM" : "AM"}`;
  };
  const fmtDate = () => {
    const t = state.tick;
    return `${MONTHS[t.getMonth()].slice(0, 3)} ${t.getDate()}, ${t.getFullYear()}`;
  };

  const navMonth = (dir) => {
    let m = state.view.month + dir;
    let y = state.view.year;
    while (m < 0) {
      m += 12;
      y -= 1;
    }
    while (m > 11) {
      m -= 12;
      y += 1;
    }
    state.view = { year: y, month: m };
  };

  return VStack(
    { padding: 10, gap: 6 },
    Canvas({
      width: 140,
      height: 140,
      ref: applyFaceStyle,
      draw: (ctx) => drawFace(ctx, state.tick),
    }),
    Label({ text: fmtTime, style: timeStyle }),
    Label({ text: fmtDate, style: dateStyle }),
    VStack(
      { gap: 4 },
      HStack(
        {},
        Button({ label: "‹", style: navButtonStyle, onClick: () => navMonth(-1) }),
        Label({
          text: () => `${MONTHS[state.view.month]} ${state.view.year}`,
          style: calTitleStyle,
        }),
        Button({ label: "›", style: navButtonStyle, onClick: () => navMonth(+1) }),
      ),
      // Function-as-child: cells rebuild when state.view or state.tick
      // changes. Solid's html treats the function as a reactive boundary.
      Grid({ cols: 7, gap: 1 }, () => buildCalendarCells(state.view, state.tick)),
    ),
  );
}

export const { create } = defineApp({
  id: "clock",
  title: "Clock",
  size: [240, 420],
  noResize: true,
  utility: true,
  noMaximize: true,
  noMinimize: true,
  minWidth: 240,
  minHeight: 340,
  component: Clock,
});
