// Starfield wallpaper (v2) — classic warp/hyperspace effect. N stars drift
// outward from the centre; depth drives perspective projection. Runs in the SES
// compartment; reaches the host canvas only through pc-os/canvas (getSize +
// redraw). Animation via pc-os/time.frame; dot color from pc-os/theme.color.
//
// App() returns { start, stop, isActive } — the visual-kind surface the host
// calls directly (no widget tree, no shadow root).
import { frame } from "pc-os/time";
import { color as themeColor } from "pc-os/theme";
// pc-os/canvas is injected per-visual-launch via launch-visual.ts's extended
// module map. The facade proxy is resolved at module-evaluation time; the actual
// canvas element exists by the time start() calls getSize()/redraw().
import * as canvasMod from "pc-os/canvas";

const STAR_COUNT = 220;
/** Depth units consumed per second (larger = faster warp). */
const SPEED = 0.45;
/** Blueprint grid cell for pixel-art snapping. */
const CELL = 10;

interface Star {
  angle: number;
  /** 0 = centre (old/far), 1 = edge (fresh/new). Steps toward 0. */
  depth: number;
  /** Per-star random speed multiplier so trajectories fan out naturally. */
  speed: number;
}

function spawnStar(initial: boolean): Star {
  return {
    angle: Math.random() * Math.PI * 2,
    depth: initial ? Math.random() : 1.0,
    speed: 1 + Math.random() * 0.6,
  };
}

// Type guard for the 2D context passed through pc-os/canvas (typed `unknown`).
interface Ctx2D {
  fillStyle: string;
  globalAlpha: number;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
}

function hasFn(v: object, k: string): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return k in v && typeof (v as Record<string, unknown>)[k] === "function";
}

function isCtx2D(ctx: unknown): ctx is Ctx2D {
  if (typeof ctx !== "object" || ctx === null) return false;
  return hasFn(ctx, "clearRect") && hasFn(ctx, "fillRect");
}

// Narrow the canvas module to the facade interface — the module map exports
// { getSize, redraw } directly (not a nested default). The facade methods are
// live on the module object (proxy-backed until start() runs).
interface CanvasFacadeModule {
  getSize(): { w: number; h: number };
  redraw(fn: (ctx: unknown) => void): void;
}
// The CJS module namespace object carries the exports directly. The double-cast
// is the membrane seam: `canvasMod` is typed as the namespace of pc-os/canvas
// (CanvasFacade + CanvasSize), but the actual runtime object is the live namespace
// populated by launch-visual.ts. Both shapes have the same { getSize, redraw }
// methods so the cast is structurally sound.
// oxlint-disable-next-line typescript/consistent-type-assertions
const canvas = canvasMod as unknown as CanvasFacadeModule;

export function App(): { start(): void; stop(): void; isActive(): boolean } {
  let active = false;
  let stopFrame: (() => void) | null = null;
  let stars: Star[] = [];
  let lastT = 0;

  function draw(t: number): void {
    const dt = lastT === 0 ? 0 : Math.min((t - lastT) / 1000, 0.1); // seconds, clamped
    lastT = t;

    canvas.redraw((ctx) => {
      if (!isCtx2D(ctx)) return;
      const { w, h } = canvas.getSize();
      const cx = w / 2;
      const cy = h / 2;
      const maxR = Math.hypot(w, h) / 2;

      // Theme-aware background: use --c-bg-desktop token; fall back to deep navy.
      const bgRaw = themeColor("--c-bg-desktop");
      ctx.fillStyle = bgRaw ? `rgb(${bgRaw})` : "#0a0e1a";
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, w, h);
      ctx.fillRect(0, 0, w, h);

      // Star color from the foreground token (light/dark theme aware).
      const fgRaw = themeColor("--c-fg");
      ctx.fillStyle = fgRaw ? `rgb(${fgRaw})` : "rgb(180,220,255)";

      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        s.depth -= SPEED * s.speed * dt;
        if (s.depth <= 0.02) {
          stars[i] = spawnStar(false);
          continue;
        }

        const r = (1 - s.depth) * maxR;
        const x = cx + Math.cos(s.angle) * r;
        const y = cy + Math.sin(s.angle) * r;

        if (x < 0 || x > w || y < 0 || y > h) {
          stars[i] = spawnStar(false);
          continue;
        }

        // Pixel-art snap to the 10px blueprint grid. Closer stars render larger.
        const size = s.depth < 0.2 ? CELL : s.depth < 0.5 ? Math.max(2, CELL - 4) : 2;
        const sx = Math.round(x / CELL) * CELL;
        const sy = Math.round(y / CELL) * CELL;

        ctx.globalAlpha = 0.4 + (1 - s.depth) * 0.6;
        ctx.fillRect(sx, sy, size, size);
      }
      ctx.globalAlpha = 1;
    });
  }

  return {
    start(): void {
      if (active) return;
      active = true;
      stars = Array.from({ length: STAR_COUNT }, () => spawnStar(true));
      lastT = 0;
      stopFrame = frame(draw);
    },
    stop(): void {
      if (!active) return;
      active = false;
      if (stopFrame) {
        stopFrame();
        stopFrame = null;
      }
      stars = [];
    },
    isActive(): boolean {
      return active;
    },
  };
}
