// pinball-window.ts — the DOM-FREE playfield driver for Pinball (#627 Phase 3
// capability-host port). The toolkit view (view.ts) builds the chrome (New
// Game toolbar + SCORE/BALL statusbar) and hands this file the empty stage
// host element via `.hostEl()`; everything genuinely per-frame — the 2D
// canvas, the game-over overlay, the hand-rolled arcade physics, and the rAF
// loop — lives here, expressed entirely through `sdk/platform/dom.ts` +
// `canvas.ts`'s opaque handles (`El`/`CanvasEl`, `wrapUnknown`, the
// module-level `onGlobalKeys`). No DOM type is named anywhere in this file —
// it's checked DOM-free by tsconfig.nodom.json, same gate as every other
// toolkit app. (It used to be a DOM-typed `tsconfig.drivers.json` driver, back
// when `.hostEl()` handed out a raw `HTMLElement` and keyup only had
// `document.addEventListener` to reach for; the capability-host primitives
// retired that need.)
//
// Custom-physics pinball — no Matter.js. A hand-rolled arcade engine that's
// deterministic and matches the toy aesthetic of the other grid games. World:
// one circular ball (gravity adds to vy per frame), static wall segments (reflect
// along the contact normal), bumpers (high restitution + score), slingshots, and
// two flippers (line segments rotating around a fixed pivot). Physics is
// sub-stepped 6× per frame so the ball can't tunnel; ball speed is clamped after
// each sub-step.

import {
  createEl,
  wrapUnknown,
  onGlobalKeys,
  type El,
  type Dispose,
  type KeySample,
} from "../../../sdk/platform/dom.ts";
import { asCanvas } from "../../../sdk/platform/canvas.ts";

// ── Geometry / tuning ──────────────────────────────────────────────
const PF_W = 360;
const PF_H = 600;
const BALL_R = 8;
const PLUNGER_LANE_W = 30;
const PLUNGER_LANE_X = PF_W - PLUNGER_LANE_W; // left edge of plunger lane
const PLUNGER_GAP_TOP = 130; // gap-top in the lane divider

const GRAVITY = 0.3; // px/frame^2 (at 60fps)
const SUB_STEPS = 6;
const MAX_BALL_SPEED = 22; // px/frame — also the plunger ceiling
const AIR_DRAG = 0.9998; // per sub-step

const FLIPPER_LEN = 60;
const FLIPPER_THICKNESS = 12;
const FLIPPER_REST = 0.28; // rad below horizontal (positive = down)
const FLIPPER_UP_ANGLE = -0.45;
const FLIPPER_UP_SPEED = 0.32; // rad per 1/60s when going up
const FLIPPER_DOWN_SPEED = 0.18;
const FLIPPER_KICK_BASE = 4.5;
const FLIPPER_KICK_TIP = 8.5; // additional kick when contact is near the tip
const FLIPPER_REST_R = 0.35; // restitution when flipper is inactive
const WALL_R = 0.6; // wall restitution
const BUMPER_R = 1.1; // bumper restitution (slight gain)
const SLING_R = 1.05;
const PLUNGER_MIN_V = 14;
const PLUNGER_MAX_V = 22;
const PLUNGER_CHARGE_MS = 600;

const LEFT_PIVOT = { x: 95, y: 540 };
const RIGHT_PIVOT = { x: PLUNGER_LANE_X - 95, y: 540 };

interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}
function seg(ax: number, ay: number, bx: number, by: number): Seg {
  return { ax, ay, bx, by };
}

interface Hit {
  nx: number;
  ny: number;
  depth: number;
  cx: number;
  cy: number;
}

// Closest point on segment AB to point P — contact normal (unit vector from
// contact point toward P) + penetration depth. Null if P is more than `r` away.
function circleSegment(
  px: number,
  py: number,
  r: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): Hit | null {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-6;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ndx = px - cx;
  const ndy = py - cy;
  const d2 = ndx * ndx + ndy * ndy;
  if (d2 > r * r) return null;
  const d = Math.sqrt(d2) || 1e-6;
  return { nx: ndx / d, ny: ndy / d, depth: r - d, cx, cy };
}

function circleCircle(
  px: number,
  py: number,
  r: number,
  cx: number,
  cy: number,
  cr: number,
): Hit | null {
  const dx = px - cx;
  const dy = py - cy;
  const d2 = dx * dx + dy * dy;
  const total = r + cr;
  if (d2 > total * total) return null;
  const d = Math.sqrt(d2) || 1e-6;
  return { nx: dx / d, ny: dy / d, depth: total - d, cx, cy };
}

