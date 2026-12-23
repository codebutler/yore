import { expect, test } from "bun:test";
import { createMessageReader, engineTrouble } from "./process.ts";

test("messages are read whole, however they are cut", () => {
  const message = (kind: number, body: readonly number[]) => [
    ...new Uint8Array(Uint32Array.of(kind, body.length).buffer),
    ...body,
  ];
  const stream = Uint8Array.from([
    ...message(1, []),
    ...message(100, [1, 2, 3]),
    ...message(2, [9]),
  ]);
  for (const size of [1, 2, 7, 11, stream.length]) {
    const heard: [number, number[]][] = [];
    const read = createMessageReader((kind, bytes) => heard.push([kind, [...bytes]]));
    for (let at = 0; at < stream.length; at += size) read(stream.subarray(at, at + size));
    expect(heard).toEqual([
      [1, []],
      [100, [1, 2, 3]],
      [2, [9]],
    ]);
  }
});

test("an engine that says more than there is memory for is not heard out", () => {
  const read = createMessageReader(() => {});
  expect(() => {
    read(new Uint8Array(Uint32Array.of(1, 0xffffffff).buffer));
  }).toThrow();
});

test("an engine that ends is named, with the last it said", () => {
  const end = { said: "", code: null, signal: "SIGSEGV" };
  expect(engineTrouble("Snes9x", end, [])).toBe("Snes9x crashed (SIGSEGV)");
  expect(engineTrouble("Snes9x", end, ["a", "out of tiles"])).toBe(
    "Snes9x crashed (SIGSEGV): out of tiles",
  );
  expect(engineTrouble("Snes9x", { said: "", code: 3, signal: null }, [])).toBe(
    "Snes9x ended by itself (3)",
  );
  expect(engineTrouble("Snes9x", { ...end, said: "no such game" }, ["a"])).toBe("no such game");
});
