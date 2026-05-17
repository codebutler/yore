// Space-Cadet-style pinball. Fixed 360x600 playfield, 2D-canvas rendering
// on top of a Matter.js physics world.
//
// Design notes:
// - Matter.js is loaded as a script-global (`window.Matter`) in index.html
//   per CLAUDE.md — never import it as an ES module. Guard for absence
//   with a clear console error so a missing script tag is obvious.
// - We roll our own renderer on a 2D context (no Matter.Render). This keeps
//   the look consistent with the rest of grid (VT323/Bitcount, themed via
//   --c-accent / --c-fg) and gives us a single paint surface for the
//   bumper-flash + game-over overlay.
// - Matter.Engine.update is driven from the same rAF that paints, with a
//   fixed sub-step of 1000/120 ms to keep bumper bounces stable at higher
//   speeds. The runloop pauses entirely when the window is minimized
//   (via MutationObserver on `class`).
//
// Controls:
//   left arrow   hold to swing left flipper up
//   right arrow  hold to swing right flipper up
//   Space        hold to compress plunger, release to launch the ball

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import { isTextInput } from '../../keyboard.js';

const TITLE = 'Pinball';

const PF_W = 360;   // playfield width
const PF_H = 600;   // playfield height
const WALL_T = 16;  // wall thickness (kept off-canvas)
const PLUNGER_LANE_W = 28; // right-side chute
const PLUNGER_LANE_X = PF_W - PLUNGER_LANE_W / 2;
const BALL_R = 9;

// Lazy/once-only state.
let win = null;
let mountPromise = null;

// Runtime state (re-created on each show()).
let engine = null;
let world = null;
let rafId = null;
let lastT = 0;
let destroyed = false;
let visibilityObserver = null;

let ctx = null;
let canvas = null;
let overlayEl = null;
let scoreEl = null;
let ballsEl = null;

// Game state.
const state = {
  score: 0,
  ball: 1,
  ballsTotal: 3,
  phase: 'ready',  // 'ready' | 'plunger' | 'play' | 'gameover'
  plungerHoldT: 0,
  ballBody: null,
  bumpers: [],     // [{ body, flashUntil }]
  slings: [],      // [{ body, flashUntil }]
  leftFlipper: null,
  rightFlipper: null,
  leftActive: false,
  rightActive: false,
  spacePressed: false,
  gate: null,
  stuckMs: 0,
};

// --------------- Matter helpers ---------------

function getMatter() {
  if (typeof window.Matter === 'undefined') {
    throw new Error(
      'Pinball: window.Matter is not loaded. Make sure the matter.min.js ' +
      '<script> tag is present in index.html and has finished loading ' +
      'before pinball is launched.',
    );
  }
  return window.Matter;
}

function makeWall(x, y, w, h, opts = {}) {
  const { Bodies } = getMatter();
  return Bodies.rectangle(x, y, w, h, {
    isStatic: true,
    friction: 0.0,
    restitution: 0.2,
    label: 'wall',
    ...opts,
  });
}

function makeBumper(x, y, r) {
  const { Bodies } = getMatter();
  return Bodies.circle(x, y, r, {
    isStatic: true,
    restitution: 1.1,
    friction: 0.02,
    label: 'bumper',
  });
}

function makeSling(verts) {
  const { Bodies } = getMatter();
  return Bodies.fromVertices(
    verts.reduce((a, v) => a + v.x, 0) / verts.length,
    verts.reduce((a, v) => a + v.y, 0) / verts.length,
    [verts],
    { isStatic: true, restitution: 1.05, friction: 0.02, label: 'sling' },
  );
}

