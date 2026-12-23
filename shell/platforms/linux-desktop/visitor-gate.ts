// When someone who looks at this desktop from another computer may see it and
// use it. The rules are here and nowhere else; whoever shows the desktop or
// takes a visitor's input asks here each time.
//
// Locked, with a saver on, or with another session on the screens, a visit is
// over: nobody unlocks this computer from afar, or uses it where whoever is
// here cannot see that. While the desktop asks for a password the visit waits,
// and only whoever sits here sees the question and answers it.

/** `yes`; `waits`, for a question that is not theirs to see; `no`, over. */
export type Visiting = "yes" | "waits" | "no";

export interface VisitorGate {
  visiting(): Visiting;
  /** Keeps visitors from what shows now, until it is let go. */
  keepPrivate(): () => void;
  /** What `away` says may have changed. */
  changed(): void;
  onChange(listener: (visiting: Visiting) => void): () => void;
}

/** A closed dialog still shows while it leaves, by the longest of the window
 *  effects, with what was typed in it. */
const LEAVING_MS = 2000;

export function createVisitorGate(options: {
  /** Whether the screen is locked, a saver covers it, or another session
   *  has it. */
  away(): boolean;
}): VisitorGate {
  const listeners = new Set<(visiting: Visiting) => void>();
  let questions = 0;
  const visiting = (): Visiting => (options.away() ? "no" : questions ? "waits" : "yes");
  let told = visiting();
  const changed = () => {
    const now = visiting();
    if (now === told) return;
    told = now;
    for (const listener of Array.from(listeners))
      try {
        listener(now);
      } catch (error) {
        console.error("[linux-desktop] a visit was not told of a change:", error);
      }
  };
  return {
    visiting,
    changed,
    keepPrivate() {
      questions++;
      changed();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        setTimeout(() => {
          questions--;
          changed();
        }, LEAVING_MS);
      };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
