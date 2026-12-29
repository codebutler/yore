import { afterEach, expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage } from "../storage-host.ts";
import {
  installOutputDamageDebug,
  outputDamageDebug,
  pictureDelta,
  resetOutputDamageDebug,
} from "./output-damage-debug.ts";

afterEach(() => {
  resetOutputDamageDebug();
});

/** Storage whose reads throw while `failing.on` (a denied or broken store). */
function storage(values: Record<string, string>, failing: { on: boolean }): KeyValueStorage {
  return {
    get: (key) => {
      if (failing.on) throw new Error("storage denied");
      return values[key] ?? null;
    },
    set: () => {},
    delete: () => {},
    clear: () => {},
    entries: () => [],
  };
}

test("a storage read that throws is retried at a later frame, not latched off", () => {
  const failing = { on: true };
  const unbind = bindStorageHost({
    local: storage({ "yore.skia.outputDamageVerify": "1" }, failing),
    session: storage({}, { on: false }),
    onLocalChange: () => () => {},
  });
  try {
    installOutputDamageDebug();
    expect(outputDamageDebug().verify).toBe(false);
    failing.on = false;
    installOutputDamageDebug();
    expect(outputDamageDebug().verify).toBe(true);
    // Read once it succeeds.
    failing.on = true;
    installOutputDamageDebug();
    expect(outputDamageDebug().verify).toBe(true);
  } finally {
    unbind();
  }
});

test("a clip may change the edge of a shape, and nothing where the picture is flat", () => {
  // Grey pixels, five across: dark on the left, an edge at 120, light after it.
  const picture = (rows: readonly (readonly number[])[]) =>
    Uint8Array.from(rows.flat().flatMap((grey) => [grey, grey, grey, 255]));
  const row = [20, 20, 120, 220, 220];
  const whole = picture([row, row, row]);
  const with1 = (x: number, grey: number) =>
    picture([row, row.map((each, i) => (i === x ? grey : each)), row]);
  expect(pictureDelta(whole, whole, 5)).toBe(0);
  // The edge has 0.6 of the 200 around it.
  expect(pictureDelta(with1(2, 134), whole, 5)).toBe(0);
  expect(pictureDelta(with1(2, 245), whole, 5)).toBe(5);
  // The first and last pixels of a row have none of that edge near them, nor
  // each other: they are neighbours only in the array.
  expect(pictureDelta(with1(0, 34), whole, 5)).toBe(14);
  expect(pictureDelta(with1(4, 206), whole, 5)).toBe(14);
  expect(pictureDelta(whole, picture([row]), 5)).toBe(Infinity);
});
