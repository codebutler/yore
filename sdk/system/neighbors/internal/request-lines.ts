// The reads neighbors ask for, a few at a time for each of them. A read may
// hold a file's bytes in memory until it is sent, and nothing else keeps a
// neighbor from asking for a thousand at once.

const AT_ONCE = 2;
/** A folder's files are told by their first bytes, each asked for. */
const WAITING = 512;

interface Line {
  running: number;
  waiting: (() => void)[];
}

export class RequestLines {
  readonly #lines = new Map<string, Line>();

  /** Does `work` when `who` has fewer than two others going; null when too
   *  many wait already. */
  async take<T>(who: string, work: () => Promise<T>): Promise<T | null> {
    let line = this.#lines.get(who);
    if (!line) this.#lines.set(who, (line = { running: 0, waiting: [] }));
    const { waiting } = line;
    if (line.running < AT_ONCE) line.running++;
    else if (waiting.length >= WAITING) return null;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next)
        next(); // in this one's place
      else if (--line.running === 0) this.#lines.delete(who);
    }
  }
}
