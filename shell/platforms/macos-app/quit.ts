// The app's quit, however macOS asks for it: ⌘Q (SDL's quit), the Dock's
// Quit, a logout, restart or shut down (the quit Apple Event, which waits
// for the answer). Every one is the app runtime's quit (`requestQuit`),
// which closes the app's windows through the window system, so each
// unsaved document asks in turn, and the first Cancel stops the quit with
// the rest still open. There is no second quit path: this only makes the
// requests share one quit while it runs, and turns a failure into an
// answer.

export function createQuitRequests(
  /** The runtime's quit: true once the app has quit. */
  run: () => Promise<boolean>,
  /** Hears a quit that failed (it counts as cancelled). */
  report: (error: unknown) => void,
): { request(): Promise<boolean> } {
  let running: Promise<boolean> | null = null;
  return {
    request() {
      running ??= run()
        .catch((error: unknown) => {
          report(error);
          return false;
        })
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
