import { test, expect } from "bun:test";
import { makeEvent, verifyEvent, eventId, canonicalize, EVENT_KINDS } from "./protocol.ts";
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
    title: "日本",
    body: "雪",
    sig: "excluded",
    media: { hash: "a", mime: "image/png", w: 0.1 + 0.2 },
    extra: undefined,
  };
  const { sig: _sig, ...signed } = event;
  expect(canonicalize(event)).toBe(oldCanonicalJSON(signed));
});

test("a peer event with a lossy array is rejected without throwing", async () => {
  const { priv, pubHex } = makeKeypair();
  const event = await makeEvent(postFields(pubHex), priv);
  expect(await verifyEvent({ ...event, extra: [undefined] })).toBe(false);
});

// Generate a throwaway secp keypair + its raw-hex public key.
function makeKeypair() {
  const kp = generateKeypair();
  const priv = kp.nostrPrivKey;
  return {
    priv: async (m: Uint8Array) => bytesToHex(await signBytes(priv, m)),
    pubHex: kp.nostrPubkey,
  };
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
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(postFields(pubHex), priv);
  expect(ev.kind).toBe("post");
  expect(ev.title).toBe("Hello");
  expect(ev.id).toBe(await eventId(ev));
  expect(await verifyEvent(ev)).toBe(true);
});

test("tampering with the title fails verification", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(postFields(pubHex), priv);
  expect(await verifyEvent({ ...ev, title: "Forged" })).toBe(false);
});

test("tampering with the body fails verification", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(postFields(pubHex), priv);
  expect(await verifyEvent({ ...ev, body: "tampered" })).toBe(false);
});

test("an author cannot be impersonated by another keypair", async () => {
  const a = makeKeypair();
  const b = makeKeypair();
  // Sign with A's key but claim B is the author.
  const ev = await makeEvent(postFields(b.pubHex), a.priv);
  expect(await verifyEvent(ev)).toBe(false);
});

test("non-post kinds are rejected", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(postFields(pubHex, { kind: "like" }), priv);
  expect(await verifyEvent(ev)).toBe(false);
});

test("JSON round-trip preserves numeric ts and verifies", async () => {
  const { priv, pubHex } = makeKeypair();
  const ev = await makeEvent(postFields(pubHex, { ts: Date.now() }), priv);
  expect(typeof ev.ts).toBe("number");
  const parsed: unknown = JSON.parse(JSON.stringify(ev));
  expect(parsed).toHaveProperty("ts", ev.ts);
  expect(await verifyEvent(parsed)).toBe(true);
});
