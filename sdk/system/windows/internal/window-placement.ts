import type { DesktopRect } from "../../../platform/desktop-area.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { NormalWindowPresentationRequest } from "./semantic-window-mounts.ts";
import { planInitialWindowSize } from "./window-size-plan.ts";
import { CELL } from "./state.ts";
import { windowAnimationState } from "./window-state.ts";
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
 * What to do with an opening window so it is on the screen, whatever the
 * host (a 1040-point Atlas on an 834-point iPad, or a 720-point Terminal
 * cascaded to x 240 there):
 *
 * - "fits": nothing; it is no bigger than the work area and lies inside it.
 *   Placement on a screen it fits is unchanged.
 * - "move": it is no bigger than the work area but hangs past an edge, so
 *   it slides back inside on that axis, keeping its size. A window that
 *   can neither shrink nor maximize (fixed-size, bigger than the area) also
 *   moves: it starts at the work area's edge on each axis that is too big,
 *   so its titlebar and top-left are on the screen and the rest hangs off.
 * - "resize": each axis that is too big takes the work area's size and
 *   starts at its edge; an axis that fits keeps its size, slid inside.
 * - "maximize": the window cannot be made small enough (its minimum is
 *   bigger than the work area) but can be maximized, which fills the work
 *   area at whatever size that is.
 *
 * Without `left`/`top` only the size is judged.
 */
export type WindowFit =
  | { readonly kind: "fits" }
  | { readonly kind: "resize"; readonly geometry: Partial<Geometry> }
  | { readonly kind: "maximize" }
  | { readonly kind: "move"; readonly geometry: { left?: number; top?: number } };

/** Where a span that fits in the area starts once it is inside it, or
 *  undefined when it already is. */
function slideInside(
  start: number | undefined,
  size: number,
  areaStart: number,
  areaSize: number,
): number | undefined {
  if (start === undefined) return undefined;
  if (start + size > areaStart + areaSize) return areaStart + areaSize - size;
  if (start < areaStart) return areaStart;
  return undefined;
}

export function fitWindowToWorkArea(
  frame: {
    readonly width: number;
    readonly height: number;
    readonly left?: number;
    readonly top?: number;
  },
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
  const left = wide ? undefined : slideInside(frame.left, frame.width, area.left, area.width);
  const top = tall ? undefined : slideInside(frame.top, frame.height, area.top, area.height);
  const slid = {
    ...(left === undefined ? {} : { left }),
    ...(top === undefined ? {} : { top }),
  };
  if (!wide && !tall)
    return left === undefined && top === undefined
      ? { kind: "fits" }
      : { kind: "move", geometry: slid };
  const shrinks =
    limits.resizable &&
    (!wide || limits.minWidth <= area.width) &&
    (!tall || limits.minHeight <= area.height);
  if (shrinks)
    return {
      kind: "resize",
      geometry: {
        ...slid,
        ...(wide ? { left: area.left, width: area.width } : {}),
        ...(tall ? { top: area.top, height: area.height } : {}),
      },
    };
  if (limits.maximizable) return { kind: "maximize" };
  return {
    kind: "move",
    geometry: {
      ...slid,
      ...(wide ? { left: area.left } : {}),
      ...(tall ? { top: area.top } : {}),
    },
  };
}

export interface WindowPlacementHost {
  readonly mobile: boolean;
  current(): boolean;
  size(): { width: number; height: number };
  observeSize(listener: (width: number, height: number) => void): () => void;
  microtask(callback: () => void): void;
  /** The screen a window with no place of its own opens on. */
  screen(): DesktopRect;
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
      if (!host.current()) return;
      if (!host.mobile) {
        appWindow.setBodySize(content.width, content.height);
        return;
      }
      // On a phone a window is maximized, but a sheet or a modal is not: it
      // takes the size it asks for, as far as the working area goes. (It
      // used to take none, and a program's dialog opened zero pixels wide.)
      if (!request.modal && request.sheet === null) return;
      const area = host.workArea();
      appWindow.setBodySize(
        Math.min(content.width, area.width),
        Math.min(content.height, area.height),
      );
      const frame = appWindow.frame();
      if (frame.width > area.width || frame.height > area.height)
        appWindow.setGeometry({
          width: Math.min(frame.width, area.width),
          height: Math.min(frame.height, area.height),
        });
    };
    const size = host.size();
    // A dialog on a phone has no size to wait for until this gives it one.
    const phoneDialog = host.mobile && (request.modal || request.sheet !== null);
    if (phoneDialog || (size.width > 0 && size.height > 0)) apply();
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
  // Where the window system itself put the window (cascade or centre), if
  // it did: only a place it chose is slid back on screen while opening, never
  // one the program gave or the user left last time.
  const chosen: PlaceChoice = { place: null };
  const choose = () => {
    const frame = appWindow.frame();
    chosen.place = { left: frame.left, top: frame.top };
  };
  if (placed.left === null && placed.top === null) {
    const seed = host.nextPosition();
    if (request.defaultRightInset !== undefined && !host.mobile) {
      const screen = host.screen();
      const width = host.size().width || request.width || DEFAULT_WIDTH;
      appWindow.setGeometry({
        left: screen.left + snap(Math.max(0, screen.width - width - request.defaultRightInset)),
        top: seed.top,
      });
    } else appWindow.setGeometry(seed);
    choose();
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
        const screen = host.screen();
        let left = screen.left + snap(Math.max(0, (screen.width - width) / 2));
        let top = screen.top + snap(Math.max(0, (screen.height - height) / 2));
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
        choose();
        stop();
      });
      appWindow.own(stop);
    }
  }
  fitOnOpen(appWindow, request, host, chosen);
}

