// Falling snow — pure Matter.js physics. Every snowflake is a dynamic
// body that bounces off windows and other flakes. Windows are kinematic-
// style bodies (isStatic with a manually-driven velocity each frame) so
// Matter's friction solver naturally drags snow along when the window
// moves slowly and lets it slip when the motion exceeds what friction
// can grip. No cellular shift / probability / accumulator code — the
// stick/slide behavior emerges from `friction` + `frictionStatic`.
//
// Rendering snaps body positions to the 10px grid so the pixel-art feel
// is preserved even though physics is continuous. Multiple bodies inside
// the same cell collapse into one render (deduped via a Set), so a tall
// pile reads as a clean column of pixels instead of a fuzzy stack.
//
// #627: DOM-free — draw()'s ctx arrives as unknown and is narrowed to the
// webworker-lib OffscreenCanvasRenderingContext2D once (same pattern as the
// other canvas-grid wallpapers). Matter.js is loaded via <script> per
// CLAUDE.md's "third-party JS goes in as a script global" convention; its
// type surface stays local to Snow below.

import { registerLayer } from "../../canvas-grid.ts";
import { pushHandler } from "../../keyboard.ts";
import { getObstacleRects } from "../../desktop-obstacles.ts";

interface MatterVector {
  x: number;
  y: number;
}
interface MatterBody {
  position: MatterVector;
  [key: string]: unknown;
}
interface MatterWorld {
  [key: string]: unknown;
}
interface MatterEngine {
  world: MatterWorld;
}
interface MatterApi {
  Bodies: {
    rectangle(
      x: number,
      y: number,
      width: number,
      height: number,
      options?: Record<string, unknown>,
    ): MatterBody;
  };
  Engine: {
    create(options?: Record<string, unknown>): MatterEngine;
    update(engine: MatterEngine, delta?: number): void;
  };
  Composite: {
    add(world: MatterWorld, body: MatterBody): void;
    remove(world: MatterWorld, body: MatterBody): void;
  };
  Body: {
    setPosition(body: MatterBody, position: MatterVector): void;
    setVelocity(body: MatterBody, velocity: MatterVector): void;
  };
}

const Matter = (globalThis as typeof globalThis & { Matter?: MatterApi }).Matter as MatterApi;

const OBSTACLE_SELECTORS = [".yore-window:not(.minimized)", "#yore-taskbar", "yore-desktop-icon"];

const SPAWN_RATE = 70; // flakes/sec
const MAX_BODIES = 600;
const FLAKE_SIZE = 7; // px — slightly smaller than CELL
const FLAKE_ALPHA = 0.95;
const SPAWN_FALL_VY = 35; // initial downward velocity (px/sec)
const SPAWN_DRIFT_VX = 10; // initial random horizontal range (px/sec)

function rgba(c: number[], a: number) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function makeWindowBody(cx: number, cy: number, w: number, h: number) {
  return Matter.Bodies.rectangle(cx, cy, w, h, {
    isStatic: true,
    friction: 1.0, // grippy — snow holds well during slow drags
    frictionStatic: 2.0, // even higher static friction so snow has to be "jarred" to start slipping
    restitution: 0.05,
  });
}

