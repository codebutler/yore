import { expect, test } from "bun:test";
import { EditorOffsetMap } from "./editor-offset-map.ts";

test("sparse UTF-16 maps preserve insertions, removed spans and terminal offsets", () => {
  const map = new EditorOffsetMap();
  // Identity text, inserted display units, a folded source span, CRLF removal,
  // then identity text again. Compare every lookup with the dense contract.
  const dense = [0, 1, 2, 2, 2, 3, 4, 70, 71, 73, 74, 75];
  for (const value of dense) map.push(value);
  for (let i = 0; i < dense.length; i++) expect(map.at(i)).toBe(dense[i]);
  for (const invalid of [-1, 0.5, dense.length, NaN, Infinity])
    expect(map.at(invalid)).toBeUndefined();
  expect(map.length).toBe(dense.length);
  expect(new EditorOffsetMap().at(0)).toBeUndefined();
});

test("a million ordinary UTF-16 units around a hint require only three mapping runs", () => {
  const map = new EditorOffsetMap();
  for (let i = 0; i < 500000; i++) map.push(i);
  for (let i = 0; i < 12; i++) map.push(500000);
  for (let i = 500000; i <= 1000000; i++) map.push(i);
  expect(map.runCount).toBe(3);
  expect(map.length).toBe(1000013);
  expect(map.at(499999)).toBe(499999);
  expect(map.at(500000)).toBe(500000);
  expect(map.at(500011)).toBe(500000);
  expect(map.at(500012)).toBe(500000);
  expect(map.at(1000012)).toBe(1000000);
});

test("mixed offset discontinuities match dense lookup at every boundary", () => {
  const map = new EditorOffsetMap();
  const dense: number[] = [];
  let seed = 42,
    value = 0;
  for (let i = 0; i < 10000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    value += seed % 7 === 0 ? 0 : seed % 11 === 0 ? 17 : 1;
    dense.push(value);
    map.push(value);
  }
  for (let i = dense.length - 1; i >= 0; i--) expect(map.at(i)).toBe(dense[i]);
});

test("bulk runs preserve dense mappings across single-unit and constant boundaries", () => {
  const map = new EditorOffsetMap(),
    dense: number[] = [];
  let value = 0;
  for (let i = 0; i < 200; i++) {
    const length = i % 13;
    const step = i % 3 ? 1 : 0;
    map.append(value, length, step);
    for (let n = 0; n < length; n++) dense.push(value + n * step);
    value += length * step + (i % 2);
  }
  expect(map.length).toBe(dense.length);
  for (let i = 0; i < dense.length; i++) expect(map.at(i)).toBe(dense[i]);
  const identity = new EditorOffsetMap();
  identity.append(0, 1000000, 1);
  expect(identity.runCount).toBe(1);
  expect(identity.at(999999)).toBe(999999);
});

test("required projection lookup admits mapped zero and rejects absent geometry", () => {
  const map = new EditorOffsetMap();
  map.push(0);
  map.push(7);
  expect(map.requiredAt(0)).toBe(0);
  expect(map.requiredAt(1)).toBe(7);
  for (const offset of [-1, 2, NaN, 0.5]) {
    expect(() => map.requiredAt(offset)).toThrow(RangeError);
  }
});
