import { expect, test } from "bun:test";
import {
  clockLabel,
  containsMentionOf,
  imScope,
  meetingText,
  messageTokens,
  receiptGlyph,
  roomScope,
  smileyTokens,
  statusPhrase,
  warnDecayLevel,
} from "./buzz-model.ts";

test("meeting text hides expired entries and formats title and day", () => {
  const at = new Date(2026, 9, 29, 14, 0).getTime();
  const end = new Date(2026, 9, 29, 15, 0).getTime();
  expect(meetingText(end, null, at)).toBe("In a meeting until 3:00 PM");
  expect(meetingText(end, "Review", at)).toBe("Review · until 3:00 PM");
  expect(meetingText(at, "Review", at)).toBe("");
  expect(meetingText(new Date(2026, 9, 30, 9, 0).getTime(), null, at)).toBe(
    "In a meeting until Fri 9:00 AM",
  );
});

test("receiptGlyph maps state to bare glyph name", () => {
  expect(receiptGlyph("read")).toBe("check-double");
  expect(receiptGlyph("delivered")).toBe("check");
  expect(receiptGlyph("pending")).toBe("clock");
  expect(receiptGlyph("sending")).toBe("more-h");
  expect(receiptGlyph(null)).toBe("more-h");
});

test("scope keys", () => {
  expect(imScope("ab")).toBe("dm:ab");
  expect(roomScope("lobby")).toBe("room:lobby");
});

test("warnDecayLevel decays over 10h and clamps", () => {
  const now = 10_000_000_000;
  expect(warnDecayLevel([], now)).toBe(0);
  expect(warnDecayLevel([{ ts: now }], now)).toBe(10); // fresh = 10%
  const old = now - 11 * 3_600_000;
  expect(warnDecayLevel([{ ts: old }], now)).toBe(0); // fully decayed
  const many = Array.from({ length: 20 }, () => ({ ts: now }));
  expect(warnDecayLevel(many, now)).toBe(100); // clamped
});

test("smileyTokens splits text and emoticons", () => {
  const toks = smileyTokens("hi :) there");
  expect(toks.map((t) => t.kind)).toEqual(["text", "smiley", "text"]);
  const smiley = toks.find((t) => t.kind === "smiley");
  expect(smiley && smiley.kind === "smiley" && smiley.code).toBe(":)");
});

test("messageTokens marks mentions and self-mentions", () => {
  const toks = messageTokens("hey @Alice and @Bob", "alice");
  const mentions = toks.filter((t) => t.kind === "mention");
  expect(mentions.length).toBe(2);
  const alice = mentions.find((m) => m.kind === "mention" && m.name === "Alice");
  expect(alice && alice.kind === "mention" && alice.self).toBe(true);
  const bob = mentions.find((m) => m.kind === "mention" && m.name === "Bob");
  expect(bob && bob.kind === "mention" && bob.self).toBe(false);
});

test("containsMentionOf is case-insensitive and word-bounded", () => {
  expect(containsMentionOf("yo @Alice", "alice")).toBe(true);
  expect(containsMentionOf("mail@alice.com", "alice")).toBe(false);
  expect(containsMentionOf("", "alice")).toBe(false);
});

test("statusPhrase falls back for unknown status", () => {
  expect(statusPhrase("away")).toBe("has gone away");
  expect(statusPhrase("mystery")).toBe("is now mystery");
});

test("clockLabel returns a HH:MM-ish string", () => {
  expect(typeof clockLabel(Date.now())).toBe("string");
});
