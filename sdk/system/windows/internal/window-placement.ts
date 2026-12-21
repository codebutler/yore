import type { Window } from "../../../gui/toolkit.ts";
import type { NormalWindowPresentationRequest } from "./semantic-window-mounts.ts";
import { planInitialWindowSize } from "./window-size-plan.ts";
import { CELL } from "./state.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { debugFlag } from "../../../platform/perf-debug.ts";

/** How far a window that would cover another of its app's steps off it. */
const CASCADE_STEP = 30;
export const DEFAULT_WIDTH = 600;
export const DEFAULT_HEIGHT = 420;
const snap = (value: number) => Math.round(value / CELL) * CELL;

/** The top-left corners of `appWindow`'s app's other showing windows. */
export function appWindowPlaces(
  appWindow: Window,
  windows: Iterable<Window>,
): { left: number; top: number }[] {
  const app = appWindow.app();
  const places: { left: number; top: number }[] = [];
  for (const other of windows) {
    if (other === appWindow || other.lifecycle !== "mounted" || other.app() !== app) continue;
    if (!other.isShowing()) continue;
    const frame = other.frame();
    places.push({ left: Math.round(frame.left), top: Math.round(frame.top) });
  }
  return places;
}

/** Original cascade policy; the mount owner supplies its own counter. */
export function cascadePosition(index: number): { left: number; top: number } {
  const step = index % 8;
  return { left: snap(120 + step * 30), top: snap(80 + step * 30) };
}

type Geometry = { left: number; top: number; width: number; height: number };

/** The part of the screen windows open in: the viewport less the taskbar,
 *  a phone's status bar and any other strut (`workingArea()`). */
export interface PlacementWorkArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A frame's smallest size when nothing else says: the resize grip's own
 *  floor in both renderers (`window-frame-renderer.ts`, the Skia resize). */
const FRAME_MIN_WIDTH = 220;
const FRAME_MIN_HEIGHT = 60;

/**
 * What to do with a window that opens bigger than the work area (a 1040-point
 * Atlas on an 834-point iPad), so it opens on the screen whatever the host:
 *
 * - "fits": nothing; it is no bigger than the work area. A window that fits
 *   is never moved, so placement on a screen it fits is unchanged.
 * - "resize": each axis that is too big takes the work area's size and
 *   starts at its edge. Axes that fit keep their size and place.
 * - "maximize": the window cannot be made small enough (its minimum is
 *   bigger than the work area) but can be maximized, which fills the work
 *   area at whatever size that is.
 * - "move": it can neither shrink nor maximize (a fixed-size window): it
 *   starts at the work area's edge on each axis that is too big, so its
 *   titlebar and top-left are on the screen and the rest hangs off.
 */
export type WindowFit =
  | { readonly kind: "fits" }
  | { readonly kind: "resize"; readonly geometry: Partial<Geometry> }
  | { readonly kind: "maximize" }
  | { readonly kind: "move"; readonly geometry: { left?: number; top?: number } };

export function fitWindowToWorkArea(
  frame: { readonly width: number; readonly height: number },
  area: PlacementWorkArea,
  limits: {
    readonly minWidth: number;
    readonly minHeight: number;
    readonly resizable: boolean;
    readonly maximizable: boolean;
  },
): WindowFit {
  // No screen measured yet (a headless host before its first geometry):
  // nothing to fit against.
  if (!(area.width > 0 && area.height > 0)) return { kind: "fits" };
  const wide = frame.width > area.width;
  const tall = frame.height > area.height;
  if (!wide && !tall) return { kind: "fits" };
  const shrinks =
    limits.resizable &&
    (!wide || limits.minWidth <= area.width) &&
    (!tall || limits.minHeight <= area.height);
  if (shrinks)
    return {
      kind: "resize",
      geometry: {
        ...(wide ? { left: area.left, width: area.width } : {}),
        ...(tall ? { top: area.top, height: area.height } : {}),
      },
    };
  if (limits.maximizable) return { kind: "maximize" };
  return {
    kind: "move",
    geometry: { ...(wide ? { left: area.left } : {}), ...(tall ? { top: area.top } : {}) },
  };
}

