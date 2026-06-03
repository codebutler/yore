// Taskbar bar shell + mount.
//
// Assembles the outer bar spec and composes the slot units:
//   <StartButton> | <QuickLaunchStrip> | <TaskStrip> | <Tray> | <Clock> | <ShowDesktop>
//
// Exports:
//   mountTaskbar(launch, launchApp, openStartMenu, hostName): HTMLElement
//
// Also owns:
//   - WM strut reservation (reserveStrut call).
//   - Keyboard broker installation (installKeyboardBroker + Ctrl+Esc + Meta-tap).
//   - Screensaver bar-hide (MutationObserver on body.saver-active).
//   - Taskbar right-click context menu (Show Desktop + Internals + Lock).
//   - Start button .open visual state (data-state="open").
//
// The Start menu implementation (openStartMenu + category/flyout/row helpers)
// stays in desktop-shell.ts; this file calls it by reference.
import { Box } from "/js/ui/primitives.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";
import { realize } from "/js/runtime/renderer/renderer.ts";
import { withActiveCss } from "/js/runtime/renderer/active-emotion.ts";
import { globalCss } from "/js/runtime/renderer/global-emotion.ts";
import { installKeyboardBroker, pushHandler, type KeyEvent } from "/js/runtime/capabilities/keyboard.ts";
import { activeWindow } from "/js/runtime/chrome-host/window-manager/index.ts";
import { openMenuAt } from "/js/runtime/renderer/menu-host.ts";
import { loadChrome } from "/js/runtime/boot/load-chrome.ts";

import { StartButton, setStartButtonOpen } from "./start-button.tsx";
import { QuickLaunchStrip, startQuickLaunch } from "./quick-launch.tsx";
import { TaskStrip, startTaskStrip } from "./task-strip.tsx";
import { Tray, startTray, setTrayApi } from "./tray.tsx";
import { ShowDesktop, wireShowDesktop } from "./show-desktop.tsx";
import { SCANLINE } from "./types.ts";

// ── Bar style ─────────────────────────────────────────────────────────────────

/** v1 cb-taskbar height (css/cb-taskbar.css: height: 28px). */
export const TASKBAR_H = 28;

const TASKBAR_STYLE: StyleObject = {
  position: "fixed",
  left: "0",
  right: "0",
  bottom: "0",
  height: `${TASKBAR_H}px`,
  zIndex: "var(--z-taskbar)",
  boxSizing: "border-box",
  display: "flex",
  alignItems: "stretch",
  background: "var(--bg-window)",
  borderTop: "1px solid rgb(var(--c-accent) / 0.55)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.05em",
  color: "rgb(var(--c-fg) / 0.85)",
  backgroundImage: SCANLINE(0.05),
};

// ── Bar spec builder ──────────────────────────────────────────────────────────

// The clock slot is a lightweight placeholder realized synchronously alongside
// the rest of the bar. loadChrome mounts the compartment's reactive spec into
// the slot element asynchronously (immediately after realize, before paint).
const CLOCK_SLOT_STYLE: StyleObject = {
  display: "inline-flex",
  flex: "0 0 auto",
};

function buildBar(onStartClick: () => void): ElementSpec {
  return (
    <Box style={TASKBAR_STYLE} data-taskbar="">
      <StartButton onClick={onStartClick} />
      <QuickLaunchStrip />
      <TaskStrip />
      <Tray />
      <Box style={CLOCK_SLOT_STYLE} data-clock-slot="" />
      <ShowDesktop />
    </Box>
  );
}

// ── Screensaver bar-hide ──────────────────────────────────────────────────────

/** Watch body.saver-active → display:none the bar. */
function installScreensaverHide(barEl: HTMLElement): MutationObserver {
  const obs = new MutationObserver(() => {
    barEl.style.display = document.body.classList.contains("saver-active") ? "none" : "";
  });
  obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return obs;
}

