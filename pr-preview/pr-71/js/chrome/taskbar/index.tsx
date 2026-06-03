// Taskbar chrome compartment — privileged NO-DOM SES compartment.
//
// Chrome() returns ONE inert reactive ElementSpec tree for the full 28px fixed
// bottom bar. The host (boot.ts) realizes it, appends it to body, then finds
// the data-clock-slot node and replacesWith the realized clock compartment spec.
//
// Slot order: StartButton | QuickLaunchStrip | TaskStrip | Tray | clock-slot | ShowDesktop
//
// 0 DOM ops — no realize/document/withActiveCss/addEventListener, no globalThis.innerWidth.
// All host reach is through inert capabilities: pc-os/apps (task buttons, Start button),
// pc-os/tray (tray icons), pc-os/menu (context menus), pc-os/time (timeouts for animations),
// pc-os/vfs + pc-os/storage (quick-launch pins).
//
// Bar right-click context menu: opens only on the bar background. Each interactive
// slot child stops propagation on its own onContextMenu, so a right-click that
// reaches the bar's handler originated on the bare background.
import { Box } from "pc-ui";
import { openContextMenu } from "pc-os/menu";
import { launch as launchApp, windows, minimizeWindow } from "pc-os/apps";
import { StartButton } from "./start-button.tsx";
import { QuickLaunchStrip } from "./quick-launch.tsx";
import { TaskStrip } from "./task-strip.tsx";
import { Tray } from "./tray.tsx";
import { ShowDesktop } from "./show-desktop.tsx";
import { taskbarRecipe, clockSlotStyle } from "./taskbar-recipe.ts";

// ── Bar context menu ──────────────────────────────────────────────────────────

/**
 * Minimize every visible taskbar-eligible window directly (v1 context-menu.js:
 * the bar menu's "Show Desktop" is a one-way minimize-all, distinct from the
 * ShowDesktop button's snapshot/restore toggle).
 */
function minimizeAllWindows(): void {
  for (const w of windows()) {
    if (w.taskbarEligible && !w.minimized) minimizeWindow(w.instanceKey);
  }
}

function openBarContextMenu(x: number, y: number): void {
  openContextMenu(x, y, [
    {
      label: "Show Desktop",
      onSelect: () => minimizeAllWindows(),
    },
    {
      label: "Internals",
      onSelect: () => launchApp("internals"),
    },
    {
      label: "Lock",
      // Deferred: lockScreen facade not yet in the documented surface.
      disabled: true,
      onSelect: () => {},
    },
  ]);
}

// ── Chrome factory ────────────────────────────────────────────────────────────

/**
 * Chrome factory — called once by loadChrome after module evaluation.
 * Returns an inert reactive spec for the full taskbar bar.
 */
export function Chrome() {
  const barStyle = taskbarRecipe();

  return (
    <Box
      style={barStyle}
      data-taskbar=""
      onContextMenu={(e: {
        preventDefault(): void;
        stopPropagation(): void;
        clientX: number;
        clientY: number;
      }) => {
        // Bar background context menu. Each slot child stops propagation on its
        // own onContextMenu; events that reach this handler originate on the bare
        // bar background — no slot guard needed.
        e.preventDefault();
        e.stopPropagation();
        openBarContextMenu(e.clientX, e.clientY);
      }}
    >
      <StartButton />
      <QuickLaunchStrip />
      <TaskStrip />
      <Tray />
      <Box style={clockSlotStyle} data-clock-slot="" />
      <ShowDesktop />
    </Box>
  );
}