// Flipper: rectangle pinned at one end via a constraint. We drive it with
// Body.setAngularVelocity directly (classic Matter.js pinball pattern):
// while the key is held we slam it up to the swing angle at high angular
// velocity; on release a soft return is applied until it reaches rest.
const FLIPPER_W = 64;
const FLIPPER_H = 12;
// Rest angle is fairly steep (~38 deg below horizontal) so the resting
// tip-to-tip gap is small (~20-24 px clearance for the 18 px ball),
// preventing the cheap-drain bug while still allowing real drains on
// mistimed flips.
const FLIPPER_REST  = 0.66;          // ~38 deg downward from horizontal
const FLIPPER_SWING = -0.17;         // ~10 deg above horizontal (left)
// Note: rightFlipper restAngle/swingAngle are mirrored in makeFlipper().
// Tuning: at our 1000/120 ms sub-step the flipper rotates by AV rad
// per sub-step. The swing arc is ~0.83 rad (FLIPPER_REST + |FLIPPER_SWING|),
// so AV=0.35 gives roughly 2-3 sub-steps of swing — fast enough to feel
// snappy, slow enough that Matter's contact resolution still sees the
// flipper face hit the ball rather than tunneling past it.
const FLIPPER_UP_AV   = 0.35;
const FLIPPER_DOWN_AV = 0.18;

function makeFlipper(pivotX, pivotY, side) {
  const { Bodies, Body, Constraint, Composite } = getMatter();
  const W = FLIPPER_W;
  const H = FLIPPER_H;
  const dir = side === 'left' ? 1 : -1;
  // Pivot is at one short end; the body centre is offset along its long
  // axis so the long end swings inward toward the centre of the playfield.
  const cx = pivotX + dir * (W / 2 - H / 2);
  const cy = pivotY;
  const body = Bodies.rectangle(cx, cy, W, H, {
    density: 0.01,            // heavier so it transfers energy to the ball
    friction: 0.05,
    frictionAir: 0,
    restitution: 0.2,
    label: 'flipper',
    chamfer: { radius: H / 2 },
  });
  const restAngle  = side === 'left' ?  FLIPPER_REST  : -FLIPPER_REST;
  const swingAngle = side === 'left' ? -FLIPPER_SWING :  FLIPPER_SWING;
  Body.setAngle(body, restAngle);
  const pivot = Constraint.create({
    pointA: { x: pivotX, y: pivotY },
    bodyB: body,
    pointB: { x: -dir * (W / 2 - H / 2), y: 0 },
    length: 0,
    stiffness: 1,
    damping: 0.1,
  });
  Composite.add(world, [body, pivot]);
  return { body, side, restAngle, swingAngle, pivot };
}

// --------------- Build & reset ---------------

// Pivot positions for the two flippers. With FLIPPER_W=64 and H=12, the
// reachable tip-to-pivot distance along the long axis is ~58px. At rest
// each flipper is angled down at FLIPPER_REST (~38 deg) so the tip ends
// up roughly cos(38)*58 = ~46px inward and ~35px below the pivot. With
// pivots at x=100 / x=232 the resting tip-to-tip surface gap is ~40px
// (= ~22px clearance for the 18px ball) — narrow enough that the ball
// doesn't auto-drain but a real bad shot can still drain.
const LEFT_PIVOT_X  = 100;
const RIGHT_PIVOT_X = PF_W - PLUNGER_LANE_W - 100;
const FLIPPER_Y     = PF_H - 70;

