// Clock view (sdk/gui toolkit, DOM-free): analog face + digital readout +
// month calendar. The year is pinned to 2003 via sdk/std/time.js (same source the
// taskbar clock uses), so "today" in the calendar reflects whatever real-world
// month/day the browser reports, with the year forced.
//
// The analog face draws into a fixed 140×140 backing store upscaled to a
// 180×180 CSS box with pixelated rendering — the classic app's deliberate
// crunchy pixel-edge look (Canvas.backing + .pixelated(), not the default
// CSS-size × dpr crisp mode).

import {
  colorPaint,
  Box,
  Label,
  Button,
  Canvas,
  Icon,
  Grid,
  bindWidget,
  accentColor as accent,
  foregroundColor as fg,
  rgbColor as rgb,
  viewportWidth,
  type CanvasPrimitive,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import { prefersDark } from "../../sdk/gui/color-scheme.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { buildMonthGrid } from "./month-grid.ts";
import { now } from "../../sdk/std/time.ts";
import { isMobile } from "../../sdk/system/environment.ts";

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
function faceScene(d: Date, dark: boolean): readonly CanvasPrimitive[] {
  const W = 140;
  const H = 140;
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(cx, cy) - 3;
  const ink = dark ? rgb(230, 240, 255, 0.95) : rgb(20, 40, 90, 0.95);
  const second = dark ? rgb(255, 120, 120, 0.95) : rgb(170, 30, 30, 0.95);
  const primitives: CanvasPrimitive[] = [];

  // Outer circle.
  primitives.push({
    type: "circle",
    center: [cx, cy],
    radius: r,
    stroke: colorPaint(ink),
    strokeWidth: 2,
  });

  // 12 hour ticks.
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    primitives.push({
      type: "line",
      from: [cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6)],
      to: [cx + Math.cos(a) * (r - 2), cy + Math.sin(a) * (r - 2)],
      color: colorPaint(ink),
      width: 2,
      cap: "butt",
    });
  }

  const h = d.getHours() % 12;
  const m = d.getMinutes();
  const s = d.getSeconds();
  const hourA = ((h + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
  const minA = ((m + s / 60) / 60) * Math.PI * 2 - Math.PI / 2;
  const secA = (s / 60) * Math.PI * 2 - Math.PI / 2;

  // Hour hand.
  primitives.push({
    type: "line",
    from: [cx, cy],
    to: [cx + Math.cos(hourA) * (r * 0.5), cy + Math.sin(hourA) * (r * 0.5)],
    color: colorPaint(ink),
    width: 3,
    cap: "butt",
  });

  // Minute hand.
  primitives.push({
    type: "line",
    from: [cx, cy],
    to: [cx + Math.cos(minA) * (r * 0.78), cy + Math.sin(minA) * (r * 0.78)],
    color: colorPaint(ink),
    width: 2,
    cap: "butt",
  });

  // Second hand.
  primitives.push({
    type: "line",
    from: [cx, cy],
    to: [cx + Math.cos(secA) * (r * 0.85), cy + Math.sin(secA) * (r * 0.85)],
    color: colorPaint(second),
    cap: "butt",
  });

  // Center hub.
  primitives.push({ type: "circle", center: [cx, cy], radius: 2, fill: colorPaint(ink) });
  return primitives;
}

export interface ClockView {
  /** Reset the calendar to the current month + refresh the time — the classic
   *  show() behavior, run by the instance on every show. */
  resync(): void;
  dispose(): void;
}

function clockView(cx: ViewCx): { root: Window; resync(): void; stopTick(): void } {
  const mobile = isMobile();
  const time = signal(new Date(now()));
  const boot = new Date(now());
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

  // 1s tick, paused while the window is minimized/hidden (window.showing —
  // the classic app did this with a MutationObserver on the yore-window).
  let timer: ReturnType<typeof setInterval> | undefined;
  function stopTick(): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }
  effect(() => {
    if (cx.window.showing.get()) {
      time.set(new Date(now()));
      if (timer === undefined) timer = setInterval(() => time.set(new Date(now())), 1000);
    } else {
      stopTick();
    }
  });

  function resync(): void {
    const d = new Date(now());
    time.set(d);
    viewYear.set(d.getFullYear());
    viewMonth.set(d.getMonth());
  }

  // ── Analog face ──────────────────────────────────────────────────────
  const face = new Canvas()
    .backing(140, 140)
    .pixelated()
    .w(mobile ? viewportWidth(78) : 180)
    .h(mobile ? viewportWidth(78) : 180)
    .maxW(mobile ? 320 : 180)
    .maxH(mobile ? 320 : 180)
    .flexNone()
    .ariaLabel("Analog clock face")
    .bindScene(computed(() => faceScene(time.get(), prefersDark(cx.window.requireEnvironment()))));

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
        .foreground(accent(0.95))
        .letterSpacing(0.05)
        .bindText(timeText),
    )
    .child(
      new Label()
        .size(mobile ? 18 : 14)
        .foreground(fg(0.7))
        .letterSpacing(0.04)
        .bindText(dateText),
    );

  // ── Month calendar ───────────────────────────────────────────────────
  // Standard Button face; only the compact calendar-header geometry is pinned.
  const navBtn = (icon: string, action: string, tip: string) =>
    new Button()
      .minW(0)
      .padY(1)
      .padX(6)
      .tooltip(tip)
      .ariaLabel(tip)
      .child(new Icon(icon))
      .onClick(() => {
        cx.dispatch(action);
      });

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
    .foreground(accent(0.9))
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
  // bindWidget is deliberate (tiny list, no retained per-cell state). The
  // month math lives in month-grid.ts (pure, headless).
  const calGrid = bindWidget(() => {
    const grid = new Grid().cols(7).gap(1).size(13);
    for (const d of DOW) {
      const el = cell(d).foreground(accent(0.8)).letterSpacing(0.05);
      el.size(mobile ? 14 : 11);
      grid.child(el);
    }
    for (const c of buildMonthGrid(viewYear.get(), viewMonth.get(), todayStamp.get())) {
      const el = cell(c.label);
      if (c.adjacent) el.foreground(fg(0.3));
      if (c.today) {
        el.background(accent(0.25)).foreground(accent(1)).outline(accent(0.6), 1, 0, "dashed");
      }
      grid.child(el);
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
    .foreground(fg(0.9))
    .child(face)
    .child(digital)
    .child(cal);
  if (mobile) {
    body.fill().justify("around").padT(24).padX(20).padBSafeArea(24);
  } else {
    body.padT(12).padX(14).padB(14);
  }

  cx.window.fill();
  const root = cx.window.child(body);
  return { root, resync, stopTick };
}

export function buildClockView(window: Window): ClockView {
  const { resync, stopTick, dispose } = mountView(window, clockView);
  // Effects stop re-running on dispose but don't run their else-branch —
  // clear the live interval explicitly.
  return { resync, dispose: () => (dispose(), stopTick()) };
}
