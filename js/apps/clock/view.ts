// Clock view (sdk/gui toolkit, DOM-free): analog face + digital readout +
// month calendar. The year is pinned to 2003 via js/time.js (same source the
// taskbar clock uses), so "today" in the calendar reflects whatever real-world
// month/day the browser reports, with the year forced.
//
// The analog face draws into a fixed 140×140 backing store upscaled to a
// 180×180 CSS box with pixelated rendering — the classic app's deliberate
// crunchy pixel-edge look (Canvas.backing + .pixelated(), not the default
// CSS-size × dpr crisp mode).

import {
  Window,
  Box,
  Label,
  Button,
  Canvas,
  Icon,
  Grid,
  signal,
  computed,
  effect,
  bindWidget,
  accent,
  fg,
  prefersDark,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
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

// Analog face, drawn in BACKING pixels (140×140) — geometry identical to the
// classic drawFace. `dark` picks concrete ink colors: a canvas fillStyle
// can't resolve the CSS token vars.
function drawFace(
  ctx: OffscreenCanvasRenderingContext2D,
  W: number,
  H: number,
  d: Date,
  dark: boolean,
): void {
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(cx, cy) - 3;
  ctx.clearRect(0, 0, W, H);
  ctx.lineCap = "butt";

  const ink = dark ? "rgba(230,240,255,0.95)" : "rgba(20,40,90,0.95)";
  const second = dark ? "rgba(255,120,120,0.95)" : "rgba(170,30,30,0.95)";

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

export interface ClockView {
  /** Reset the calendar to the current month + refresh the time — the classic
   *  show() behavior, run by the instance on every show. */
  resync(): void;
  dispose(): void;
}

function clockView(cx: ViewCx): { root: Window; resync(): void; stopTick(): void } {
  const mobile = isMobile();
  const time = signal(now());
  const boot = now();
  const viewYear = signal(boot.getFullYear());
  const viewMonth = signal(boot.getMonth()); // 0-11

  // The calendar only cares about the DAY; a numeric stamp lets the memo
  // dedupe so the grid doesn't rebuild on every second tick.
  const todayStamp = computed(() => {
    const d = time.get();
    return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
  });

  function nav(dir: number): void {
    let m = viewMonth.get() + dir;
    let y = viewYear.get();
    while (m < 0) {
      m += 12;
      y -= 1;
    }
    while (m > 11) {
      m -= 12;
      y += 1;
    }
    viewMonth.set(m);
    viewYear.set(y);
  }
  cx.action("prev-month", () => nav(-1));
  cx.action("next-month", () => nav(1));
  // Keyboard month nav — an addition over the classic app, which had none.
  cx.bindKeys({ arrowleft: "prev-month", arrowright: "next-month" });

  // 1s tick, paused while the window is minimized/hidden (chrome.visible —
  // the classic app did this with a MutationObserver on the cb-window).
  let timer: ReturnType<typeof setInterval> | undefined;
  function stopTick(): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }
  effect(() => {
    if (cx.chrome.visible.get()) {
      time.set(now());
      if (timer === undefined) timer = setInterval(() => time.set(now()), 1000);
    } else {
      stopTick();
    }
  });

  function resync(): void {
    const d = now();
    time.set(d);
    viewYear.set(d.getFullYear());
    viewMonth.set(d.getMonth());
  }

  // ── Analog face ──────────────────────────────────────────────────────
  const face = new Canvas()
    .backing(140, 140)
    .pixelated()
    .w(mobile ? "min(78vw, 320px)" : 180)
    .h(mobile ? "min(78vw, 320px)" : 180)
    .flexNone()
    .paint((ctx, size) => drawFace(ctx, size.w, size.h, time.get(), prefersDark()));

  // ── Digital readout ──────────────────────────────────────────────────
  const timeText = computed(() => {
    const d = time.get();
    let h = d.getHours();
    const m = d.getMinutes();
    const s = d.getSeconds();
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12;
    if (h === 0) h = 12;
    const mm = m < 10 ? "0" + m : String(m);
    const ss = s < 10 ? "0" + s : String(s);
    return `${h}:${mm}:${ss} ${ampm}`;
  });
  const dateText = computed(() => {
    const d = time.get();
    return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}`;
  });

  const digital = new Box()
    .flexCol()
    .items("center")
    .lineHeight(1.1)
    .child(
      new Label()
        .size(mobile ? 32 : 22)
        .color(accent(0.95))
        .letterSpacing(0.05)
        .bindText(timeText),
    )
    .child(
      new Label()
        .size(mobile ? 18 : 14)
        .color(fg(0.7))
        .letterSpacing(0.04)
        .bindText(dateText),
    );

  // ── Month calendar ───────────────────────────────────────────────────
  // Standard button face, just compact (no dialog-min-width) for a small
  // icon-only nav control — default border/hover wash, not a hand-rolled one.
  const navBtn = (icon: string, action: string, tip: string) =>
    new Button()
      .minW(0)
      .padY(1)
      .padX(6)
      .size(14)
      .lineHeight(1)
      .tooltip(tip)
      .child(new Icon(icon))
      .onClick(() => cx.dispatch(action));

  const calTitle = new Label()
    .grow()
    .align("center")
    .bindText(computed(() => `${MONTHS[viewMonth.get()]} ${viewYear.get()}`));

  const calHead = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .mB(4)
    .size(14)
    .color(accent(0.9))
    .letterSpacing(0.06)
    .child(navBtn("chevron-left-2", "prev-month", "Previous month"))
    .child(calTitle)
    .child(navBtn("chevron-right-2", "next-month", "Next month"));

  const cell = (text: string): Label => {
    const el = new Label()
      .align("center")
      .padY(mobile ? 8 : 2)
      .text(text);
    if (mobile) el.size(16);
    return el;
  };

  // The grid recomputes wholesale on month nav / day change — rebuild-all via
  // bindWidget is deliberate (tiny list, no retained per-cell state).
  const calGrid = bindWidget(() => {
    const year = viewYear.get();
    const month = viewMonth.get();
    const stamp = todayStamp.get();
    const grid = new Grid().cols(7).gap(1).size(13);
    for (const d of DOW) {
      const el = cell(d).color(accent(0.8)).letterSpacing(0.05);
      el.size(mobile ? 14 : 11);
      grid.child(el);
    }
    const firstDow = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrev = new Date(year, month, 0).getDate();
    // Leading days from the previous month.
    for (let i = firstDow - 1; i >= 0; i--) {
      grid.child(cell(String(daysInPrev - i)).color(fg(0.3)));
    }
    // Current month.
    for (let d = 1; d <= daysInMonth; d++) {
      const el = cell(String(d));
      if (stamp === year * 10000 + month * 100 + d) {
        el.bg(accent(0.25))
          .color(accent(1))
          .outline(`1px dashed ${accent(0.6)}`);
      }
      grid.child(el);
    }
    // Trailing days from the next month to round out the last week.
    const totalCells = firstDow + daysInMonth;
    const trailing = (7 - (totalCells % 7)) % 7;
    for (let d = 1; d <= trailing; d++) {
      grid.child(cell(String(d)).color(fg(0.3)));
    }
    return grid;
  });

  const cal = new Box().wFull().borderTop(accent(0.3)).padT(8).child(calHead).child(calGrid);
  if (mobile) cal.maxW(460);

  // ── Assembly ─────────────────────────────────────────────────────────
  const body = new Box()
    .flexCol()
    .items("center")
    .gap(mobile ? 18 : 8)
    .color(fg(0.9))
    .child(face)
    .child(digital)
    .child(cal);
  if (mobile) {
    body
      .fill()
      .justify("around")
      .padT(24)
      .padX(20)
      .padB("calc(24px + env(safe-area-inset-bottom))");
  } else {
    body.padT(12).padX(14).padB(14);
  }

  const root = new Window(cx.chrome).fill().child(body);
  return { root, resync, stopTick };
}

export function buildClockView(chrome: WindowChrome): ClockView {
  const { resync, stopTick, dispose } = mountView(chrome, clockView);
  // Effects stop re-running on dispose but don't run their else-branch —
  // clear the live interval explicitly.
  return { resync, dispose: () => (dispose(), stopTick()) };
}
