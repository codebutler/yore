import { expect, test } from "bun:test";
import { canonicalBytes, canonicalJson } from "./canonical.ts";
import { CanonicalJsonError } from "./canonical/internal/error.ts";
import { Glob } from "bun";
import { resolve } from "node:path";
import { createVM } from "../wren/index.ts";
import { bindHost } from "../wren/bindings/dispatch.ts";
import { stub } from "../wren/bindings/define.ts";
import { Identity } from "../wren/generated/system/identity/Identity.ts";
import {
  canonicalJson as systemCanonicalJson,
  canonicalBytes as systemCanonicalBytes,
} from "../system/identity/internal/canonical.ts";

test("system signing uses the same encoder and golden bytes", () => {
  const value = { body: { text: "日本" }, a: [1, { z: "é", a: -0 }] };
  const golden = '{"a":[1,{"a":0,"z":"é"}],"body":{"text":"日本"}}';
  expect(systemCanonicalJson).toBe(canonicalJson);
  expect(systemCanonicalBytes).toBe(canonicalBytes);
  expect(systemCanonicalJson(value)).toBe(golden);
  expect(systemCanonicalBytes(value)).toEqual(new TextEncoder().encode(golden));
});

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

test("UTF-16 key order and JSON number spelling", () => {
  expect(canonicalJson({ "\u{1f600}": 1, "\uffff": 2 })).toBe('{"😀":1,"￿":2}');
  expect(canonicalJson({ a: 1e21, b: 0.1 + 0.2, c: -0 })).toBe(
    '{"a":1e+21,"b":0.30000000000000004,"c":0}',
  );
});

test("Wren canonical text reaches Identity.sign as the same UTF-8 bytes as TypeScript", async () => {
  let received: Uint8Array | undefined;
  const bindings = bindHost([
    stub(Identity, {
      sign: ({ message }) => {
        received = new Uint8Array(message);
        return "signature";
      },
    }),
  ]);
  const errors: string[] = [];
  const vm = await createVM({
    stdlib: true,
    methods: bindings.methods,
    binMethods: bindings.binMethods,
    onError: (_kind, _module, _line, message) => errors.push(message),
  });
  try {
    await vm.interpret(`
import "std/canonical" for Canonical
import "system/identity" for Identity
Identity.sign(Canonical.json({"é": "日本"}))
`);
    expect(errors).toEqual([]);
    expect(received).toEqual(canonicalBytes({ é: "日本" }));
  } finally {
    try {
      await vm.dispose();
    } finally {
      bindings.dispose();
    }
  }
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
    // oxlint-disable-next-line typescript/no-extraneous-class -- An empty custom prototype is intentionally invalid canonical input.
    [new (class Foo {})(), "$[0]"],
    // oxlint-disable-next-line typescript/no-extraneous-class -- Preserve the distinct prototype-only invalid-input case.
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
  const sparse: unknown[] = [];
  sparse.length = 1;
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
  const root = resolve(import.meta.dir, "../..");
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
