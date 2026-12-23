// The reads neighbors ask for, a few at a time for each of them. A read may
// hold a file's bytes in memory until it is sent, and nothing else keeps a
// neighbor from asking for a thousand at once.

const AT_ONCE = 2;
/** A folder's files are told by their first bytes, each asked for. */
const WAITING = 512;

/** Why there is no answer: too many wait already, the neighbor left, or no
 *  more is given to anybody. */
export type Unanswered = "busy" | "left" | "ended";

interface Request {
  /** The connection it came by. */
  readonly peer: string;
  why: Unanswered | null;
  /** Its turn, or the end of its wait. */
  go(): void;
}

interface Line {
  readonly running: Set<Request>;
  waiting: Request[];
}

export class RequestLines {
  readonly #lines = new Map<string, Line>();

  /** Does `work` when `who` has fewer than two others going. What it comes to
   *  is given only while whoever asked by `peer` may still hear it. */
  async take<T>(who: string, peer: string, work: () => Promise<T>): Promise<T | Unanswered> {
    let line = this.#lines.get(who);
    if (!line) this.#lines.set(who, (line = { running: new Set(), waiting: [] }));
    const { running } = line;
    const request: Request = { peer, why: null, go: () => {} };
    const dropped = () => request.why;
    if (running.size < AT_ONCE) running.add(request);
    else if (line.waiting.length >= WAITING) return "busy";
    else {
      const { waiting } = line;
      await new Promise<void>((go) => {
        request.go = go;
        waiting.push(request);
      });
      // Dropped while it waited: it never had a place.
      if (!running.has(request)) return dropped() ?? "ended";
    }
    try {
      const early = dropped(); // in the moment its turn came
      if (early) return early;
      const answer = await work();
      return dropped() ?? answer;
    } finally {
      running.delete(request);
      const next = line.waiting.shift();
      if (next) {
        running.add(next); // in this one's place
        next.go();
      } else if (running.size === 0) this.#lines.delete(who);
    }
  }

  /** Drops what came by a connection that is gone. */
  forget(peer: string): void {
    this.#drop("left", (request) => request.peer === peer);
  }

  /** Drops everything. */
  clear(): void {
    this.#drop("ended", () => true);
  }

  #drop(why: Unanswered, gone: (request: Request) => boolean): void {
    for (const line of this.#lines.values()) {
      for (const request of line.running) if (gone(request)) request.why ??= why;
      const dropped = line.waiting.filter(gone);
      line.waiting = line.waiting.filter((request) => !gone(request));
      for (const request of dropped) {
        request.why = why;
        request.go();
      }
    }
  }
}
