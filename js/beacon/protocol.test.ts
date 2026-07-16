import { test, expect } from "bun:test";
import { makeEvent, verifyEvent, eventId, canonicalize, EVENT_KINDS } from "./protocol.ts";

// Generate a throwaway Ed25519 keypair + its raw-hex public key.
async function makeKeypair() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubHex = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
  return { kp, pubHex };
}

function postFields(pubHex: string, over = {}) {
  return {
    kind: EVENT_KINDS.POST,
    author: pubHex,
    ts: 1000,
    title: "Hello",
    body: "First post on my feed.",
    ...over,
  };
}

test("canonicalize is stable regardless of key order and excludes sig", () => {
  const a = canonicalize({ kind: "post", author: "aa", ts: 5, title: "t", body: "b", sig: "ZZZ" });
  const b = canonicalize({ body: "b", title: "t", ts: 5, author: "aa", kind: "post", sig: "QQQ" });
  expect(a).toBe(b);
  expect(a).not.toContain("ZZZ");
  expect(a).not.toContain("QQQ");
});

test("makeEvent produces a verifiable, content-addressed post", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(postFields(pubHex), kp.privateKey);
  expect(ev.kind).toBe("post");
  expect(ev.title).toBe("Hello");
  expect(ev.id).toBe(await eventId(ev));
  expect(await verifyEvent(ev)).toBe(true);
});

test("tampering with the title fails verification", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(postFields(pubHex), kp.privateKey);
  expect(await verifyEvent({ ...ev, title: "Forged" })).toBe(false);
});

test("tampering with the body fails verification", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(postFields(pubHex), kp.privateKey);
  expect(await verifyEvent({ ...ev, body: "tampered" })).toBe(false);
});

test("an author cannot be impersonated by another keypair", async () => {
  const a = await makeKeypair();
  const b = await makeKeypair();
  // Sign with A's key but claim B is the author.
  const ev = await makeEvent(postFields(b.pubHex), a.kp.privateKey);
  expect(await verifyEvent(ev)).toBe(false);
});

test("non-post kinds are rejected", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(postFields(pubHex, { kind: "like" }), kp.privateKey);
  expect(await verifyEvent(ev)).toBe(false);
});

test("JSON round-trip preserves numeric ts and verifies", async () => {
  const { kp, pubHex } = await makeKeypair();
  const ev = await makeEvent(postFields(pubHex, { ts: Date.now() }), kp.privateKey);
  expect(typeof ev.ts).toBe("number");
  const parsed = JSON.parse(JSON.stringify(ev));
  expect(typeof parsed.ts).toBe("number");
  expect(await verifyEvent(parsed)).toBe(true);
});