// Flipper-tip world coordinate. Left flipper's tip extends toward +x at angle 0;
// right flipper's toward -x.
function flipperTip(
  pivot: { x: number; y: number },
  angle: number,
  leftSide: boolean,
): { x: number; y: number } {
  const dx = (leftSide ? 1 : -1) * Math.cos(angle) * FLIPPER_LEN;
  const dy = Math.sin(angle) * FLIPPER_LEN;
  return { x: pivot.x + dx, y: pivot.y + dy };
}

// The classic style.css stage/canvas/overlay rules, verbatim (bare selectors —
// the shadow root is the scope). Adopted into the host's root once per root.
const STAGE_CSS = `
@keyframes pinball-overlay-pulse {
  0%, 100% { opacity: 0.85; }
  50%      { opacity: 1;    }
}
.pinball-stage {
  position: relative;
  width: 360px;
  height: 600px;
  background: rgb(var(--c-fg) / 0.04);
}
.pinball-canvas {
  display: block;
  width: 360px;
  height: 600px;
  background:
    radial-gradient(circle at 50% 35%, rgb(var(--c-accent) / 0.10), rgb(var(--c-accent) / 0.02) 70%),
    rgb(var(--c-fg) / 0.03);
}
.pinball-overlay {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 10px;
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg) / 0.95);
  text-shadow: 0 0 6px rgb(var(--c-accent) / 0.6);
  background: rgb(var(--c-accent) / 0.10);
  backdrop-filter: blur(1px);
  text-align: center;
  cursor: var(--cursor-pointer);
}
.pinball-overlay.is-visible {
  display: flex;
  animation: pinball-overlay-pulse 1.6s ease-in-out infinite;
}
.pinball-overlay .pinball-overlay-title {
  font-size: 42px;
  letter-spacing: 0.04em;
}
.pinball-overlay .pinball-overlay-sub {
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.7);
}
`;

const styledRoots = new WeakSet<El>();
function ensureStyles(el: El): void {
  if (styledRoots.has(el)) return;
  styledRoots.add(el);
  el.adopt(STAGE_CSS);
}

interface Palette {
  accent: string;
  accentDim: string;
  accentSoft: string;
  fg: string;
  fgDim: string;
  fgSoft: string;
}

export interface PinballKey {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  inText: boolean;
}

export interface PinballSink {
  setScore(n: number): void;
  setBalls(text: string): void;
  /** True while the window is shown (not minimized/closed) — gates the loop. */
  isActive(): boolean;
}

export interface PinballDriver {
  onKeyDown(e: PinballKey): boolean;
  newGame(): void;
  start(): void;
  stop(): void;
}

