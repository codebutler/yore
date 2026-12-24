import { expect, test } from "bun:test";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import {
  clockLabel,
  containsMentionOf,
  DEFAULT_SMILEY_EMOJI,
  imScope,
  meetingText,
  messageTokens,
  PICKER_EMOJI,
  receiptGlyph,
  SHORTCODE_TO_EMOJI,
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

test("smileyTokens splits text and emoticons into Unicode Yoremoji characters", () => {
  const toks = smileyTokens("hi :) there <3 B)");
  expect(toks).toEqual([
    { kind: "text", text: "hi " },
    { kind: "smiley", code: ":)", emoji: "🙂" },
    { kind: "text", text: " there " },
    { kind: "smiley", code: "<3", emoji: "🧡" },
    { kind: "text", text: " " },
    { kind: "smiley", code: "B)", emoji: "😎" },
  ]);
  expect(DEFAULT_SMILEY_EMOJI).toBe("😊");
  expect(Object.values(SHORTCODE_TO_EMOJI).every((e) => !e.includes(".svg"))).toBe(true);
  expect(PICKER_EMOJI.every((item) => item.emoji.length > 0 && !item.emoji.includes(".svg"))).toBe(
    true,
  );
});

test("messageTokens marks mentions and self-mentions", () => {
  const toks = messageTokens("hey @Alice and @Bob", "alice");
  const mentions = toks.filter((t) => t.kind === "mention");
  expect(mentions.length).toBe(2);
  const alice = mentions.find((m) => m.name === "Alice");
  expect(alice).toMatchObject({ kind: "mention", name: "Alice", self: true });
  const bob = mentions.find((m) => m.name === "Bob");
  expect(bob).toMatchObject({ kind: "mention", name: "Bob", self: false });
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
  // The hours the user chose are kept in the desktop's storage.
  const release = bindTestStorage(new Map([["yore.time.hours", "24"]]));
  try {
    expect(clockLabel(new Date(2026, 9, 29, 14, 5).getTime())).toBe("14:05");
  } finally {
    release();
  }
});
