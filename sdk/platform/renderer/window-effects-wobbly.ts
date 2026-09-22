// Wobbly windows — drag/resize a window and it wobbles like jelly.
//
// The physics is `wobbly-model.ts` (a 4×4 spring lattice pinned at the grab
// point, straight out of Compiz). This module is the renderer + the lifecycle:
//
//   • the window's permanent html-in-canvas host is dropped from the desktop
//     composite (`setWindowHostSkipped(win, true, { hide: false })`) — it keeps
//     painting, it just stops being drawn, so we own the pixels;
//   • the host's bitmap is re-uploaded as a texture on EVERY host paint, so a
//     wobbling window is live, not a frozen screenshot — a clock keeps ticking
//     and a video keeps playing while it jiggles, exactly like Compiz;
//   • the lattice is evaluated as a bicubic Bézier patch onto a 16×16 mesh and
//     drawn on the shared fullscreen GL overlay;
//   • when the drag ends we keep stepping until the springs settle, then hand
//     the pixels back to the compositor.
//
// The window's real frame geometry is never touched — the frame renderer's drag
// keeps writing left/top on the host as usual, so hit-testing, snapping,
// clamping and cluster docking are all unaffected. The wobble is purely the
// picture. That also means the rect has to be re-read from the authored styles
// each frame (the handle's `styleRect()`): a skipped host stops getting paint,
// and its hit-test transform — hence `getBoundingClientRect` — goes stale.

import { windowHandle } from "../window.ts";
import { windowEffectsCompositor } from "../compositor.ts";
import {
  compileProgram,
  createStage,
  releaseStage,
  type EffectStage,
  sizeStage,
  textureFromCanvas,
  uniform,
  updateTexture,
} from "./window-effects-gl-stage.ts";
import {
  anchorIndexFor,
  createModel,
  evaluateSubMesh,
  GRID,
  isSettled,
  MIDDLE_ANCHOR,
  rangeWithin,
  type Rect,
  restPoint,
  setAnchor,
  setRect,
  stepModel,
  type WobbleModel,
} from "./window-effects-wobbly-model.ts";

/** Render mesh resolution (quads per side) over the 4×4 control net. */
const MESH = 16;
/** Give up on a wobble that somehow never settles. */
const MAX_SETTLE_MS = 4000;

// `localStorage["yore.fx.wobblyDebug"] = "1"` → per-frame lattice trace. The
// interesting failure is "it runs but nothing deforms", which only the
// rect-vs-lattice numbers can tell apart from "it never started".
let _dbgOn: boolean | null = null;
function dbgOn() {
  if (_dbgOn === null) {
    try {
      _dbgOn = localStorage.getItem("yore.fx.wobblyDebug") === "1";
    } catch {
      _dbgOn = false;
    }
  }
  return _dbgOn;
}
function dbg(msg: string, data: unknown) {
  console.log(`[fx-wobbly] ${msg}`, data);
}

const VERT_SRC = `
  attribute vec2 a_clip;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  uniform vec2 u_shift;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_clip + u_shift, 0.0, 1.0);
  }
`;

// One program, three passes: the drop shadow is the same mesh shifted by the
// CSS shadow offset and filled flat (u_solid.a > 0), the unshifted silhouette
// is punched out (so the solid never sits under the window — matching
// paintWindowShadow's even-odd clip), then the textured window is drawn on
// top. The shadow therefore wobbles WITH the window, which is both what
// Compiz did and the only option here — the desktop composite that normally
// paints it (paintWindowShadow) skips a host while an effect owns its pixels.
const FRAG_SRC = `
  precision mediump float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform vec4 u_solid;
  void main() {
    gl_FragColor = u_solid.a > 0.0 ? u_solid : texture2D(u_tex, v_uv);
  }
`;

interface WobblyStage extends EffectStage {
  loc: { clip: number; uv: number; shift: WebGLUniformLocation; solid: WebGLUniformLocation };
  clipBuf: WebGLBuffer;
  uvBuf: WebGLBuffer;
  idxBuf: WebGLBuffer;
  idxCount: number;
}

