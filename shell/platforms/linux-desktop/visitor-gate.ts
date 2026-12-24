// When someone who looks at this desktop from another computer may see it and
// use it. The rules are here and nowhere else; whoever shows the desktop or
// takes a visitor's input asks here each time.
//
// Locked, with a saver on, or with another session on the screens, a visit is
// over: nobody unlocks this computer from afar, or uses it where whoever is
// here cannot see that. While the desktop asks for a password the visit waits,
// and only whoever sits here sees the question and answers it. A visitor may
// have it taken away unanswered, or nobody could use the desktop from afar
// after a program asked for one.

/** `yes`; `waits`, for a question that is not theirs to see; `no`, over. */
export type Visiting = "yes" | "waits" | "no";

export interface VisitorGate {
  visiting(): Visiting;
  /** Keeps visitors from what shows now, until it is let go. `cancel` takes it
   *  away as the user would, unanswered. Letting go may say when it is off the
   *  screen: a visit goes on then, not after the longest it could take. */
  keepPrivate(cancel?: () => void): (gone?: Promise<unknown>) => void;
  /** What the visit waits for, by a number no other has, when all of it can
   *  be taken away; null when it cannot. */
  waitsFor(): number | null;
  /** Takes that away; false when it is not there any more. */
  cancel(question: number): boolean;
  /** What `away` says may have changed. */
  changed(): void;
  onChange(listener: (visiting: Visiting) => void): () => void;
}

/** A closed dialog still shows while it leaves, with what was typed in it: by
 *  the longest of the window effects, which may wait a second to begin. */
export const LEAVING_MS = 3000;

/** Hears that it changed. One that fails keeps it from no other. */
function createListeners() {
  const listeners = new Set<(visiting: Visiting) => void>();
  return {
    tell(now: Visiting) {
      for (const listener of Array.from(listeners))
        try {
          listener(now);
        } catch (error) {
          console.error("[linux-desktop] a visit was not told of a change:", error);
        }
    },
    onChange(listener: (visiting: Visiting) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createVisitorGate(options: {
  /** Whether the screen is locked, a saver covers it, or another session
   *  has it. */
  away(): boolean;
}): VisitorGate {
  const listeners = createListeners();
  /** What shows, and what takes it away. */
  const showing = new Set<{ readonly cancel: (() => void) | undefined }>();
  let leaving = 0;
  let number = 0;
  const visiting = (): Visiting =>
    options.away() ? "no" : showing.size || leaving ? "waits" : "yes";
  const waitsFor = () =>
    visiting() === "waits" && showing.size && [...showing].every(({ cancel }) => cancel)
      ? number
      : null;
  let told = visiting();
  let toldOf = waitsFor();
  const changed = () => {
    const now = visiting();
    const of = waitsFor();
    if (now === told && of === toldOf) return;
    told = now;
    toldOf = of;
    listeners.tell(now);
  };
  return {
    visiting,
    changed,
    waitsFor,
    cancel(question) {
      if (question !== waitsFor()) return false;
      for (const { cancel } of Array.from(showing)) cancel?.();
      return true;
    },
    keepPrivate(cancel) {
      const shown = { cancel };
      showing.add(shown);
      number++;
      changed();
      return (gone) => {
        if (!showing.delete(shown)) return;
        number++;
        leaving++;
        changed();
        let left = false;
        const leave = () => {
          if (left) return;
          left = true;
          clearTimeout(limit);
          leaving--;
          changed();
        };
        const limit = setTimeout(leave, LEAVING_MS);
        void gone?.then(leave, leave);
      };
    },
    onChange: (listener) => listeners.onChange(listener),
  };
}

/** The gate of a program that uses the desktop: the visitors', and it is shut
 *  while the desktop has the screens off. A person who looks from elsewhere
 *  lights them by what they do; what a program does is no sign of anybody, and
 *  nobody would see it. `changed` is for what `isDark` says; it lives as long as
 *  the visitors' does. */
export function createProgramGate(
  gate: Pick<VisitorGate, "visiting" | "onChange" | "keepPrivate">,
  isDark: () => boolean,
): Pick<VisitorGate, "visiting" | "onChange" | "keepPrivate" | "changed"> {
  const listeners = createListeners();
  const visiting = (): Visiting => (isDark() ? "no" : gate.visiting());
  let told = visiting();
  const changed = () => {
    const now = visiting();
    if (now === told) return;
    told = now;
    listeners.tell(now);
  };
  gate.onChange(changed);
  return {
    visiting,
    changed,
    onChange: (listener) => listeners.onChange(listener),
    keepPrivate: (cancel) => gate.keepPrivate(cancel),
  };
}
