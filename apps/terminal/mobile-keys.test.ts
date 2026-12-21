import { describe, expect, test } from "bun:test";
import { applyStickyModifiers, encodeExtraKey } from "./mobile-keys.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

describe("terminal mobile extra-keys", () => {
  test("encodes plain special and symbol keys", () => {
    const none = { ctrl: false, alt: false };
    expect(Array.from(encodeExtraKey("esc", none))).toEqual([0x1b]);
    expect(Array.from(encodeExtraKey("tab", none))).toEqual([0x09]);
    expect(dec.decode(encodeExtraKey("up", none))).toBe("\x1b[A");
    expect(dec.decode(encodeExtraKey("down", none))).toBe("\x1b[B");
    expect(dec.decode(encodeExtraKey("right", none))).toBe("\x1b[C");
    expect(dec.decode(encodeExtraKey("left", none))).toBe("\x1b[D");
    expect(dec.decode(encodeExtraKey("pipe", none))).toBe("|");
    expect(dec.decode(encodeExtraKey("slash", none))).toBe("/");
    expect(dec.decode(encodeExtraKey("dash", none))).toBe("-");
    expect(dec.decode(encodeExtraKey("tilde", none))).toBe("~");
  });

  test("applies sticky Ctrl to typed characters", () => {
    expect(Array.from(applyStickyModifiers(enc.encode("c"), { ctrl: true, alt: false }))).toEqual([
      0x03,
    ]);
    expect(Array.from(applyStickyModifiers(enc.encode("d"), { ctrl: true, alt: false }))).toEqual([
      0x04,
    ]);
    expect(Array.from(applyStickyModifiers(enc.encode("L"), { ctrl: true, alt: false }))).toEqual([
      0x0c,
    ]);
    expect(Array.from(applyStickyModifiers(enc.encode("["), { ctrl: true, alt: false }))).toEqual([
      0x1b,
    ]);
  });

  test("applies sticky Alt and Ctrl+Alt modifiers", () => {
    expect(dec.decode(applyStickyModifiers(enc.encode("b"), { ctrl: false, alt: true }))).toBe(
      "\x1bb",
    );
    expect(Array.from(applyStickyModifiers(enc.encode("c"), { ctrl: true, alt: true }))).toEqual([
      0x1b, 0x03,
    ]);
    expect(dec.decode(encodeExtraKey("left", { ctrl: true, alt: false }))).toBe("\x1b[1;5D");
    expect(dec.decode(encodeExtraKey("right", { ctrl: false, alt: true }))).toBe("\x1b[1;3C");
    expect(dec.decode(encodeExtraKey("up", { ctrl: true, alt: true }))).toBe("\x1b[1;7A");
  });
});
