import { test, expect } from "bun:test";
import { makeEvent, verifyEvent, eventId, canonicalize, EVENT_KINDS } from "./protocol.js";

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
