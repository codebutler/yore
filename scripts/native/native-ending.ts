// How a native desktop's process ends: what a quit waits for, and how long.
// Saves have no limit. What holds nothing of the user's has one, and so has
// the process itself once everything is saved and closed (#2956).

const LET_GO_MS = 3000;
const SLOW_MS = 5000;
const EXIT_MS = 5000;

/** A release that ends threads or connections and saves nothing. Past the limit
 *  the quit goes on without it: a thread may be in a call that never returns. */
export function letGo(
  what: string,
  release: () => void | Promise<void>,
  after = LET_GO_MS,
): () => Promise<void> {
  return async () => {
    let limit: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      limit = setTimeout(() => {
        console.error(`[native] not waited for any longer: ${what}`);
        resolve();
      }, after);
    });
    try {
      await Promise.race([release(), late]);
    } finally {
      clearTimeout(limit);
    }
  };
}

/** Does one step of a quit, and says which it is when it takes long: it may be
 *  a save, so it is waited for all the same. */
export async function endingStep(
  step: () => void | Promise<void>,
  after = SLOW_MS,
  say: (message: string) => void = (message) => {
    console.error(message);
  },
): Promise<void> {
  const slow = setTimeout(() => {
    say(`[native] still ending: ${step.toString().replaceAll(/\s+/g, " ").slice(0, 160)}`);
  }, after);
  try {
    await step();
  } finally {
    clearTimeout(slow);
  }
}

/** The session is over and all of it saved: a process that something still
 *  keeps running says what that is, and ends. The timer keeps none running. */
export function watchExit(
  status: number,
  exit: (status: number) => void = (code) => process.exit(code),
  after = EXIT_MS,
): void {
  setTimeout(() => {
    console.error("[native] ended, but still open:", process.getActiveResourcesInfo());
    exit(status);
  }, after).unref();
}