function buildWorld() {
  const { Engine, Bodies, Composite, Events } = getMatter();
  engine = Engine.create({
    gravity: { x: 0, y: 1, scale: 0.0018 }, // pinball wants weighty fall
    enableSleeping: false,
  });
  world = engine.world;

  // Outer playfield walls. Sit just outside the canvas so the wall edge
  // aligns with the canvas edge.
  const off = WALL_T / 2;
  Composite.add(world, [
    makeWall(PF_W / 2, -off, PF_W + WALL_T * 2, WALL_T),                 // top
    makeWall(-off, PF_H / 2, WALL_T, PF_H + WALL_T * 2),                 // left
    makeWall(PF_W + off, PF_H / 2, WALL_T, PF_H + WALL_T * 2),           // right
  ]);

  // Side tapers feeding the ball toward the flippers. Each is angled
  // inward so a ball rolling down the side gets nudged toward the
  // outer edge of its flipper.
  Composite.add(world, [
    // Left inner taper.
    Bodies.rectangle(6, 470, 14, 220, {
      isStatic: true, angle: -0.18, label: 'wall', restitution: 0.2,
    }),
    // Right inner taper - stops before the plunger lane.
    Bodies.rectangle(PF_W - PLUNGER_LANE_W - 6, 470, 14, 220, {
      isStatic: true, angle: 0.18, label: 'wall', restitution: 0.2,
    }),
  ]);

  // Plunger lane divider. The top end is shortened so the ball can pop
  // over into the playfield at the top of its plunger arc.
  const laneDividerH = PF_H - 100;
  Composite.add(world, [
    Bodies.rectangle(
      PF_W - PLUNGER_LANE_W,
      PF_H - laneDividerH / 2,
      4,
      laneDividerH,
      { isStatic: true, label: 'wall', restitution: 0.2 },
    ),
  ]);

  // Top funnel guide. Tilted so a ball coming up the plunger lane is
  // deflected leftward into the playfield. Long enough that its right
  // end overlaps the plunger-lane divider top, so there's no dead
  // corner between guide and right wall where the ball could wedge.
  Composite.add(world, [
    Bodies.rectangle(PF_W - 90, 70, 180, 8, {
      isStatic: true, angle: 0.38, label: 'wall', restitution: 0.5,
    }),
  ]);

  // One-way gate cosmetic body at top of plunger lane. We keep it as a
  // sensor so it never traps the ball; the geometry alone funnels the
  // ball out of the lane.
  const gate = Bodies.rectangle(
    PF_W - PLUNGER_LANE_W - 2,
    PF_H - laneDividerH,
    20,
    6,
    { isStatic: true, isSensor: true, label: 'gate', angle: -0.3 },
  );
  Composite.add(world, gate);
  state.gate = gate;

  // Bumpers.
  state.bumpers = [
    { body: makeBumper(110, 200, 18), flashUntil: 0 },
    { body: makeBumper(200, 150, 18), flashUntil: 0 },
    { body: makeBumper(155, 270, 18), flashUntil: 0 },
  ];
  Composite.add(world, state.bumpers.map(b => b.body));

  // Slingshots: triangles above the flippers. Their lower edges sit just
  // above the resting flipper tips and angle inward to funnel the ball
  // onto the flipper rather than past it into the drain gap.
  const leftSling = makeSling([
    { x: 18,  y: 440 },
    { x: 78,  y: 470 },
    { x: 22,  y: 540 },
  ]);
  const rightSlingX0 = PF_W - PLUNGER_LANE_W - 18;
  const rightSling = makeSling([
    { x: rightSlingX0,       y: 440 },
    { x: rightSlingX0 - 60,  y: 470 },
    { x: rightSlingX0 - 4,   y: 540 },
  ]);
  state.slings = [
    { body: leftSling,  flashUntil: 0 },
    { body: rightSling, flashUntil: 0 },
  ];
  Composite.add(world, [leftSling, rightSling]);

  // Flippers.
  state.leftFlipper  = makeFlipper(LEFT_PIVOT_X,  FLIPPER_Y, 'left');
  state.rightFlipper = makeFlipper(RIGHT_PIVOT_X, FLIPPER_Y, 'right');

  // Collision -> score + flash.
  Events.on(engine, 'collisionStart', (evt) => {
    for (const pair of evt.pairs) {
      const a = pair.bodyA, b = pair.bodyB;
      const ballBody = state.ballBody;
      if (!ballBody) continue;
      let other = null;
      if (a === ballBody) other = b;
      else if (b === ballBody) other = a;
      if (!other) continue;

      if (other.label === 'bumper') {
        const entry = state.bumpers.find(x => x.body === other);
        if (entry) entry.flashUntil = performance.now() + 140;
        addScore(100);
      } else if (other.label === 'sling') {
        const entry = state.slings.find(x => x.body === other);
        if (entry) entry.flashUntil = performance.now() + 140;
        addScore(50);
      }
    }
  });

  spawnBall();
}

