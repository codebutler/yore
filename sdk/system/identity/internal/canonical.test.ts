import { expect, test } from "bun:test";
import { canonicalBytes, canonicalJson, CanonicalJsonError } from "./canonical.ts";
import { Glob } from "bun";
import { resolve } from "node:path";

test("nested fields survive canonical encoding while an array replacer loses them", () => {
  const value = { a: [1, { b: 2, a: 3 }], c: { d: 3 }, body: { text: "hi" } };
  expect(JSON.stringify(value, Object.keys(value).sort())).toBe(
    '{"a":[1,{"a":3}],"body":{},"c":{}}',
  );
  expect(canonicalJson(value)).toBe('{"a":[1,{"a":3,"b":2}],"body":{"text":"hi"},"c":{"d":3}}');
});

test("recursive ordering includes arrays of objects and integer-like keys", () => {
  expect(canonicalJson({ "9": { z: 1, a: 2 }, "10": [{ y: 3, x: 4 }] })).toBe(
    '{"10":[{"x":4,"y":3}],"9":{"a":2,"z":1}}',
  );
  expect(new TextDecoder().decode(canonicalBytes({ b: "é", a: -0 }))).toBe('{"a":0,"b":"é"}');
});

test("omits undefined object fields but rejects lossy values with paths", () => {
  expect(canonicalJson({ b: undefined, a: 1 })).toBe('{"a":1}');
  const bad = [
    [undefined, "$[0]"],
    [NaN, "$[0]"],
    [Infinity, "$[0]"],
    [-Infinity, "$[0]"],
    [() => 1, "$[0]"],
    [Symbol("x"), "$[0]"],
    [1n, "$[0]"],
    [new Date(), "$[0]"],
    [new Map(), "$[0]"],
    [new Uint8Array(), "$[0]"],
    [new (class Foo {})(), "$[0]"],
    [Object.create(class Foo {}.prototype), "$[0]"],
  ] as const;
  for (const [value, path] of bad) {
    try {
      canonicalJson([value] as never);
      throw new Error("accepted bad value");
    } catch (error) {
      expect(error).toBeInstanceOf(CanonicalJsonError);
      expect((error as CanonicalJsonError).path).toBe(path);
    }
  }
  const sparse = Array.from({ length: 1 });
  delete sparse[0];
  expect(() => canonicalJson(sparse)).toThrow(CanonicalJsonError);
  expect(() => canonicalJson({ body: { style: { color: NaN } } })).toThrow("$.body.style.color");
});

test("plain objects and depth boundary", () => {
  const plain = Object.create(null) as { z: number; a: number };
  plain.z = 2;
  plain.a = 1;
  expect(canonicalJson(plain)).toBe('{"a":1,"z":2}');
  const cycle: { self?: object } = {};
  cycle.self = cycle;
  expect(() => canonicalJson(cycle)).toThrow("$.self");
  let deep: object = {};
  for (let i = 0; i < 33; i++) deep = { next: deep };
  expect(() => canonicalJson(deep)).toThrow(CanonicalJsonError);
  expect(() => canonicalJson(new Date() as never)).toThrow(CanonicalJsonError);
  expect(() => canonicalJson({ toJSON: () => ({ ok: true }) } as never)).toThrow(
    CanonicalJsonError,
  );
});

test("flat signed payloads retain the old bytes", () => {
  const shapes = [
    {
      pubkey: "a",
      screenName: "Ada",
      rooms: ["lobby", "games"],
      status: "away",
      meetingUntil: 42,
      meetingLabel: "Tea",
      ts: 1,
    },
    { msgId: "ack", ts: 2 },
    { msgIds: ["a", "b"], ts: 3 },
    { ts: 4 },
    { targetPubkey: "b", signerPubkey: "a", ts: 5 },
    { ciphertext: "abcd", iv: undefined, v: 2 },
    { sinceTs: 7, requesterPubkey: "a", ts: 8 },
    { v: 2, msgId: "letter", from: "a", to: "b", subject: "Hi", body: "text", sentAt: 9 },
  ];
  for (const shape of shapes)
    expect(canonicalJson(shape)).toBe(JSON.stringify(shape, Object.keys(shape).sort()));
  expect(canonicalJson({ msgId: "ack", ts: 2 })).toBe('{"msgId":"ack","ts":2}');
});

test("production source has no sorted-key array replacer", async () => {
  const root = resolve(import.meta.dir, "../../../..");
  const violations: string[] = [];
  for (const dir of ["sdk", "apps", "shell"]) {
    for await (const file of new Glob("**/*.{ts,tsx,js}").scan({ cwd: resolve(root, dir) })) {
      if (/\.test\.[jt]sx?$/.test(file)) continue;
      const source = await Bun.file(resolve(root, dir, file)).text();
      if (/JSON\.stringify\([\s\S]{0,160}?,\s*Object\.keys\([^)]*\)\.sort\(\)/.test(source))
        violations.push(`${dir}/${file}`);
    }
  }
  expect(violations).toEqual([]);
});