let _stage: WobblyStage | null = null;

function stage(): WobblyStage | null {
  if (_stage) return _stage;
  const base = createStage("yore-wobbly-stage", 90000, undefined, () => {
    _stage = null;
  });
  if (!base) return null;
  const { gl } = base;
  const prog = compileProgram(gl, VERT_SRC, FRAG_SRC, "wobbly");
  gl.useProgram(prog);
  // The sampler defaults to unit 0, which is where we bind — no uniform1i
  // needed; `uniform()` is called only to fail loudly if the shader drifts.
  uniform(gl, prog, "u_tex");

  const loc = {
    clip: gl.getAttribLocation(prog, "a_clip"),
    uv: gl.getAttribLocation(prog, "a_uv"),
    shift: uniform(gl, prog, "u_shift"),
    solid: uniform(gl, prog, "u_solid"),
  };
  const clipBuf = gl.createBuffer() as WebGLBuffer;
  const uvBuf = gl.createBuffer() as WebGLBuffer;
  const idxBuf = gl.createBuffer() as WebGLBuffer;

  // UVs and the index buffer are static — only the vertex positions move.
  const uvs = new Float32Array((MESH + 1) * (MESH + 1) * 2);
  let k = 0;
  for (let r = 0; r <= MESH; r++) {
    for (let c = 0; c <= MESH; c++) {
      uvs[k++] = c / MESH;
      uvs[k++] = r / MESH;
    }
  }
  const idx: number[] = [];
  const stride = MESH + 1;
  for (let r = 0; r < MESH; r++) {
    for (let c = 0; c < MESH; c++) {
      const a = r * stride + c;
      idx.push(a, a + 1, a + stride, a + 1, a + stride + 1, a + stride);
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  _stage = { ...base, loc, clipBuf, uvBuf, idxBuf, idxCount: idx.length };
  return _stage;
}

/** A 1×1 transparent source for the frame before the host has any bitmap. */
function blankSource(): OffscreenCanvas {
  return new OffscreenCanvas(1, 1);
}

export type WobbleHandle = {
  /** Re-anchor to a new grab point (a resize handle after a titlebar drag). */
  anchorAt(x: number, y: number): void;
  /** Gesture over — settle the springs, then hand the pixels back. */
  release(): void;
  /** Stop now, no settle (the window is being closed / minimized). */
  cancel(): void;
};

/**
 * One window drawn from the shared lattice. A docked cluster (Amp's main
 * window + its attached panes) moves as one rigid body, so it wobbles as one:
 * a single lattice spans the members' bounding box and each member samples
 * its own slice of the patch.
 */
type WobbleMember = {
  win: ReturnType<typeof windowHandle>;
  el: HTMLElement;
  host: HTMLCanvasElement;
  tex: WebGLTexture;
  /** Unsubscribes the host-paint upload — see `onHostPainted`. */
  unwatchPaint: () => void;
  positions: Float32Array;
  /** The window's CSS drop shadow, drawn as a second (offset, flat) pass. */
  shadow: ReturnType<typeof windowEffectsCompositor.shadow>;
  /** Frame rect this frame (union-relative slice is derived from it). */
  rect: Rect;
};

type WobbleRun = {
  /** The grabbed window first, then everything moving rigidly with it. */
  members: WobbleMember[];
  model: WobbleModel;
  /** Debug counter: texture uploads (one per member host paint). */
  uploads: number;
  raf: number;
  last: number;
  carry: number;
  releasing: boolean;
  /** Wall-clock cutoff for the post-release settle (anim-speed scaled). */
  settleDeadline: number;
  done: boolean;
};

// One pointer, one wobble. A second `beginWobble` (or a close mid-wobble)
// finishes the previous run rather than leaving two overlays fighting.
let _run: WobbleRun | null = null;

/** Bounding box of the members' frames — the lattice's rect. */
function unionRect(members: readonly WobbleMember[]): Rect {
  let l = Infinity,
    t = Infinity,
    r = -Infinity,
    b = -Infinity;
  for (const m of members) {
    l = Math.min(l, m.rect.left);
    t = Math.min(t, m.rect.top);
    r = Math.max(r, m.rect.left + m.rect.width);
    b = Math.max(b, m.rect.top + m.rect.height);
  }
  return { left: l, top: t, width: r - l, height: b - t };
}

/** Stacking order, lowest first — members draw back to front like the desktop. */
function zOf(el: HTMLElement) {
  return Number.parseInt(el.style.zIndex, 10) || 0;
}

function sameRect(a: Rect, b: Rect) {
  return (
    Math.abs(a.left - b.left) < 0.01 &&
    Math.abs(a.top - b.top) < 0.01 &&
    Math.abs(a.width - b.width) < 0.01 &&
    Math.abs(a.height - b.height) < 0.01
  );
}

/** Largest control-point displacement from rigid, in px — the debug signal. */
function maxLag(model: WobbleModel) {
  let worst = 0;
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const p = model.points[r * GRID + c];
      if (!p) continue;
      const rest = restPoint(model.rect, r, c);
      worst = Math.max(worst, Math.abs(p.x - rest.x), Math.abs(p.y - rest.y));
    }
  }
  return worst;
}

