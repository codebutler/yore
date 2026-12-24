// How much of what comes a connection keeps, whichever way it is spoken to.
import { describe, expect, test } from "bun:test";
import { SmbConnectionMux } from "./server-dispatch.ts";
import type { SmbServerBackend } from "./smb2.ts";

// (No message gets as far as the shares.)
const backend = { serverName: "YORE", workgroup: "WORKGROUP" } as SmbServerBackend;
const door = { passwordOf: () => null, refused: () => Promise.resolve() };

/** A connection, and what is seen of it from outside. */
function connection(options: { directTcp: boolean; door?: typeof door }) {
  const seen = { looked: 0, fatal: 0, full: [] as boolean[] };
  let room: Promise<void> | undefined;
  let letGo = () => {};
  const mux = new SmbConnectionMux({
    ...options,
    backend,
    connId: "1",
    send: () => {},
    sent: () => {
      seen.looked++;
      return room;
    },
    onFull: (isFull) => void seen.full.push(isFull),
    onFatal: () => void seen.fatal++,
  });
  return {
    mux,
    seen,
    isFull: () => seen.full.at(-1) ?? false,
    hold: () => {
      room = new Promise((resolve) => {
        letGo = resolve;
      });
    },
    letGo: () => {
      letGo();
      room = undefined;
    },
  };
}
const turn = () => new Promise((next) => setTimeout(next));

describe.each([
  ["machines", { directTcp: true }, 1024 * 1024],
  ["old Windows", { directTcp: false }, 1024 * 1024],
])("for %s", (_name, options, most) => {
  test("what waits is bounded, and all of it is looked at in the end", async () => {
    const { mux, seen, isFull, hold, letGo } = connection(options);
    hold();
    // The smallest messages there are: none has anything in it.
    const chunk = new Uint8Array(16 * 1024);
    if (!options.directTcp) for (let i = 0; i < chunk.length; i += 4) chunk[i] = 0x85;
    const all = (most * 1.5) / chunk.length;
    let given = 0;
    const give = () => {
      for (; given < all && !isFull(); given++) mux.pushBytes(chunk);
    };
    give();
    expect(given * chunk.length).toBeLessThanOrEqual(most + 2 * chunk.length);
    await turn();
    expect(seen.looked).toBe(1);

    letGo();
    for (let i = 0; i < 1000 && given < all; i++) {
      await turn();
      give();
    }
    await turn();
    expect(given).toBe(all);
    expect(seen.looked).toBe((all * chunk.length) / 4);
    expect(isFull()).toBe(false);
    expect(seen.fatal).toBe(0);
  });

  test("the longest message comes in, also in small pieces", async () => {
    const { mux, seen, isFull } = connection(options);
    const length = options.directTcp ? most : 0x1ffff;
    const message = new Uint8Array(4 + length);
    message.set([0, length >> 16, length >> 8, length]);
    for (let at = 0; at < message.length; at += 1000) {
      expect(isFull()).toBe(false);
      mux.pushBytes(message.subarray(at, at + 1000));
    }
    await turn();
    expect(seen).toMatchObject({ looked: 1, fatal: 0 });
    expect(isFull()).toBe(false);
  });
});

describe("of a stranger", () => {
  const options = { directTcp: true, door };

  test("little waits, and one who says nothing is hung up on", async () => {
    const { mux, seen, isFull, hold, letGo } = connection(options);
    hold();
    // It begins as SMB, whatever comes of it.
    mux.pushBytes(Uint8Array.from([0, 0, 0, 4, 0xfe, 0x53, 0x4d, 0x42]));
    let given = 0;
    for (; !isFull(); given += 4096) mux.pushBytes(new Uint8Array(4096));
    expect(given).toBeLessThanOrEqual(72 * 1024);
    letGo();
    await turn();
    expect(seen.looked).toBeLessThanOrEqual(2);
    expect(seen.fatal).toBe(1);
    expect(isFull()).toBe(false);
  });

  test("a message that is too long ends it once", async () => {
    const { mux, seen, isFull } = connection(options);
    mux.pushBytes(Uint8Array.from([0, 255, 255, 255]));
    mux.pushBytes(new Uint8Array(100 * 1024));
    await turn();
    expect(seen).toMatchObject({ looked: 0, fatal: 1 });
    expect(isFull()).toBe(false);
  });
});

test("the end lets go of what waits", async () => {
  const { mux, seen, isFull, hold, letGo } = connection({ directTcp: true });
  hold();
  while (!isFull()) mux.pushBytes(new Uint8Array(64 * 1024));
  const closed = mux.close();
  letGo();
  await closed;
  expect(seen.looked).toBe(1);
  expect(isFull()).toBe(false);
});
