import { expect, test } from "bun:test";
import { charsLeft, linkLabel, MAX_CHARS, relTime, shortPubkey, snippet } from "./chirp-model.ts";

test("charsLeft counts down from MAX_CHARS", () => {
  expect(charsLeft("")).toBe(MAX_CHARS);
  expect(charsLeft("hello")).toBe(MAX_CHARS - 5);
});

test("shortPubkey takes the first 8 hex chars or a placeholder", () => {
  expect(shortPubkey("0123456789abcdef")).toBe("01234567");
  expect(shortPubkey("")).toBe("????????");
  expect(shortPubkey(null)).toBe("????????");
});

test("relTime formats seconds/minutes/hours/days and never goes negative", () => {
  const now = 1_000_000_000_000;
  expect(relTime(now, now)).toBe("0s");
  expect(relTime(now - 12_000, now)).toBe("12s");
  expect(relTime(now - 5 * 60_000, now)).toBe("5m");
  expect(relTime(now - 3 * 3_600_000, now)).toBe("3h");
  expect(relTime(now - 2 * 86_400_000, now)).toBe("2d");
  expect(relTime(now + 5_000, now)).toBe("0s"); // clamped
});

test("snippet truncates past 140 chars", () => {
  expect(snippet("short")).toBe("short");
  const long = "x".repeat(200);
  expect(snippet(long)).toBe("x".repeat(140) + "…");
});

test("linkLabel strips the scheme", () => {
  expect(linkLabel("https://example.com/x")).toBe("example.com/x");
  expect(linkLabel("http://foo.test")).toBe("foo.test");
  expect(linkLabel("ftp://keep.me")).toBe("ftp://keep.me");
});