interface WindowBodyEntry {
  body: MatterBody;
  cx: number;
  cy: number;
  prevCx: number;
  prevCy: number;
  w: number;
  h: number;
}

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let paused = false;
  let engine: MatterEngine | null = null;
  let world: MatterWorld | null = null;
  let bodies: MatterBody[] = [];
  // Keyed by the obstacle's stable id (desktop-obstacles.ts's WeakMap-backed
  // per-element id string), not the element itself — snow never holds an
  // element reference (#627: DOM-free).
  const windowBodies = new Map<string, WindowBodyEntry>(); // id → { body, cx, cy, prevCx, prevCy, w, h }

  function start() {
    if (active) return;
    if (!Matter) {
      console.warn("Snow: Matter.js global not loaded");
      return;
    }
    active = true;
    const eng = Matter.Engine.create({
      gravity: { x: 0, y: 1, scale: 0.0008 },
      enableSleeping: false,
    });
    engine = eng;
    world = eng.world;
    bodies = [];
    windowBodies.clear();
    paused = false;
    unregisterKey = pushHandler("snow", (e: { key: string }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (e.key === " ") {
        paused = !paused;
        return true;
      }
      return false;
    });
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    if (unregisterKey) {
      unregisterKey();
      unregisterKey = null;
    }
    engine = null;
    world = null;
    bodies = [];
    windowBodies.clear();
  }

  function isActive() {
    return active;
  }

  function syncWindows(dt: number) {
    const seen = new Set();
    // Snow ignores dock-icons (too small to bother snowing on top of); the
    // rest of the desktop window acts as a wall.
    for (const r of getObstacleRects(OBSTACLE_SELECTORS)) {
      const id = r.id;
      const w = r.right - r.left;
      const h = r.bottom - r.top;
      const cx = r.left + w / 2;
      const cy = r.top + h / 2;
      let entry = windowBodies.get(id);
      if (!entry) {
        const body = makeWindowBody(cx, cy, w, h);
        Matter.Composite.add(world!, body);
        entry = { body, cx, cy, prevCx: cx, prevCy: cy, w, h };
        windowBodies.set(id, entry);
      } else {
        if (entry.w !== w || entry.h !== h) {
          Matter.Composite.remove(world!, entry.body);
          entry.body = makeWindowBody(cx, cy, w, h);
          Matter.Composite.add(world!, entry.body);
          entry.w = w;
          entry.h = h;
        } else {
          Matter.Body.setPosition(entry.body, { x: cx, y: cy });
        }
        entry.prevCx = entry.cx;
        entry.prevCy = entry.cy;
        entry.cx = cx;
        entry.cy = cy;
        // Even though the body is static (no integration), the resolver
        // reads its velocity field to compute relative-velocity friction
        // with contacting dynamic bodies. Matter velocity is in px/ms.
        const dCx = cx - entry.prevCx;
        const dCy = cy - entry.prevCy;
        const dtMs = Math.max(1, dt * 1000);
        Matter.Body.setVelocity(entry.body, { x: dCx / dtMs, y: dCy / dtMs });
      }
      seen.add(id);
    }
    for (const [id, entry] of windowBodies) {
      if (!seen.has(id)) {
        Matter.Composite.remove(world!, entry.body);
        windowBodies.delete(id);
      }
    }
  }

  function spawnFlake(x: number, y: number, vxPxS: number, vyPxS: number) {
    if (bodies.length >= MAX_BODIES) {
      // FIFO — drop the oldest body to keep the world bounded (length just
      // checked >= MAX_BODIES, so shift() always returns a real body here).
      const oldest = bodies.shift()!;
      Matter.Composite.remove(world!, oldest);
    }
    const body = Matter.Bodies.rectangle(x, y, FLAKE_SIZE, FLAKE_SIZE, {
      friction: 0.9,
      frictionStatic: 1.4,
      frictionAir: 0.03,
      restitution: 0.05,
      density: 0.0015,
      slop: 0.01, // tighter contact tolerance helps stable stacking
    });
    Matter.Body.setVelocity(body, { x: vxPxS / 1000, y: vyPxS / 1000 });
    Matter.Composite.add(world!, body);
    bodies.push(body);
  }

  function draw({
    ctx: ctxUnknown,
    theme,
    dt: rawDt,
    W,
    H,
    CELL,
  }: {
    ctx: unknown; // CanvasRenderingContext2D (DOM-free: not imported)
    theme: { crosshair: number[] };
    dt: number;
    W: number;
    H: number;
    CELL: number;
  }) {
    const ctx = ctxUnknown as OffscreenCanvasRenderingContext2D;
    const dt = paused ? 0 : rawDt;
    syncWindows(dt);

    // Spawn at the top — probabilistic fractional rate.
    const expected = SPAWN_RATE * dt;
    let spawnCount = Math.floor(expected);
    if (Math.random() < expected - spawnCount) spawnCount++;
    for (let i = 0; i < spawnCount; i++) {
      spawnFlake(
        Math.random() * W,
        -5,
        (Math.random() - 0.5) * SPAWN_DRIFT_VX,
        SPAWN_FALL_VY + Math.random() * 20,
      );
    }

    // Step physics. Clamp dt to avoid exploding bodies after a paused tab.
    // draw() only runs via the registered layer while active, so engine is set.
    Matter.Engine.update(engine!, Math.min(dt * 1000, 33));

    // Cull off-screen bodies.
    for (let i = bodies.length - 1; i >= 0; i--) {
      const pos = bodies[i].position;
      if (pos.y > H + 20 || pos.x < -20 || pos.x > W + 20 || pos.y < -200) {
        Matter.Composite.remove(world!, bodies[i]);
        bodies.splice(i, 1);
      }
    }

    // Render — snap to the grid and dedupe overlapping bodies per cell.
    ctx.fillStyle = rgba(theme.crosshair, FLAKE_ALPHA);
    const drawn = new Set();
    for (let i = 0; i < bodies.length; i++) {
      const pos = bodies[i].position;
      const col = Math.floor(pos.x / CELL);
      const row = Math.floor(pos.y / CELL);
      const key = col * 10000 + row;
      if (drawn.has(key)) continue;
      drawn.add(key);
      ctx.fillRect(col * CELL + 1, row * CELL + 1, CELL - 2, CELL - 2);
    }
  }

  return { start, stop, isActive };
}
