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
};

// --------------- Matter helpers ---------------

function getMatter() {
  if (typeof window.Matter === 'undefined') {
    throw new Error('Pinball: window.Matter is not loaded - make sure the matter.min.js script tag is in index.html');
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

// Flipper: rectangle pinned at one end via a constraint. Angular torque
// is applied while the key is held; a soft return torque drags it back to
// rest when released.
function makeFlipper(pivotX, pivotY, side) {
  const { Bodies, Body, Constraint, Composite } = getMatter();
  const W = 78;
  const H = 14;
  const dir = side === 'left' ? 1 : -1;
  const cx = pivotX + dir * (W / 2 - H / 2);
  const cy = pivotY;
  const body = Bodies.rectangle(cx, cy, W, H, {
    density: 0.004,
    friction: 0.1,
    restitution: 0.4,
    label: 'flipper',
    chamfer: { radius: H / 2 },
  });
  const restAngle  = side === 'left' ?  Math.PI / 7 : -Math.PI / 7;
  const swingAngle = side === 'left' ? -Math.PI / 5 :  Math.PI / 5;
  Body.setAngle(body, restAngle);
  const pivot = Constraint.create({
    pointA: { x: pivotX, y: pivotY },
    bodyB: body,
    pointB: { x: -dir * (W / 2 - H / 2), y: 0 },
    length: 0,
    stiffness: 1,
    damping: 0.2,
  });
  Composite.add(world, [body, pivot]);
  return { body, side, restAngle, swingAngle, pivot };
}

// --------------- Build & reset ---------------

function buildWorld() {
  const { Engine, Bodies, Composite, Events } = getMatter();
  engine = Engine.create({
    gravity: { x: 0, y: 1, scale: 0.0014 }, // calmer than default 0.001*g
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

  // Slightly tapered playfield: angled walls from upper-side down to the
  // flipper deadzone. Two angled segments.
  Composite.add(world, [
    // Left inner taper.
    Bodies.rectangle(8, 470, 16, 220, {
      isStatic: true, angle: -0.20, label: 'wall', restitution: 0.2,
    }),
    // Right inner taper - stops before the plunger lane.
    Bodies.rectangle(PF_W - PLUNGER_LANE_W - 8, 470, 16, 220, {
      isStatic: true, angle: 0.20, label: 'wall', restitution: 0.2,
    }),
  ]);

  // Plunger lane divider.
  const laneDividerH = PF_H - 90;
  Composite.add(world, [
    Bodies.rectangle(
      PF_W - PLUNGER_LANE_W,
      PF_H - laneDividerH / 2,
      4,
      laneDividerH,
      { isStatic: true, label: 'wall', restitution: 0.2 },
    ),
  ]);

  // Top funnel guide.
  Composite.add(world, [
    Bodies.rectangle(PF_W - 60, 70, 120, 8, {
      isStatic: true, angle: 0.35, label: 'wall', restitution: 0.5,
    }),
  ]);

  // One-way gate cosmetic body at top of plunger lane.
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
    { body: makeBumper(110, 180, 18), flashUntil: 0 },
    { body: makeBumper(200, 140, 18), flashUntil: 0 },
    { body: makeBumper(150, 240, 18), flashUntil: 0 },
  ];
  Composite.add(world, state.bumpers.map(b => b.body));

  // Slingshots: triangles above the flippers.
  const leftSling = makeSling([
    { x: 50,  y: 460 },
    { x: 110, y: 480 },
    { x: 50,  y: 540 },
  ]);
  const rightSlingX0 = PF_W - PLUNGER_LANE_W - 50;
  const rightSling = makeSling([
    { x: rightSlingX0,       y: 460 },
    { x: rightSlingX0 - 60,  y: 480 },
    { x: rightSlingX0,       y: 540 },
  ]);
  state.slings = [
    { body: leftSling,  flashUntil: 0 },
    { body: rightSling, flashUntil: 0 },
  ];
  Composite.add(world, [leftSling, rightSling]);

  // Flippers.
  state.leftFlipper  = makeFlipper(80,                            PF_H - 60, 'left');
  state.rightFlipper = makeFlipper(PF_W - PLUNGER_LANE_W - 80,    PF_H - 60, 'right');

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
    PF_H - 40,
    BALL_R,
    {
      density: 0.0025,
      friction: 0.005,
      frictionAir: 0.005,
      restitution: 0.55,
      label: 'ball',
    },
  );
  Body.setVelocity(body, { x: 0, y: 0 });
  Composite.add(world, body);
  state.ballBody = body;
  state.phase = 'plunger';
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

function step(dtMs) {
  const M = getMatter();
  const { Body } = M;

  // Flipper torque toward target angle (rest or swing).
  applyFlipperTorque(state.leftFlipper, state.leftActive);
  applyFlipperTorque(state.rightFlipper, state.rightActive);

  // Plunger compress: hold the ball at the bottom of the lane while
  // charging so the launch impulse is predictable.
  if (state.spacePressed && state.phase === 'plunger') {
    state.plungerHoldT = Math.min(1500, state.plungerHoldT + dtMs);
    if (state.ballBody) {
      Body.setVelocity(state.ballBody, { x: 0, y: 0 });
    }
  }

  // One-way gate: keep it as a sensor (cosmetic) so we never trap the
  // ball trying to exit the plunger lane.
  if (state.gate) state.gate.isSensor = true;

  M.Engine.update(engine, dtMs);

  // Drain detection.
  if (state.ballBody && state.phase !== 'gameover') {
    if (state.ballBody.position.y > PF_H + 40) {
      loseBall();
    }
  }
}

function applyFlipperTorque(flipper, active) {
  if (!flipper) return;
  const { Body } = getMatter();
  const target = active ? flipper.swingAngle : flipper.restAngle;
  const cur = flipper.body.angle;
  const diff = target - cur;
  // Stiff spring + damping for snappy flips.
  const torque = diff * 0.32 - flipper.body.angularVelocity * 0.045;
  flipper.body.torque += torque;
  // Clamp angular velocity for stability.
  const maxAV = 0.6;
  if (flipper.body.angularVelocity > maxAV) {
    Body.setAngularVelocity(flipper.body, maxAV);
  } else if (flipper.body.angularVelocity < -maxAV) {
    Body.setAngularVelocity(flipper.body, -maxAV);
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

  // Plunger lane visual.
  ctx.fillStyle = colorVar('--c-accent', 0.06);
  ctx.fillRect(PF_W - PLUNGER_LANE_W, 0, PLUNGER_LANE_W, PF_H);
  ctx.strokeStyle = colorVar('--c-accent', 0.4);
  ctx.beginPath();
  ctx.moveTo(PF_W - PLUNGER_LANE_W, 0);
  ctx.lineTo(PF_W - PLUNGER_LANE_W, PF_H - 90);
  ctx.stroke();

  // Plunger charge indicator at bottom of lane.
  const plungerFill = state.spacePressed
    ? Math.min(1, state.plungerHoldT / 900)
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
  const power = Math.min(1, state.plungerHoldT / 900);
  const minV = 11;
  const maxV = 22;
  const v = minV + (maxV - minV) * power;
  Body.setVelocity(state.ballBody, { x: 0, y: -v });
  state.plungerHoldT = 0;
  state.phase = 'play';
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
  win = null;
  mountPromise = null;
  ctx = null;
  canvas = null;
  overlayEl = null;
  scoreEl = null;
  ballsEl = null;
}
