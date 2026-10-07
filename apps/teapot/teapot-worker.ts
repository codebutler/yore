// Teapot render worker — owns the transferred OffscreenCanvas, a WebGL
// context, the tessellated Utah teapot, and the animation loop, so the desktop
// main thread never touches GL (.claude/rules/workers.md).
//
// Protocol (postMessage):
//   →  { type: "init", canvas, width, height, dpr, displayPaced }   start rendering
//   →  { type: "resize", width, height, dpr }          CSS box changed
//   →  { type: "orbit", dx, dy }                        drag delta in CSS px
//   →  { type: "run", running }                         pause/resume the loop
//   →  { type: "frame-due" }                            frame callback: draw the next one
//   ←  { type: "frame" }                                a frame was drawn (commit)
//
// When the surface is display-paced (a compositing renderer shows it), the
// display runs the loop, Wayland-style: every drawn frame is committed with a
// "frame" message and the next is drawn only on "frame-due". A worker on its
// own clock commits twice in some display frames and never in others.
// Otherwise the browser presents the frames itself, and the worker keeps its
// own requestAnimationFrame so a stalled main thread cannot stop the pot.
//   ←  { type: "error", message }                       WebGL unavailable
//
// The canvas is whatever surface the renderer gave the worker (a browser
// OffscreenCanvas, or a native GPU surface); sdk/lib/webgl.ts binds
// WebGL to either. A lost GPU context drops the pot's GL objects; they are
// rebuilt when the context is restored.

import { openWorkerWebGL, type WorkerSurface, type WorkerWebGL } from "../../sdk/lib/webgl.ts";
import { TeapotMotion } from "./motion.ts";
import { createTeapotRenderer } from "./renderer.ts";

interface InitMessage {
  readonly type: "init";
  readonly canvas: WorkerSurface;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly displayPaced: boolean;
}
interface ResizeMessage {
  readonly type: "resize";
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}
interface OrbitMessage {
  readonly type: "orbit";
  readonly dx: number;
  readonly dy: number;
}
interface RunMessage {
  readonly type: "run";
  readonly running: boolean;
}
interface FrameDueMessage {
  readonly type: "frame-due";
}
type InMessage = InitMessage | ResizeMessage | OrbitMessage | RunMessage | FrameDueMessage;

// tsc types `self` as Window in this unit — narrow to the worker surface used.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<InMessage>) => void) | null;
  postMessage(message: { type: "error"; message: string } | { type: "frame" }): void;
};

interface Renderer {
  view: WorkerWebGL;
  drawing: ReturnType<typeof createTeapotRenderer> | null;
}

let renderer: Renderer | null = null;
let running = true;
let displayPaced = false;
let rafId = 0;
const motion = new TeapotMotion();
/** The latest size asked for. Opening the context is async (natively it
 *  loads a module and makes a context), so a resize can arrive first. */
let size: { width: number; height: number; dpr: number } | null = null;

async function init(msg: InitMessage): Promise<void> {
  size = { width: msg.width, height: msg.height, dpr: msg.dpr };
  const view = await openWorkerWebGL(msg.canvas, { antialias: true, alpha: false });
  if (!view) {
    scope.postMessage({ type: "error", message: "WebGL is not available in this browser." });
    return;
  }
  renderer = { view, drawing: createTeapotRenderer(view.gl) };
  view.onContextLost(() => {
    if (renderer) renderer.drawing = null;
  });
  view.onContextRestored(() => {
    if (!renderer) return;
    renderer.drawing = createTeapotRenderer(view.gl);
    frame(performance.now()); // the commit chain stopped with the loss
  });
  displayPaced = msg.displayPaced;
  resize(size);
  const now = performance.now();
  motion.resetTime(now);
  frame(now); // display-paced: the first commit starts the callback chain
}

function resize(msg: { width: number; height: number; dpr: number }): void {
  size = { width: msg.width, height: msg.height, dpr: msg.dpr };
  if (!renderer) return;
  const w = Math.max(1, Math.round(size.width * size.dpr));
  const h = Math.max(1, Math.round(size.height * size.dpr));
  renderer.view.resize(w, h);
  if (!running) frame(performance.now());
}

/** Self-paced only: a display-paced pot waits for its frame callback. */
function schedule(): void {
  if (displayPaced || rafId || !running || !renderer) return;
  rafId = requestAnimationFrame(frame);
}

function frame(now: number): void {
  rafId = 0;
  if (!renderer?.drawing) return;
  motion.advance(now, running);

  const { view, drawing } = renderer;
  drawing.draw(view.width, view.height, motion.spin, motion.yaw, motion.pitch);
  // Publish, then commit: the main thread cannot see a worker's draws, so
  // say one happened only once it is published.
  if (!view.commit()) return;
  if (displayPaced) scope.postMessage({ type: "frame" });
  schedule();
}

scope.onmessage = (ev) => {
  const msg = ev.data;
  switch (msg.type) {
    case "init":
      void init(msg).catch((error: unknown) => {
        scope.postMessage({ type: "error", message: String(error) });
      });
      break;
    case "resize":
      resize(msg);
      break;
    case "orbit":
      motion.orbit(msg.dx, msg.dy);
      if (!running) frame(performance.now());
      break;
    case "run":
      running = msg.running;
      if (running) {
        const now = performance.now();
        motion.resetTime(now);
        if (!rafId) frame(now); // restarts the callback chain or the loop
      } else if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      break;
    case "frame-due":
      if (running) frame(performance.now());
      break;
  }
};
