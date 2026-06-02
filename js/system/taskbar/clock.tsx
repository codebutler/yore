// Taskbar clock — privileged chrome compartment unit.
//
// Chrome() returns an inert reactive spec. realize() in taskbar.tsx mounts it
// into the clock slot; the slot lives for the process lifetime, so the interval
// and visibility handler below are permanent (matching v1 clock.js semantics —
// no teardown). createEffect/onCleanup are intentionally absent: realize() does
// not establish a Solid owner, so effects created inside Chrome() have no owner
// and their cleanup would never run.
//
// Reactivity: a tick signal driven by interval(1000) feeds accessor children
// {() => formatTime(now())} / {() => formatDate(now())} — only the text nodes
// re-evaluate each second; the outer spec structure is stable.
import { Box, Text } from "pc-ui";
import { createSignal } from "/vendor/solid/solid.mjs";
import { now, interval, formatTime, formatDate } from "pc-os/time";
import { isHidden, onVisibilityChange } from "pc-os/session";
import { toggleVisibility } from "pc-os/apps";
import { clockRecipe } from "./clock-recipe.ts";

/**
 * Chrome factory — called once by loadChrome after module evaluation.
 * Returns an inert reactive spec for the taskbar clock slot.
 */
export function Chrome() {
  const slots = clockRecipe();
  const [tick, setTick] = createSignal(0);

  // Permanent interval + visibility handler — no teardown (see header comment).
  let stopInterval: (() => void) | null = null;

  const start = (): void => {
    if (stopInterval) return;
    stopInterval = interval(1000, () => setTick((n) => n + 1));
  };

  const stop = (): void => {
    stopInterval?.();
    stopInterval = null;
  };

  onVisibilityChange((hidden) => {
    if (hidden) {
      stop();
    } else {
      // Immediate catch-up tick so the display is current without waiting a full second.
      setTick((n) => n + 1);
      start();
    }
  });

  if (!isHidden()) start();

  return (
    <Box style={slots.root} data-clock="" onClick={() => toggleVisibility("clock")}>
      <Text style={slots.time} data-clock-time="">{() => { tick(); return formatTime(now()); }}</Text>
      <Text style={slots.date} data-clock-date="">{() => { tick(); return formatDate(now()); }}</Text>
    </Box>
  );
}
