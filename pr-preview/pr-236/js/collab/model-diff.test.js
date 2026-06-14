// @ts-nocheck
import { test, expect, describe } from "bun:test";
import {
  stableStringify,
  snapshotUnits,
  diffSnapshots,
  pushUnits,
  readUnits,
} from "./model-diff.js";

describe("stableStringify", () => {
  test("key order independent", () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });

  test("nested objects sorted too", () => {
    expect(stableStringify({ x: { v: 1, f: "=A1" } })).toBe(
      stableStringify({ x: { f: "=A1", v: 1 } }),
    );
  });

  test("arrays keep order", () => {
    expect(stableStringify([3, 1, 2])).toBe("[3,1,2]");
  });

  test("primitives + null", () => {
    expect(stableStringify(null)).toBe("null");
    expect(stableStringify(5)).toBe("5");
    expect(stableStringify("hi")).toBe('"hi"');
  });
});

describe("diffSnapshots", () => {
  test("detects add / change / remove", () => {
    const prev = snapshotUnits({ A1: { v: 1 }, A2: { v: 2 }, A3: { v: 3 } });
    const next = snapshotUnits({ A1: { v: 1 }, A2: { v: 99 }, A4: { v: 4 } });
    const { set, del } = diffSnapshots(prev, next);
    expect(set.sort()).toEqual(["A2", "A4"]);
    expect(del).toEqual(["A3"]);
  });

  test("no change → empty", () => {
    const snap = snapshotUnits({ A1: { v: 1, bold: true } });
    const same = snapshotUnits({ A1: { bold: true, v: 1 } }); // reordered fields
    expect(diffSnapshots(snap, same)).toEqual({ set: [], del: [] });
  });
});

// Minimal fake Y.Map backed by a JS Map, with a transact-capable doc.
function fakeYMap() {
  const m = new Map();
  const ymap = {
    set: (k, v) => m.set(k, v),
    delete: (k) => m.delete(k),
    forEach: (fn) => m.forEach((v, k) => fn(v, k)),
    _map: m,
  };
  ymap.doc = { transact: (fn) => fn() };
  return ymap;
}

describe("pushUnits + readUnits", () => {
  test("seeds an empty map", () => {
    const ymap = fakeYMap();
    const snap = pushUnits(ymap, {}, { A1: { v: 1 }, B2: { v: 2 } });
    expect(readUnits(ymap)).toEqual({ A1: { v: 1 }, B2: { v: 2 } });
    // Returned snapshot lets the next push diff against it.
    expect(diffSnapshots(snap, snapshotUnits({ A1: { v: 1 }, B2: { v: 2 } }))).toEqual({
      set: [],
      del: [],
    });
  });

  test("pushes only changed/removed keys", () => {
    const ymap = fakeYMap();
    let snap = pushUnits(ymap, {}, { A1: { v: 1 }, A2: { v: 2 } });
    const writes = [];
    const dels = [];
    ymap.set = (k, v) => {
      writes.push(k);
      ymap._map.set(k, v);
    };
    ymap.delete = (k) => {
      dels.push(k);
      ymap._map.delete(k);
    };
    snap = pushUnits(ymap, snap, { A1: { v: 1 }, A2: { v: 22 } }); // only A2 changed
    expect(writes).toEqual(["A2"]);
    expect(dels).toEqual([]);

    const writes2 = [];
    ymap.set = (k, v) => {
      writes2.push(k);
      ymap._map.set(k, v);
    };
    snap = pushUnits(ymap, snap, { A1: { v: 1 } }); // A2 removed
    expect(writes2).toEqual([]);
    expect(dels).toEqual(["A2"]);
    expect(readUnits(ymap)).toEqual({ A1: { v: 1 } });
  });

  test("no transaction when nothing changed", () => {
    const ymap = fakeYMap();
    let count = 0;
    ymap.doc.transact = (fn) => {
      count++;
      fn();
    };
    const snap = pushUnits(ymap, {}, { A1: { v: 1 } });
    expect(count).toBe(1);
    pushUnits(ymap, snap, { A1: { v: 1 } }); // identical
    expect(count).toBe(1); // unchanged
  });
});