export function createPinballDriver(host: unknown, sink: PinballSink): PinballDriver {
  const stage = wrapUnknown(host);
  ensureStyles(stage);
  stage.addClass("pinball-stage");

  const canvas = createEl("canvas");
  canvas.addClass("pinball-canvas");
  stage.append(canvas);
  const canvasEl = asCanvas(canvas);
  canvasEl.setBacking(PF_W, PF_H);

  const overlayEl = createEl("div");
  overlayEl.addClass("pinball-overlay");
  stage.append(overlayEl);
  let ctx: OffscreenCanvasRenderingContext2D | null = null;

  let rafId: number | null = null;
  let lastT = 0;
  let palette: Palette | null = null;

  const state = {
    phase: "ready" as "ready" | "plunger" | "play" | "gameover",
    score: 0,
    ball: 1,
    ballsTotal: 3,
    charge: 0,
    chargeT: 0,
    spaceHeld: false,
    leftActive: false,
    rightActive: false,
    leftAngle: FLIPPER_REST,
    rightAngle: FLIPPER_REST,
    bx: 0,
    by: 0,
    vx: 0,
    vy: 0,
    stuckMs: 0,
    flashes: [] as Array<{ x: number; y: number; r: number; until: number }>,
  };

  const walls: Seg[] = [];
  const bumpers: Array<{ x: number; y: number; r: number }> = [];
  const slings: Seg[] = [];

  function buildPlayfield(): void {
    walls.length = 0;
    bumpers.length = 0;
    slings.length = 0;

    // Outer walls (no bottom — drain is open)
    walls.push(seg(0, 0, PF_W, 0));
    walls.push(seg(0, 0, 0, PF_H));
    walls.push(seg(PF_W, 0, PF_W, PF_H));

    // Plunger lane divider with a gap near the top so the ball can exit
    walls.push(seg(PLUNGER_LANE_X, PF_H, PLUNGER_LANE_X, PLUNGER_GAP_TOP));
    // Deflector closing the upper-right corner, redirecting the plunger shot.
    walls.push(seg(PF_W, 100, 260, 0));

    // Side gutters — angled walls below the slingshots
    walls.push(seg(0, 470, 40, 590));
    walls.push(seg(PLUNGER_LANE_X, 470, PLUNGER_LANE_X - 40, 590));

    // Bumpers (3, classic triangle)
    bumpers.push({ x: 90, y: 210, r: 20 });
    bumpers.push({ x: PLUNGER_LANE_X - 90, y: 210, r: 20 });
    bumpers.push({ x: PLUNGER_LANE_X / 2, y: 140, r: 22 });

    // Slingshots — short segments angled inward, above + outside the flippers
    slings.push(seg(35, 470, 90, 500));
    slings.push(seg(PLUNGER_LANE_X - 35, 470, PLUNGER_LANE_X - 90, 500));
  }

  // Push the ball out along the contact normal and reflect the inward velocity
  // component with the given restitution. Returns true if a reflection happened.
  function resolve(hit: Hit, restitution: number): boolean {
    state.bx += hit.nx * (hit.depth + 0.01);
    state.by += hit.ny * (hit.depth + 0.01);
    const vDotN = state.vx * hit.nx + state.vy * hit.ny;
    if (vDotN < 0) {
      const k = 1 + restitution;
      state.vx -= k * vDotN * hit.nx;
      state.vy -= k * vDotN * hit.ny;
      return true;
    }
    return false;
  }

  // Collide ball vs flipper (a thick capsule). If active + swinging up, apply a
  // directional impulse scaled by contact distance from the pivot.
  function collideFlipper(
    pivot: { x: number; y: number },
    angle: number,
    leftSide: boolean,
    active: boolean,
  ): boolean {
    const tip = flipperTip(pivot, angle, leftSide);
    const hit = circleSegment(
      state.bx,
      state.by,
      BALL_R + FLIPPER_THICKNESS / 2,
      pivot.x,
      pivot.y,
      tip.x,
      tip.y,
    );
    if (!hit) return false;
    const restitution = active ? 0.5 : FLIPPER_REST_R;
    const hitOcc = resolve(hit, restitution);
    if (active && hitOcc) {
      const dx = hit.cx - pivot.x;
      const dy = hit.cy - pivot.y;
      const d = Math.hypot(dx, dy);
      const t = Math.min(1, d / FLIPPER_LEN);
      const kick = FLIPPER_KICK_BASE + FLIPPER_KICK_TIP * t;
      state.vy -= kick;
      state.vx += (leftSide ? 1 : -1) * kick * 0.25;
    }
    return true;
  }

  // ── Game flow ──────────────────────────────────────────────────────

  function startNewGame(): void {
    state.score = 0;
    state.ball = 1;
    setOverlay(false);
    spawnBall();
    updateScore();
  }

  function spawnBall(): void {
    state.bx = PLUNGER_LANE_X + PLUNGER_LANE_W / 2;
    state.by = PF_H - 30;
    state.vx = 0;
    state.vy = 0;
    state.phase = "plunger";
    state.charge = 0;
    state.chargeT = 0;
    state.stuckMs = 0;
  }

  function loseBall(): void {
    if (state.ball >= state.ballsTotal) {
      state.phase = "gameover";
      setOverlay(true);
      return;
    }
    state.ball++;
    updateScore();
    spawnBall();
  }

  function addScore(n: number): void {
    state.score += n;
    updateScore();
  }

  function flashAt(x: number, y: number, r: number): void {
    state.flashes.push({ x, y, r, until: performance.now() + 140 });
  }

  function setOverlay(on: boolean): void {
    overlayEl.clearChildren();
    if (!on) {
      overlayEl.removeClass("is-visible");
      return;
    }
    const title = createEl("div");
    title.addClass("pinball-overlay-title");
    title.text("GAME OVER");
    const sub = createEl("div");
    sub.addClass("pinball-overlay-sub");
    sub.text("Click to play again");
    overlayEl.append(title);
    overlayEl.append(sub);
    overlayEl.addClass("is-visible");
  }

  function updateScore(): void {
    sink.setScore(state.score);
    sink.setBalls(`${state.ball} / ${state.ballsTotal}`);
  }

  // ── Physics step ───────────────────────────────────────────────────

  function step(dtMs: number): void {
    if (dtMs > 50) dtMs = 50; // cap dt so a tab-pause doesn't catapult the ball

    tweenFlipper("left", state.leftActive, dtMs);
    tweenFlipper("right", state.rightActive, dtMs);

    if (state.phase === "gameover") return;

    if (state.phase === "plunger") {
      if (state.spaceHeld) {
        state.chargeT = Math.min(PLUNGER_CHARGE_MS, state.chargeT + dtMs);
        state.charge = state.chargeT / PLUNGER_CHARGE_MS;
      }
      state.bx = PLUNGER_LANE_X + PLUNGER_LANE_W / 2;
      state.by = PF_H - 30 + state.charge * 8;
      return;
    }

    const sub = SUB_STEPS;
    for (let s = 0; s < sub; s++) {
      state.vy += GRAVITY / sub;
      state.vx *= AIR_DRAG;
      state.vy *= AIR_DRAG;

      const sp = Math.hypot(state.vx, state.vy);
      if (sp > MAX_BALL_SPEED) {
        const k = MAX_BALL_SPEED / sp;
        state.vx *= k;
        state.vy *= k;
      }

      state.bx += state.vx / sub;
      state.by += state.vy / sub;

      for (const w of walls) {
        const hit = circleSegment(state.bx, state.by, BALL_R, w.ax, w.ay, w.bx, w.by);
        if (hit) resolve(hit, WALL_R);
      }

      for (const b of bumpers) {
        const hit = circleCircle(state.bx, state.by, BALL_R, b.x, b.y, b.r);
        if (hit && resolve(hit, BUMPER_R)) {
          addScore(100);
          flashAt(b.x, b.y, b.r);
        }
      }

      for (const s2 of slings) {
        const hit = circleSegment(state.bx, state.by, BALL_R, s2.ax, s2.ay, s2.bx, s2.by);
        if (hit && resolve(hit, SLING_R)) {
          addScore(25);
          flashAt(hit.cx, hit.cy, 6);
        }
      }

      collideFlipper(LEFT_PIVOT, state.leftAngle, true, state.leftActive);
      collideFlipper(RIGHT_PIVOT, state.rightAngle, false, state.rightActive);
    }

    // Drain
    if (state.by > PF_H + 40) {
      loseBall();
      return;
    }

    // Stuck-ball nudge
    if (Math.abs(state.vx) < 0.4 && Math.abs(state.vy) < 0.4) {
      state.stuckMs += dtMs;
      if (state.stuckMs > 2500) {
        state.vx = state.bx < PF_W / 2 ? 2.5 : -2.5;
        state.vy = -5;
        state.stuckMs = 0;
      }
    } else {
      state.stuckMs = 0;
    }
  }

  function tweenFlipper(side: "left" | "right", active: boolean, dtMs: number): void {
    const key = side === "left" ? "leftAngle" : "rightAngle";
    const target = active ? FLIPPER_UP_ANGLE : FLIPPER_REST;
    const speed = active ? FLIPPER_UP_SPEED : FLIPPER_DOWN_SPEED;
    const cur = state[key];
    const diff = target - cur;
    const step2 = speed * (dtMs / 16.6667);
    if (Math.abs(diff) < step2) state[key] = target;
    else state[key] = cur + Math.sign(diff) * step2;
  }

  // ── Render ─────────────────────────────────────────────────────────

  function readPalette(): Palette {
    const accent = (stage.computedStyle("--c-accent") || "180 180 200").trim();
    const fg = (stage.computedStyle("--c-fg") || "230 230 230").trim();
    return {
      accent: `rgb(${accent})`,
      accentDim: `rgb(${accent} / 0.35)`,
      accentSoft: `rgb(${accent} / 0.18)`,
      fg: `rgb(${fg})`,
      fgDim: `rgb(${fg} / 0.55)`,
      fgSoft: `rgb(${fg} / 0.25)`,
    };
  }

  function render(): void {
    if (!ctx) ctx = canvasEl.ctx();
    if (!palette) palette = readPalette();
    const p = palette;

    ctx.clearRect(0, 0, PF_W, PF_H);

    ctx.fillStyle = p.accentSoft;
    ctx.fillRect(PLUNGER_LANE_X, 0, PLUNGER_LANE_W, PF_H);

    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    for (const w of walls) {
      ctx.beginPath();
      ctx.moveTo(w.ax, w.ay);
      ctx.lineTo(w.bx, w.by);
      ctx.stroke();
    }

    ctx.strokeStyle = p.fg;
    ctx.lineWidth = 6;
    for (const s of slings) {
      ctx.beginPath();
      ctx.moveTo(s.ax, s.ay);
      ctx.lineTo(s.bx, s.by);
      ctx.stroke();
    }

    for (const b of bumpers) {
      ctx.fillStyle = p.accentSoft;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    const now = performance.now();
    state.flashes = state.flashes.filter((f) => f.until > now);
    for (const f of state.flashes) {
      const t = (f.until - now) / 140;
      ctx.strokeStyle = p.fg;
      ctx.lineWidth = 2;
      ctx.globalAlpha = t;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r + (1 - t) * 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    drawFlipper(LEFT_PIVOT, state.leftAngle, true);
    drawFlipper(RIGHT_PIVOT, state.rightAngle, false);

    ctx.fillStyle = p.fg;
    ctx.beginPath();
    ctx.arc(state.bx, state.by, BALL_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = p.accentSoft;
    ctx.beginPath();
    ctx.arc(state.bx - 2, state.by - 2, BALL_R * 0.45, 0, Math.PI * 2);
    ctx.fill();

    if (state.phase === "plunger") {
      const x = PLUNGER_LANE_X + PLUNGER_LANE_W / 2;
      ctx.strokeStyle = p.fgDim;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x, PF_H - 6);
      ctx.lineTo(x, PF_H - 6 - 30 * (1 - state.charge));
      ctx.stroke();
    }
  }

  // Only called from render(), after its `!ctx`/`!palette` guards — assert.
  function drawFlipper(pivot: { x: number; y: number }, angle: number, leftSide: boolean): void {
    const tip = flipperTip(pivot, angle, leftSide);
    const c = ctx!;
    c.strokeStyle = palette!.fg;
    c.lineWidth = FLIPPER_THICKNESS;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(pivot.x, pivot.y);
    c.lineTo(tip.x, tip.y);
    c.stroke();
    c.fillStyle = palette!.accent;
    c.beginPath();
    c.arc(pivot.x, pivot.y, 3, 0, Math.PI * 2);
    c.fill();
  }

  // ── Input ──────────────────────────────────────────────────────────

  function onKeyDown(e: PinballKey): boolean {
    if (e.inText) return false;
    if (e.meta || e.ctrl || e.alt) return false;
    const k = e.key;
    if (k === "ArrowLeft") {
      state.leftActive = true;
      return true;
    }
    if (k === "ArrowRight") {
      state.rightActive = true;
      return true;
    }
    if (k === " " || k === "Spacebar") {
      if (state.phase === "gameover") {
        startNewGame();
        return true;
      }
      state.spaceHeld = true;
      return true;
    }
    return false;
  }

  // Global (window-wide, not element-focus-scoped) keyup — a flipper key
  // released while focus has moved elsewhere (Alt-tab, a click on another
  // window) must still clear its held-key flag, or it sticks "on" forever.
  // Down handling has no such concern (it goes through the arbitrated
  // `cx.chrome.onKey` in view.ts, which only fires while this window is
  // active), so only "up" samples are handled here.
  function onDocumentKeyUp(k: KeySample): void {
    if (k.kind !== "up") return;
    if (!sink.isActive()) return;
    if (k.key === "ArrowLeft") state.leftActive = false;
    if (k.key === "ArrowRight") state.rightActive = false;
    if (k.key === " " || k.key === "Spacebar") {
      state.spaceHeld = false;
      if (state.phase === "plunger") {
        const power = state.charge;
        const v = PLUNGER_MIN_V + (PLUNGER_MAX_V - PLUNGER_MIN_V) * power;
        state.vy = -v;
        state.vx = 0;
        state.phase = "play";
        state.charge = 0;
        state.chargeT = 0;
      }
    }
  }

  overlayEl.on("click", () => {
    if (state.phase === "gameover") startNewGame();
  });

  function loop(now: number): void {
    rafId = requestAnimationFrame(loop);
    if (!sink.isActive()) {
      lastT = now;
      return;
    }
    const dt = now - lastT;
    lastT = now;
    step(dt);
    render();
  }

  buildPlayfield();
  palette = readPalette();

  let offGlobalKeyUp: Dispose | null = null;

  return {
    onKeyDown,
    newGame(): void {
      startNewGame();
    },
    start(): void {
      if (state.phase === "ready" || state.phase === "gameover") startNewGame();
      if (rafId === null) {
        offGlobalKeyUp = onGlobalKeys(onDocumentKeyUp);
        lastT = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    },
    stop(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      offGlobalKeyUp?.();
      offGlobalKeyUp = null;
      state.leftActive = false;
      state.rightActive = false;
      state.spaceHeld = false;
      state.phase = "ready";
    },
  };
}
