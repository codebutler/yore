import assert from "node:assert/strict";
import { test, expect } from "bun:test";
import {
  makeEvent,
  verifyEvent,
  eventId,
  canonicalize,
  EVENT_KINDS,
  parseMentions,
  parseHashtags,
  sanitizeProfile,
  PROFILE_LIMITS,
  matchesQuery,
} from "./protocol.ts";

import { generateKeypair, signBytes } from "../../../sdk/system/identity/internal/keys.ts";
import { bytesToHex } from "../../../sdk/std/hex.ts";

// The event encoder before the shared std module; keep its output as a wire fixture.
function oldCanonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(oldCanonicalJSON).join(",") + "]";
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((key) => obj[key] !== undefined)
      .sort();
    return (
      "{" +
      keys.map((key) => JSON.stringify(key) + ":" + oldCanonicalJSON(obj[key])).join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

test("signed event bytes match the old encoder with nested media and Unicode", () => {
  const event = {
    v: 1,
    kind: "post",
    author: "é",
    ts: 1e21,
    text: "日本",
    sig: "excluded",
    media: { hash: "a", mime: "image/png", w: 0.1 + 0.2, h: -0, "😀": "雪" },
    extra: undefined,
  };
  const { sig: _sig, ...signed } = event;
  expect(canonicalize(event)).toBe(oldCanonicalJSON(signed));
});

test("a peer event with a lossy array is rejected without throwing", async () => {
  const { priv, pubHex } = makeKeypair();
  const event = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1, text: "hi" },
    priv,
  );
  expect(await verifyEvent({ ...event, extra: [undefined] })).toBe(false);
});

// Generate a throwaway secp keypair + its raw-hex public key.
function makeKeypair() {
  const kp = generateKeypair();
  const key = kp.nostrPrivKey;
  return {
    priv: async (m: Uint8Array) => bytesToHex(await signBytes(key, m)),
    pubHex: kp.nostrPubkey,
  };
}

test("canonicalize is stable regardless of key order and excludes sig", () => {
  const a = canonicalize({ kind: "post", author: "aa", ts: 5, text: "hi", sig: "ZZZ", id: "x" });
  const b = canonicalize({ id: "x", text: "hi", ts: 5, author: "aa", kind: "post", sig: "QQQ" });
  expect(a).toBe(b);
  expect(a).not.toContain("ZZZ");
  expect(a).not.toContain("QQQ");
});

test("makeEvent produces a verifiable, content-addressed post", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1000, text: "hello chirp" },
    priv,
  );
  expect(ev.kind).toBe("post");
  expect(ev.text).toBe("hello chirp");
  expect(ev.id).toBe(await eventId(ev));
  expect(await verifyEvent(ev)).toBe(true);
});

test("tampering with text fails verification", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1000, text: "hello" },
    priv,
  );
  const forged = { ...ev, text: "goodbye" };
  expect(await verifyEvent(forged)).toBe(false);
});

test("JSON round-trip preserves numeric ts and verifies", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: Date.now(), text: "round-trip" },
    priv,
  );
  expect(typeof ev.ts).toBe("number");
  const parsed: unknown = JSON.parse(JSON.stringify(ev));
  assert(parsed !== null && typeof parsed === "object" && "ts" in parsed);
  expect(typeof parsed.ts).toBe("number");
  expect(await verifyEvent(parsed)).toBe(true);
});

test("a wrong author pubkey fails verification", async () => {
  const { priv, pubHex } = makeKeypair();
  const other = makeKeypair();
  const ev = await makeEvent({ kind: EVENT_KINDS.POST, author: pubHex, ts: 1, text: "x" }, priv);
  const lyingAuthor = { ...ev, author: other.pubHex };
  expect(await verifyEvent(lyingAuthor)).toBe(false);
});

test("a reply is a post carrying replyTo, and verifies", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 5, text: "re: hi", replyTo: "parent-id" },
    priv,
  );
  expect(ev.kind).toBe("post");
  expect(ev.replyTo).toBe("parent-id");
  expect(await verifyEvent(ev)).toBe(true);
});

