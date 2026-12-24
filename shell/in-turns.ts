// Work that follows what others change: a listing, say, that is out of date with
// each of the thousand files a program unpacks.

/** How long a run is waited for: one that hangs does not keep the next away. */
const LONGEST_MS = 5000;
/** The rest after a run is as long as the run took, within these. */
const REST_MS = { least: 200, most: 2000 } as const;

/** Runs `run` when the function it returns is called: at once, but one at a
 *  time, with a rest after each. What is called for meanwhile is one run. */
export function inTurns(run: () => Promise<unknown>): () => void {
  let isBusy = false;
  let isWanted = false;

  async function work(): Promise<void> {
    while (isWanted) {
      isWanted = false;
      const from = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooLong = new Promise<void>((done) => {
        timer = setTimeout(done, LONGEST_MS);
      });
      const ran = run().catch((error: unknown) => {
        console.error("[in-turns]", error);
      });
      await Promise.race([ran, tooLong]);
      clearTimeout(timer);
      const rest = Math.min(Math.max(performance.now() - from, REST_MS.least), REST_MS.most);
      await new Promise((done) => setTimeout(done, rest));
    }
    isBusy = false;
  }

  return () => {
    isWanted = true;
    if (isBusy) return;
    isBusy = true;
    void work();
  };
}
