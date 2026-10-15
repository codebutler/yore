import { expect, test } from "bun:test";
import { decodeOutgoingImText, encodeIncomingIm } from "./icbm.ts";

test("incoming IM has the OSCAR channel-1 envelope and ordered message fragments", () => {
  const packet = encodeIncomingIm("Eric", "Hi", Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8));
  expect(Array.from(packet)).toEqual([
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8, // eight-byte conversation cookie
    0,
    1, // channel 1
    4,
    69,
    114,
    105,
    99, // sender screen name
    0,
    0, // warning level
    0,
    1, // one user-info TLV
    0,
    1,
    0,
    2,
    0,
    80, // user class
    0,
    2,
    0,
    15, // IM data TLV
    5,
    1,
    0,
    1,
    1, // capabilities fragment
    1,
    1,
    0,
    6,
    0,
    0,
    0,
    0,
    72,
    105, // ASCII text fragment
  ]);
});

test("incoming IM marks non-ASCII text as UCS-2", () => {
  const packet = encodeIncomingIm("Eric", "é", new Uint8Array(8));
  expect(Array.from(packet.slice(-6))).toEqual([0, 2, 0, 0, 0, 233]);
});

test("AIM's HTML wrapped channel-1 text decodes without its fragment header", () => {
  const html = new TextEncoder().encode('<HTML><BODY BGCOLOR="#ffffff">Yo</BODY></HTML>');
  const data = Uint8Array.of(
    5,
    1,
    0,
    1,
    1, // capabilities fragment
    1,
    1,
    0,
    html.length + 4,
    0,
    0,
    0,
    0,
    ...html, // text fragment
  );
  expect(decodeOutgoingImText(data)).toBe("Yo");
});

test("AIM's UCS-2 text fragment decodes to Unicode", () => {
  const data = Uint8Array.of(5, 1, 0, 1, 1, 1, 1, 0, 6, 0, 2, 0, 0, 0, 233);
  expect(decodeOutgoingImText(data)).toBe("é");
});
