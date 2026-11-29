// Falling snow — pure Matter.js physics. Every snowflake is a dynamic
// body that bounces off windows and other flakes. Windows are kinematic-
// style bodies (isStatic with a manually-driven velocity each frame) so
// Matter's friction solver naturally drags snow along when the window
// moves slowly and lets it slip when the motion exceeds what friction
// can grip. No cellular shift / probability / accumulator code — the
// stick/slide behavior emerges from `friction` + `frictionStatic`.
//
// The simulation runs on the page, on the desktop's frame clock: it needs
// Matter and the desktop's obstacles with their ids. Each frame it snaps body positions to the 10px grid so the pixel-art
// feel is preserved even though physics is continuous, collapses the bodies
// in one cell into one (so a tall pile reads as a clean column of pixels
// instead of a fuzzy stack), and posts those cells to its painter worker
// (snow-worker.ts), which draws them on the desktop layer.
//
// Matter.js is the vendored ES module (vendor/matter/matter.mjs, bundled from
// matter-js); its type surface stays local to Snow below. It was a script
// global from index.html once, which the native desktop does not load.

import MatterModule from "../../vendor/matter/matter.mjs";
import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";
import { getObstacleRects } from "../../sdk/system/wallpaper.ts";
import { height as screenHeight, width as screenWidth } from "../../sdk/system/screen.ts";
import type { PainterWorker } from "../../sdk/gui/canvas-surface.ts";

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

const CELL = 10; // the desktop grid
const SPAWN_RATE = 70; // flakes/sec
const MAX_BODIES = 600;
const FLAKE_SIZE = 7; // px — slightly smaller than CELL
const SPAWN_FALL_VY = 35; // initial downward velocity (px/sec)
const SPAWN_DRIFT_VX = 10; // initial random horizontal range (px/sec)

// Structural ABI of the pinned, locally bundled Matter.js module.
const Matter = MatterModule as MatterApi;

function makeWindowBody(Matter: MatterApi, cx: number, cy: number, w: number, h: number) {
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

/** One run of Snow: its world, stepped at Matter's recommended 60 Hz. */
function runSnow(
  Matter: MatterApi,
  worker: PainterWorker,
  nextFrame: (fn: (time: number) => void) => () => void,
) {
  const engine = Matter.Engine.create({
    gravity: { x: 0, y: 1, scale: 0.0008 },
    enableSleeping: false,
  });
  const world = engine.world;
  const bodies: MatterBody[] = [];
  // Keyed by the obstacle's stable id (desktop-obstacles.ts's WeakMap-backed
  // per-element id string), not the element itself — snow never holds an
  // element reference (#627: DOM-free).
  const windowBodies = new Map<string, WindowBodyEntry>();
  let paused = false;
  let lastTime = 0;
  const physicsStepMs = 1000 / 60;
  let physicsCarryMs = 0;

  function syncWindows(dt: number) {
    const seen = new Set<string>();
    for (const r of getObstacleRects()) {
      const id = r.id;
      const w = r.right - r.left;
      const h = r.bottom - r.top;
      const cx = r.left + w / 2;
      const cy = r.top + h / 2;
      let entry = windowBodies.get(id);
      if (!entry) {
        const body = makeWindowBody(Matter, cx, cy, w, h);
        Matter.Composite.add(world, body);
        entry = { body, cx, cy, prevCx: cx, prevCy: cy, w, h };
        windowBodies.set(id, entry);
      } else {
        if (entry.w !== w || entry.h !== h) {
          Matter.Composite.remove(world, entry.body);
          entry.body = makeWindowBody(Matter, cx, cy, w, h);
          Matter.Composite.add(world, entry.body);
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
        Matter.Composite.remove(world, entry.body);
        windowBodies.delete(id);
      }
    }
  }

  function spawnFlake(x: number, y: number, vxPxS: number, vyPxS: number) {
    if (bodies.length >= MAX_BODIES) {
      // FIFO — drop the oldest body to keep the world bounded (length just
      // checked >= MAX_BODIES, so shift() always returns a real body here).
      const oldest = bodies[0];
      if (oldest === undefined) throw new Error("Snow body list contains an empty slot");
      bodies.shift();
      Matter.Composite.remove(world, oldest);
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
    Matter.Composite.add(world, body);
    bodies.push(body);
  }

  function step(now: number) {
    const rawDt = lastTime ? (now - lastTime) / 1000 : 0.016;
    lastTime = now;
    const dt = paused ? 0 : rawDt;
    const W = screenWidth();
    const H = screenHeight();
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

    // A late frame can cover two physics steps; never hand Matter a single
    // 33 ms step (it warns above 16.667 ms and contact resolution suffers).
    // Drop any time beyond two steps after a stalled desktop frame.
    physicsCarryMs = paused
      ? 0
      : Math.min(physicsCarryMs + Math.max(0, dt * 1000), 2 * physicsStepMs);
    while (physicsCarryMs >= physicsStepMs) {
      Matter.Engine.update(engine, physicsStepMs);
      physicsCarryMs -= physicsStepMs;
    }

    // Cull off-screen bodies.
    for (let i = bodies.length - 1; i >= 0; i--) {
      const body = bodies[i];
      if (body === undefined) continue;
      const pos = body.position;
      if (pos.y > H + 20 || pos.x < -20 || pos.x > W + 20 || pos.y < -200) {
        Matter.Composite.remove(world, body);
        bodies.splice(i, 1);
      }
    }

    // The occupied grid cells, each once, as [col, row, col, row, …].
    const drawn = new Set<number>();
    const cells: number[] = [];
    for (const body of bodies) {
      const col = Math.floor(body.position.x / CELL);
      const row = Math.floor(body.position.y / CELL);
      const key = col * 10000 + row;
      if (drawn.has(key)) continue;
      drawn.add(key);
      cells.push(col, row);
    }
    worker.post({ kind: "cells", cells });
  }

  function loop(now: number) {
    step(now);
    cancelFrame = nextFrame(loop);
  }
  let cancelFrame = nextFrame(loop);

  return {
    togglePause() {
      paused = !paused;
    },
    stop() {
      cancelFrame();
      bodies.length = 0;
      windowBodies.clear();
    },
  };
}

export function create() {
  let run: ReturnType<typeof runSnow> | null = null;
  return desktopVisual({
    kind: "wallpaper",
    worker: new URL("./snow-worker.ts", import.meta.url),
    onStart(worker, frame) {
      run = runSnow(Matter, worker, frame);
    },
    onStop() {
      run?.stop();
      run = null;
    },
    onKey: (e, { stop }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (e.key === " ") {
        run?.togglePause();
        return true;
      }
      return false;
    },
  });
}
