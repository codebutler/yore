/** What the user sees of a folder that takes its time. */
export interface ReachView {
  /** Says that it is being opened, until the returned function runs. `onCancel`:
   *  the user does not want it any more. */
  opening(onCancel: () => void): () => void;
  /** Says that it does not answer. True: try again. It goes when `isBack` aborts. */
  away(isBack: AbortSignal): Promise<boolean>;
  /** Where it was to be shown is gone: nobody waits for it any more. */
  readonly closed: AbortSignal;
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

/** What `work` answers; null when the user gives it up. When it takes a while,
 *  `opening` says so, as in `ReachView`. */
export async function orGivenUp<T>(
  work: Promise<T>,
  opening: ReachView["opening"],
  quiet = TIMES.quiet,
): Promise<{ readonly answer: T } | null> {
  let close = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const givenUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      close = opening(() => {
        resolve(null);
      });
    }, quiet);
  });
  try {
    return await Promise.race([work.then((answer) => ({ answer })), givenUp]);
  } finally {
    clearTimeout(timer);
    close();
  }
}

/** Resolves with true once `answers` does, however long that takes; with false
 *  when the user gives it up. While it is not there, it is tried again behind
 *  the message. */
export async function reachFolder(
  answers: () => Promise<boolean>,
  view: ReachView,
  times: ReachTimes = TIMES,
): Promise<boolean> {
  const { closed } = view;
  const gone = new Promise<"given up">((resolve) => {
    const leave = () => {
      resolve("given up");
    };
    if (closed.aborted) leave();
    else closed.addEventListener("abort", leave, { once: true });
  });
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
    const said = await Promise.race([answers(), givenUp, gone]);
    clearTimeout(timer);
    close();
    if (said === "given up") return false;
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
    const again = await Promise.race([view.away(AbortSignal.any([back.signal, closed])), gone]);
    answered.abort();
    if (again === "given up") return false;
    if (back.signal.aborted) return true;
    if (!again) return false;
  }
}
