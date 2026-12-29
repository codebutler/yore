// What one end of a connection wrote still goes out after that end has closed,
// for as long as the other end takes some of it. One that takes nothing for a
// while is not waited for: the stack has room for a limited number of
// connections, and would keep this one.

/** How long the other end of a closed connection may take nothing of it. Long
 *  enough for somebody who pauses a player or a pager. An end that is gone does
 *  not take this long: the stack itself gives up sending to it. */
export const LAST_WRITES_MS = 10 * 60_000;
/** Written at a time, so that an answer is seen to move also when it is read
 *  slowly. What the stack holds at the end (5,840 bytes) has to go in one such
 *  time, so no other end is given up that takes 6 KB in it. */
const WRITE_BYTES = 4096;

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
