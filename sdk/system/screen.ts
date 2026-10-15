/**
 * The desktop a program runs on: how big it is, the grid it is laid out
 * on, and what stands on it — the windows, the taskbar and the icons a
 * wallpaper draws around.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.width() >= 0) //> true
 * ```
 *
 * @wren-service
 */

import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
import { viewport } from "../platform/viewport.ts";
import { isMobile } from "./environment.ts";
import { CELL } from "./windows/internal/state.ts";
import { getObstacleRects } from "./wallpaper/internal/desktop-obstacles.ts";
import { onDesktopPointer, onDesktopRightClick } from "../platform/input.ts";
import { screenPointerAdapter } from "./screen/internal/pointer.ts";
import type { MouseButtonName } from "../gui/toolkit.ts";
import { describeObstacles } from "./screen/internal/obstacles.ts";
import type { AppWindow } from "./scripting/apps.ts";

/** What stands on the desktop: a window, the taskbar, or a desktop icon. */
export type ObstacleKind = "window" | "taskbar" | "icon";

/** Something standing on the desktop, in pixels from its top-left corner. */
export interface ScreenRect {
  /** Its left edge, in pixels from the desktop's left. */
  readonly left: number;
  /** Its top edge, in pixels from the desktop's top. */
  readonly top: number;
  /** How wide it is, in pixels. */
  readonly width: number;
  /** How tall it is, in pixels. */
  readonly height: number;
  /** Which one it is, the same each time it is asked for while it stays
   *  on the desktop (a window that moves keeps its id). */
  readonly id: string;
  /** A window, the taskbar, or a desktop icon. */
  readonly kind: ObstacleKind;
  /** The app's window it is, to act on (`collapse`, `setBounds`); null for
   *  the taskbar, an icon, or a window of no app (a dialog's). */
  readonly window: AppWindow | null;
}

/**
 * The desktop's width, in pixels.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * var wide = Screen.width() > 1200
 * System.print(wide is Bool) //> true
 * ```
 */
export function width(): number {
  return viewport().width;
}

/** Whether this desktop is using the phone layout. Unlike width, this follows
 * the desktop's mobile mode, including its manual override. */
export function mobile(): boolean {
  return isMobile();
}

/**
 * The desktop's height, in pixels.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.height() >= 0) //> true
 * ```
 */
export function height(): number {
  return viewport().height;
}

/**
 * The size of one cell of the desktop's grid, in pixels.
 *
 * Windows snap to it and the desktop's blueprint lines are drawn on it, so a
 * wallpaper that keeps to it lines up with everything else.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.cell()) //> 10
 * ```
 * @wren-int
 */
export function cell(): number {
  return CELL;
}

/**
 * What stands on the desktop now: every window that is not minimized, the
 * taskbar and the desktop's icons, as rectangles.
 *
 * Ask when you need it (a wallpaper asks before each step of its
 * simulation): the user moves windows at any time. Each one says what it
 * is (`kind`), which one it is (`id`, kept while it stays), and for an
 * app's window the window itself (`window`), so a game can roll up the
 * window it hits.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * for (r in Screen.obstacles()) System.print("%(r.kind) %(r.left),%(r.top) %(r.width)x%(r.height)")
 * System.print(Screen.obstacles() is List) //> true
 * ```
 */
export async function obstacles(): Promise<ScreenRect[]> {
  const rects = getObstacleRects();
  if (!rects.some((r) => r.frame !== null)) return describeObstacles(rects, NO_WINDOWS);
  const [{ desktopWindowSystem }, { windowSystem }, { appWindowOf }] = await Promise.all([
    import("./windows/internal/desktop-window-binding.ts"),
    import("../gui/internal/window-system.ts"),
    import("./scripting/internal/app-windows.ts"),
  ]);
  const windows = desktopWindowSystem().windows();
  return describeObstacles(rects, {
    windowOf: (frame) => windows.find((w) => windowSystem(w).frameId() === frame) ?? null,
    appWindowOf,
  });
}

