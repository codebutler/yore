// How much of what comes a connection keeps, whichever way it is spoken to.
import { describe, expect, test } from "bun:test";
import { SmbConnectionMux } from "./server-dispatch.ts";
import type { SmbServerBackend } from "./smb2.ts";
import { createDirectSmbEngine } from "./worker-client.ts";

// (No message gets as far as the shares.)
const backend = { serverName: "YORE", workgroup: "WORKGROUP" } as SmbServerBackend;
const door = { passwordOf: () => null, refused: () => Promise.resolve() };

test("a connection is answering until its answer has room", async () => {
  const { mux, hold, letGo } = connection({ directTcp: false });
  expect(mux.isAnswering).toBe(false);
  hold();
  // It asks for a name that is none.
  mux.pushBytes(Uint8Array.of(0x81, 0, 0, 0));
  expect(mux.isAnswering).toBe(true);
  await new Promise((resolve) => setTimeout(resolve));
  expect(mux.isAnswering).toBe(true);
  letGo();
  await new Promise((resolve) => setTimeout(resolve));
  expect(mux.isAnswering).toBe(false);
});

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

test("a visitor who takes no answer is answered no more until they do", async () => {
  const engine = createDirectSmbEngine(backend);
  const seen = { answered: 0, isFull: false };
  let waiting: (() => void)[] | null = [];
  engine.openConn("1", false, {
    send(bytes, taken) {
      seen.answered += bytes.length;
      if (waiting) waiting.push(taken);
      else taken();
    },
    onFull: (now) => {
      seen.isFull = now;
    },
    onFatal: () => {},
  });
  // Each asks for a name that is none, and is told so in five bytes.
  const [most, asks] = [2 * 1024 * 1024, 64 * 1024];
  const chunk = new Uint8Array(4 * asks);
  for (let i = 0; i < chunk.length; i += 4) chunk[i] = 0x81;
  let given = 0;
  for (; !seen.isFull && given < 40; given++) {
    engine.pushConnData("1", chunk);
    await turn();
  }
  expect(seen.isFull).toBe(true);
  expect(seen.answered).toBeGreaterThan(most);
  expect(seen.answered).toBeLessThan(most + 10);

  const held = waiting;
  waiting = null;
  for (const taken of held) taken();
  await turn();
  expect(seen.isFull).toBe(false);
  expect(seen.answered).toBe(given * asks * 5);
  await engine.shutdown();
});

test("one who leaves without having taken the answers keeps nobody waiting", async () => {
  const engine = createDirectSmbEngine(backend);
  let answered = 0;
  engine.openConn("1", false, {
    send: (bytes) => void (answered += bytes.length),
    onFull: () => {},
    onFatal: () => {},
  });
  const chunk = new Uint8Array(1024 * 1024);
  for (let i = 0; i < chunk.length; i += 4) chunk[i] = 0x81;
  for (let i = 0; i < 2; i++) {
    engine.pushConnData("1", chunk);
    await turn();
  }
  const before = answered;
  expect(before).toBeLessThan((2 * chunk.length * 5) / 4);
  await engine.shutdown();
  expect(answered).toBe(before);
});
