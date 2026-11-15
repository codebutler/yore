// Browser/Bun composition only: preserve the frame/timer race and its cancellation.
export function browserMaskJobSchedule(run: () => void): void {
  let fired = false;
  let frameId: number | undefined;
  let taskId: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    if (fired) return;
    fired = true;
    clearTimeout(timeout);
    if (taskId !== undefined) clearTimeout(taskId);
    if (frameId !== undefined && typeof cancelAnimationFrame === "function")
      cancelAnimationFrame(frameId);
    run();
  };
  const hasFrames = typeof requestAnimationFrame === "function";
  // Native/worker hosts without rAF still yield between slices, but do not
  // wait for a frame clock that does not exist. Browsers retain the stall cap.
  const timeout = setTimeout(fire, hasFrames ? 50 : 0);
  if (hasFrames)
    frameId = requestAnimationFrame(() => {
      frameId = undefined;
      if (fired) return;
      // Keep the slice frame-paced, but yield the rendering opportunity before
      // starting it. Even work after our draw in rAF delays the browser's commit.
      taskId = setTimeout(fire, 0);
    });
}
