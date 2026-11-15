// The cords' painter and physics (F16 § 8.2, § 8.3): the Design tab's cords
// layer is a Canvas drawn in this module worker. The view posts each shown
// cord's anchors (in the canvas's pixels) and state; the worker hangs each
// one as a Verlet rope (cords-physics.ts) — sagging, swinging when an end
// moves, settling, then asleep at zero cost — and paints it: accent at rest,
// the danger colour on a static cycle, the warning colour when an IDE run
// reported the binding failed, a dot at each end, a brighter pulse running
// source → target when a run reports the binding fired. The live rope of a
// connect drag follows the pointer; a cancelled one recoils to its source;
// a cord that snaps on bounces. Under reduced motion every cord is its
// catenary (cords-geometry.ts), a pulse a short blink, no simulation.
// Settled midpoints go back to the page each frame while anything is awake
// (the labels ride them), then nothing until something wakes.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, Path } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { catenary, labelPoint, type Point } from "./cords-geometry.ts";
import {
  bounceRope,
  createRope,
  GRAVITY,
  pinRope,
  pointAlong,
  PULSE_LENGTH,
  pulseRope,
  RECOIL_S,
  recoilPoint,
  ropeLength,
  ropePoints,
  stepRope,
  type Rope,
} from "./cords-physics.ts";

export type CordState = "rest" | "cycle" | "failed";

/** One cord to draw, in the canvas's pixels. */
export interface CordInput {
  readonly id: string;
  readonly from: Point;
  readonly to: Point;
  readonly state: CordState;
  readonly twoWay: boolean;
}

/** What the view posts. Every command carries the view's running `serial`,
 *  which the worker echoes on its sleep report, so a report that crossed a
 *  later command is told apart. */
export type CordsCommand =
  | { readonly kind: "cords"; readonly serial: number; readonly cords: readonly CordInput[] }
  | {
      readonly kind: "settings";
      readonly serial: number;
      readonly reducedMotion: boolean;
      readonly scale: number;
      readonly debug: boolean;
    }
  | { readonly kind: "pulse"; readonly serial: number; readonly id: string }
  /** The live rope of a connect drag, from the source's edge to the pointer. */
  | { readonly kind: "drag"; readonly serial: number; readonly from: Point; readonly to: Point }
  /** The drag ended: `recoil` springs the free end home before the rope goes. */
  | { readonly kind: "dragEnd"; readonly serial: number; readonly recoil: boolean }
  /** A cord just snapped on: bounce it. */
  | { readonly kind: "attach"; readonly serial: number; readonly id: string };

/** What the worker posts back. */
export type CordsReport =
  | {
      readonly kind: "midpoints";
      readonly points: readonly { readonly id: string; readonly x: number; readonly y: number }[];
    }
  | { readonly kind: "asleep"; readonly serial: number };

/** The connect drag's rope id (never a binding's). */
export const DRAG_CORD = "@drag";
/** A reduced-motion pulse: the cord brightens for this long, s. */
const BLINK_S = 0.15;

const STROKE: Record<CordState, Paint> = {
  rest: new Paint().stroke(2).color(Color.accent).antialias(),
  cycle: new Paint().stroke(2).color(Color.danger).antialias(),
  failed: new Paint().stroke(2).color(Color.warning).antialias(),
};
const DOT: Record<CordState, Paint> = {
  rest: new Paint().fill().color(Color.accent).antialias(),
  cycle: new Paint().fill().color(Color.danger).antialias(),
  failed: new Paint().fill().color(Color.warning).antialias(),
};
/** A two-way cord's second, fainter line, so ↔ reads at a glance. */
const TWO_WAY = new Paint().stroke(5).color(Color.accent).alpha(0.18).antialias();
/** A pulse: a short brighter run on the cord. */
const PULSE = new Paint().stroke(3.5).color(Color.foreground).alpha(0.85).antialias();
/** The connect drag's rope, dashed in intent. */
const DRAG = new Paint().stroke(2).color(Color.accent).alpha(0.8).antialias();

interface Cord {
  state: CordState;
  twoWay: boolean;
  rope: Rope;
  /** Reduced motion: the catenary, recomputed when an end moves. */
  points: Point[];
  /** Reduced motion: a pulse's blink, seconds left. */
  blink: number;
}

const cords = new Map<string, Cord>();
let reducedMotion = false;
let scale = 1;
let debug = false;
let serial = 0;
/** The clock, s, for pulse coalescing. */
let clock = 0;
/** A connect drag letting go: the free end springs from `start` to `target`. */
let recoil: { start: Point; target: Point; t: number } | null = null;
let wasAwake = false;
let sleepSerial = -1;

const canvas = workerCanvas();

function dbg(...args: unknown[]): void {
  if (debug) console.log("[wrench-cords]", ...args);
}

function make(input: CordInput): Cord {
  return {
    state: input.state,
    twoWay: input.twoWay,
    rope: createRope(input.from, input.to),
    points: catenary(input.from, input.to),
    blink: 0,
  };
}

function awake(): boolean {
  if (recoil) return true;
  for (const c of cords.values()) {
    if (reducedMotion ? c.blink > 0 : !c.rope.asleep) return true;
  }
  return false;
}

function pointsOf(c: Cord): Point[] {
  return reducedMotion ? c.points : ropePoints(c.rope);
}

function postMidpoints(): void {
  const points: { id: string; x: number; y: number }[] = [];
  for (const [id, c] of cords) {
    if (id === DRAG_CORD) continue;
    const at = labelPoint(pointsOf(c));
    points.push({ id, x: at.x, y: at.y });
  }
  canvas.post({ kind: "midpoints", points });
}

