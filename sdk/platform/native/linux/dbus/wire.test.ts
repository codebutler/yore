import { expect, test } from "bun:test";
import {
  decodeMessage,
  encodeMessage,
  messageSize,
  messageStream,
  splitSignature,
  Variant,
} from "./wire.ts";

test("a signature splits into its complete types", () => {
  expect(splitSignature("susssasa{sv}i")).toEqual(["s", "u", "s", "s", "s", "as", "a{sv}", "i"]);
  expect(splitSignature("a(ss)a{oa{sa{sv}}}")).toEqual(["a(ss)", "a{oa{sa{sv}}}"]);
  expect(() => splitSignature("a(s")).toThrow();
  expect(() => splitSignature("z")).toThrow();
});

test("a call is the bytes the specification says", () => {
  const bytes = encodeMessage({
    type: 1,
    serial: 1,
    path: "/a",
    member: "Hi",
    signature: "yu",
    body: [7, 258],
  });
  expect([...bytes.subarray(0, 16)]).toEqual([0x6c, 1, 0, 1, 8, 0, 0, 0, 1, 0, 0, 0, 40, 0, 0, 0]);
  expect([...bytes.subarray(-8)]).toEqual([7, 0, 0, 0, 2, 1, 0, 0]);
  expect(messageSize(bytes)).toBe(bytes.length);
  expect(messageSize(bytes.slice(0, 12))).toBeNull();
});

test("every kind of value comes back as it went", () => {
  const body = [
    "héllo",
    -5,
    4_000_000_000,
    true,
    -9n,
    9n,
    0.5,
    new Uint8Array([1, 2, 3]),
    ["a", "bc"],
    [1, ["x", "/y"]],
    new Map([["k", new Variant("as", ["v"])]]),
    [
      ["one", 1],
      ["two", 2],
    ],
    new Variant("(iiibiiay)", [1, 1, 4, true, 8, 4, new Uint8Array([9])]),
    [],
  ];
  const message = {
    type: 4,
    serial: 77,
    path: "/org/x",
    interface: "org.x",
    member: "Changed",
    sender: ":1.5",
    signature: "siubxtdayas(u(so))a{sv}a(si)vat",
    body,
  };
  const read = decodeMessage(encodeMessage(message));
  expect(read).toEqual({ ...message, flags: 0 });
});

test("a value of the wrong kind, or too few of them, is refused", () => {
  const call = { type: 1, serial: 1, path: "/a", member: "M" };
  expect(() => encodeMessage({ ...call, signature: "s", body: [1] })).toThrow(/"s"/);
  expect(() => encodeMessage({ ...call, signature: "ss", body: ["a"] })).toThrow(/1 values/);
});

test("messages come out of a stream whole, however it was cut", () => {
  const call = (serial: number, text: string) =>
    encodeMessage({ type: 1, serial, path: "/a", member: "Hi", signature: "s", body: [text] });
  const both = Buffer.concat([call(1, "one"), call(2, "x".repeat(5000)), call(3, "three")]);
  for (const cut of [1, 7, 16, 100, both.length]) {
    const heard: number[] = [];
    const hear = messageStream(({ serial }) => heard.push(serial));
    for (let at = 0; at < both.length; at += cut) hear(new Uint8Array(both.subarray(at, at + cut)));
    expect(heard).toEqual([1, 2, 3]);
  }
});

test("a call says how many open files come with it", () => {
  const bytes = encodeMessage({
    type: 1,
    serial: 1,
    path: "/a",
    member: "Take",
    signature: "h",
    body: [0],
    fileCount: 1,
  });
  expect(decodeMessage(bytes)).toMatchObject({ fileCount: 1, body: [0] });
});
