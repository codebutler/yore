// Taskbar clock — privileged chrome compartment unit.
//
// Loaded via loadChrome("chrome/clock", "/js/system/taskbar/clock.tsx") into
// a SES Compartment with the elevated module map. Exports a Chrome() factory
// that returns an inert reactive spec; the host renderer (taskbar.tsx) realizes
// it into the clock slot.
//
// ZERO direct DOM — this file contains no querySelector, no textContent, no
// setInterval, no document, no el.addEventListener. All scheduling is via the
// pc-os/time capability; visibility-pause is via pc-os/session; app toggle is
// via pc-os/apps.toggleVisibility (correct v1 semantics, replacing the old
// hand-rolled listWindows/minimize/restore/activate reimplementation).
//
// Reactivity: a tick signal driven by pc-os/time.interval(1000) feeds accessor
// children — {() => fmtTime()} / {() => fmtDate()} — so only the text nodes
// re-evaluate each second; the outer spec structure is stable.
import { Box, Text, createSignal, createEffect, onCleanup } from "pc-ui";
import type { StyleObject } from "pc-ui";
import { now, interval } from "pc-os/time";
import { isHidden, onVisibilityChange } from "pc-os/session";
import { toggleVisibility } from "pc-os/apps";

// ── Styles (exact v1 parity — node-local, unchanged) ─────────────────────────

// v1 cb-clock: gap 8px, padding 0 10px, border-left, no-shrink.
const CLOCK_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  gap: "8px",
  padding: "0 10px",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  whiteSpace: "nowrap",
  userSelect: "none",
  cursor: "var(--cursor-pointer)",
};

// v1 .cb-clock-time: font-weight 500.
const CLOCK_TIME_STYLE: StyleObject = {
  whiteSpace: "nowrap",
  fontWeight: "500",
};

const CLOCK_DATE_STYLE: StyleObject = {
  whiteSpace: "nowrap",
  color: "rgb(var(--c-fg) / 0.55)",
};

// ── Format helpers ────────────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** v1 format: "h:mm AM/PM" — 12-hour, no leading zero on the hour. */
function fmtTime(d: Date): string {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  const mm = m < 10 ? "0" + m : String(m);
  return `${h}:${mm} ${ampm}`;
}

/** v1 format: "Mon D YYYY". Uses the pinned-2003 now() year. */
function fmtDate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}`;
}

// ── Chrome factory ────────────────────────────────────────────────────────────

/**
 * Chrome factory — called once by loadChrome after module evaluation.
 * Returns an inert reactive spec for the taskbar clock slot.
 * The host renderer realizes it; tick signal drives text-node updates.
 */
export function Chrome() {
  // Tick counter — each second increment re-evaluates the accessor children.
  // createSignal's return is inferred from untyped JS as a homogeneous any array.
  // signal<T> re-types that boundary once via structural assignment (no casts).
  type Accessor<T> = () => T;
  type Setter<T> = (value: T | ((prev: T) => T)) => T;
  function signal<T>(initial: T): [Accessor<T>, Setter<T>] {
    const tuple = createSignal(initial);
    const get: Accessor<T> = tuple[0];
    const set: Setter<T> = tuple[1];
    return [get, set];
  }

  const [tick, setTick] = signal(0);

  // Interval handle — starts immediately, pauses while tab is hidden.
  let stopTick: (() => void) | null = null;

  const startTick = (): void => {
    if (stopTick) return;
    stopTick = interval(1000, () => setTick((n) => n + 1));
  };

  const pauseTick = (): void => {
    stopTick?.();
    stopTick = null;
  };

  createEffect(() => {
    // Start only if the tab is currently visible.
    if (!isHidden()) startTick();

    // Resume/pause on visibility changes.
    const cancelVis = onVisibilityChange((hidden: boolean) => {
      if (hidden) {
        pauseTick();
      } else {
        // Bump tick immediately so the display catches up without waiting a full
        // second, then resume the interval.
        setTick((n) => n + 1);
        startTick();
      }
    });

    onCleanup(() => {
      pauseTick();
      cancelVis();
    });
  });

  // Accessor children — evaluated reactively each tick.
  const timeText = (): string => {
    tick(); // subscribe to tick
    return fmtTime(new Date(now()));
  };

  const dateText = (): string => {
    tick(); // subscribe to tick
    return fmtDate(new Date(now()));
  };

  const handleClick = (): void => {
    toggleVisibility("clock");
  };

  return (
    <Box style={CLOCK_STYLE} data-clock="" onClick={handleClick}>
      <Text style={CLOCK_TIME_STYLE} data-clock-time="">{() => timeText()}</Text>
      <Text style={CLOCK_DATE_STYLE} data-clock-date="">{() => dateText()}</Text>
    </Box>
  );
}
