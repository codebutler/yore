// The answers one connection waits to send. They go out in small pieces, one
// after the other, so that it shows when a visitor takes some of a long one.

/** How long answers may wait with nothing of them taken. */
export const UNTAKEN_LIMIT_MS = 2 * 60_000;

/** The most that goes out at once. */
export const PIECE_BYTES = 16 * 1024;

interface Answer {
  readonly bytes: Uint8Array;
  readonly taken: () => void;
  /** How much of it has been handed on. */
  given: number;
  next: Answer | null;
}

/**
 * What a visitor has still to take. A visitor who takes nothing of it for
 * `UNTAKEN_LIMIT_MS` is given up: a connection whose other side is gone does
 * not always say so. The time starts again with each piece that goes out, and
 * does not run while nothing waits.
 */
export class OutgoingAnswers {
  readonly #write: (piece: Uint8Array, taken: () => void) => void;
  readonly #onGivenUp: () => void;
  #first: Answer | null = null;
  #last: Answer | null = null;
  #limit: ReturnType<typeof setTimeout> | null = null;
  #isOver = false;

  constructor(opts: {
    /** Sends a piece, and says when it has gone out. */
    readonly write: (piece: Uint8Array, taken: () => void) => void;
    readonly onGivenUp: () => void;
  }) {
    this.#write = opts.write;
    this.#onGivenUp = opts.onGivenUp;
  }

  /** Whether some of an answer is still to go out. */
  get isWaiting(): boolean {
    return this.#first !== null;
  }

  /** `taken` hears when all of it has gone out; never, when the end comes first. */
  send(bytes: Uint8Array, taken: () => void): void {
    if (this.#isOver) return;
    const answer: Answer = { bytes, taken, given: 0, next: null };
    if (this.#last) {
      this.#last.next = answer;
      this.#last = answer;
      return;
    }
    this.#first = this.#last = answer;
    this.#sendPiece(answer);
  }

  /** Hands on all that waits at once, for a connection that is to close when it
   *  has gone out. */
  finish(): void {
    for (let answer = this.#first; answer; answer = answer.next) {
      if (answer.given < answer.bytes.length) {
        this.#write(answer.bytes.subarray(answer.given), () => {});
      }
    }
    this.end();
  }

  /** Lets go of all that waits. */
  end(): void {
    this.#isOver = true;
    this.#first = this.#last = null;
    this.#stopLimit();
  }

  #sendPiece(answer: Answer): void {
    this.#stopLimit();
    this.#limit = setTimeout(() => {
      this.end();
      this.#onGivenUp();
    }, UNTAKEN_LIMIT_MS);
    const piece = answer.bytes.subarray(answer.given, answer.given + PIECE_BYTES);
    answer.given += piece.length;
    this.#write(piece, () => {
      if (!this.#isOver) this.#goOn(answer);
    });
  }

  /** A piece of `answer` has gone out. */
  #goOn(answer: Answer): void {
    if (answer.given < answer.bytes.length) {
      this.#sendPiece(answer);
      return;
    }
    this.#first = answer.next;
    if (!this.#first) {
      this.#last = null;
      this.#stopLimit();
    }
    const next = this.#first;
    answer.taken();
    // `taken` may have ended it.
    if (next && this.#first === next) this.#sendPiece(next);
  }

  #stopLimit(): void {
    if (this.#limit !== null) clearTimeout(this.#limit);
    this.#limit = null;
  }
}