function receive(command: CordsCommand): void {
  serial = command.serial;
  switch (command.kind) {
    case "settings": {
      const was = reducedMotion;
      reducedMotion = command.reducedMotion;
      scale = command.scale || 1;
      debug = command.debug;
      if (was !== reducedMotion) {
        for (const c of cords.values()) {
          c.points = catenary(c.rope.from, c.rope.to);
          if (!reducedMotion) {
            // Back to physics: start at rest in the catenary.
            c.rope = createRope(c.rope.from, c.rope.to);
          }
        }
        postMidpoints();
      }
      dbg("settings", { reducedMotion, scale });
      return;
    }
    case "cords": {
      const seen = new Set<string>();
      let created = 0;
      let woke = 0;
      for (const input of command.cords) {
        seen.add(input.id);
        const known = cords.get(input.id);
        if (!known) {
          cords.set(input.id, make(input));
          created++;
          continue;
        }
        known.state = input.state;
        known.twoWay = input.twoWay;
        if (pinRope(known.rope, input.from, input.to)) {
          woke++;
          known.points = catenary(input.from, input.to);
        }
      }
      for (const id of Array.from(cords.keys())) {
        if (id !== DRAG_CORD && !seen.has(id)) cords.delete(id);
      }
      if (created || woke) dbg("cords", { total: cords.size, created, woke });
      // The labels have somewhere to be at once, awake or not.
      postMidpoints();

      return;
    }
    case "pulse": {
      const c = cords.get(command.id);
      if (!c) return;
      if (reducedMotion) c.blink = BLINK_S;
      else pulseRope(c.rope, clock);
      return;
    }
    case "drag": {
      recoil = null;
      const known = cords.get(DRAG_CORD);
      if (!known) {
        const c = make({
          id: DRAG_CORD,
          from: command.from,
          to: command.to,
          state: "rest",
          twoWay: false,
        });
        cords.set(DRAG_CORD, c);
      } else {
        pinRope(known.rope, command.from, command.to);
        known.points = catenary(command.from, command.to);
      }

      return;
    }
    case "dragEnd": {
      const c = cords.get(DRAG_CORD);
      if (!c) return;
      if (command.recoil && !reducedMotion) {
        recoil = { start: c.rope.to, target: c.rope.from, t: 0 };
      } else {
        cords.delete(DRAG_CORD);
      }
      return;
    }
    case "attach": {
      const c = cords.get(command.id);
      if (c && !reducedMotion) bounceRope(c.rope);
      return;
    }
  }
}

canvas
  .onMessage((data) => {
    receive(data as unknown as CordsCommand);
  })
  .onUpdate(({ elapsed }) => {
    const t0 = debug ? performance.now() : 0;
    clock += elapsed;
    if (recoil) {
      recoil.t += elapsed;
      const c = cords.get(DRAG_CORD);
      if (!c || recoil.t >= RECOIL_S) {
        cords.delete(DRAG_CORD);
        recoil = null;
      } else {
        const at = recoilPoint(recoil.start, recoil.target, recoil.t);
        pinRope(c.rope, c.rope.from, at);
      }
    }
    let moved = false;
    for (const c of cords.values()) {
      if (reducedMotion) {
        if (c.blink > 0) {
          c.blink = Math.max(0, c.blink - elapsed);
          moved = true;
        }
      } else if (stepRope(c.rope, elapsed, GRAVITY * scale)) moved = true;
    }
    const nowAwake = awake();
    if (moved || nowAwake) postMidpoints();
    // A command can leave every rope asleep (including newly shown cords).
    // Acknowledge it too, so the view stops requesting animation frames.
    if (!nowAwake && (wasAwake || sleepSerial !== serial)) {
      sleepSerial = serial;
      dbg("asleep", { cords: cords.size });
      canvas.post({ kind: "asleep", serial });
    } else if (!wasAwake && nowAwake) dbg("awake");
    wasAwake = nowAwake;
    if (debug && moved) {
      const ms = performance.now() - t0;
      if (ms > 2)
        console.log(`[wrench-cords] step ${ms.toFixed(2)} ms for ${String(cords.size)} cords`);
    }
  })
  .onPaint(({ painter }) => {
    painter.clear(Color.transparent);
    for (const [id, c] of cords) {
      const points = pointsOf(c);
      const path = new Path();
      points.forEach((p, i) => (i === 0 ? path.moveTo(p.x, p.y) : path.lineTo(p.x, p.y)));
      if (id === DRAG_CORD) {
        painter.drawPath(path, DRAG);
        const a = points[0];
        const b = points.at(-1);
        if (a !== undefined && b !== undefined) {
          painter.drawCircle(a.x, a.y, 3, DOT.rest);
          painter.drawCircle(b.x, b.y, 4, DOT.rest);
        }
        continue;
      }
      if (c.twoWay) painter.drawPath(path, TWO_WAY);
      painter.drawPath(path, STROKE[c.state]);
      if (reducedMotion ? c.blink > 0 : c.rope.pulses.length > 0) {
        if (reducedMotion) painter.drawPath(path, PULSE);
        else {
          const length = ropeLength(c.rope);
          for (const head of c.rope.pulses) {
            const run = new Path();
            const steps = 6;
            const start = Math.max(0, head - PULSE_LENGTH);
            const end = Math.min(length, head);
            if (end <= start) continue;
            for (let i = 0; i <= steps; i++) {
              const p = pointAlong(points, start + ((end - start) * i) / steps);
              if (i === 0) run.moveTo(p.x, p.y);
              else run.lineTo(p.x, p.y);
            }
            painter.drawPath(run, PULSE);
          }
        }
      }
      const a = points[0];
      const b = points.at(-1);
      if (a === undefined || b === undefined) continue;
      painter.drawCircle(a.x, a.y, 3, DOT[c.state]);
      painter.drawCircle(b.x, b.y, 3, DOT[c.state]);
    }
  });
