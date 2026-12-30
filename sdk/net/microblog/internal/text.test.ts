import { expect, test } from "bun:test";
import type { BlogEvent } from "./events.ts";
import {
  PROFILE_LIMITS,
  matchesQuery,
  parseHashtags,
  parseMentions,
  sanitizeProfile,
} from "./text.ts";

test("parseMentions extracts unique lowercased handles", () => {
  expect(parseMentions("hey @Alice and @bob and @Alice!")).toEqual(["alice", "bob"]);
  expect(parseMentions("no mentions here")).toEqual([]);
  expect(parseMentions("email like a@b.com is not a mention")).toEqual([]); // @ must start a token
});

test("parseHashtags extracts unique lowercased tags", () => {
  expect(parseHashtags("#p2p is #Cool and #cool")).toEqual(["p2p", "cool"]);
  expect(parseHashtags("nothing")).toEqual([]);
});

// A nested object's inner keys must survive canonicalization (regression:
// the old array-replacer stripped them, corrupting id/sig for media posts).

test("sanitizeProfile keeps valid fields and trims/caps them", () => {
  const out = sanitizeProfile({
    name: "  Ada Lovelace  ",
    bio: "  first programmer  ",
    links: ["https://example.com/ada"],
  });
  expect(out).toEqual({
    name: "Ada Lovelace",
    bio: "first programmer",
    links: ["https://example.com/ada"],
  });
});

test("sanitizeProfile drops empty fields rather than storing empty strings", () => {
  expect(sanitizeProfile({ name: "   ", bio: "" })).toEqual({});
  expect(sanitizeProfile(null)).toEqual({});
  expect(sanitizeProfile("nope")).toEqual({});
});

test("sanitizeProfile enforces the length and count caps", () => {
  const out = sanitizeProfile({
    name: "x".repeat(100),
    bio: "y".repeat(500),
    links: Array.from({ length: 10 }, (_, i) => `https://e.com/${String(i)}`),
  });
  expect(out.name.length).toBe(PROFILE_LIMITS.name);
  expect(out.bio.length).toBe(PROFILE_LIMITS.bio);
  expect(out.links.length).toBe(PROFILE_LIMITS.links);
});

test("sanitizeProfile rejects non-http links and dedupes case-insensitively", () => {
  const out = sanitizeProfile({
    links: ["javascript:alert(1)", "ftp://x", "HTTPS://Example.com/A", "https://example.com/a"],
  });
  expect(out.links).toEqual(["HTTPS://Example.com/A"]);
});

test("sanitizeProfile passes a well-formed avatar ref and rejects a malformed one", () => {
  const hash = "a".repeat(64);
  expect(sanitizeProfile({ avatar: { hash, mime: "image/png", w: 64, h: 64 } }).avatar).toEqual({
    hash,
    mime: "image/png",
    w: 64,
    h: 64,
  });
  expect(sanitizeProfile({ avatar: { hash: "short", mime: "image/png" } }).avatar).toBeUndefined();
  expect(sanitizeProfile({ avatar: { hash } }).avatar).toBeUndefined();
});

const seen = (over: Partial<BlogEvent>): BlogEvent => ({
  id: "x",
  kind: "post",
  author: "a",
  ts: 1,
  ...over,
});

test("matchesQuery does case-insensitive text substring on top-level posts", () => {
  const post = seen({ text: "Weaving Algebraic Patterns" });
  expect(matchesQuery(post, "algebraic")).toBe(true);
  expect(matchesQuery(post, "ALGEBRAIC")).toBe(true);
  expect(matchesQuery(post, "loom")).toBe(false);
  expect(matchesQuery(post, "  ")).toBe(false);
});

test("matchesQuery matches #hashtags exactly, not as substrings", () => {
  const post = seen({ text: "shipping #golang today" });
  expect(matchesQuery(post, "#golang")).toBe(true);
  expect(matchesQuery(post, "#GoLang")).toBe(true);
  expect(matchesQuery(post, "#go")).toBe(false); // not a prefix/substring of a tag
  expect(matchesQuery(post, "#")).toBe(false);
});

test("matchesQuery ignores replies and non-post kinds", () => {
  expect(matchesQuery(seen({ text: "hi", replyTo: "y" }), "hi")).toBe(false);
  expect(matchesQuery(seen({ kind: "repost", text: "hi", target: "y" }), "hi")).toBe(false);
  expect(matchesQuery(seen({ kind: "like", target: "y" }), "hi")).toBe(false);
});
