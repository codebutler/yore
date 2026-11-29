// How the in-memory network fakes (test-rooms, test-chat, test-session)
// deliver: on a microtask, like a real message's arrival, but counted, so a
// test driver can wait until everything it set off — and everything that
// set off in turn — has been delivered before it settles the program.

/** A microtask queue that knows when it is empty. */
export interface Delivery {
  /** Run `fn` on a microtask. */
  later(this: void, fn: () => void): void;
  /** Resolves once nothing queued with `later` is left to run: true when
   *  something was. */
  drain(this: void): Promise<boolean>;
  /** How many deliveries were ever queued: a settle that sees it move
   *  knows the network is still talking. */
  count(this: void): number;
}

export function createDelivery(): Delivery {
  let pending = 0;
  let queued = 0;
  let waiters: ((had: boolean) => void)[] = [];
  return {
    later(fn) {
      pending += 1;
      queued += 1;
      queueMicrotask(() => {
        try {
          fn();
        } finally {
          pending -= 1;
          if (pending === 0) {
            const done = waiters;
            waiters = [];
            for (const resolve of done) resolve(true);
          }
        }
      });
    },
    count: () => queued,
    drain: () =>
      pending === 0
        ? Promise.resolve(false)
        : new Promise<boolean>((resolve) => waiters.push(resolve)),
  };
}

/** A stable 64-hex public key for someone a test brings in by name. */
export function fakePubkey(name: string): string {
  let out = "";
  let h = 0x811c9dc5;
  for (let round = 0; out.length < 64; round++) {
    for (const ch of `${String(round)}:${name}`)
      h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    out += h.toString(16).padStart(8, "0");
  }
  return out.slice(0, 64);
}