function spawnBall() {
  const { Bodies, Body, Composite } = getMatter();
  if (state.ballBody) {
    Composite.remove(world, state.ballBody);
    state.ballBody = null;
  }
  const body = Bodies.circle(
    PLUNGER_LANE_X,
    PF_H - 30,
    BALL_R,
    {
      density: 0.0025,
      friction: 0.005,
      frictionAir: 0.005,
      restitution: 0.55,
      label: 'ball',
      slop: 0.02,
    },
  );
  Body.setVelocity(body, { x: 0, y: 0 });
  Composite.add(world, body);
  state.ballBody = body;
  state.phase = 'plunger';
  state.stuckMs = 0;
}

function tearDownWorld() {
  const M = window.Matter;
  if (M && engine) {
    M.World.clear(engine.world, false);
    M.Engine.clear(engine);
  }
  engine = null;
  world = null;
  state.ballBody = null;
  state.bumpers = [];
  state.slings = [];
  state.leftFlipper = null;
  state.rightFlipper = null;
  state.gate = null;
}

// --------------- Game flow ---------------

function addScore(n) {
  state.score += n;
  if (scoreEl) scoreEl.textContent = String(state.score);
}

function updateBallCounter() {
  if (ballsEl) ballsEl.textContent = `${state.ball} / ${state.ballsTotal}`;
}

function startNewGame() {
  state.score = 0;
  state.ball = 1;
  state.phase = 'ready';
  state.plungerHoldT = 0;
  if (scoreEl) scoreEl.textContent = '0';
  updateBallCounter();
  hideOverlay();
  if (engine) tearDownWorld();
  buildWorld();
}

function loseBall() {
  if (state.ball >= state.ballsTotal) {
    state.phase = 'gameover';
    showOverlay('GAME OVER', 'Click to play again');
    return;
  }
  state.ball++;
  updateBallCounter();
  spawnBall();
}

function showOverlay(title, sub) {
  if (!overlayEl) return;
  const t = document.createElement('div');
  t.className = 'pinball-overlay-title';
  t.textContent = title;
  const children = [t];
  if (sub) {
    const s = document.createElement('div');
    s.className = 'pinball-overlay-sub';
    s.textContent = sub;
    children.push(s);
  }
  overlayEl.replaceChildren(...children);
  overlayEl.classList.add('is-visible');
}

function hideOverlay() {
  if (!overlayEl) return;
  overlayEl.classList.remove('is-visible');
}

// --------------- Per-frame ---------------

const FIXED_STEP_MS = 1000 / 120;
const MAX_BALL_SPEED = 22;          // px/tick — prevents tunneling
const STUCK_THRESHOLD_MS = 3000;    // ms below speed threshold => nudge
const STUCK_SPEED = 0.5;            // px/tick

