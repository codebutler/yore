// sdk/platform/vendors/wayland/map-policy.ts — when a guest Wayland toplevel becomes a yore-window.
//
// sommelier -X is rootless: there is no X root window on the desktop. Xwayland
// still creates an xdg_toplevel and attaches a 1×1 shm buffer on its first
// commit (before the first configure). Mapping that dummy as a pc window, and
// inventing the title "Wayland" when the client never called set_title, put a
// fake WAYLAND chip in the taskbar. Untitled-but-real surfaces (a GTK warning
// dialog with no WM_NAME) still map — they just stay off the taskbar. Tiny
// untitled surfaces are compositor helpers such as an XEmbed tray manager,
// whose pixels belong in the tray rather than in a desktop window.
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
  const width = opts.bufferWidth ?? 0;
  const height = opts.bufferHeight ?? 0;
  return bufferLooksLikeClient(width, height) && (width > 32 || height > 32);
}

/** Untitled surfaces can still be real windows (dialogs). They must not mint
 *  a taskbar button, because the only caption we could invent is a lie. */
export function hideFromTaskbar(title: string): boolean {
  return !title;
}

/** xdg-decoration mode from Greenfield, or unset if the client never bound
 *  `zxdg_decoration_manager_v1` (Xwayland, GTK2, anything silent). */
export type DecorationMode = "client" | "server";

export type WindowGeometry = { x: number; y: number; width: number; height: number };

/** GTK CSD drop-shadows are typically 10–26px. A 1px rounding difference is not. */
const CSD_INSET_MIN = 8;

/**
 * True when `xdg_surface.set_window_geometry` leaves a real shadow/frame
 * margin around the buffer — the compositor-side tell that the client is
 * drawing its own chrome (GTK headerbar, CSD shadow), even if it never
 * finished xdg-decoration (sommelier didn't proxy it, or GTK ignored the
 * compositor's `server` configure and kept the headerbar anyway).
 *
 * Silent X11 clients (XChat, xeyes) set geometry equal to the buffer, or
 * none — both look like SSD.
 */
export function geometryLooksLikeCsd(
  geometry?: WindowGeometry | null,
  bufferWidth?: number,
  bufferHeight?: number,
): boolean {
  if (!geometry) return false;
  const bw = bufferWidth ?? 0;
  const bh = bufferHeight ?? 0;
  if (bw < 2 || bh < 2) return false;
  const left = geometry.x;
  const top = geometry.y;
  const right = bw - (geometry.x + geometry.width);
  const bottom = bh - (geometry.y + geometry.height);
  const inset = (n: number) => n >= CSD_INSET_MIN;
  return [left, top, right, bottom].filter(inset).length >= 2;
}

/**
 * True when the guest draws its own chrome (GTK headerbar, CSD shadow, …)
 * and pc must NOT stamp a yore-window titlebar/frame on top.
 *
 * - Explicit `client` mode is always CSD.
 * - A buffer with CSD-sized window-geometry insets is CSD even if the
 *   protocol said `server` or never spoke — otherwise a GTK3 calculator
 *   that self-decorates gets a second yore-pc frame.
 * - Unset + no insets (Xwayland / GTK2 / xeyes) is SSD: pc draws the frame.
 */
export function clientDrawsDecorations(
  mode?: DecorationMode | null,
  geometry?: WindowGeometry | null,
  bufferWidth?: number,
  bufferHeight?: number,
): boolean {
  if (mode === "client") return true;
  return geometryLooksLikeCsd(geometry, bufferWidth, bufferHeight);
}
