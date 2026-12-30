// How long a closed connection waits for an end that takes nothing, on a clock
// of the test's own, for both adapters and for those who close by themselves.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { writeHttpResponse } from "../../web/internal/proxy-http.ts";
import { adaptByteStream, type HostSocket } from "./host-socket.ts";
import { closeSending } from "./last-writes.ts";
import { acceptTls13Connection } from "./proxy/tls13.ts";
import { connSurface } from "./services.ts";
import { handleSocks5Connection } from "./socks5.ts";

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
    /** The other end sends something. */
    say(...bytes: number[]) {
      input.enqueue(Uint8Array.from(bytes));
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

/** Those who say something and close, over a connection of their own. */
const CLOSERS: Record<string, (duplex: ReturnType<typeof makeDuplex>) => Promise<unknown>> = {
  "the web server": (duplex) =>
    writeHttpResponse(duplex, { status: 200, body: new Uint8Array(LENGTH) }),
  "one that has nothing to say": closeSending,
  "the SOCKS proxy, refusing": (duplex) => {
    // It knows no way to log on
    duplex.say(5, 1, 2);
    return handleSocks5Connection(duplex, () => Promise.reject(new Error("not asked")));
  },
  "TLS, refusing": (duplex) => {
    duplex.say(...new TextEncoder().encode("GET / HTTP/1.1"));
    return acceptTls13Connection(duplex, { selectCertificate: () => Promise.resolve(null) });
  },
};

describe("a client that takes nothing is given up after ten minutes", () => {
  for (const [name, close] of Object.entries(CLOSERS))
    test(name, async () => {
      const duplex = makeDuplex();
      close(duplex).catch(() => {});
      await pass(10 * MINUTE - 1);
      expect(duplex.seen.aborted).toBe(0);
      await pass(1);
      expect(duplex.seen).toEqual({ taken: 0, aborted: 1 });
    });

  test("one that reads a page slowly gets all of it", async () => {
    const duplex = makeDuplex();
    const page = { served: false };
    void writeHttpResponse(duplex, { status: 200, body: new Uint8Array(LENGTH) }).then(() => {
      page.served = true;
    });
    for (let i = 0; i < 20 && !page.served; i++) {
      await pass(9 * MINUTE);
      duplex.take();
    }
    await settle();
    expect(page.served).toBe(true);
    expect(duplex.seen.taken).toBeGreaterThan(LENGTH);
    expect(duplex.seen.aborted).toBe(0);
  });

  test("one that is done sending, and whose answer does not come", async () => {
    const duplex = makeDuplex();
    const upstream = { ended: 0, closed: 0 };
    const other: HostSocket = {
      onData: null,
      onClose: null,
      send() {},
      end: () => void upstream.ended++,
      close: () => void upstream.closed++,
    };
    void handleSocks5Connection(duplex, () => Promise.resolve(other));
    duplex.say(5, 1, 0);
    await settle();
    duplex.take();
    duplex.say(5, 1, 0, 1, 10, 0, 2, 1, 0, 80);
    await settle();
    duplex.take();
    duplex.end();

    await pass(10 * MINUTE - 1);
    expect(upstream).toEqual({ ended: 1, closed: 0 });
    await pass(1);
    expect(upstream).toEqual({ ended: 1, closed: 1 });
    expect(duplex.seen.aborted).toBe(1);
  });

  test("not one whose last words are still going out: the answer comes after them", async () => {
    const client = makeDuplex();
    const server = makeDuplex();
    void handleSocks5Connection(client, () => Promise.resolve(adaptByteStream(server)));
    client.say(5, 1, 0);
    await settle();
    client.take();
    client.say(5, 1, 0, 1, 10, 0, 2, 1, 0, 80);
    await settle();
    client.take();
    await settle();
    const { taken } = client.seen;
    client.say(...new Uint8Array(LENGTH));
    client.end();

    for (let i = 0; i < 10 && server.seen.taken < LENGTH; i++) {
      await pass(9 * MINUTE);
      server.take();
    }
    await pass(9 * MINUTE);
    expect(server.seen).toEqual({ taken: LENGTH, aborted: 0 });
    server.say(1, 2, 3);
    await settle();
    client.take();
    expect(client.seen).toEqual({ taken: taken + 3, aborted: 0 });
  });
});