test("like and repost events verify and carry target", async () => {
  const { priv, pubHex } = makeKeypair();
  const like = await makeEvent(
    { kind: EVENT_KINDS.LIKE, author: pubHex, ts: 1, target: "post-id" },
    priv,
  );
  const repost = await makeEvent(
    { kind: EVENT_KINDS.REPOST, author: pubHex, ts: 2, target: "post-id", comment: "nice" },
    priv,
  );
  expect(like.kind).toBe("like");
  expect(like.target).toBe("post-id");
  expect(repost.comment).toBe("nice");
  expect(await verifyEvent(like)).toBe(true);
  expect(await verifyEvent(repost)).toBe(true);
});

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
test("canonicalize preserves nested object fields, key-sorted at every depth", () => {
  const a = canonicalize({
    kind: "post",
    media: { w: 10, mime: "image/jpeg", h: 20, hash: "ab" },
    ts: 1,
  });
  const b = canonicalize({
    ts: 1,
    media: { hash: "ab", h: 20, w: 10, mime: "image/jpeg" },
    kind: "post",
  });
  expect(a).toBe(b); // order-independent
  expect(a).toContain('"hash":"ab"');
  expect(a).toContain('"w":10');
});

test("a media post signs and verifies (nested ref is covered by the signature)", async () => {
  const { priv, pubHex: hex } = makeKeypair();
  const ev = await makeEvent(
    {
      kind: EVENT_KINDS.POST,
      author: hex,
      ts: 123,
      text: "pic",
      media: { hash: "deadbeef", mime: "image/jpeg", w: 800, h: 600 },
    },
    priv,
  );
  expect(await verifyEvent(ev)).toBe(true);
  // Tampering with a nested media field must break verification.
  const tampered = { ...ev, media: { ...ev.media, hash: "00000000" } };
  expect(await verifyEvent(tampered)).toBe(false);
});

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

test("matchesQuery does case-insensitive text substring on top-level posts", () => {
  const post = { kind: "post", text: "Weaving Algebraic Patterns" };
  expect(matchesQuery(post, "algebraic")).toBe(true);
  expect(matchesQuery(post, "ALGEBRAIC")).toBe(true);
  expect(matchesQuery(post, "loom")).toBe(false);
  expect(matchesQuery(post, "  ")).toBe(false);
});

test("matchesQuery matches #hashtags exactly, not as substrings", () => {
  const post = { kind: "post", text: "shipping #golang today" };
  expect(matchesQuery(post, "#golang")).toBe(true);
  expect(matchesQuery(post, "#GoLang")).toBe(true);
  expect(matchesQuery(post, "#go")).toBe(false); // not a prefix/substring of a tag
  expect(matchesQuery(post, "#")).toBe(false);
});

test("matchesQuery ignores replies and non-post kinds", () => {
  expect(matchesQuery({ kind: "post", text: "hi", replyTo: "x" }, "hi")).toBe(false);
  expect(matchesQuery({ kind: "repost", text: "hi", target: "x" }, "hi")).toBe(false);
  expect(matchesQuery({ kind: "like", target: "x" }, "hi")).toBe(false);
  expect(matchesQuery(null, "hi")).toBe(false);
});

test("a profile event signs and verifies; tampering breaks it", async () => {
  const { priv, pubHex } = makeKeypair();
  const body = sanitizeProfile({ name: "Grace", bio: "hopper", links: ["https://navy.mil/x"] });
  const ev = await makeEvent({ kind: EVENT_KINDS.PROFILE, author: pubHex, ts: 7, ...body }, priv);
  expect(await verifyEvent(ev)).toBe(true);
  expect(await verifyEvent({ ...ev, bio: "tampered" })).toBe(false);
});

test("search retains legacy numeric text and native query coercion", () => {
  expect(matchesQuery({ kind: "post", text: 42 }, 4)).toBe(true);
  expect(matchesQuery({ kind: "post", text: 42 }, "#4")).toBe(false);
  expect(matchesQuery(null, 42)).toBe(false);
  const hints: string[] = [];
  const query = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(query);
      hints.push(hint);
      return "  WORLD ";
    },
  };
  expect(matchesQuery({ kind: "post", text: "hello world" }, query)).toBe(true);
  expect(hints).toEqual(["string"]);
  const failure = new Error("query coercion failed");
  try {
    matchesQuery(
      { kind: "post", text: "hello" },
      {
        toString() {
          throw failure;
        },
      },
    );
    throw new Error("coercion failure must escape");
  } catch (error) {
    expect(error).toBe(failure);
  }
});