/**
 * Live pixels: a member's host is skipped from the desktop composite but still
 * painting, so its bitmap is the window's current content (DPR-sized, so
 * already device resolution). Upload it from the host's paint callback — the
 * only moment it is guaranteed current. Sampling it from rAF instead races
 * resize: the backing store is resized (which CLEARS it) after the frame's
 * paint and repainted after the next rAF, so during a resize drag rAF almost
 * always sees a blank canvas. Holding the texture on those frames left the
 * wobble scaling a stale picture for the whole drag, then snapping on release.
 * Redraw immediately so the new pixels don't wait a frame for the next rAF.
 */
function onHostPainted(run: WobbleRun, m: WobbleMember) {
  if (run.done || !run.members.includes(m)) return;
  const st = _stage;
  if (!st || !(m.host.width > 0) || !(m.host.height > 0)) return;
  try {
    updateTexture(st.gl, m.tex, m.host);
    run.uploads++;
    draw(run);
  } catch (err) {
    console.warn("[wobbly] upload failed:", (err as Error).message);
    finish(run);
  }
}

function draw(run: WobbleRun) {
  const st = stage();
  if (!st) return;
  const { gl } = st;
  const { vw, vh } = sizeStage(st);

  gl.bindBuffer(gl.ARRAY_BUFFER, st.uvBuf);
  gl.enableVertexAttribArray(st.loc.uv);
  gl.vertexAttribPointer(st.loc.uv, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, st.idxBuf);

  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const union = run.model.rect;
  const ordered = [...run.members].sort((a, b) => zOf(a.el) - zOf(b.el));
  for (const m of ordered) {
    evaluateSubMesh(run.model, rangeWithin(union, m.rect), MESH, MESH, m.positions);
    for (let i = 0; i < m.positions.length; i += 2) {
      m.positions[i] = ((m.positions[i] as number) / vw) * 2 - 1;
      m.positions[i + 1] = 1 - ((m.positions[i + 1] as number) / vh) * 2;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, st.clipBuf);
    gl.bufferData(gl.ARRAY_BUFFER, m.positions, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(st.loc.clip);
    gl.vertexAttribPointer(st.loc.clip, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, m.tex);

    // Shadow first, offset and flat; then the window over it. Blending is
    // premultiplied (ONE, ONE_MINUS_SRC_ALPHA), so premultiply the fill.
    //
    // Critical: punch the unshifted silhouette out of the solid before the
    // textured pass. paintWindowShadow does the same with an even-odd clip —
    // CSS drop shadows never paint *under* the border box. Drawing the full
    // solid mesh and relying on the texture to cover it tinted every
    // anti-aliased edge (and any translucent chrome) for the length of the
    // drag: the 1px just inside the border went from body (242,246,250) at
    // rest to a muddy (235,240,246) while wobbling. ZERO,ZERO writes
    // transparent into the window region regardless of the fragment colour.
    const sh = m.shadow;
    if (sh) {
      const [r, g, b, a] = sh.rgba;
      gl.uniform2f(st.loc.shift, (sh.dx / vw) * 2, (-sh.dy / vh) * 2);
      gl.uniform4f(st.loc.solid, r * a, g * a, b * a, a);
      gl.drawElements(gl.TRIANGLES, st.idxCount, gl.UNSIGNED_SHORT, 0);

      gl.blendFunc(gl.ZERO, gl.ZERO);
      gl.uniform2f(st.loc.shift, 0, 0);
      gl.drawElements(gl.TRIANGLES, st.idxCount, gl.UNSIGNED_SHORT, 0);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.uniform2f(st.loc.shift, 0, 0);
    gl.uniform4f(st.loc.solid, 0, 0, 0, 0);
    gl.drawElements(gl.TRIANGLES, st.idxCount, gl.UNSIGNED_SHORT, 0);
  }
}

/**
 * Stop a run. `restore` hands the pixels back — each live host rejoins the
 * desktop composite exactly where the (untouched) frame geometry always said
 * it was. Pass false when ANOTHER effect has taken the window over (genie,
 * burn): un-skipping there would flash the live window under their overlay.
 * `keep` names one member whose restore is decided by `restore` while every
 * other member is handed back regardless — an effect taking over one window
 * of a cluster must not leave its siblings invisible.
 */
function finish(run: WobbleRun, restore = true, keep: WobbleMember | null = null) {
  if (run.done) return;
  run.done = true;
  if (run.raf) cancelAnimationFrame(run.raf);
  run.raf = 0;
  const st = _stage;
  for (const m of run.members) {
    m.unwatchPaint();
    if (st) st.gl.deleteTexture(m.tex);
    const handBack = keep ? m !== keep || restore : restore;
    if (handBack) windowEffectsCompositor.skip(m.win, false);
  }
  if (st) releaseStage(st);
  if (_run === run) _run = null;
}

/**
 * The window left the desktop mid-gesture: disconnected, re-hosted,
 * minimized, or closed. A workspace switch is `offDesktop`, not this — the
 * run keeps that member and hands it back on release.
 */
function memberGone(m: WobbleMember) {
  const compositor = windowEffectsCompositor;
  return (
    !m.win.isConnected() ||
    compositor.windowHost(m.win) !== m.host ||
    m.win.flag("minimized") ||
    m.win.flag("closed")
  );
}

interface WobbleSkippedHost {
  _cbSkipPaint?: boolean;
  _cbSkipInteractive?: boolean;
  style: { display: string; visibility: string; pointerEvents: string };
}

/**
 * Clear a wobble skip. `skip(false)` is the full hand-back (it also asks the
 * desktop to repaint), but it only sees the window's *current* host. A pane
 * that hid, minimized, or moved to a new canvas mid-gesture still carries the
 * skip on the canvas this run captured — `finish` never sees it again, because
 * the member is already off `run.members`.
 */
export function releaseWobbleSkip(
  host: WobbleSkippedHost,
  current: WobbleSkippedHost | null,
  skip: (skipped: boolean) => void,
): void {
  if (current === host) {
    skip(false);
    return;
  }
  host._cbSkipPaint = false;
  host._cbSkipInteractive = false;
  if (host.style.display !== "none") {
    host.style.visibility = "";
    host.style.pointerEvents = "auto";
  }
}

/** Drop a member from the run and hand the host it skipped back. */
function dropMember(run: WobbleRun, m: WobbleMember) {
  run.members = run.members.filter((x) => x !== m);
  m.unwatchPaint();
  _stage?.gl.deleteTexture(m.tex);
  const compositor = windowEffectsCompositor;
  releaseWobbleSkip(m.host, compositor.windowHost(m.win), (skipped) => {
    compositor.skip(m.win, skipped);
  });
}

function frame(run: WobbleRun, now: number) {
  run.raf = 0;
  if (run.done) return;
  const compositor = windowEffectsCompositor;
  if (!compositor.hostsEnabled()) {
    finish(run, false);
    return;
  }
  const grabbed = run.members[0];
  if (!grabbed || memberGone(grabbed)) {
    // The dragged window itself went away — nothing left to wobble. Its
    // siblings still belong on the desktop.
    finish(run, false, grabbed ?? null);
    return;
  }
  for (const m of run.members.slice(1)) if (memberGone(m)) dropMember(run, m);

  // rAF's timestamp is the frame START, which can predate the `performance.now()`
  // stamped in beginWobble — clamp, or the first step integrates backwards.
  // Dividing by the anim-speed factor makes the springs honour the same
  // slow-motion knobs as genie/cube: hold Shift while dragging, or
  // `cbAnim.set(8)`, and the jelly crawls.
  const dt = Math.min(200, Math.max(0, now - run.last)) / compositor.animationDuration(1);
  run.last = now;

  // A skipped host stops getting paint, so its hit-test transform — hence
  // `getBoundingClientRect` — goes stale: read the authored rect instead.
  for (const m of run.members) m.rect = m.win.styleRect();
  const rect = unionRect(run.members);
  const moved = rect.width > 0 && rect.height > 0 && !sameRect(rect, run.model.rect);
  if (moved) setRect(run.model, rect);

  run.carry = stepModel(run.model, run.carry + dt);
  // Guarded at the call site: `maxLag` walks the lattice, and the trace is
  // off in every normal session.
  if (dbgOn()) {
    dbg(moved ? "move" : "step", {
      dt: Math.round(dt),
      members: run.members.length,
      rect: `${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}×${Math.round(rect.height)}`,
      lag: Math.round(maxLag(run.model)),
      releasing: run.releasing,
      // Host paints uploaded so far. During a resize drag this should climb
      // about once per frame; a flat count means paints are not landing.
      uploads: run.uploads,
    });
  }

  try {
    draw(run);
  } catch (err) {
    console.warn("[wobbly] draw failed:", (err as Error).message);
    finish(run);
    return;
  }

  if (run.releasing) {
    if (isSettled(run.model) || now > run.settleDeadline) {
      finish(run);
      return;
    }
  }
  run.raf = requestAnimationFrame((t) => frame(run, t));
}

/**
 * Start wobbling `wins` as one body, pinned at `grab` (viewport coordinates —
 * the nearest control point of the group's bounding box becomes immobile).
 * `wins[0]` is the window being dragged/resized; the rest are windows that
 * move rigidly with it (a docked cluster), which share its lattice. Pass
 * `null` to pin the TOP-LEFT corner instead: that's a resize, where the far
 * corner is what the user is pulling and the origin corner must stay put.
 *
 * Returns null — meaning "no wobble, carry on" — when the hosts are off or
 * the grabbed window isn't wrapped. A companion that can't be wobbled just
 * moves rigidly. The wobbly pref is a policy check (the effects host is only
 * asked to run when `fxEnabled("wobbly")`). Callers must treat null as the
 * normal case: this is decoration, never a prerequisite.
 */
export function beginWobble(
  wins: readonly HTMLElement[],
  grab: { x: number; y: number } | null,
): WobbleHandle | null {
  const compositor = windowEffectsCompositor;
  if (!compositor.hostsEnabled()) return null;

  const eligible: Array<{ el: HTMLElement; host: HTMLCanvasElement; rect: Rect }> = [];
  for (const [i, el] of wins.entries()) {
    const ok = (() => {
      if (!el || !el.isConnected) return null;
      const handle = windowHandle(el);
      if (handle.flag("minimized") || handle.flag("closed")) return null;
      const host = compositor.windowHost(handle);
      if (!host) return null;
      // Desktop windows only. A modal's host hangs off `.yore-modal-host` in
      // <body>, so it paints ITSELF rather than through the desktop composite —
      // skipping it there wouldn't hide anything and the overlay would just
      // draw a second copy on top. Dialogs open centred and are rarely
      // dragged; no wobble is the right answer for them.
      if (host.parentElement !== compositor.screenHost()) return null;
      const rect = handle.styleRect();
      if (!(rect.width > 0) || !(rect.height > 0)) return null;
      return { el, host, rect };
    })();
    if (ok) eligible.push(ok);
    else if (i === 0) return null;
  }

  if (_run) finish(_run);

  const st = stage();
  if (!st) return null;

  const members: WobbleMember[] = eligible.map(({ el, host, rect }) => {
    const handle = windowHandle(el);
    // Skip the host from the desktop composite but leave it visible,
    // paintable and CLICKABLE — `hide: true` would freeze the bitmap
    // (paintWindowHost refuses to draw a hidden tree) so the wobble would
    // show a stale window, and a non-interactive host swallows every click
    // for the length of the settle (it ate the resize drag after a drag).
    compositor.skip(handle, true, { hide: false, interactive: true });
    return {
      win: handle,
      el,
      host,
      // Seeded from the host's warm bitmap; every host paint re-uploads it.
      tex: textureFromCanvas(st.gl, host.width > 0 && host.height > 0 ? host : blankSource()),
      unwatchPaint: () => {},
      positions: new Float32Array((MESH + 1) * (MESH + 1) * 2),
      shadow: compositor.shadow(handle),
      rect,
    };
  });

  const union = unionRect(members);
  const model = createModel(union, grab ? anchorIndexFor(union, grab.x, grab.y) : 0);
  const run: WobbleRun = {
    members,
    model,
    uploads: 0,
    raf: 0,
    last: performance.now(),
    carry: 0,
    releasing: false,
    settleDeadline: 0,
    done: false,
  };
  _run = run;
  for (const m of members)
    m.unwatchPaint = compositor.onHostPainted(m.win, () => onHostPainted(run, m));

  // Draw the first frame synchronously so the overlay is up in the same task
  // the hosts left the composite — otherwise the windows blink out for a frame.
  st.canvas.style.display = "block";
  try {
    draw(run);
  } catch (err) {
    console.warn("[wobbly] first frame failed:", (err as Error).message);
    finish(run);
    return null;
  }
  run.raf = requestAnimationFrame((t) => frame(run, t));

  return {
    anchorAt(x: number, y: number) {
      if (run.done) return;
      setAnchor(run.model, anchorIndexFor(run.model.rect, x, y));
    },
    release() {
      if (run.done || run.releasing) return;
      run.releasing = true;
      run.settleDeadline = performance.now() + MAX_SETTLE_MS * compositor.animationDuration(1);
      // Compiz's `modelSetMiddleAnchor`: once the pointer lets go, the middle
      // of the window is what holds still while the edges keep sloshing.
      setAnchor(run.model, MIDDLE_ANCHOR);
    },
    cancel() {
      finish(run);
    },
  };
}

function memberFor(win: HTMLElement) {
  const handle = windowHandle(win);
  return _run && !_run.done ? (_run.members.find((m) => m.win === handle) ?? null) : null;
}

/**
 * Abort any wobble involving `win` — close/minimize taking over the pixels.
 * Pass `restore: false` when the caller is about to own `win`'s composite
 * itself (burn does: it skips the host and draws the fire from a snapshot);
 * the rest of a wobbling cluster is handed back either way.
 */
export function cancelWobble(win: HTMLElement, restore = true) {
  const m = memberFor(win);
  if (_run && m) finish(_run, restore, m);
}

/** True while `win` is being wobbled — other effects must not fight for it. */
export function isWobbling(win: HTMLElement) {
  return !!memberFor(win);
}
