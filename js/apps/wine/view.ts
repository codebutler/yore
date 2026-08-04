// Wine body views. Two decoration modes (see wine-worker-shell.ts + settings.ts):
//
//   native (default) — client-side decorations: the guest's own Win98
//     titlebar/border are the frame, in a chromeless pc window. The frame
//     widgets add NO border/background/padding (`bare: true`) so nothing
//     frames the guest, and the canvas fills edge-to-edge (the wl-csd class
//     strips the yore-window's own chrome — see wine-worker-shell.ts).
//   managed — the pc window IS the program's frame.
//
// The primary window mounts MINIMIZED while the interpreter compiles + the
// program boots, and a standard progress dialog (index.ts, js/dialog.ts
// `progressDialog`) narrates that phase with an indeterminate bar + Cancel.
// But "minimized" is not "nonexistent": the window is in the WM from the
// moment it mounts, so anything that legitimately shows a window — its
// taskbar button, Show Desktop restore, a re-launch that hits mountWindow's
// instanceKey cache — un-minimizes it mid-boot. With an empty body (and, in
// native mode, no pc titlebar) that revealed a blank frameless box. So the
// body carries a BOOT PANEL — program name, indeterminate bar, live status —
// which the driver clears on adoption (`clearLoading`), and the primary
// window keeps its pc titlebar until then (index.ts). Secondary guest windows
// get `buildGuestFrame` (no boot panel — they're materialized from their first
// SURFACE_FLUSH, so they already have pixels).

import {
  Box,
  Label,
  Progress,
  Window,
  signal,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

export interface WineViewHandle {
  root: Window;
  /** Hand the content host element to the DOM driver. */
  withHost(fn: (el: unknown) => void): void;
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
  withHost(fn: (el: unknown) => void): void;
}

export function buildGuestFrame(chrome: WindowChrome, bare = false): GuestFrameHandle {
  const host = new Box().grow().relative().clip().minH(0);
  const root = new Window(chrome).flexCol().fill().child(host);
  if (!bare) root.boxBorder().bg("var(--bg-window)");
  return { root, withHost: (fn) => host.hostEl(fn) };
}
