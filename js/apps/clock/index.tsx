// Clock — analog Canvas face + digital readout + month calendar. A 1s interval
// drives a time signal that CARRIES the wall-clock epoch ms; the Canvas draw,
// digital readout, and calendar all READ that signal inside reactive styles, so
// the reactive draw repaints the hands each second and the text re-renders with
// it. The view month/year are their own signals (prev/next nav). The signal is
// read only inside styles/draw/memos — never in the component body, which would
// subscribe the whole window to every tick.
import { Window, Box, Text, Canvas, Icon } from "pc-ui";
import type { DrawSurface } from "pc-ui";
import { createSignal, createEffect, createMemo, onCleanup } from "solid";
import { now, interval } from "pc-os/time";
import { color as themeColor } from "pc-os/theme";
import { clockRecipe, navRecipe, cellRecipe } from "./recipe.ts";

// Canvas backing size; displayed at 180px (recipe) with a pixelated upscale.
const FACE = 140;

// Date/time formatting via Intl directly (pinned en-US; the compartment has Intl).
// Module-level so each formatter is constructed once.
const TIME_FMT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });
const DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const MONTH_YEAR_FMT = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });
const WEEKDAY_FMT = new Intl.DateTimeFormat("en-US", { weekday: "narrow" });
// Single-letter weekday header (S M T W T F S). 2023-01-01 is a Sunday; +i walks Sun..Sat.
const DOW = Array.from({ length: 7 }, (_, i) => WEEKDAY_FMT.format(new Date(2023, 0, 1 + i)));

interface DayCell {
  day: number;
  state: "normal" | "other" | "today";
}

// Build the month grid: leading days from the previous month, the in-month
// days (today flagged when `todayDate` falls in view), then trailing days to
// fill the final week.
function monthCells(year: number, month: number, todayDate: number | null): DayCell[] {
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrev = new Date(year, month, 0).getDate();
  const cells: DayCell[] = [];
  for (let i = firstDow - 1; i >= 0; i--) cells.push({ day: daysInPrev - i, state: "other" });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ day: d, state: d === todayDate ? "today" : "normal" });
  const trailing = (7 - ((firstDow + daysInMonth) % 7)) % 7;
  for (let d = 1; d <= trailing; d++) cells.push({ day: d, state: "other" });
  return cells;
}

export function App() {
  const styles = clockRecipe();

  // Time signal carries the wall-clock epoch ms; reactive styles read it. The
  // initial view comes from now() (a plain read) — reading the signal here
  // would subscribe the whole window to every tick.
  const [clock, setClock] = createSignal(now());
  const start = new Date(now());
  const [viewYear, setViewYear] = createSignal(start.getFullYear());
  const [viewMonth, setViewMonth] = createSignal(start.getMonth());

  // Today as {y,m,d}, memoized so it only changes on the daily rollover — the
  // calendar reads this (never clock()), so it re-renders on rollover/nav, not
  // every second.
  const today = createMemo(
    () => { const d = new Date(clock()); return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() }; },
    undefined,
    { equals: (a, b) => a.y === b.y && a.m === b.m && a.d === b.d },
  );

  // 1s interval owned by this app's render owner; cancelled on app teardown.
  // DEFERRED v1 parity: v1 paused this tick while the window was hidden/minimized
  // (a MutationObserver + isVisible guard). The visibility hook (pc-os/session) is
  // a chrome-only capability not in the app module map; exposing it to apps is a
  // deliberate foundation decision, so the tick runs unconditionally for now. This
  // window is noMinimize, so there is no minimize state to pause on regardless.
  createEffect(() => {
    const stop = interval(1000, () => setClock(now()));
    onCleanup(stop);
  });

  // Analog face — reads clock() so the reactive draw repaints each second.
  // Token colors via pc-os/theme (canvas can't use CSS vars). The second hand
  // is the --c-alert token (v1's red rgba(170,30,30) / rgba(255,120,120)).
  const drawFace = (ctx: DrawSurface): void => {
    const d = new Date(clock());
    const cx = FACE / 2;
    const cy = FACE / 2;
    const r = Math.min(cx, cy) - 3;
    const ink = `rgb(${themeColor("--c-clock-ink")} / 0.95)`;
    const second = `rgb(${themeColor("--c-alert")} / 0.95)`;
    ctx.clearRect(0, 0, FACE, FACE);
    ctx.lineCap = "butt";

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

  const stepMonth = (delta: number): void => {
    let m = viewMonth() + delta;
    let y = viewYear();
    while (m < 0) { m += 12; y -= 1; }
    while (m > 11) { m -= 12; y += 1; }
    setViewMonth(m);
    setViewYear(y);
  };

  const Nav = (props: { icon: string; label: string; delta: number }) => (
    <Box
      role="button"
      tabIndex={0}
      style={navRecipe()}
      aria-label={props.label}
      data-cal-nav={props.label}
      onClick={() => stepMonth(props.delta)}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          stepMonth(props.delta);
        }
      }}
    >
      <Icon name={props.icon} size={14} />
    </Box>
  );

  return (
    <Window title="Clock" width={240} height={420} minWidth={240} minHeight={340} singleton utility noMinimize noMaximize>
      <Box style={styles.body}>
        <Canvas width={FACE} height={FACE} draw={drawFace} style={styles.face} />
        <Box style={styles.digital}>
          <Text style={styles.time}>{() => TIME_FMT.format(clock())}</Text>
          <Text style={styles.date}>{() => DATE_FMT.format(clock())}</Text>
        </Box>
        <Box style={styles.cal}>
          <Box style={styles.calHead}>
            <Nav icon="px-chevron-left-2" label="Previous month" delta={-1} />
            <Text style={styles.calTitle}>
              {() => MONTH_YEAR_FMT.format(new Date(viewYear(), viewMonth(), 1))}
            </Text>
            <Nav icon="px-chevron-right-2" label="Next month" delta={1} />
          </Box>
          <Box style={styles.grid}>
            {DOW.map((d) => <Text style={styles.dow}>{d}</Text>)}
            {() => {
              // Reads today() + the view signals (never clock()), so the grid
              // re-renders on rollover/nav, not every tick.
              const y = viewYear();
              const m = viewMonth();
              const t = today();
              const todayDate = t.y === y && t.m === m ? t.d : null;
              return monthCells(y, m, todayDate).map((c) => (
                <Box style={cellRecipe({ variant: c.state })} data-today={c.state === "today" ? "" : undefined}>
                  {String(c.day)}
                </Box>
              ));
            }}
          </Box>
        </Box>
      </Box>
    </Window>
  );
}