function step(dtMs) {
  const M = getMatter();
  const { Body } = M;

  // Drive flippers directly via angular velocity. On press, slam upward
  // at high AV; on release, return toward rest at a calmer AV. We clamp
  // at the target angle each tick so the flipper can't punch through.
  driveFlipper(state.leftFlipper,  state.leftActive);
  driveFlipper(state.rightFlipper, state.rightActive);

  // Plunger phase: keep the ball pinned at the bottom of the plunger
  // lane until the player releases space. This means an idle "ball
  // sitting in the plunger" never drains on its own, and the launch
  // impulse always starts from the same predictable position.
  if (state.phase === 'plunger' && state.ballBody) {
    if (state.spacePressed) {
      state.plungerHoldT = Math.min(1500, state.plungerHoldT + dtMs);
    }
    Body.setVelocity(state.ballBody, { x: 0, y: 0 });
    Body.setPosition(state.ballBody, {
      x: PLUNGER_LANE_X,
      y: PF_H - 30,
    });
  }

  M.Engine.update(engine, dtMs);

  // Clamp ball speed after the physics step so a hot bumper/sling combo
  // can't tunnel a ball through a wall or flipper.
  if (state.ballBody) {
    const v = state.ballBody.velocity;
    const sp = Math.hypot(v.x, v.y);
    if (sp > MAX_BALL_SPEED) {
      const k = MAX_BALL_SPEED / sp;
      Body.setVelocity(state.ballBody, { x: v.x * k, y: v.y * k });
    }
  }

  // Drain detection.
  if (state.ballBody && state.phase !== 'gameover') {
    if (state.ballBody.position.y > PF_H + 40) {
      loseBall();
      return;
    }
  }

  // Stuck-ball detection: if the ball sits below threshold speed during
  // play for STUCK_THRESHOLD_MS, give it a nudge so it can't dead-rest.
  if (state.ballBody && state.phase === 'play') {
    const v = state.ballBody.velocity;
    const sp = Math.hypot(v.x, v.y);
    if (sp < STUCK_SPEED) {
      state.stuckMs += dtMs;
      if (state.stuckMs > STUCK_THRESHOLD_MS) {
        // Small upward+sideways kick. Direction biased away from
        // whichever side wall the ball is closest to.
        const nudgeX = state.ballBody.position.x < PF_W / 2 ? 2 : -2;
        Body.setVelocity(state.ballBody, { x: nudgeX, y: -6 });
        state.stuckMs = 0;
      }
    } else {
      state.stuckMs = 0;
    }
  }
}

function driveFlipper(flipper, active) {
  if (!flipper) return;
  const { Body } = getMatter();
  const body = flipper.body;
  if (active) {
    // Going from rest -> swing. "Up" depends on the side because the
    // swing angle for a left flipper is more negative than its rest.
    const dir = flipper.swingAngle < flipper.restAngle ? -1 : 1;
    // Clamp once we hit the swing angle so we don't overshoot/jitter.
    const past =
      (dir < 0 && body.angle <= flipper.swingAngle) ||
      (dir > 0 && body.angle >= flipper.swingAngle);
    if (past) {
      Body.setAngularVelocity(body, 0);
      Body.setAngle(body, flipper.swingAngle);
    } else {
      Body.setAngularVelocity(body, dir * FLIPPER_UP_AV);
    }
  } else {
    // Return to rest.
    const dir = flipper.restAngle < body.angle ? -1 : 1;
    const past =
      (dir < 0 && body.angle <= flipper.restAngle) ||
      (dir > 0 && body.angle >= flipper.restAngle);
    if (past) {
      Body.setAngularVelocity(body, 0);
      Body.setAngle(body, flipper.restAngle);
    } else {
      Body.setAngularVelocity(body, dir * FLIPPER_DOWN_AV);
    }
  }
}

// --------------- Render ---------------

function colorVar(name, alpha = 1) {
  const v = getComputedStyle(win).getPropertyValue(name).trim();
  if (!v) return `rgba(60,60,60,${alpha})`;
  return `rgb(${v} / ${alpha})`;
}

