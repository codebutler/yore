// js/linux/wl-map-policy.ts — when a guest Wayland toplevel becomes a yore-window.
//
// sommelier -X is rootless: there is no X root window on the desktop. Xwayland
// still creates an xdg_toplevel and attaches a 1×1 shm buffer on its first
// commit (before the first configure). Mapping that dummy as a pc window, and
// inventing the title "Wayland" when the client never called set_title, put a
// fake WAYLAND chip in the taskbar. Untitled-but-real surfaces (a GTK warning
// dialog with no WM_NAME) still map — they just stay off the taskbar.
//
// DOM-free leaf so bun test can cover the policy without the compositor.

export type TitleMeta = { title?: string; appId?: string };

/** Client-set window title only. App-id is identity, not a caption — using it
 *  as a fallback is how a compositor name leaked into the taskbar. */
export function clientDisplayTitle(meta?: TitleMeta | null): string {
  return (meta?.title ?? "").trim();
}

/** A 1×1 (or smaller) buffer is Xwayland's pre-configure dummy, not a client. */
export function bufferLooksLikeClient(width: number, height: number): boolean {
  return width > 1 && height > 1;
}

export function shouldMapToplevel(opts: {
  title: string;
  bufferWidth?: number;
  bufferHeight?: number;
}): boolean {
  if (opts.title) return true;
  return bufferLooksLikeClient(opts.bufferWidth ?? 0, opts.bufferHeight ?? 0);
}

/** Untitled surfaces can still be real windows (dialogs). They must not mint
 *  a taskbar button, because the only caption we could invent is a lie. */
export function hideFromTaskbar(title: string): boolean {
  return !title;
}

/** xdg-decoration mode from Greenfield, or unset if the client never bound
 *  `zxdg_decoration_manager_v1` (Xwayland, GTK2, anything silent). */
export type DecorationMode = "client" | "server";

/**
 * True when the guest draws its own chrome (GTK headerbar, CSD shadow, …)
 * and pc must NOT stamp a yore-window titlebar/frame on top.
 *
 * Only an explicit `client` mode is CSD. Silent clients and `server` get
 * pc's decorations — the previous default (`unset !== "server"`) left every
 * X11 window frameless because Xwayland never binds xdg-decoration.
 */
export function clientDrawsDecorations(mode?: DecorationMode | null): boolean {
  return mode === "client";
}
