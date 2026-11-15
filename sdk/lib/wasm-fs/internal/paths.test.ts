import { describe, expect, test } from "bun:test";
import { toRel, isUserPath, bytesEqual, createPendingOps, parentDirs } from "./paths.ts";

describe("toRel", () => {
  test("strips leading slash", () => {
    expect(toRel("/A.TXT")).toBe("A.TXT");
  });
  test("strips leading ./", () => {
    expect(toRel("./SUB/B.TXT")).toBe("SUB/B.TXT");
  });
  test("root → empty", () => {
    expect(toRel("/")).toBe("");
  });
  test("null-safe", () => {
    expect(toRel(null)).toBe("");
  });
  test("already relative passes through", () => {
    expect(toRel("A/B")).toBe("A/B");
  });
});

describe("isUserPath", () => {
  const sys = new Set(["tmp", "dev", "proc"]);
  test("user file", () => {
    expect(isUserPath("GAME/SAVE.DAT", sys)).toBe(true);
  });
  test("system dir", () => {
    expect(isUserPath("tmp/x", sys)).toBe(false);
  });
  test("empty (root)", () => {
    expect(isUserPath("", sys)).toBe(false);
  });
});

describe("bytesEqual", () => {
  test("equal", () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
  });
  test("different content", () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
  });
  test("different length", () => {
    expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
  test("null operands", () => {
    expect(bytesEqual(null, new Uint8Array([1]))).toBe(false);
    expect(bytesEqual(new Uint8Array([1]), null)).toBe(false);
  });
});

describe("createPendingOps", () => {
  test("write then delete drops the write", () => {
    const p = createPendingOps();
    p.apply({ kind: "write", path: "A" });
    p.apply({ kind: "delete", path: "A" });
    expect(p.drain()).toEqual({ writes: [], deletes: ["A"] });
  });
  test("delete then write drops the delete", () => {
    const p = createPendingOps();
    p.apply({ kind: "delete", path: "A" });
    p.apply({ kind: "write", path: "A" });
    expect(p.drain()).toEqual({ writes: ["A"], deletes: [] });
  });
  test("repeated writes coalesce", () => {
    const p = createPendingOps();
    p.apply({ kind: "write", path: "A" });
    p.apply({ kind: "write", path: "A" });
    expect(p.drain()).toEqual({ writes: ["A"], deletes: [] });
  });
  test("move = delete from + write to", () => {
    const p = createPendingOps();
    p.apply({ kind: "write", path: "OLD" });
    p.apply({ kind: "move", from: "OLD", to: "NEW" });
    expect(p.drain()).toEqual({ writes: ["NEW"], deletes: ["OLD"] });
  });
  test("move with null sides", () => {
    const p = createPendingOps();
    p.apply({ kind: "move", from: null, to: "IN" });
    p.apply({ kind: "move", from: "OUT", to: null });
    expect(p.drain()).toEqual({ writes: ["IN"], deletes: ["OUT"] });
  });
  test("drain empties", () => {
    const p = createPendingOps();
    p.apply({ kind: "write", path: "A" });
    p.drain();
    expect(p.size).toBe(0);
    expect(p.drain()).toEqual({ writes: [], deletes: [] });
  });
});

describe("parentDirs", () => {
  test("nested", () => {
    expect(parentDirs("A/B/C.TXT")).toEqual(["A", "A/B"]);
  });
  test("top-level file", () => {
    expect(parentDirs("C.TXT")).toEqual([]);
  });
  test("empty", () => {
    expect(parentDirs("")).toEqual([]);
  });
});