/** The place the window system chose for an opening window, or null. */
interface PlaceChoice {
  place: { left: number; top: number } | null;
}

/**
 * Keeps an opening window on the screen (`fitWindowToWorkArea`). Its size
 * comes from several places that land at different moments — the manifest's
 * frame, a remembered size, a content size measured after layout, the
 * default fallback — so every size it reports while opening is fitted, after
 * the centring above has placed it. Opening ends when the user first moves
 * or resizes it, or once it has a size and is then maximized, snapped or
 * covers the screen; after that the window is the user's to size. (Not at a
 * settled geometry: a renderer settles every programmatic placement too.)
 */
function fitOnOpen(
  appWindow: Window,
  request: NormalWindowPresentationRequest,
  host: WindowPlacementHost,
  chosen: PlaceChoice,
): void {
  if (host.mobile) return;
  let opening = true;
  let sized = false;
  /** Where the last fit left it. */
  let fittedAt: { left: number; top: number } | null = null;
  const opened = () => {
    opening = false;
    stopSize();
  };
  const fit = (width: number, height: number) => {
    if (!opening || !width || !height || !host.current()) return;
    if (windowSystem(appWindow).frameState().maximized || host.isSnapped()) {
      if (sized) opened();
      return;
    }
    // The sizes it passes through on its way are not its own.
    if (windowAnimationState(appWindow).morphing) return;
    sized = true;
    const area = host.workArea();
    const place = appWindow.frame();
    const at = chosen.place;
    const systemPlaced =
      at !== null && Math.abs(at.left - place.left) < 0.5 && Math.abs(at.top - place.top) < 0.5;
    const decision = fitWindowToWorkArea(
      systemPlaced ? { width, height, left: place.left, top: place.top } : { width, height },
      area,
      {
        minWidth: request.minWidth ?? FRAME_MIN_WIDTH,
        minHeight: request.minHeight ?? FRAME_MIN_HEIGHT,
        resizable: !request.noResize,
        maximizable: appWindow.canMaximize(),
      },
    );
    // `localStorage["yore.windows.fitDebug"]="1"`: every size an opening
    // window reports, the work area it is fitted to and what was decided.
    if (debugFlag("yore.windows.fitDebug"))
      console.log(
        `[window-fit] "${appWindow.label()}"`,
        JSON.stringify({
          frame: { left: place.left, top: place.top, width, height },
          systemPlaced,
          area,
          decision,
        }),
      );
    // Its program has put it elsewhere since: too large to fit anywhere, it
    // stays there.
    const placedSince =
      fittedAt !== null &&
      !systemPlaced &&
      (Math.abs(fittedAt.left - place.left) >= 0.5 || Math.abs(fittedAt.top - place.top) >= 0.5);
    if (decision.kind === "resize" || (decision.kind === "move" && !placedSince)) {
      appWindow.setGeometry(decision.geometry);
      if (systemPlaced) {
        const frame = appWindow.frame();
        chosen.place = { left: frame.left, top: frame.top };
      }
    } else if (decision.kind === "maximize") host.maximize();
    const { left, top } = appWindow.frame();
    fittedAt = { left, top };
  };
  const stopSize = host.observeSize(fit);
  const stopGesture = host.onGestureStart(opened);
  appWindow.own(() => {
    stopSize();
    stopGesture();
  });
  const size = host.size();
  fit(size.width, size.height);
}
