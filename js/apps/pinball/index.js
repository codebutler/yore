// Custom-physics pinball — no Matter.js. The previous Matter-based
// build was fighting constraint instability and tunneling; this is a
// hand-rolled arcade engine that's deterministic, easy to tune, and
// matches the toy aesthetic of the other grid games.
//
// World model:
//   - one circular ball (position + velocity, gravity adds to vy each frame)
//   - static walls: line segments, reflect velocity along the contact normal
//   - static bumpers: circles with high restitution + score on hit
//   - static slingshots: short segments above the flippers with extra kick
//   - two flippers: line segments rotating around a fixed pivot. Holding the
//     arrow rotates the flipper toward FLIPPER_UP_ANGLE; releasing tweens it
//     back to FLIPPER_REST. On contact while active, the ball gets a
//     directional impulse scaled by contact distance from the pivot.
//
// Physics is sub-stepped 6x per frame so the ball can't tunnel through
// walls/flippers at high speed. After each sub-step the ball speed is
// clamped to MAX_BALL_SPEED.
//
// Controls:
//   Left / Right arrow — flippers (hold)
//   Space              — hold to charge plunger, release to launch

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { isTextInput } from "../../keyboard.js";

// Body content styles, adopted into the window's shadow root by mountWindow
// (manifest `styles`) — the window is isolated. Inlined from the former
// js/apps/pinball/style.css; the file was deleted in the Phase 2 sweep.
const APP_CSS = `
@keyframes pinball-overlay-pulse {
  0%, 100% { opacity: 0.85; }
  50%      { opacity: 1;    }
}

.pinball-body {
  display: flex;
  flex-direction: column;
  width: 360px;
  box-sizing: border-box;
}

.pinball-hint {
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.55);
}

.pinball-statusbar {
  gap: 6px;
}

.pinball-label {
  font-family: 'VT323', monospace;
  font-size: 11px;
  letter-spacing: 0.15em;
  color: rgb(var(--c-fg) / 0.55);
  text-transform: uppercase;
}

.pinball-score,
.pinball-balls {
  font-family: 'Bitcount Single Ink', 'VT323', monospace;
  font-size: 15px;
  color: rgb(var(--c-fg) / 0.95);
  line-height: 1.05;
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

const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(APP_CSS);

const TITLE = "Pinball";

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
const AIR_DRAG = 0.9998; // per sub-step (was clamping too hard before)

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

function seg(ax, ay, bx, by) {
  return { ax, ay, bx, by };
}

// ── Geometry helpers ───────────────────────────────────────────────

// Closest point on segment AB to point P, returned with the squared
// distance and the contact normal direction (unit vector from contact
// point toward P). Returns null if P is more than `r` away.
function circleSegment(px, py, r, ax, ay, bx, by) {
  const dx = bx - ax,
    dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-6;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ndx = px - cx,
    ndy = py - cy;
  const d2 = ndx * ndx + ndy * ndy;
  if (d2 > r * r) return null;
  const d = Math.sqrt(d2) || 1e-6;
  return { nx: ndx / d, ny: ndy / d, depth: r - d, cx, cy };
}

function circleCircle(px, py, r, cx, cy, cr) {
  const dx = px - cx,
    dy = py - cy;
  const d2 = dx * dx + dy * dy;
  const total = r + cr;
  if (d2 > total * total) return null;
  const d = Math.sqrt(d2) || 1e-6;
  return { nx: dx / d, ny: dy / d, depth: total - d };
}

// Flipper-tip world coordinate given pivot, current angle, and which
// side. Left flipper's tip extends toward +x when angle is 0; right
// flipper's tip extends toward -x.
function flipperTip(pivot, angle, leftSide) {
  const dx = (leftSide ? 1 : -1) * Math.cos(angle) * FLIPPER_LEN;
  const dy = Math.sin(angle) * FLIPPER_LEN;
  return { x: pivot.x + dx, y: pivot.y + dy };
}

export function create() {
  // ── Mutable state ──────────────────────────────────────────────────
  let win = null;
  let canvas = null;
  let ctx = null;
  let scoreEl = null;
  let ballsEl = null;
  let overlayEl = null;
  let rafId = null;
  let lastT = 0;
  let palette = null;

  const state = {
    phase: "ready", // 'ready' | 'plunger' | 'play' | 'gameover'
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
    // flash entries: { x, y, r, until } — drawn as a brief ring around the
    // hit object so the player sees what they bounced off
    flashes: [],
  };

  const walls = [];
  const bumpers = [];
  const slings = [];

  function buildPlayfield() {
    walls.length = 0;
    bumpers.length = 0;
    slings.length = 0;

    // Outer walls (no bottom — drain is open)
    walls.push(seg(0, 0, PF_W, 0));
    walls.push(seg(0, 0, 0, PF_H));
    walls.push(seg(PF_W, 0, PF_W, PF_H));

    // Plunger lane divider with a gap near the top so the ball can exit
    walls.push(seg(PLUNGER_LANE_X, PF_H, PLUNGER_LANE_X, PLUNGER_GAP_TOP));
    // Deflector that closes off the upper-right corner and redirects the
    // plunger shot into the playfield. Anchored to the top wall at the
    // left end so there's no gap for the ball to thread through into the
    // dead triangle above.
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

  // Resolve a ball-vs-static collision: push the ball out along the
  // contact normal and reflect the inward velocity component with the
  // given restitution. Returns true if a reflection actually happened.
  function resolve(hit, restitution) {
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

  // Collide ball vs flipper. The flipper is treated as a thick line
  // segment (capsule), so we widen the collision radius by half the
  // flipper thickness. If `active` and we're swinging up, we also apply
  // a directional impulse scaled by contact distance from pivot.
  function collideFlipper(pivot, angle, leftSide, active) {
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
      // Distance from pivot to contact point (along the flipper)
      const dx = hit.cx - pivot.x,
        dy = hit.cy - pivot.y;
      const d = Math.hypot(dx, dy);
      const t = Math.min(1, d / FLIPPER_LEN);
      const kick = FLIPPER_KICK_BASE + FLIPPER_KICK_TIP * t;
      // Push the ball upward and slightly toward center
      state.vy -= kick;
      state.vx += (leftSide ? 1 : -1) * kick * 0.25;
    }
    return true;
  }

  // ── Game flow ──────────────────────────────────────────────────────

  function startNewGame() {
    state.score = 0;
    state.ball = 1;
    setOverlay(null);
    spawnBall();
    updateScore();
  }

  function spawnBall() {
    state.bx = PLUNGER_LANE_X + PLUNGER_LANE_W / 2;
    state.by = PF_H - 30;
    state.vx = 0;
    state.vy = 0;
    state.phase = "plunger";
    state.charge = 0;
    state.chargeT = 0;
    state.stuckMs = 0;
  }

  function loseBall() {
    if (state.ball >= state.ballsTotal) {
      state.phase = "gameover";
      setOverlay("GAMEOVER");
      return;
    }
    state.ball++;
    updateScore();
    spawnBall();
  }

  function addScore(n) {
    state.score += n;
    updateScore();
  }

  function flashAt(x, y, r) {
    state.flashes.push({ x, y, r, until: performance.now() + 140 });
  }

  function setOverlay(kind) {
    if (!overlayEl) return;
    if (!kind) {
      overlayEl.classList.remove("is-visible");
      while (overlayEl.firstChild) overlayEl.removeChild(overlayEl.firstChild);
    } else {
      while (overlayEl.firstChild) overlayEl.removeChild(overlayEl.firstChild);
      const title = document.createElement("div");
      title.className = "pinball-overlay-title";
      title.textContent = "GAME OVER";
      const sub = document.createElement("div");
      sub.className = "pinball-overlay-sub";
      sub.textContent = "Click to play again";
      overlayEl.appendChild(title);
      overlayEl.appendChild(sub);
      overlayEl.classList.add("is-visible");
    }
  }

  function updateScore() {
    if (scoreEl) scoreEl.textContent = String(state.score);
    if (ballsEl) ballsEl.textContent = `${state.ball} / ${state.ballsTotal}`;
  }

  // ── Physics step ───────────────────────────────────────────────────

  function step(dtMs) {
    // Cap dt so a long tab-pause doesn't catapult the ball.
    if (dtMs > 50) dtMs = 50;

    // Animate flipper angles toward target.
    tweenFlipper("left", state.leftActive, dtMs);
    tweenFlipper("right", state.rightActive, dtMs);

    if (state.phase === "gameover") return;

    // Plunger phase: ball is pinned in the lane. Charging shifts the
    // visual position down a bit so the user sees the "compress".
    if (state.phase === "plunger") {
      if (state.spaceHeld) {
        state.chargeT = Math.min(PLUNGER_CHARGE_MS, state.chargeT + dtMs);
        state.charge = state.chargeT / PLUNGER_CHARGE_MS;
      }
      state.bx = PLUNGER_LANE_X + PLUNGER_LANE_W / 2;
      state.by = PF_H - 30 + state.charge * 8;
      return;
    }

    // Play phase: sub-stepped integration + collision resolution.
    const sub = SUB_STEPS;
    for (let s = 0; s < sub; s++) {
      state.vy += GRAVITY / sub;
      state.vx *= AIR_DRAG;
      state.vy *= AIR_DRAG;

      // Clamp speed before integrating so we never travel more than ~2px
      // per sub-step at MAX_BALL_SPEED. (14/6 ≈ 2.3px.)
      const sp = Math.hypot(state.vx, state.vy);
      if (sp > MAX_BALL_SPEED) {
        const k = MAX_BALL_SPEED / sp;
        state.vx *= k;
        state.vy *= k;
      }

      // Velocity is in px/frame; advance by v/sub each sub-step so the
      // total per-frame motion stays right at any sub-step count.
      state.bx += state.vx / sub;
      state.by += state.vy / sub;

      // Static walls
      for (const w of walls) {
        const hit = circleSegment(state.bx, state.by, BALL_R, w.ax, w.ay, w.bx, w.by);
        if (hit) resolve(hit, WALL_R);
      }

      // Bumpers (score + flash on hit; only count once per sub-step)
      for (const b of bumpers) {
        const hit = circleCircle(state.bx, state.by, BALL_R, b.x, b.y, b.r);
        if (hit) {
          const reflected = resolve(hit, BUMPER_R);
          if (reflected) {
            addScore(100);
            flashAt(b.x, b.y, b.r);
          }
        }
      }

      // Slingshots
      for (const s2 of slings) {
        const hit = circleSegment(state.bx, state.by, BALL_R, s2.ax, s2.ay, s2.bx, s2.by);
        if (hit) {
          const reflected = resolve(hit, SLING_R);
          if (reflected) {
            addScore(25);
            flashAt(hit.cx, hit.cy, 6);
          }
        }
      }

      // Flippers (active state captured per sub-step from key state)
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

  function tweenFlipper(side, active, dtMs) {
    const key = side === "left" ? "leftAngle" : "rightAngle";
    const target = active ? FLIPPER_UP_ANGLE : FLIPPER_REST;
    const speed = active ? FLIPPER_UP_SPEED : FLIPPER_DOWN_SPEED;
    const cur = state[key];
    const diff = target - cur;
    const step = speed * (dtMs / 16.6667);
    if (Math.abs(diff) < step) {
      state[key] = target;
    } else {
      state[key] = cur + Math.sign(diff) * step;
    }
  }

  // ── Render ─────────────────────────────────────────────────────────

  function readPalette() {
    if (!win) return null;
    const cs = getComputedStyle(win);
    const accent = cs.getPropertyValue("--c-accent").trim() || "180 180 200";
    const fg = cs.getPropertyValue("--c-fg").trim() || "230 230 230";
    return {
      accent: `rgb(${accent})`,
      accentDim: `rgb(${accent} / 0.35)`,
      accentSoft: `rgb(${accent} / 0.18)`,
      fg: `rgb(${fg})`,
      fgDim: `rgb(${fg} / 0.55)`,
      fgSoft: `rgb(${fg} / 0.25)`,
    };
  }

  function render() {
    if (!ctx) return;
    if (!palette) palette = readPalette();
    const p = palette;

    ctx.clearRect(0, 0, PF_W, PF_H);

    // Plunger-lane background tint
    ctx.fillStyle = p.accentSoft;
    ctx.fillRect(PLUNGER_LANE_X, 0, PLUNGER_LANE_W, PF_H);

    // Walls
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    for (const w of walls) {
      ctx.beginPath();
      ctx.moveTo(w.ax, w.ay);
      ctx.lineTo(w.bx, w.by);
      ctx.stroke();
    }

    // Slings
    ctx.strokeStyle = p.fg;
    ctx.lineWidth = 6;
    for (const s of slings) {
      ctx.beginPath();
      ctx.moveTo(s.ax, s.ay);
      ctx.lineTo(s.bx, s.by);
      ctx.stroke();
    }

    // Bumpers
    for (const b of bumpers) {
      ctx.fillStyle = p.accentSoft;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = p.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Flash rings (transient)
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

    // Flippers
    drawFlipper(LEFT_PIVOT, state.leftAngle, true);
    drawFlipper(RIGHT_PIVOT, state.rightAngle, false);

    // Ball
    ctx.fillStyle = p.fg;
    ctx.beginPath();
    ctx.arc(state.bx, state.by, BALL_R, 0, Math.PI * 2);
    ctx.fill();
    // Ball highlight
    ctx.fillStyle = p.accentSoft;
    ctx.beginPath();
    ctx.arc(state.bx - 2, state.by - 2, BALL_R * 0.45, 0, Math.PI * 2);
    ctx.fill();

    // Plunger indicator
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

  function drawFlipper(pivot, angle, leftSide) {
    const tip = flipperTip(pivot, angle, leftSide);
    ctx.strokeStyle = palette.fg;
    ctx.lineWidth = FLIPPER_THICKNESS;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(pivot.x, pivot.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();
    // Pivot dot
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(pivot.x, pivot.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // ── Input ──────────────────────────────────────────────────────────

  function onKeyDown(e) {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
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

  function onDocumentKeyUp(e) {
    if (!win || win.classList.contains("minimized")) return;
    const k = e.key;
    if (k === "ArrowLeft") state.leftActive = false;
    if (k === "ArrowRight") state.rightActive = false;
    if (k === " " || k === "Spacebar") {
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

  function onOverlayClick() {
    if (state.phase === "gameover") startNewGame();
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  function isVisible() {
    const w = win || getSingletonWindow("pinball");
    return !!(w && !w.classList.contains("minimized") && !w.dataset.closed);
  }

  async function show() {
    const mountedWin = await mountWindow({
      app: "pinball",
      title: TITLE,
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      isolated: true,
      styles: [styleSheet],
      minWidth: PF_W,
      minHeight: PF_H + 60,
      body: () => loadTemplate("js/apps/pinball/template.html", "tpl-pinball"),
      setup: wireUp,
    });
    showWindowGroup(mountedWin);
    if (state.phase === "ready" || state.phase === "gameover") {
      startNewGame();
    }
    if (rafId === null) {
      document.addEventListener("keyup", onDocumentKeyUp, true);
      lastT = performance.now();
      rafId = requestAnimationFrame(loop);
    }
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  // Side-effect teardown. The cb-window stays in DOM (hideWindowGroup
  // just toggles data-closed); on next show() we restart the raf loop
  // and the existing playfield.
  function onQuit() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    document.removeEventListener("keyup", onDocumentKeyUp, true);
    state.leftActive = false;
    state.rightActive = false;
    state.spaceHeld = false;
    state.phase = "ready";
  }

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (!win || win.classList.contains("minimized")) {
      lastT = now;
      return;
    }
    const dt = now - lastT;
    lastT = now;
    step(dt);
    render();
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    canvas = /** @type {HTMLCanvasElement} */ (root.querySelector("#pinball-canvas"));
    ctx = canvas.getContext("2d");
    scoreEl = root.querySelector("#pinball-score");
    ballsEl = root.querySelector("#pinball-balls");
    overlayEl = root.querySelector("#pinball-overlay");

    overlayEl.addEventListener("click", onOverlayClick);
    root.querySelector('[data-act="new-game"]')?.addEventListener("click", () => startNewGame());
    win.setKeyHandler(onKeyDown);

    buildPlayfield();
    palette = readPalette();
  }

  return { show, hide, isVisible, onQuit };
}
