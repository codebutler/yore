// Clock (v2) — analog face + digital readout + month calendar, rewritten to the
// inert-spec model. Faithful port of v1 js/apps/clock/ (drawFace + renderCalendar
// + the 1s tick) + css/style.css (emotion). The analog face is a Canvas redrawn
// once per second via pc-os/time.interval + the canvas controller's redraw()
// (the animation infra). Digital readout + calendar are reactive accessor
// children driven by a tick signal. now() (pinned year) → the app builds its own
// Date; theme.color() resolves token colors for the canvas (it can't use CSS vars).
import { Window, Box, Text, Canvas, Icon, createSignal, createEffect, onCleanup } from "pc-ui";
import type { CanvasController, WidgetTree } from "pc-ui";
import { now, interval } from "pc-os/time";
import { color as themeColor } from "pc-os/theme";

// The vendored solid.mjs ships no .d.ts and is excluded from the program, so
// createSignal's return is inferred from untyped JS as a homogeneous array of
// `any`-returning functions — which leaves the destructured accessors untyped
// and forced `as number` casts at every read. `signal<T>` re-types that library
// boundary ONCE: it assigns the two array elements into Solid's real
// accessor/setter shapes (plain structural assignability — no cast), so every
// downstream read is genuinely typed `() => T` and setters take a value or an
// updater. This is the only place the untyped library value is consumed.
type Accessor<T> = () => T;
type Setter<T> = (value: T | ((prev: T) => T)) => T;
function signal<T>(initial: T): [Accessor<T>, Setter<T>] {
  const tuple = createSignal(initial);
  const get: Accessor<T> = tuple[0];
  const set: Setter<T> = tuple[1];
  return [get, set];
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DOW = ["S", "M", "T", "W", "T", "F", "S"];

const FACE = 140; // canvas backing size

// The subset of the 2D drawing surface the analog face uses. The Canvas
// primitive's `draw` prop hands us a host-realm draw target typed `unknown`
// (the DOM backend passes a CanvasRenderingContext2D; the Skia backend an
// SkCanvas) — we narrow it to this structural facade with isCtx2D below.
interface Ctx2D {
  clearRect: (x: number, y: number, w: number, h: number) => void;
  beginPath: () => void;
  closePath: () => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  arc: (x: number, y: number, r: number, a0: number, a1: number) => void;
  stroke: () => void;
  fill: () => void;
  strokeStyle: string;
  fillStyle: string;
  lineWidth: number;
}

// Type guard narrowing the host-passed draw target (typed `unknown` at the
// Canvas boundary) to the Ctx2D facade. Verifies the drawing methods this app
// calls are present via the `in` operator — which narrows `ctx` natively, no
// cast — so the narrowing is honest rather than a blind assertion.
function isCtx2D(ctx: unknown): ctx is Ctx2D {
  return typeof ctx === "object" && ctx !== null
    && "clearRect" in ctx && typeof ctx.clearRect === "function"
    && "beginPath" in ctx && typeof ctx.beginPath === "function"
    && "moveTo" in ctx && typeof ctx.moveTo === "function"
    && "lineTo" in ctx && typeof ctx.lineTo === "function"
    && "arc" in ctx && typeof ctx.arc === "function"
    && "stroke" in ctx && typeof ctx.stroke === "function"
    && "fill" in ctx && typeof ctx.fill === "function";
}

export function App() {
  const [tick, setTick] = signal(0);
  const start = new Date(now());
  const [viewY, setViewY] = signal(start.getFullYear());
  const [viewM, setViewM] = signal(start.getMonth()); // 0–11
  let ctl: CanvasController | null = null;

  // 1s tick — bump the signal (re-renders digital + calendar) + redraw the face.
  // The second hand JUMPS each second, matching v1 (interval, not a frame loop).
  createEffect(() => {
    const stop = interval(1000, () => {
      setTick((n) => n + 1);
      ctl?.redraw();
    });
    onCleanup(stop);
  });

  // Analog face — direct port of v1 drawFace; reads now() each redraw. Token
  // colors via pc-os/theme (canvas can't use CSS vars) so it stays theme-aware.
  // `raw` is the host-realm draw target (typed `unknown`); narrow it to the 2D
  // facade before drawing (the Skia backend would fail isCtx2D and no-op here).
  const drawFace = (raw: unknown): void => {
    if (!isCtx2D(raw)) return;
    const ctx = raw;
    const cx = FACE / 2;
    const cy = FACE / 2;
    const r = Math.min(cx, cy) - 3;
    const ink = `rgb(${themeColor("--c-fg")} / 0.95)`;
    // Red second hand — v1's rgba(170,30,30)/rgba(255,120,120), now the --c-alert
    // token (was wrongly amber via --c-warn).
    const second = `rgb(${themeColor("--c-alert")} / 0.95)`;
    const d = new Date(now());
    ctx.clearRect(0, 0, FACE, FACE);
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
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(hourA) * r * 0.5, cy + Math.sin(hourA) * r * 0.5);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(minA) * r * 0.78, cy + Math.sin(minA) * r * 0.78);
    ctx.stroke();
    ctx.strokeStyle = second;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(secA) * r * 0.85, cy + Math.sin(secA) * r * 0.85);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
  };

  const digitalTime = (): string => {
    tick();
    const d = new Date(now());
    let h = d.getHours();
    const m = d.getMinutes();
    const s = d.getSeconds();
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    const mm = m < 10 ? `0${m}` : `${m}`;
    const ss = s < 10 ? `0${s}` : `${s}`;
    return `${h}:${mm}:${ss} ${ampm}`;
  };
  const digitalDate = (): string => {
    tick();
    const d = new Date(now());
    return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}`;
  };

  const prevMonth = (): void => {
    let m = viewM() - 1;
    let y = viewY();
    if (m < 0) { m = 11; y -= 1; }
    setViewM(m);
    setViewY(y);
  };
  const nextMonth = (): void => {
    let m = viewM() + 1;
    let y = viewY();
    if (m > 11) { m = 0; y += 1; }
    setViewM(m);
    setViewY(y);
  };

  const calTitle = (): string => `${MONTHS[viewM()]} ${viewY()}`;
  const calCells = (): WidgetTree => {
    tick(); // re-evaluate today-highlight on the daily rollover
    const y = viewY();
    const m = viewM();
    const firstDow = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const daysInPrev = new Date(y, m, 0).getDate();
    const today = new Date(now());
    const isCur = today.getFullYear() === y && today.getMonth() === m;
    const td = today.getDate();
    const cells: WidgetTree[] = [];
    for (const dw of DOW) cells.push(Box({ style: DOW_STYLE, children: dw }));
    for (let i = firstDow - 1; i >= 0; i--) cells.push(Box({ style: OTHER_CELL, children: String(daysInPrev - i) }));
    for (let dd = 1; dd <= daysInMonth; dd++) {
      const isToday = isCur && dd === td;
      const cell = Box({ style: isToday ? TODAY_CELL : CELL, children: String(dd) });
      if (isToday) cell.attrs = { ...cell.attrs, "data-today": "" };
      cells.push(cell);
    }
    const total = firstDow + daysInMonth;
    const trailing = (7 - (total % 7)) % 7;
    for (let dd = 1; dd <= trailing; dd++) cells.push(Box({ style: OTHER_CELL, children: String(dd) }));
    return cells;
  };

  const navBtn = (icon: string, label: string, onClick: () => void): WidgetTree => {
    const b = Box({ role: "button", tabIndex: 0, style: NAV_STYLE, onClick, children: Icon({ name: icon, size: 14 }) });
    b.attrs = { ...b.attrs, "aria-label": label, "data-cal-nav": label };
    return b;
  };

  return (
    <Window title="Clock" width={240} height={420} singleton utility>
      <Box style={CLOCK_BODY}>
        <Canvas
          width={FACE}
          height={FACE}
          draw={drawFace}
          controllerRef={(c: CanvasController) => { ctl = c; }}
          style={FACE_STYLE}
        />
        <Box style={DIGITAL}>
          <Text style={TIME_STYLE}>{() => digitalTime()}</Text>
          <Text style={DATE_STYLE}>{() => digitalDate()}</Text>
        </Box>
        <Box style={CAL}>
          <Box style={CAL_HEAD}>
            {navBtn("px-chevron-left-2", "Previous month", prevMonth)}
            <Text style={CAL_TITLE}>{() => calTitle()}</Text>
            {navBtn("px-chevron-right-2", "Next month", nextMonth)}
          </Box>
          <Box style={CAL_GRID}>{() => calCells()}</Box>
        </Box>
      </Box>
    </Window>
  );
}

// ── Styles (faithful emotion port of v1 css/apps/clock/style.css) ────────────
const CLOCK_BODY = {
  padding: "12px 14px 14px",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "8px",
  height: "100%",
  boxSizing: "border-box",
  color: "rgb(var(--c-fg) / 0.9)",
  fontFamily: "'VT323', monospace",
};
// Backing 140px, displayed 180px with crunchy nearest-neighbor upscale (v1).
const FACE_STYLE = { width: "180px", height: "180px", display: "block", imageRendering: "pixelated" };
const DIGITAL = { display: "flex", flexDirection: "column", alignItems: "center", lineHeight: "1.1" };
const TIME_STYLE = { fontSize: "22px", color: "rgb(var(--c-accent) / 0.95)", letterSpacing: "0.05em" };
const DATE_STYLE = { fontSize: "14px", color: "rgb(var(--c-fg) / 0.7)", letterSpacing: "0.04em" };
const CAL = { width: "100%", borderTop: "1px solid rgb(var(--c-accent) / 0.3)", paddingTop: "8px" };
const CAL_HEAD = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  marginBottom: "4px",
  fontSize: "14px",
  color: "rgb(var(--c-accent) / 0.9)",
  letterSpacing: "0.06em",
};
const CAL_TITLE = { flex: "1 1 auto", textAlign: "center" };
const NAV_STYLE = {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  background: "var(--bg-button)",
  border: "1px solid rgb(var(--c-accent) / 0.5)",
  color: "rgb(var(--c-fg) / 0.85)",
  fontSize: "14px",
  lineHeight: "1",
  padding: "1px 6px",
  cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.15)" },
};
const CAL_GRID = { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "1px", fontSize: "13px" };
const DOW_STYLE = { textAlign: "center", padding: "2px 0", color: "rgb(var(--c-accent) / 0.8)", fontSize: "11px", letterSpacing: "0.05em" };
const CELL = { textAlign: "center", padding: "2px 0" };
const OTHER_CELL = { textAlign: "center", padding: "2px 0", color: "rgb(var(--c-fg) / 0.3)" };
const TODAY_CELL = {
  textAlign: "center",
  padding: "2px 0",
  background: "rgb(var(--c-accent) / 0.25)",
  color: "rgb(var(--c-accent) / 1)",
  outline: "1px dashed rgb(var(--c-accent) / 0.6)",
};
