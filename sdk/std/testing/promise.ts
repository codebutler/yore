/** A test stub that executes eagerly and reports failures through a fresh promise. */
export function fixturePromise<T>(run: () => T | PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(run());
  });
}
