// Wine body views. Two decoration modes (see wine-worker-shell.ts + settings.ts):
//
//   native (default) — client-side decorations: the guest's own Win98
//     titlebar/border are the frame, in a chromeless Yore window. The frame
//     widgets add NO border/background/padding (`bare: true`) so nothing
//     frames the guest, and the canvas fills edge-to-edge (the wl-csd class
//     strips the yore-window's own chrome — see wine-worker-shell.ts).
//   managed — the Yore window IS the program's frame.
//
// THE WINDOW IS THE LOADING UI. It opens immediately, carrying a BOOT PANEL —
// program name, indeterminate bar, live status off the driver's onStatus feed —
// while the interpreter compiles and the program boots; the driver clears it on
// adoption (`clearLoading`) and the guest canvas takes over the body. index.ts
// keeps Yore chrome until then even in native/CSD mode, so the booting window is
// titled, draggable, and cancellable via ×.
//
// This replaced a hidden window + a separate progress dialog. "Minimized" is
// not "nonexistent": the window is in the WM from the moment it mounts, so
// anything that legitimately shows one — its taskbar button, Show Desktop
// restore, a re-launch hitting mountWindow's instanceKey cache — un-minimized
// it mid-boot, revealing an empty body with no titlebar (a blank frameless
// box) while the dialog still said "Launching…". One surface, always truthful.
//
// Secondary guest windows get `buildGuestFrame` (no boot panel — they're
// materialized from their first SURFACE_FLUSH, so they already have pixels).

import {
  Box,
  Label,
  Progress,
  Window,
  signal,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface WineViewHandle {
  root: Window;
  /** Hand the content host element to the DOM driver. */
  withHost(fn: (el: Host) => void): void;
  /** Narrate boot progress in the window body (mirrors the progress dialog). */
  setStatus(text: string): void;
  /** Guest surface adopted — drop the boot panel, the canvas is the body now. */
  clearLoading(): void;
}

export function buildWineView(
  chrome: WindowChrome,
  bare = false,
  label = "",
  initialStatus = "Starting…",
): WineViewHandle {
  const status = signal(initialStatus);
  const booting = signal(true);
  const host = new Box().grow().relative().clip().minH(0);
  // Overlays the canvas host rather than sitting beside it, so the driver's
  // sizing (fitView/positionNative size the window to the guest HWND) never
  // has to account for the panel.
  const panel = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .padX(16)
    .bg("var(--bg-window)")
    .bindVisible(booting)
    .child(new Label().text(label || "Windows program").size(15))
    .child(new Progress().value(null).w("min(240px, 80%)"))
    .child(
      new Label()
        .bindText(status)
        .size(13)
        .color(fg(0.65))
        .style("text-align", "center")
        .style("overflow-wrap", "anywhere"),
    );
  // Panel is a SIBLING of the canvas host, not a child: rootless-host's
  // adoptPrimary does host.replaceChildren() when it installs the guest canvas.
  const root = new Window(chrome).flexCol().fill().relative().child(host).child(panel);
  if (!bare) root.boxBorder().bg("var(--bg-window)");
  return {
    root,
    withHost: (fn) => host.hostEl(fn),
    setStatus: (t) => status.set(t),
    clearLoading: () => booting.set(false),
  };
}

export interface GuestFrameHandle {
  root: Window;
  withHost(fn: (el: Host) => void): void;
}

export function buildGuestFrame(chrome: WindowChrome, bare = false): GuestFrameHandle {
  const host = new Box().grow().relative().clip().minH(0);
  const root = new Window(chrome).flexCol().fill().child(host);
  if (!bare) root.boxBorder().bg("var(--bg-window)");
  return { root, withHost: (fn) => host.hostEl(fn) };
}
