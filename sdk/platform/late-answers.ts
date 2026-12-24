// Asks about many places at once, and goes on without those that do not
// answer. A file server that is gone, or a stopped program that gives a
// folder's files, keeps whoever asks waiting for as long as it likes, and
// nothing ends that wait: each question holds a thread. So a place that owes
// its answer is not asked again before it gave it.

/** How long nothing may answer, once something has, before the rest is late. */
const QUIET_MS = 500;
/** The same while nothing has answered: a disk may have to start first. */
const FIRST_MS = 3000;
/** The quiet is counted in steps, each a turn in which answers are heard: a
 *  thread that was busy itself has not waited. */
const STEPS = 5;

export interface Question<T> {
  /** What is asked about: one place, one question. */
  readonly key: string;
  /** Never rejects. */
  readonly ask: () => Promise<T>;
}

export interface LateAnswers<T> {
  /** The answers to `questions`, in their order: of a place that is late the
   *  one it gave late before, or null when there is none yet. */
  ask(questions: readonly Question<T>[]): Promise<({ readonly value: T } | null)[]>;
  /** The same for who needs every answer, and as things are now: waits for
   *  them, for as long as it takes. */
  wait(questions: readonly Question<T>[]): Promise<T[]>;
  /** What was answered of the places `isMeant` says holds no more: they
   *  changed. */
  forget(isMeant: (key: string) => boolean): void;
}

export interface LateAnswersOptions<T> {
  /** Called when a place gave another answer than was given out for it: who
   *  asks again has it. A place that is always late and always says the same
   *  is told of once. */
  readonly tell?: (key: string) => void;
  /** Whether two answers say the same. */
  readonly isSame?: (a: T, b: T) => boolean;
  readonly quiet?: number;
  readonly first?: number;
}

interface Owed {
  readonly settled: Promise<void>;
  /** Somebody went on without it. */
  isMissed: boolean;
  /** The place changed since it was asked. */
  isOld: boolean;
}

export function createLateAnswers<T>({
  tell = () => {},
  isSame = Object.is,
  quiet = QUIET_MS,
  first = FIRST_MS,
}: LateAnswersOptions<T> = {}): LateAnswers<T> {
  const owed = new Map<string, Owed>();
  /** What places answered late. */
  const known = new Map<string, { readonly value: T }>();

  function owe(key: string, answer: Promise<T>): Owed {
    const owing: Owed = {
      settled: answer.then((value) => {
        owed.delete(key);
        const had = known.get(key);
        if (!owing.isOld) known.set(key, { value });
        if (owing.isMissed && (owing.isOld || !had || !isSame(had.value, value))) tell(key);
      }),
      isMissed: false,
      isOld: false,
    };
    owed.set(key, owing);
    return owing;
  }

  return {
    ask(questions) {
      const answers = new Map<number, { readonly value: T }>();
      const open = new Map<number, Promise<T>>();
      /** How many of these nothing is known of. */
      let unknown = 0;
      questions.forEach(({ key, ask }, index) => {
        if (owed.has(key)) return;
        open.set(index, ask());
        if (!known.has(key)) unknown++;
      });
      return new Promise((done) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let steps = 0;
        let hasHeard = false;
        let isDone = false;
        let left = open.size;
        const finish = () => {
          isDone = true;
          clearTimeout(timer);
          done(
            questions.map(({ key }, index) => {
              const answer = answers.get(index);
              if (answer) {
                if (!owed.has(key)) known.delete(key);
                return answer;
              }
              const asked = open.get(index);
              const owing = owed.get(key) ?? (asked && owe(key, asked));
              if (owing) owing.isMissed = true;
              return known.get(key) ?? null;
            }),
          );
        };
        const step = () => {
          // Those of which something is known hold up nobody.
          if (++steps > (unknown ? STEPS : 1)) finish();
          else timer = setTimeout(step, (hasHeard || !unknown ? quiet : first) / STEPS);
        };
        for (const [index, asked] of open) {
          const isUnknown = !known.has(questions[index]?.key ?? "");
          void asked.then((value) => {
            if (isDone) return;
            answers.set(index, { value });
            if (isUnknown) unknown--;
            if (--left === 0) finish();
            else if (isUnknown) {
              steps = 0;
              if (hasHeard && unknown) return;
              hasHeard = true;
              clearTimeout(timer);
              step();
            }
          });
        }
        if (left === 0) finish();
        else step();
      });
    },

    async wait(questions) {
      const open = new Map<string, Promise<T>>();
      const timer = setInterval(() => {
        for (const [key, asked] of open) if (!owed.has(key)) owe(key, asked);
      }, first);
      try {
        return await Promise.all(
          questions.map(async ({ key, ask }) => {
            // What it owes it was asked before: things may have changed since.
            for (let late = owed.get(key); late; late = owed.get(key)) await late.settled;
            const asked = ask();
            open.set(key, asked);
            const value = await asked;
            open.delete(key);
            return value;
          }),
        );
      } finally {
        clearInterval(timer);
      }
    },

    forget(isMeant) {
      for (const key of known.keys()) if (isMeant(key)) known.delete(key);
      for (const [key, owing] of owed) if (isMeant(key)) owing.isOld = true;
    },
  };
}
