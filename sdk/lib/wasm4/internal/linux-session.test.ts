import { expect, test } from "bun:test";
import { nativeStateKinds, readNativeState, writeNativeState } from "./linux-session.ts";

test("a state is the same to Wasmtime's console and a browser's", () => {
  const state = {
    memory: new Uint8Array(65536).fill(7),
    globals: { a: "-5", b: "-9007199254740993", c: "0.5", d: "0.1", late: "3" },
    disk: Uint8Array.of(1, 2, 3),
  };
  const kinds = new Map([
    ["a", 0],
    ["b", 1],
    ["c", 2],
    ["d", 3],
  ]);
  const bytes = writeNativeState(state, kinds);
  expect(nativeStateKinds(bytes)).toEqual(kinds);
  const { late: _, ...known } = state.globals;
  expect(readNativeState(bytes)).toEqual({ ...state, globals: known });
});

test("a state of another size is refused", () => {
  expect(() =>
    writeNativeState(
      { memory: new Uint8Array(1), globals: {}, disk: new Uint8Array() },
      new Map(),
    ),
  ).toThrow("Invalid");
});
