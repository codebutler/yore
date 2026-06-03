// Taskbar clock — privileged chrome compartment unit.
//
// Chrome() returns an inert reactive spec. boot.ts realizes it and mounts it
// into the bar's [data-clock-slot]; the slot lives for the process lifetime, so the interval
// and visibility handler below are permanent (matching v1 clock.js semantics —
// no teardown). createEffect/onCleanup are intentionally absent: realize() does
// not establish a Solid owner, so effects created inside Chrome() have no owner
// and their cleanup would never run.
//
// Reactivity: a clock signal carries the current epoch ms (set each second by
// interval(1000)); the accessor children read it and format via Intl, so only
// the text nodes re-evaluate each second while the outer spec stays stable.
import { Box, Text } from "pc-ui";
import { createSignal } from "solid";
import { now, interval } from "pc-os/time";
import { isHidden, onVisibilityChange } from "pc-os/session";
import { toggleVisibility } from "pc-os/apps";
import { clockRecipe } from "./clock-recipe.ts";

// 12-hour time ("3:05 PM") + date ("Jun 2 2003", no comma) via Intl — pinned
// en-US for deterministic output. v1 parity: js/taskbar/clock.js.
const TIME_FMT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
const DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/**
 * Chrome factory — called once by loadChrome after module evaluation.
 * Returns an inert reactive spec for the taskbar clock slot.
 */
export function Chrome() {
  const styles = clockRecipe();
  const [clock, setClock] = createSignal(now());

  // Permanent interval + visibility handler — no teardown (see header comment).
  let stopInterval: (() => void) | null = null;

  const start = (): void => {
    if (stopInterval) return;
    stopInterval = interval(1000, () => setClock(now()));
  };

  const stop = (): void => {
    stopInterval?.();
    stopInterval = null;
  };

  onVisibilityChange((hidden) => {
    if (hidden) {
      stop();
    } else {
      // Immediate catch-up so the display is current without waiting a full second.
      setClock(now());
      start();
    }
  });

  if (!isHidden()) start();

  return (
    <Box style={styles.root} data-clock="" onClick={() => toggleVisibility("clock")}>
      <Text style={styles.time} data-clock-time="">{() => TIME_FMT.format(clock())}</Text>
      <Text style={styles.date} data-clock-date="">{() => DATE_FMT.format(clock()).replace(", ", " ")}</Text>
    </Box>
  );
}