// ── Taskbar right-click context menu ─────────────────────────────────────────

/** Mounts the vignette overlay — matches v1's `<div id="vignette">` in index.html. */
function mountVignette(): void {
  const el = document.createElement("div");
  el.id = "vignette";
  el.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:var(--z-vignette);" +
    "background:radial-gradient(ellipse at center, transparent 60%, rgba(0,0,0,0.07) 100%)";
  document.body.appendChild(el);
}

function installBarContextMenu(barEl: HTMLElement, launch: (id: string) => void): void {
  barEl.addEventListener("contextmenu", (e) => {
    const target = e.target;
    // Only open on the bar background itself — not on task buttons / icons.
    if (!(target instanceof HTMLElement)) return;
    if (
      target.closest("[data-task-button]") ||
      target.closest("[data-tray-icon]") ||
      target.closest("[data-quick-launch]") ||
      target.closest("[data-start-button]") ||
      target.closest("[data-clock]") ||
      target.closest("[data-show-desktop]")
    ) {
      return;
    }
    e.preventDefault();
    openMenuAt({
      x: e.clientX,
      y: e.clientY,
      kind: "contextmenu",
      items: [
        {
          label: "Show Desktop",
          onSelect: () => {
            const sdBtn = barEl.querySelector<HTMLElement>("[data-show-desktop]");
            sdBtn?.click();
          },
        },
        {
          label: "Internals",
          onSelect: () => { launch("internals"); },
        },
        {
          label: "Lock",
          /* deferred: gated on lockScreen system facade */
          disabled: true,
          onSelect: () => {},
        },
      ],
    });
  });
}

// ── Mount ─────────────────────────────────────────────────────────────────────

/**
 * Build + mount the taskbar. Wires all slot units, keyboard shortcuts, and
 * system-level behaviors. Returns the realized bar element.
 *
 * @param launch        boot's launchApp(id) — opens an app.
 * @param openStartMenu opens the Start menu floater; returns { close }.
 * @param hostName      sidebar label for the Start menu (passed through).
 */
