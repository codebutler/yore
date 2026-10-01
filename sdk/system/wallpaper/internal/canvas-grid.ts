// Background canvas: blueprint grid lines and the registered-layer hook
// used by wallpapers (Matrix, Sonar, the Crosshair toy, etc.).
//
// Cursor-following feedback — the hovered-cell + neighbour glow, the
// click pulses, the row+column trail, the corner frame, the [W×H]
// label — all live in the Crosshair wallpaper app (apps/crosshair/).
// It's an opt-in toy, not core desktop chrome.

import { CELL } from "../../windows/internal/state.ts";
import { Canvas, hexColor } from "../../../gui/toolkit.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { CanvasPrimitive, ThemeColor } from "../../../platform/renderer/types.ts";
import { verticalScrollOffset } from "../../../platform/viewport.ts";
import {
  canvasMeasureText,
  canvasResolution,
  canvasScene,
  colorPaint,
} from "../../../gui/canvas-surface.ts";

type GridTheme = {
  bg: string;
  minor: number[];
  minorA: number;
  major: number[];
  majorA: number;
  fill: number[];
  crosshair: number[];
  text: number[];
};

export type GridDrawState = {
  add(...primitives: CanvasPrimitive[]): void;
  measureText(text: string, size: number): number;
  theme: GridTheme;
  now: number;
  dt: number;
  W: number;
  H: number;
  CELL: number;
  oY: number;
  cols: number;
  rows: number;
};

let current: ReturnType<typeof createDesktopBackground> | null = null;

/** Own the original grid and app layers in the desktop's selected renderer. */
export function createDesktopBackground(environment: UiEnvironment) {
  if (current) throw new Error("Desktop background is already initialized");
  // The desktop grid is one of the retained scenes G5 retires (it was one
  // before the shared desktop too); it keeps its scene until then.
  const canvas = canvasResolution(
    new Canvas().controlId("grid").fixed().left(0).top(0).z(0).noPointer(),
    "device",
  );
  let W: number, H: number, cols: number, rows: number;
  let lastDrawTime = 0;
  let dark = environment.services.preferences.read().colorScheme === "dark";
  let disposed = false;

  function t(): GridTheme {
    const palette = environment.services.preferences.read().palette;
    const accent = [...palette.accent.rgb];
    const fg = [...palette.foreground.rgb];
    const bg =
      "#" +
      palette.button.rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("");
    return {
      bg,
      minor: accent,
      minorA: dark ? 0.09 : 0.12,
      major: accent,
      majorA: dark ? 0.14 : 0.18,
      fill: accent,
      crosshair: accent,
      text: fg,
    };
  }
  function rgba(c: number[], a: number) {
    return { rgb: [c[0], c[1], c[2]] as [number, number, number], opacity: a } satisfies ThemeColor;
  }

  function resize() {
    const size = environment.services.geometry.read();
    W = size.width;
    H = size.height;
    canvas.w(W).h(H);
    cols = Math.ceil(W / CELL) + 1;
    rows = Math.ceil(H / CELL) + 1;
  }

  function draw(now: number) {
    frame = null;
    if (disposed) return;
    const c = t();
    const oY = -(verticalScrollOffset() % CELL);
    const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
    lastDrawTime = now;

    const primitives: CanvasPrimitive[] = [
      {
        type: "rectangle",
        origin: [0, 0],
        size: [W, H],
        fill: colorPaint(hexColor(saverMode ? "#000000" : c.bg)),
      },
    ];
    const grid: CanvasPrimitive[] = [];
    for (let x = 0; x <= cols; x++) {
      grid.push({
        type: "line",
        from: [x * CELL + 0.5, 0],
        to: [x * CELL + 0.5, H],
        color: rgba(c.minor, c.minorA),
        width: 0.5,
      });
    }
    for (let y = 0; y <= rows + 1; y++) {
      grid.push({
        type: "line",
        from: [0, y * CELL + oY + 0.5],
        to: [W, y * CELL + oY + 0.5],
        color: rgba(c.minor, c.minorA),
        width: 0.5,
      });
    }
    if (!saverMode) primitives.push(...grid);

    // Registered layers (matrix rain, sonar, crosshair, etc.) paint over
    // grid lines. Anything that wants to draw on the desktop hooks in
    // through registerLayer().
    for (const layer of layers)
      layer({
        add: (...items) => primitives.push(...items),
        measureText: (text, size) => canvasMeasureText(canvas, text, size),
        theme: c,
        now,
        dt,
        W,
        H,
        CELL,
        oY,
        cols,
        rows,
      });

    if (disposed) return;
    canvasScene(canvas, primitives, W, H);

    frame = null;
    // Only animated layers (wallpapers, savers) need a per-frame loop. The bare
    // grid is static, so it repaints on invalidate() and otherwise stays idle —
    // a full-screen redraw at 60fps for an unchanging grid burned CPU.
    if (layers.length) frame = environment.services.scheduler.frame(draw);
    else lastDrawTime = 0;
  }

  let frame: (() => void) | null = null;
  function invalidate() {
    if (!disposed && !frame) frame = environment.services.scheduler.frame(draw);
  }

  // Background layers (e.g. matrix rain, crosshair). Each registered fn is
  // called once per frame with the shared draw state.
  let layers: ((state: GridDrawState) => void)[] = [];
  function registerLayer(fn: (state: GridDrawState) => void) {
    if (disposed) throw new Error("Desktop background is disposed");
    layers.push(fn);
    invalidate();
    return () => {
      if (disposed) return;
      layers = layers.filter((l) => l !== fn);
      invalidate();
    };
  }

  // Saver mode flips two things in draw():
  //   1. background fills solid black instead of theme.bg
  //   2. grid lines are skipped, leaving only registered layers
  // The CSS z-index lift of #grid above page content is handled
  // separately by the orchestrator via `body.saver-active`.
  let saverMode = false;
  function enterSaverMode() {
    saverMode = true;
    invalidate();
  }
  function exitSaverMode() {
    saverMode = false;
    invalidate();
  }
  function isSaverMode() {
    return saverMode;
  }

  const cleanups: Array<() => void> = [];
  const background = {
    canvas,
    registerLayer,
    enterSaverMode,
    exitSaverMode,
    isSaverMode,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (current === background) current = null;
      const failures: unknown[] = [];
      for (const cleanup of [() => frame?.(), ...cleanups.reverse(), () => canvas.dispose()]) {
        try {
          cleanup();
        } catch (error) {
          failures.push(error);
        }
      }
      frame = null;
      layers = [];
      if (failures.length) throw new AggregateError(failures, "Desktop background disposal failed");
    },
  };
  try {
    resize();
    const mount = environment.mount(canvas);
    cleanups.push(() => mount.dispose());
    cleanups.push(
      environment.services.preferences.subscribe(() => {
        if (disposed) return;
        dark = environment.services.preferences.read().colorScheme === "dark";
        invalidate();
      }),
    );
    cleanups.push(
      environment.services.geometry.subscribe(() => {
        if (!disposed) {
          resize();
          invalidate();
        }
      }),
    );
    current = background;
    invalidate();
    return background;
  } catch (error) {
    background.dispose();
    throw error;
  }
}
function background() {
  if (!current) throw new Error("Desktop background has not been initialized");
  return current;
}
export function registerLayer(fn: (state: GridDrawState) => void) {
  return background().registerLayer(fn);
}
export function enterSaverMode() {
  background().enterSaverMode();
}
export function exitSaverMode() {
  background().exitSaverMode();
}
export function isSaverMode() {
  return current?.isSaverMode() ?? false;
}
