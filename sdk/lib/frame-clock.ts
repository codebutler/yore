/** A display-paced callback where available, with a timer fallback for
 * native runtimes without the browser animation-frame API. */
const pending = new Map<number, () => void>();
let nextToken = 1;

export function requestFrame(callback: (time: number) => void): number {
  const token = nextToken++;
  const run = (time: number) => {
    pending.delete(token);
    callback(time);
  };
  if (typeof globalThis.requestAnimationFrame === "function") {
    const id = globalThis.requestAnimationFrame(run);
    pending.set(token, () => {
      globalThis.cancelAnimationFrame(id);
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
