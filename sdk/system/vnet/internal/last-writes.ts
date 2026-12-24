// What one end of a connection wrote still goes out after that end has closed,
// for as long as the other end takes some of it. One that takes nothing for a
// while is not waited for: the stack has room for a limited number of
// connections, and would keep this one.

/** How long the other end of a closed connection may take nothing of it. */
export const LAST_WRITES_MS = 30_000;
/** Written at a time, so that a long answer is seen to move. */
const WRITE_BYTES = 16_384;

export class LastWrites {
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #giveUp: () => void;
  readonly #ms: number;
  #leaving: ReturnType<typeof setTimeout> | undefined;

  /** `giveUp` breaks the connection off, or does nothing if it is over. */
  constructor(
    writer: WritableStreamDefaultWriter<Uint8Array>,
    giveUp: () => void,
    ms = LAST_WRITES_MS,
  ) {
    this.#writer = writer;
    this.#giveUp = giveUp;
    this.#ms = ms;
  }

  /** Resolves once the stack has all of `bytes`; rejects when it cannot. */
  async write(bytes: Uint8Array): Promise<void> {
    const pieces: Promise<void>[] = [];
    for (let at = 0; at < bytes.length; at += WRITE_BYTES) {
      pieces.push(
        this.#writer.write(bytes.subarray(at, at + WRITE_BYTES)).then(() => {
          if (this.#leaving) this.wait();
        }),
      );
    }
    await Promise.all(pieces);
  }

  /** This end has closed: from now on the other end has to take something. */
  wait(): void {
    clearTimeout(this.#leaving);
    this.#leaving = setTimeout(this.#giveUp, this.#ms);
  }
}
