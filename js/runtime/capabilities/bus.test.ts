import { test, expect } from "bun:test";
import { on, emit, property } from "./bus.ts";

test("on/emit delivers to subscribers; unsubscribe stops delivery", () => {
  const seen: unknown[] = [];
  const off = on("cb.test.sig", (p) => seen.push(p));
  emit("cb.test.sig", 1);
  emit("cb.test.sig", 2);
  off();
  emit("cb.test.sig", 3);
  expect(seen).toEqual([1, 2]);
});

test("topics are isolated — a subscriber only sees its own topic", () => {
  const a: unknown[] = [];
  const b: unknown[] = [];
  on("cb.test.a", (p) => a.push(p));
  on("cb.test.b", (p) => b.push(p));
  emit("cb.test.a", "x");
  expect(a).toEqual(["x"]);
  expect(b).toEqual([]);
});

test("emitted object payloads are inert clones (not the same reference)", () => {
  let received: unknown;
  on("cb.test.obj", (p) => { received = p; });
  const sent = { n: 5 };
  emit("cb.test.obj", sent);
  expect(received).toEqual({ n: 5 });
  expect(received).not.toBe(sent); // a fresh clone crossed, not the live ref
  // Mutating the original after emit does not affect what the subscriber got.
  sent.n = 99;
  expect(received).toEqual({ n: 5 });
});

test("a non-cloneable payload (function / host ref) is rejected at emit", () => {
  on("cb.test.fn", () => {});
  expect(() => emit("cb.test.fn", () => 1)).toThrow();
  expect(() => emit("cb.test.fn", { cb: () => 1 })).toThrow();
});

test("a throwing subscriber does not break the dispatch chain", () => {
  const seen: unknown[] = [];
  on("cb.test.throw", () => { throw new Error("boom"); });
  on("cb.test.throw", (p) => seen.push(p));
  emit("cb.test.throw", "ok");
  expect(seen).toEqual(["ok"]);
});

test("property: first caller wins initial; on() fires immediately then on change", () => {
  const p = property("cb.test.prop", "idle");
  expect(p.get()).toBe("idle");
  // A second caller for the same topic sees the existing cell, not a reset.
  expect(property("cb.test.prop", "other").get()).toBe("idle");

  const log: Array<[unknown, unknown]> = [];
  const off = p.on((next, prev) => log.push([next, prev]));
  expect(log).toEqual([["idle", undefined]]); // immediate bootstrap fire
  p.set("running");
  expect(p.get()).toBe("running");
  p.set("running"); // no-op: unchanged value does not re-fire
  off();
  p.set("done"); // after unsubscribe: no further fire
  expect(log).toEqual([["idle", undefined], ["running", "idle"]]);
});

test("property values are inert clones too", () => {
  const p = property("cb.test.prop-obj", { a: 1 });
  const snap: unknown = p.get();
  const next = { a: 2 };
  p.set(next);
  expect(p.get()).toEqual({ a: 2 });
  expect(p.get()).not.toBe(next);
  expect(snap).toEqual({ a: 1 }); // earlier snapshot untouched
});
