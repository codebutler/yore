import { expect, test } from "bun:test";
import { watchCanvasCommits } from "./worker-canvas-commits.ts";

function fakeCanvas(methods: readonly string[]) {
  const calls: string[] = [];
  const context: Partial<Record<string, (...args: unknown[]) => unknown>> = {};
  for (const name of methods)
    context[name] = (...args) => calls.push(`${name}:${String(args.length)}`);
  return { calls, context, canvas: { getContext: (_kind: string) => context } };
}

function manualScheduler() {
  const queue: (() => void)[] = [];
  return {
    schedule: (fn: () => void) => void queue.push(fn),
    flush: () => {
      queue.splice(0).forEach((fn) => {
        fn();
      });
    },
  };
}

test("many draw calls in one turn are one commit, after the turn ends", () => {
  const { canvas, calls } = fakeCanvas(["putImageData", "drawImage"]);
  const turns = manualScheduler();
  let commits = 0;
  watchCanvasCommits(canvas, () => commits++, turns.schedule);
  const ctx = canvas.getContext("2d");
  ctx.putImageData?.(1, 2, 3);
  ctx.drawImage?.(1);
  ctx.putImageData?.(1, 2, 3);
  expect(commits).toBe(0); // the pixels are not presented until the turn ends
  turns.flush();
  expect(commits).toBe(1);
  expect(calls).toEqual(["putImageData:3", "drawImage:1", "putImageData:3"]); // still drawn
  ctx.putImageData?.(1, 2, 3);
  turns.flush();
  expect(commits).toBe(2);
});

test("WebGL draws and clears count; state calls do not", () => {
  const { canvas } = fakeCanvas(["drawArrays", "drawElements", "clear", "bindBuffer", "uniform1f"]);
  const turns = manualScheduler();
  let commits = 0;
  watchCanvasCommits(canvas, () => commits++, turns.schedule);
  const gl = canvas.getContext("webgl");
  gl.bindBuffer?.();
  gl.uniform1f?.();
  turns.flush();
  expect(commits).toBe(0);
  gl.clear?.();
  gl.drawElements?.();
  turns.flush();
  expect(commits).toBe(1);
});

test("WebGL 2 clearBuffer calls write pixels too", () => {
  const { canvas } = fakeCanvas(["clearBufferfv", "clearBufferfi", "drawBuffers"]);
  const turns = manualScheduler();
  let commits = 0;
  watchCanvasCommits(canvas, () => commits++, turns.schedule);
  const gl = canvas.getContext("webgl2");
  gl.drawBuffers?.(); // selects targets, draws nothing
  turns.flush();
  expect(commits).toBe(0);
  gl.clearBufferfv?.();
  turns.flush();
  gl.clearBufferfi?.();
  turns.flush();
  expect(commits).toBe(2);
});

test("a missing context and a repeated getContext are both safe", () => {
  const turns = manualScheduler();
  let commits = 0;
  const none = { getContext: () => null };
  watchCanvasCommits(none, () => commits++, turns.schedule);
  expect(none.getContext()).toBeNull();

  const { canvas } = fakeCanvas(["fillRect"]);
  watchCanvasCommits(canvas, () => commits++, turns.schedule);
  canvas.getContext("2d");
  canvas.getContext("2d").fillRect?.(); // wrapped once, not once per getContext
  turns.flush();
  expect(commits).toBe(1);
});