function render() {
  if (!ctx) return;
  const accent = colorVar('--c-accent', 1);
  const accentSoft = colorVar('--c-accent', 0.5);
  const fg = colorVar('--c-fg', 0.9);
  const fgSoft = colorVar('--c-fg', 0.4);

  ctx.clearRect(0, 0, PF_W, PF_H);

  // Plunger lane visual. The divider line only runs over the physical
  // wall body (y=100 down to the bottom).
  ctx.fillStyle = colorVar('--c-accent', 0.06);
  ctx.fillRect(PF_W - PLUNGER_LANE_W, 0, PLUNGER_LANE_W, PF_H);
  ctx.strokeStyle = colorVar('--c-accent', 0.4);
  ctx.beginPath();
  ctx.moveTo(PF_W - PLUNGER_LANE_W, 100);
  ctx.lineTo(PF_W - PLUNGER_LANE_W, PF_H);
  ctx.stroke();

  // Plunger charge indicator at bottom of lane.
  const plungerFill = state.spacePressed
    ? Math.min(1, state.plungerHoldT / 600)
    : 0;
  const lx = PF_W - PLUNGER_LANE_W + 4;
  const lw = PLUNGER_LANE_W - 8;
  const lh = 60;
  const ly = PF_H - lh - 8;
  ctx.strokeStyle = accentSoft;
  ctx.strokeRect(lx + 0.5, ly + 0.5, lw, lh);
  if (plungerFill > 0) {
    ctx.fillStyle = accent;
    const fh = lh * plungerFill;
    ctx.fillRect(lx, ly + (lh - fh), lw, fh);
  }

  // Draw bodies. Walk allBodies and pick rendering by label.
  const { Composite } = getMatter();
  const bodies = Composite.allBodies(world);
  const now = performance.now();
  for (const body of bodies) {
    drawBody(body, now, { accent, fg, fgSoft });
  }

  // Title strip.
  ctx.fillStyle = colorVar('--c-fg', 0.5);
  ctx.font = '14px "VT323", monospace';
  ctx.textAlign = 'left';
  ctx.fillText('SPACE  CADET', 14, 22);

  if (state.phase === 'ready') {
    ctx.fillStyle = colorVar('--c-fg', 0.85);
    ctx.font = '22px "VT323", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Hold SPACE to launch', PF_W / 2, PF_H / 2);
  } else if (state.phase === 'plunger') {
    ctx.fillStyle = colorVar('--c-fg', 0.55);
    ctx.font = '14px "VT323", monospace';
    ctx.textAlign = 'right';
    ctx.fillText('SPACE', PF_W - 6, PF_H - 78);
  }
}

