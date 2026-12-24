// Asks about many places at once, and goes on without those that do not
// answer. A file server that is gone, or a stopped program that gives a
// folder's files, keeps whoever asks waiting for as long as it likes, and
// nothing ends that wait: each question holds a thread. So nobody waits long
// for such a place, and it is not asked again while it still owes an answer.

/** How long nothing may answer, once something has, before the rest is late. */
const QUIET_MS = 500;
/** The same while nothing has answered: a disk may have to start first. */
const FIRST_MS = 3000;
/** The quiet is counted in steps, each a turn in which answers are heard: a
 *  thread that was busy itself has not waited. */
const STEPS = 5;
/** A late answer is given out for as many times as long as it took, within
 *  these bounds: who is told of it asks again, and is not to wait again. */
const KEPT_TIMES = 4;
const KEPT_LEAST_MS = 2000;
const KEPT_MOST_MS = 30_000;

export interface Question<T> {
  /** What is asked about: one place, one question. */
  readonly key: string;
  /** Never rejects. */
  readonly ask: () => Promise<T>;
}

export type Answer<T> =
  | { readonly value: T }
  /** None yet. Settles once there is one, which the next to ask then has. */
  | { readonly late: Promise<void> };

export interface LateAnswers<T> {
  /** The answers to `questions`, in their order. */
  ask(questions: readonly Question<T>[]): Promise<Answer<T>[]>;
}

export function createLateAnswers<T>({ quiet = QUIET_MS, first = FIRST_MS } = {}): LateAnswers<T> {
  const owed = new Map<string, Promise<void>>();
  const kept = new Map<string, { readonly value: T; readonly until: number }>();

  function owe(key: string, answer: Promise<T>, since: number): Promise<void> {
    const late = answer.then((value) => {
      owed.delete(key);
      const now = performance.now();
      const long = Math.min(KEPT_MOST_MS, Math.max(KEPT_LEAST_MS, (now - since) * KEPT_TIMES));
      kept.set(key, { value, until: now + long });
    });
    owed.set(key, late);
    return late;
  }

  return {
    ask(questions) {
      const since = performance.now();
      for (const [key, { until }] of kept) if (until <= since) kept.delete(key);
      const answers = new Map<number, Answer<T>>();
      const open = new Map<number, Promise<T>>();
      questions.forEach(({ key, ask }, index) => {
        const had = kept.get(key);
        const late = owed.get(key);
        if (had) answers.set(index, { value: had.value });
        else if (late) answers.set(index, { late });
        else open.set(index, ask());
      });
      return new Promise((done) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let steps = 0;
        let hasHeard = false;
        const finish = () => {
          clearTimeout(timer);
          done(
            questions.map(({ key }, index) => {
              const answer = answers.get(index);
              if (answer) return answer;
              const asked = open.get(index);
              if (!asked) throw new Error(`${key} was not asked`);
              return { late: owed.get(key) ?? owe(key, asked, since) };
            }),
          );
        };
        const step = () => {
          if (++steps > STEPS) finish();
          else timer = setTimeout(step, (hasHeard ? quiet : first) / STEPS);
        };
        let left = open.size;
        for (const [index, asked] of open)
          void asked.then((value) => {
            answers.set(index, { value });
            steps = 0;
            if (--left === 0) finish();
            else if (!hasHeard) {
              hasHeard = true;
              clearTimeout(timer);
              step();
            }
          });
        if (left === 0) finish();
        else step();
      });
    },
  };
}