export function mountTaskbar(
  launch: (id: string) => void,
  openStartMenu: (
    launchFn: (id: string) => void,
    hostName: string,
    startButtonEl: HTMLElement | null,
  ) => { close: () => void },
  hostName: string,
): HTMLElement {
  // ── Start menu toggle state ─────────────────────────────────────────────────
  let startHandle: { close: () => void } | null = null;

  const getStartEl = (): HTMLElement | null => {
    const el = document.querySelector("[data-start-button]");
    return el instanceof HTMLElement ? el : null;
  };

  const toggleStart = (): void => {
    if (startHandle && document.querySelector("[data-start-menu]")) {
      startHandle.close();
      startHandle = null;
      setStartButtonOpen(getStartEl(), false);
      return;
    }
    startHandle = openStartMenu(launch, hostName, getStartEl());
    setStartButtonOpen(getStartEl(), true);
    // When the menu closes externally (Esc / click-outside), clear our handle.
    // We detect this by polling the DOM — same pattern as the prior implementation.
    const watchClose = setInterval(() => {
      if (!document.querySelector("[data-start-menu]")) {
        clearInterval(watchClose);
        startHandle = null;
        setStartButtonOpen(getStartEl(), false);
      }
    }, 100);
  };

  // ── Realize the bar ─────────────────────────────────────────────────────────
  const barSpec = buildBar(toggleStart);
  const realized = withActiveCss(globalCss, () => realize(barSpec));
  if (!(realized instanceof HTMLElement)) throw new Error("realize(barSpec) did not produce an HTMLElement");
  const barEl = realized;
  document.body.appendChild(barEl);

  // ── Wire slot units ─────────────────────────────────────────────────────────

  // Task strip.
  const stripRaw = barEl.querySelector("[data-task-strip]");
  if (stripRaw instanceof HTMLElement) startTaskStrip(stripRaw, launch);

  // Clock — loaded as a privileged chrome compartment. The compartment exports
  // Chrome() which returns a reactive spec; realize() mounts it into the slot.
  // loadChrome is async (fetch + transpile) but resolves before the first paint
  // since the bar is appended synchronously and the clock slot is a flex item
  // that expands when the spec is realized into it.
  const clockSlotRaw = barEl.querySelector("[data-clock-slot]");
  if (clockSlotRaw instanceof HTMLElement) {
    const clockSlot = clockSlotRaw;
    loadChrome("chrome/clock", "/js/chrome/taskbar/clock.tsx").then(({ Chrome }) => {
      const clockSpec = Chrome();
      const clockEl = withActiveCss(globalCss, () => realize(clockSpec));
      if (clockEl instanceof Node) clockSlot.replaceWith(clockEl);
    }).catch((err: unknown) => {
      console.error("[taskbar] clock chrome load failed", err);
    });
  }

  // Quick launch.
  const qlRaw = barEl.querySelector("[data-quick-launch-strip]");
  if (qlRaw instanceof HTMLElement) startQuickLaunch(qlRaw, launch);

  // Tray.
  const trayRaw = barEl.querySelector("[data-tray]");
  if (trayRaw instanceof HTMLElement) {
    const api = startTray(trayRaw);
    setTrayApi(api);
    // Register the always-present v1 system tray entries at boot.
    api.add({ id: "volume", icon: "px-volume-3", tooltip: "Volume" });
    api.add({ id: "network", icon: "px-modem", tooltip: "Network" });
    api.finishBootstrap();
  }

  // Show Desktop.
  const sdRaw = barEl.querySelector("[data-show-desktop]");
  if (sdRaw instanceof HTMLElement) wireShowDesktop(sdRaw);

  // ── Vignette overlay (v1 parity: darkens edges so bar + buttons match v1 tones) ──
  mountVignette();

  // ── Screensaver bar-hide ────────────────────────────────────────────────────
  installScreensaverHide(barEl);

  // ── Taskbar right-click context menu ───────────────────────────────────────
  installBarContextMenu(barEl, launch);

  // ── Keyboard broker ─────────────────────────────────────────────────────────
  installKeyboardBroker(() => activeWindow()?.instanceKey ?? null);

  // Meta / Win key tap → Start menu (same detection as v1's meta-tracker.js).
  let metaDownAt = 0;
  let lastNonMetaAt = 0;
  let metaBlurAt = 0;
  const META_MAX_HOLD_MS = 500;
  const META_DEFER_MS = 80;

  window.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Meta") {
      if (metaDownAt === 0) metaDownAt = performance.now();
      return;
    }
    lastNonMetaAt = performance.now();
  }, true);

  window.addEventListener("keyup", (e: KeyboardEvent) => {
    if (e.key !== "Meta") {
      lastNonMetaAt = performance.now();
      return;
    }
    const downAt = metaDownAt;
    metaDownAt = 0;
    if (downAt === 0) return;
    const upAt = performance.now();
    if (upAt - downAt > META_MAX_HOLD_MS) return;
    if (lastNonMetaAt > downAt) return;
    if (metaBlurAt > downAt) return;
    if (e.altKey || e.ctrlKey || e.shiftKey) return;
    const t = document.activeElement;
    if (t instanceof HTMLElement) {
      const tag = t.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable) return;
    }
    setTimeout(() => {
      if (metaBlurAt >= upAt - 5) return;
      if (lastNonMetaAt >= upAt - 5) return;
      toggleStart();
    }, META_DEFER_MS);
  }, true);

  window.addEventListener("blur", () => { metaBlurAt = performance.now(); });

  // Ctrl+Esc → toggleStart.
  pushHandler("desktop:ctrl+esc", (e: KeyEvent) => {
    if (e.key === "Escape" && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      toggleStart();
      return true;
    }
    return false;
  });

  return barEl;
}