function drawBody(body, now, palette) {
  if (body.label === 'ball') {
    ctx.fillStyle = palette.fg;
    ctx.beginPath();
    ctx.arc(body.position.x, body.position.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    ctx.arc(body.position.x - 3, body.position.y - 3, BALL_R / 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (body.label === 'gate') return;

  if (body.label === 'bumper') {
    const entry = state.bumpers.find(x => x.body === body);
    const flash = entry && now < entry.flashUntil;
    const r = body.circleRadius || 18;
    ctx.fillStyle = flash ? palette.accent : colorVar('--c-accent', 0.45);
    ctx.beginPath();
    ctx.arc(body.position.x, body.position.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(body.position.x, body.position.y, r - 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = palette.fg;
    ctx.beginPath();
    ctx.arc(body.position.x, body.position.y, r / 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (body.label === 'sling') {
    const entry = state.slings.find(x => x.body === body);
    const flash = entry && now < entry.flashUntil;
    drawPolyBody(body, flash ? palette.accent : colorVar('--c-accent', 0.4), palette.accent);
    return;
  }

  if (body.label === 'flipper') {
    drawPolyBody(body, palette.accent, palette.accent);
    return;
  }

  if (body.label === 'wall') {
    drawPolyBody(body, colorVar('--c-fg', 0.18), colorVar('--c-fg', 0.4));
    return;
  }

  drawPolyBody(body, palette.fgSoft, palette.fgSoft);
}

function drawPolyBody(body, fill, stroke) {
  // Compound bodies (fromVertices) have parts[0] as the union; sub-parts
  // start at parts[1]. Draw each sub.
  const parts = body.parts.length > 1 ? body.parts.slice(1) : body.parts;
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  for (const p of parts) {
    const v = p.vertices;
    if (!v || v.length === 0) continue;
    ctx.beginPath();
    ctx.moveTo(v[0].x, v[0].y);
    for (let i = 1; i < v.length; i++) ctx.lineTo(v[i].x, v[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

// --------------- Loop ---------------

function loop(now) {
  if (destroyed) return;
  rafId = requestAnimationFrame(loop);
  if (!isVisible()) {
    lastT = now;
    return;
  }
  const dtMs = Math.min(50, now - lastT);
  lastT = now;
  // Sub-step the physics so high-speed bumper hits don't tunnel.
  let remaining = dtMs;
  while (remaining > 0) {
    const slice = Math.min(remaining, FIXED_STEP_MS);
    step(slice);
    remaining -= slice;
  }
  render();
}

// --------------- Input ---------------

function onKeyDown(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;

  if (e.key === 'ArrowLeft')  { state.leftActive = true; return true; }
  if (e.key === 'ArrowRight') { state.rightActive = true; return true; }
  if (e.key === ' ') {
    state.spacePressed = true;
    if (state.phase === 'ready') state.phase = 'plunger';
    return true;
  }
  return false;
}

// cb-window's setKeyHandler only fires keydown, but flipper-release and
// plunger-release need keyup. Attach a sibling keyup at document level,
// gated on this window being open.
function onDocumentKeyUp(e) {
  if (!win || win.classList.contains('minimized')) return;
  if (e.key === 'ArrowLeft')  { state.leftActive = false; }
  else if (e.key === 'ArrowRight') { state.rightActive = false; }
  else if (e.key === ' ') {
    if (state.spacePressed && state.phase === 'plunger' && state.ballBody) {
      releasePlunger();
    }
    state.spacePressed = false;
  }
}

function releasePlunger() {
  if (!state.ballBody) return;
  const { Body } = getMatter();
  // Charge ramps 0->1 over ~600ms. Even a tap gets a kick (the
  // baseline) so the launch never feels like a no-op. The peak stays
  // at -MAX_BALL_SPEED so it can't tunnel through the funnel guide.
  const power = Math.min(1, state.plungerHoldT / 600);
  const minV = 8;
  const launchV = -(minV + (MAX_BALL_SPEED - minV) * power);
  Body.setVelocity(state.ballBody, { x: 0, y: launchV });
  state.plungerHoldT = 0;
  state.phase = 'play';
  state.stuckMs = 0;
}

function onOverlayClick() {
  if (state.phase === 'gameover') startNewGame();
}

// --------------- Window plumbing ---------------

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = win || findWin();
  return !!(w && !w.classList.contains('minimized'));
}

function ensureMounted() {
  if (!mountPromise) mountPromise = mountWindow();
  return mountPromise;
}

async function mountWindow() {
  win = await mountApp({
    app: 'pinball',
    title: TITLE,
    minimized: true,
    noResize: true,
    noMaximize: true,
    minWidth: 360,
    minHeight: 640,
    body: () => loadTemplate('js/apps/pinball/template.html', 'tpl-pinball'),
  });

  canvas    = win.querySelector('#pinball-canvas');
  ctx       = canvas.getContext('2d');
  overlayEl = win.querySelector('#pinball-overlay');
  scoreEl   = win.querySelector('#pinball-score');
  ballsEl   = win.querySelector('#pinball-balls');

  overlayEl.addEventListener('click', onOverlayClick);
  win.setKeyHandler(onKeyDown);

  return win;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
  if (!engine) {
    startNewGame();
  }
  if (rafId === null) {
    destroyed = false;
    document.addEventListener('keyup', onDocumentKeyUp, true);
    if (!visibilityObserver) {
      visibilityObserver = new MutationObserver(() => {
        // Reset lastT when the minimized state flips so we don't burn a
        // huge dt on the next visible frame.
        lastT = performance.now();
      });
      visibilityObserver.observe(win, { attributes: true, attributeFilter: ['class'] });
    }
    lastT = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}

export function hide() {
  if (win) hideWindowGroup(win);
}

// Side-effect teardown. The cb-window stays in DOM (hideWindowGroup
// just toggles data-closed) so we keep `win`, `mountPromise`, and
// the cached element refs — show() restarts the raf loop and
// rebuilds the world from those existing DOM nodes.
export function quit() {
  destroyed = true;
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  document.removeEventListener('keyup', onDocumentKeyUp, true);
  if (visibilityObserver) { visibilityObserver.disconnect(); visibilityObserver = null; }
  tearDownWorld();
  state.leftActive = false;
  state.rightActive = false;
  state.spacePressed = false;
  state.plungerHoldT = 0;
  state.phase = 'ready';
  state.score = 0;
  state.ball = 1;
}
