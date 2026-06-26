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
} from "./protocol.js";

// Generate a throwaway Ed25519 keypair + its raw-hex public key.
async function makeKeypair() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubHex = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
  return { kp, pubHex };
}

test("canonicalize is stable regardless of key order and excludes sig", () => {
  const a = canonicalize({ kind: "post", author: "aa", ts: 5, text: "hi", sig: "ZZZ", id: "x" });
  const b = canonicalize({ id: "x", text: "hi", ts: 5, author: "aa", kind: "post", sig: "QQQ" });
  expect(a).toBe(b);
  expect(a).not.toContain("ZZZ");
  expect(a).not.toContain("QQQ");
});

test("makeEvent produces a verifiable, content-addressed post", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1000, text: "hello chirp" },
    kp.privateKey,
  );
  expect(ev.kind).toBe("post");
  expect(ev.text).toBe("hello chirp");
  expect(ev.id).toBe(await eventId(ev));
  expect(await verifyEvent(ev)).toBe(true);
});

test("tampering with text fails verification", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1000, text: "hello" },
    kp.privateKey,
  );
  const forged = { ...ev, text: "goodbye" };
  expect(await verifyEvent(forged)).toBe(false);
});

test("JSON round-trip preserves numeric ts and verifies", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: Date.now(), text: "round-trip" },
    kp.privateKey,
  );
  expect(typeof ev.ts).toBe("number");
  const parsed = JSON.parse(JSON.stringify(ev));
  expect(typeof parsed.ts).toBe("number");
  expect(await verifyEvent(parsed)).toBe(true);
});

test("a wrong author pubkey fails verification", async () => {
  const { kp, pubHex } = await makeKeypair();
  const other = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 1, text: "x" },
    kp.privateKey,
  );
  const lyingAuthor = { ...ev, author: other.pubHex };
  expect(await verifyEvent(lyingAuthor)).toBe(false);
});

test("a reply is a post carrying replyTo, and verifies", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(
    { kind: EVENT_KINDS.POST, author: pubHex, ts: 5, text: "re: hi", replyTo: "parent-id" },
    kp.privateKey,
  );
  expect(ev.kind).toBe("post");
  expect(ev.replyTo).toBe("parent-id");
  expect(await verifyEvent(ev)).toBe(true);
});

test("like and repost events verify and carry target", async () => {
  const { kp, pubHex } = await makeKeypair();
  const like = await makeEvent(
    { kind: EVENT_KINDS.LIKE, author: pubHex, ts: 1, target: "post-id" },
    kp.privateKey,
  );
  const repost = await makeEvent(
    { kind: EVENT_KINDS.REPOST, author: pubHex, ts: 2, target: "post-id", comment: "nice" },
    kp.privateKey,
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
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const hex = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ev = await makeEvent(
    {
      kind: EVENT_KINDS.POST,
      author: hex,
      ts: 123,
      text: "pic",
      media: { hash: "deadbeef", mime: "image/jpeg", w: 800, h: 600 },
    },
    kp.privateKey,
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
    links: Array.from({ length: 10 }, (_, i) => `https://e.com/${i}`),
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
  const { kp, pubHex } = await makeKeypair();
  const body = sanitizeProfile({ name: "Grace", bio: "hopper", links: ["https://navy.mil/x"] });
  const ev = await makeEvent(
    { kind: EVENT_KINDS.PROFILE, author: pubHex, ts: 7, ...body },
    kp.privateKey,
  );
  expect(await verifyEvent(ev)).toBe(true);
  expect(await verifyEvent({ ...ev, bio: "tampered" })).toBe(false);
});