export interface WindowPlacementHost {
  readonly mobile: boolean;
  current(): boolean;
  size(): { width: number; height: number };
  observeSize(listener: (width: number, height: number) => void): () => void;
  microtask(callback: () => void): void;
  viewport(): { width: number; height: number };
  /** Where windows open: the viewport less the desktop's struts. */
  workArea(): PlacementWorkArea;
  /** Maximizes the window (a window that cannot shrink to the work area). */
  maximize(): void;
  /** The user starts to move or resize the window. */
  onGestureStart(listener: () => void): () => void;
  nextPosition(): { left: number; top: number };
  geometryKey(): string | null;
  /** Where the top-left corners of the app's other showing windows are. */
  appWindowPlaces(): readonly { left: number; top: number }[];
  isSnapped(): boolean;
  onGeometrySettled(listener: () => void): () => void;
  readonly geometry: {
    load(key: string): Geometry | null;
    save(key: string, value: Geometry): void;
  };
}

/** Original frame/content sizing and saved-size precedence. */
export function initializeWindowSize(
  appWindow: Window,
  request: NormalWindowPresentationRequest,
  host: WindowPlacementHost,
): void {
  const sizePlan = planInitialWindowSize(
    { ...request, aspectBody: request.aspectBody ? "exact" : undefined },
    snap,
  );
  if (sizePlan.frame) appWindow.setGeometry(sizePlan.frame);
  let restoredSize = false;
  // The window's own key (setGeometryPersistenceKey, set before it shows)
  // wins over the manifest's; both the load and the save read it.
  const key = host.geometryKey();
  if (key && !host.mobile) {
    const saved = host.geometry.load(key);
    if (saved) {
      const geometry: Partial<Geometry> = {};
      if (Number.isFinite(saved.left)) geometry.left = saved.left;
      if (Number.isFinite(saved.top)) geometry.top = saved.top;
      if (!request.noResize) {
        if (Number.isFinite(saved.width)) geometry.width = saved.width;
        if (Number.isFinite(saved.height)) geometry.height = saved.height;
      }
      appWindow.setGeometry(geometry);
      restoredSize = geometry.width !== undefined || geometry.height !== undefined;
    }
  }
  if (sizePlan.content && !restoredSize) {
    const content = sizePlan.content;
    const apply = () => {
      if (host.current() && !host.mobile) appWindow.setBodySize(content.width, content.height);
    };
    const size = host.size();
    if (size.width > 0 && size.height > 0) apply();
    else {
      const stop = host.observeSize((width, height) => {
        if (width && height) {
          stop();
          apply();
        }
      });
      appWindow.own(stop);
    }
  }
  if (sizePlan.defaultFallback && !host.mobile && !request.noResize) {
    host.microtask(() => {
      if (!host.current()) return;
      const authored = windowSystem(appWindow).authoredGeometry();
      if (authored.width === null && authored.height === null) {
        appWindow.setGeometry({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
        console.warn(
          `[mountWindow] "${request.app}/${request.title}" has no width/height — using ${String(DEFAULT_WIDTH)}x${String(DEFAULT_HEIGHT)} fallback. Pass {width, height} to the manifest.`,
        );
      }
    });
  }
}

/** Original saved-position, center and cascade ordering. */
export function placeWindow(
  appWindow: Window,
  request: NormalWindowPresentationRequest,
  host: WindowPlacementHost,
): void {
  if (host.geometryKey() && !host.mobile)
    appWindow.own(
      host.onGeometrySettled(() => {
        if (!host.current() || windowSystem(appWindow).frameState().maximized || host.isSnapped())
          return;
        const saveKey = host.geometryKey();
        if (!saveKey) return;
        const frame = appWindow.frame();
        const size = host.size();
        host.geometry.save(saveKey, {
          left: frame.left,
          top: frame.top,
          width: frame.width || size.width,
          height: frame.height || size.height,
        });
      }),
    );
  // A place the program gave before showing beats a remembered one, and is
  // there before the window first reveals.
  if (request.position) appWindow.setGeometry(request.position);
  const placed = windowSystem(appWindow).authoredGeometry();
  if (placed.left === null && placed.top === null) {
    const seed = host.nextPosition();
    if (request.defaultRightInset !== undefined && !host.mobile) {
      const screen = host.viewport();
      const width = host.size().width || request.width || DEFAULT_WIDTH;
      appWindow.setGeometry({
        left: snap(Math.max(0, screen.width - width - request.defaultRightInset)),
        top: seed.top,
      });
    } else appWindow.setGeometry(seed);
    if (request.center) {
      const stop = host.observeSize((width, height) => {
        if (!width || !height || !host.current()) return;
        // A window maximized before its size arrived (a phone's: every
        // window is) fills the working area; centring it in the viewport
        // would push it under the status bar.
        if (windowSystem(appWindow).frameState().maximized) {
          stop();
          return;
        }
        const screen = host.viewport();
        let left = snap(Math.max(0, (screen.width - width) / 2));
        let top = snap(Math.max(0, (screen.height - height) / 2));
        // Opening exactly where another of its app's windows sits (a second
        // copy of the same window), it steps down and right off it. Not a
        // Dialog service dialog: those stay centred where the user looks.
        const taken = request.dialog ? [] : host.appWindowPlaces();
        for (let step = 0; step < 16; step++) {
          if (!taken.some((place) => place.left === left && place.top === top)) break;
          left += CASCADE_STEP;
          top += CASCADE_STEP;
        }
        appWindow.setGeometry({ left, top });
        stop();
      });
      appWindow.own(stop);
    }
  }
  fitOnOpen(appWindow, request, host);
}

/**
 * Keeps an opening window on the screen (`fitWindowToWorkArea`). Its size
 * comes from several places that land at different moments — the manifest's
 * frame, a remembered size, a content size measured after layout, the
 * default fallback — so every size it reports while opening is fitted, after
 * the centring above has placed it. Opening ends when the user first moves
 * or resizes it; after that the window is the user's to size. (Not at a
 * settled geometry: a renderer settles every programmatic placement too.)
 */
function fitOnOpen(
  appWindow: Window,
  request: NormalWindowPresentationRequest,
  host: WindowPlacementHost,
): void {
  if (host.mobile) return;
  let opening = true;
  const fit = (width: number, height: number) => {
    if (!opening || !width || !height || !host.current()) return;
    if (windowSystem(appWindow).frameState().maximized || host.isSnapped()) return;
    const area = host.workArea();
    const decision = fitWindowToWorkArea({ width, height }, area, {
      minWidth: request.minWidth ?? FRAME_MIN_WIDTH,
      minHeight: request.minHeight ?? FRAME_MIN_HEIGHT,
      resizable: !request.noResize,
      maximizable: appWindow.canMaximize(),
    });
    // `localStorage["yore.windows.fitDebug"]="1"`: every size an opening
    // window reports, the work area it is fitted to and what was decided.
    if (debugFlag("yore.windows.fitDebug"))
      console.log(
        `[window-fit] "${appWindow.label()}" ${width}x${height} in ` +
          `${area.left},${area.top} ${area.width}x${area.height} -> ${JSON.stringify(decision)}`,
      );
    if (decision.kind === "resize" || decision.kind === "move")
      appWindow.setGeometry(decision.geometry);
    else if (decision.kind === "maximize") host.maximize();
  };
  const stopSize = host.observeSize(fit);
  const stopGesture = host.onGestureStart(() => {
    opening = false;
    stopSize();
  });
  appWindow.own(() => {
    stopSize();
    stopGesture();
  });
  const size = host.size();
  fit(size.width, size.height);
}
