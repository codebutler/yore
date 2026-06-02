// Clock display + tick — time and date in the taskbar.
//
// Exports:
//   buildClock(): ElementSpec  — the inert spec for the slot.
//   startClock(el, launch): () => void — wires tick + click; returns teardown.
//
// Fixes vs prior desktop-shell.ts inline implementation:
//   (a) gap corrected to 8px (was 6px — v1 parity).
//   (b) padding corrected to 0 10px (was 0 8px — v1 parity).
//   (c) font-weight:500 on the time element (was missing — v1 parity).
//   (d) click handler toggles Clock app visibility (v1 parity).
//   (e) document.visibilitychange pause/resume (was missing — avoids burning
//       CPU when the tab is hidden and the user can't see the clock anyway).
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { now } from "/js/time.js";
import { listWindows, minimizeWindow, restoreWindow, activate } from "/js/system/window-manager/index.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

// v1 cb-clock: gap:8px, padding:0 10px, border-left, no-shrink.
// No cursor declaration in v1 (cb-taskbar.css:406-414 has none).
const CLOCK_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  gap: "8px",         // v1: 8px
  padding: "0 10px",  // v1: 0 10px
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  color: "rgb(var(--c-fg) / 0.85)",
  whiteSpace: "nowrap",
  userSelect: "none",
};

// v1 .cb-clock-time: font-weight:500 (was missing in the v2 slice).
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

/** v1 clock.js format: "h:mm AM/PM" — 12-hour, no leading zero on the hour. */
function fmtTime(d: Date): string {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  const mm = m < 10 ? "0" + m : String(m);
  return `${h}:${mm} ${ampm}`;
}

/** v1 clock.js format: "Mon D YYYY". Uses the pinned-2003 now() year. */
function fmtDate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}`;
}

// ── Spec builder ──────────────────────────────────────────────────────────────

/**
 * Inert spec for the clock slot. startClock() populates the text nodes and
 * wires the interval once the element is realized.
 */
export function buildClock(): ElementSpec {
  return (
    <Box style={CLOCK_STYLE} data-clock="">
      <Text style={CLOCK_TIME_STYLE} data-clock-time=""> </Text>
      <Text style={CLOCK_DATE_STYLE} data-clock-date=""> </Text>
    </Box>
  );
}

// ── Live wiring ───────────────────────────────────────────────────────────────

/**
 * Wire the clock tick and click handler on the realized element.
 * Returns a teardown that clears the interval and removes the listener.
 *
 * @param el     The realized [data-clock] element.
 * @param launch The boot launchApp — opens the Clock app if not yet running.
 */
export function startClock(el: HTMLElement, launch: (id: string) => void): () => void {
  const timeEl = el.querySelector("[data-clock-time]");
  const dateEl = el.querySelector("[data-clock-date]");

  const tick = (): void => {
    const d = new Date(now()); // pinned-2003 wall clock
    if (timeEl) timeEl.textContent = fmtTime(d);
    if (dateEl) dateEl.textContent = fmtDate(d);
  };

  tick();

  let intervalId = setInterval(tick, 1000);

  // Pause the interval while the tab is hidden; resume when visible. This
  // avoids burning CPU when the user can't see the clock anyway.
  const onVisibility = (): void => {
    if (document.visibilityState === "hidden") {
      clearInterval(intervalId);
    } else {
      tick(); // catch up immediately
      intervalId = setInterval(tick, 1000);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  // v1 clock.js: click toggles Clock app visibility.
  // Find the Clock window (title="Clock") and toggle it; launch if absent.
  const onClick = (): void => {
    const clockWins = listWindows().filter((w) => w.title === "Clock");
    if (clockWins.length === 0) {
      // Not running — launch.
      launch("clock");
      return;
    }
    // Toggle: minimize if active/visible, restore if minimized.
    const win = clockWins[0];
    if (win.minimized) {
      restoreWindow(win.instanceKey);
    } else {
      // If visible and active, minimize (hide). If visible but not active, bring to front.
      const { activeWindow } = (() => {
        const wins = listWindows();
        const active = wins.find((w) => w.el.hasAttribute("data-active") && !w.minimized);
        return { activeWindow: active };
      })();
      if (activeWindow?.instanceKey === win.instanceKey) {
        minimizeWindow(win.instanceKey);
      } else {
        activate(win.instanceKey);
      }
    }
  };
  el.addEventListener("click", onClick);

  return (): void => {
    clearInterval(intervalId);
    document.removeEventListener("visibilitychange", onVisibility);
    el.removeEventListener("click", onClick);
  };
}
