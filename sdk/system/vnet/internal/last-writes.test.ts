// How long a closed connection waits for an end that takes nothing, on a clock
// of the test's own, for both adapters.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { adaptByteStream } from "./host-socket.ts";
import { connSurface } from "./services.ts";

const MINUTE = 60_000;
const LENGTH = 10_000;

/** A connection whose other end takes a write only when `take` says so. */
function makeDuplex() {
  const seen = { taken: 0, aborted: 0 };
  let taking: (() => void) | null = null;
  let input!: ReadableStreamDefaultController<Uint8Array>;
  return {
    seen,
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        input = controller;
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write: (bytes) =>
        new Promise<void>((resolve) => {
          taking = () => {
            seen.taken += bytes.length;
            resolve();
          };
        }),
    }),
    close() {},
    abort() {
      seen.aborted++;
    },
    take() {
      const now = taking;
      taking = null;
      now?.();
    },
    /** The other end is done sending. */
    end() {
      input.close();
    },
  };
}

const ADAPTERS: Record<
  string,
  (duplex: ReturnType<typeof makeDuplex>) => { send(bytes: Uint8Array): void; close(): void }
> = {
  "a program's socket": (duplex) => adaptByteStream(duplex),
  "a service": (duplex) => {
    const surface = connSurface(duplex);
    return {
      send: (bytes) => {
        surface.write(bytes);
      },
      close: () => {
        surface.close();
      },
    };
  },
};

/** Lets everything run that waits for nothing but a promise. */
async function settle() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

async function pass(ms: number) {
  await settle();
  jest.advanceTimersByTime(ms);
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

for (const [name, adapt] of Object.entries(ADAPTERS)) {
  describe(name, () => {
    for (const [ends, first] of [
      ["it closed", "this end"],
      ["the other end was done sending", "the other end"],
    ] as const) {
      test(`waits for an end that pauses, after ${ends}`, async () => {
        const duplex = makeDuplex();
        const socket = adapt(duplex);
        socket.send(new Uint8Array(LENGTH));
        if (first === "this end") socket.close();
        else duplex.end();

        // Some of it now and then, with nine minutes between
        for (let i = 0; i < 10 && duplex.seen.taken < LENGTH; i++) {
          await pass(9 * MINUTE);
          duplex.take();
        }
        await pass(9 * MINUTE);
        expect(duplex.seen).toEqual({ taken: LENGTH, aborted: 0 });
      });

      test(`gives an end up that takes nothing for ten minutes, after ${ends}`, async () => {
        const duplex = makeDuplex();
        const socket = adapt(duplex);
        socket.send(new Uint8Array(LENGTH));
        if (first === "this end") socket.close();
        else duplex.end();

        await pass(10 * MINUTE - 1);
        expect(duplex.seen.aborted).toBe(0);
        await pass(1);
        expect(duplex.seen).toEqual({ taken: 0, aborted: 1 });
      });
    }
  });
}
