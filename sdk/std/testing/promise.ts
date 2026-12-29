/** A test stub that executes eagerly and reports failures through a fresh promise. */
export function fixturePromise<T>(run: () => T | PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(run());
  });
}

/** What `work` fails with; fails itself when it does not. */
export async function rejection(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("It did not fail");
}
