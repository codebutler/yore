/**
 * `attempt` within `ms`: past that its signal aborts with `late()`, which is
 * also what the caller gets, whether or not `attempt` listens to the signal.
 * What it makes after all goes to `discard`.
 */
export async function withinTime<T>(
  attempt: (signal: AbortSignal) => Promise<T>,
  { ms, late, discard }: { ms: number; late: () => Error; discard: (made: T) => void },
): Promise<T> {
  const giveUp = new AbortController();
  const making = attempt(giveUp.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = late();
      reject(error);
      giveUp.abort(error);
      making.then(discard, () => {});
    }, ms);
  });
  try {
    return await Promise.race([making, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}