/** The pointer on the desktop, as Screen.onPointer reports it. */
export interface ScreenPointerEvent {
  /** It went down, moved, came up, or was cancelled by the host. */
  readonly phase: "down" | "move" | "up" | "cancel";
  /** The button that went down or up (null for a move). */
  readonly button: MouseButtonName | null;
  /** The buttons held down. */
  readonly buttons: MouseButtonName[];
  /** Stable pointer identity during one gesture. */
  readonly pointerId: number;
  /** The physical pointer family, if the host reports it. */
  readonly pointerType: "mouse" | "touch" | "pen" | "unknown";
  /** The host's click count for this transition, or 0 if unavailable. */
  readonly detail: number;
  /** Where it is, in pixels from the desktop's left. */
  readonly x: number;
  /** Where it is, in pixels from the desktop's top. */
  readonly y: number;
  /** Over a window, the taskbar or an icon (what `obstacles` lists) rather
   *  than the bare desktop. */
  readonly overChrome: boolean;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
}

/** A right click on the bare desktop, as Screen.onRightClick reports it. */
export interface ScreenRightClickEvent {
  /** Where it was, in pixels from the desktop's left. */
  readonly x: number;
  /** Where it was, in pixels from the desktop's top. */
  readonly y: number;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
}

/** How long a Screen subscription lasts. */
export interface ScreenListenOptions {
  /** Ends it when aborted (the calling program ended). */
  readonly signal?: AbortSignal;
}

/** A desktop pointer handler may stop the host default or consume the transition. */
export type ScreenPointerDisposition = "prevent-default" | "consume" | void;

/**
 * Calls handler with the pointer's presses, releases and moves anywhere on the desktop, until the program ends.
 *
 * A game playing over the desktop that leaves the pointer to the windows
 * beneath it (Project Properties ▸ App ▸ Pointer: The desktop's) watches it
 * here: the windows, icons and taskbar keep working, and `overChrome` says
 * whether the pointer is over one of them. Moves come at most once a
 * display frame (the latest one).
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * Screen.onPointer {|e|
 *   if (e.phase == "down" && !e.overChrome) System.print("%(e.button) at %(e.x),%(e.y)")
 * }
 * ```
 *
 * @wren-callback handler held
 */
export function onPointer(
  handler: (e: ScreenPointerEvent) => void,
  options: ScreenListenOptions = {},
): void {
  const off = onDesktopPointer(
    screenPointerAdapter(handler, (callback) =>
      desktopEnvironment().services.scheduler.frame(callback),
    ),
  );
  options.signal?.addEventListener("abort", off, { once: true });
}

/** Observe each host pointer transition synchronously when a TypeScript app
 * must stop a default gesture or consume its release. Wren programs use the
 * passive, frame-coalesced `onPointer` above. */
/** @wren-hidden */
export function onPointerAction(
  handler: (e: ScreenPointerEvent) => ScreenPointerDisposition,
  options: ScreenListenOptions = {},
): void {
  const off = onDesktopPointer(
    screenPointerAdapter(
      handler,
      (callback) => desktopEnvironment().services.scheduler.frame(callback),
      true,
    ),
  );
  options.signal?.addEventListener("abort", off, { once: true });
}

/**
 * Takes right clicks on the bare desktop: calls handler with each, and the desktop's menu does not open for them, until the program ends.
 *
 * Right clicks on a window, the taskbar or an icon are left to them. A
 * game on the desktop that uses the right button (flagging a mine) takes
 * them here.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * Screen.onRightClick {|e| System.print("flag at %(e.x),%(e.y)") }
 * ```
 *
 * @wren-callback handler held
 */
export function onRightClick(
  handler: (e: ScreenRightClickEvent) => void,
  options: ScreenListenOptions = {},
): void {
  const off = onDesktopRightClick(handler);
  options.signal?.addEventListener("abort", off, { once: true });
}

const NO_WINDOWS = {
  windowOf: () => null,
  appWindowOf: async () => null,
};
