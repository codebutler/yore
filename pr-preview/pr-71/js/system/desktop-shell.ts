// The v2 desktop shell — host-realm system chrome that makes the built apps
// discoverable + launchable. Phase-0 booted straight into a single "hello"
// window with no way to reach Calc/Clock/Filer/Text/Mines except the console;
// this mounts a bottom taskbar with a Start button whose menu lists the app
// registry and launches the chosen app.
//
// Host-realm (js/system/**, the DOM-allowed realm): the shell is NOT an app — it
// has no SES compartment. It builds an inert pc-ui spec and realizes it directly
// (host renderer) under the GLOBAL emotion instance (it lives in document.body,
// outside any per-app shadow), then appends it to the body as persistent chrome.
//
// SCOPE (this slice): the Start menu launcher. DEFERRED: running-window task
// buttons (needs the window-manager to expose its live window list + focus/
// minimize wiring), a system tray + clock, desktop icons, and a dock. v1's
// cb-taskbar pixel parity is a follow-up; this matches the general shape (bottom
// bar, Start chip on the left, accent-tinted) themed from the shared tokens.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.ts";
import type { StyleObject } from "/js/lib/pc-ui/types.ts";
import { realize } from "/js/lib/pc-ui-dom/renderer.ts";
import { withActiveCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { globalCss } from "/js/lib/pc-ui-dom/global-emotion.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";
import { APPS } from "/js/system/app-registry.ts";

export const TASKBAR_H = 30;

const TASKBAR_STYLE: StyleObject = {
  position: "fixed",
  left: "0",
  right: "0",
  bottom: "0",
  height: `${TASKBAR_H}px`,
  zIndex: "5000", // above windows, below menus (openMenuAt floats at 100000)
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  gap: "4px",
  padding: "0 4px",
  background: "var(--bg-window)",
  borderTop: "1px solid rgb(var(--c-accent) / 0.55)",
  boxShadow: "0 -1px 0 rgb(var(--c-fg) / 0.08)",
};

const START_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  height: "24px",
  padding: "0 10px",
  boxSizing: "border-box",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.85)",
  cursor: "var(--cursor-pointer)",
  fontFamily: '"VT323", monospace',
  fontSize: "15px",
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.22)" },
};

// Open the app launcher anchored at the taskbar's top-left. openMenuAt anchors
// point-wise with "bottom-start" + flips near a viewport edge, so a point at the
// taskbar top renders the menu growing UPWARD above the bar.
function openStartMenu(launch: (id: string) => void): void {
  const items = APPS.map((a) => ({ label: a.title, icon: a.icon, onClick: () => launch(a.id) }));
  const vh = window.innerHeight || 768;
  openMenuAt({ x: 4, y: vh - TASKBAR_H - 2, items, kind: "menu", ownerWindow: null });
}

// Build + mount the taskbar. `launch` is the boot's launchApp.
export function mountDesktopShell(launch: (id: string) => void): HTMLElement {
  const start = Box({
    role: "button",
    style: START_STYLE,
    onClick: () => openStartMenu(launch),
    children: [Icon({ name: "menu", size: 16 }), Text({ children: "Start" })],
  });
  start.attrs = { ...(start.attrs ?? {}), "data-start-button": "" };
  const bar = Box({ style: TASKBAR_STYLE, children: [start] });
  bar.attrs = { ...(bar.attrs ?? {}), "data-taskbar": "" };

  // withActiveCss returns its callback's value — realize the bar under the global
  // emotion scope so its style:{} hashes resolve against document.head.
  const node = withActiveCss(globalCss, () => realize(bar)) as HTMLElement;
  document.body.appendChild(node);
  return node;
}
