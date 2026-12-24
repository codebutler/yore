/** What the user sees of a folder that takes its time. */
export interface ReachView {
  /** Says that it is being opened, until the returned function runs. `onCancel`:
   *  the user does not want it any more. */
  opening(onCancel: () => void): () => void;
  /** Says that it does not answer. True: try again. It goes when `isBack` aborts. */
  away(isBack: AbortSignal): Promise<boolean>;
}

interface ReachTimes {
  /** How long nothing is said, in ms. */
  readonly quiet: number;
  /** Between two tries behind the message. */
  readonly between: number;
}
const TIMES: ReachTimes = { quiet: 1000, between: 2000 };

const pause = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

/** Resolves with true once `answers` does, however long that takes; with false
 *  when the user gives it up. While it is not there, it is tried again behind
 *  the message. */
export async function reachFolder(
  answers: () => Promise<boolean>,
  view: ReachView,
  times: ReachTimes = TIMES,
): Promise<boolean> {
  for (;;) {
    let close = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const givenUp = new Promise<"given up">((resolve) => {
      timer = setTimeout(() => {
        close = view.opening(() => {
          resolve("given up");
        });
      }, times.quiet);
    });
    const said = await Promise.race([answers(), givenUp]);
    clearTimeout(timer);
    if (said === "given up") return false;
    close();
    if (said) return true;

    const back = new AbortController();
    const answered = new AbortController();
    const isShown = () => !answered.signal.aborted;
    const keepTrying = async () => {
      while (isShown()) {
        await pause(times.between);
        if (isShown() && (await answers())) {
          back.abort();
          return;
        }
      }
    };
    void keepTrying();
    const again = await view.away(back.signal);
    answered.abort();
    if (back.signal.aborted) return true;
    if (!again) return false;
  }
}
