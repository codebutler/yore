/** A display-paced callback where available, with a timer fallback for
 * native runtimes without the browser animation-frame API. */
const pending = new Map<number, () => void>();
let nextToken = 1;

/** The browser's animation-frame pair, which native runtimes lack. */
interface AnimationFrames {
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
}
const scope: typeof globalThis & Partial<AnimationFrames> = globalThis;

function hasAnimationFrames(host: typeof scope): host is typeof scope & AnimationFrames {
  return typeof host.requestAnimationFrame === "function";
}

export function requestFrame(callback: (time: number) => void): number {
  const token = nextToken++;
  const run = (time: number) => {
    pending.delete(token);
    callback(time);
  };
  if (hasAnimationFrames(scope)) {
    const id = scope.requestAnimationFrame(run);
    pending.set(token, () => {
      scope.cancelAnimationFrame(id);
    });
  } else {
    const id = setTimeout(() => {
      run(performance.now());
    }, 16);
    pending.set(token, () => {
      clearTimeout(id);
    });
  }
  return token;
}

export function cancelFrame(token: number): void {
  pending.get(token)?.();
  pending.delete(token);
}
