// Worker-side commit detection for a canvas whose renderer we do not control.
//
// A worker-owned canvas must tell the main thread when it has new pixels
// (`Canvas.workerFrameCommitted` — .claude/rules/workers.md). Our own workers
// just post a message after drawing. A vendored engine cannot be asked to: it
// draws whenever its guest flushes, through a context it obtained itself. This
// watches that context instead: any call that produces pixels marks the turn
// dirty, and the turn reports ONE commit once it ends — a worker canvas
// presents its pixels at the end of the task, not at the draw call.
//
// Runs inside workers, so it names no DOM type; the canvas is structural.

/** Calls that put pixels on the surface. State changes are deliberately absent. */
const DRAW_CALLS = [
  // 2D
  "putImageData",
  "drawImage",
  "fillRect",
  "clearRect",
  "strokeRect",
  "fill",
  "stroke",
  "fillText",
  "strokeText",
  // WebGL 1 + 2
  "clear",
  "drawArrays",
  "drawElements",
  "drawArraysInstanced",
  "drawElementsInstanced",
  "drawRangeElements",
  "blitFramebuffer",
  "clearBufferfv",
  "clearBufferiv",
  "clearBufferuiv",
  "clearBufferfi",
] as const;

type ContextLike = Record<string, unknown>;

export interface CommitWatchedCanvas {
  getContext(...args: never[]): unknown;
}

const afterThisTurn = (fn: () => void): void => void setTimeout(fn, 0);

/**
 * Call `onCommit` once per turn in which `canvas` was drawn to.
 * `schedule` runs a callback after the current turn; tests inject a manual one.
 */
export function watchCanvasCommits(
  canvas: CommitWatchedCanvas,
  onCommit: () => void,
  schedule: (fn: () => void) => void = afterThisTurn,
): void {
  const watched = new WeakSet<object>();
  let dirty = false;
  const mark = () => {
    if (dirty) return;
    dirty = true;
    schedule(() => {
      dirty = false;
      onCommit();
    });
  };
  const original = canvas.getContext.bind(canvas) as (...args: unknown[]) => unknown;
  (canvas as { getContext: (...args: unknown[]) => unknown }).getContext = (...args) => {
    const context = original(...args);
    if (!context || typeof context !== "object" || watched.has(context)) return context;
    watched.add(context);
    const target = context as ContextLike;
    for (const name of DRAW_CALLS) {
      const draw = target[name];
      if (typeof draw !== "function") continue;
      target[name] = function (this: unknown, ...drawArgs: unknown[]) {
        mark();
        return (draw as (...a: unknown[]) => unknown).apply(this, drawArgs);
      };
    }
    return context;
  };
}
