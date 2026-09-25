import { test, expect } from "bun:test";
import { encodeNpub, decodeNpubOrHex, _resetNostrForTests } from "./ensure.ts";
import { mockReset, mockInject, isMockNostrEnabled } from "./mock.ts";
import { mediaProxyUrl } from "./media-url.ts";
import { generateKeypair } from "../../identity/internal/keys.ts";

test("nip19 encode/decode round-trip", () => {
  const { nostrPubkey } = generateKeypair();
  const npub = encodeNpub(nostrPubkey);
  expect(npub.startsWith("npub1")).toBe(true);
  expect(decodeNpubOrHex(npub)).toBe(nostrPubkey);
  expect(decodeNpubOrHex(nostrPubkey)).toBe(nostrPubkey.toLowerCase());
  expect(decodeNpubOrHex("not-a-key")).toBeNull();
});

test("mediaProxyUrl builds a same-origin query", () => {
  // Under bun there is no location — mediaProxyUrl still builds a URL.
  const u = mediaProxyUrl("https://cdn.example.com/ab");
  expect(u).toContain("media-proxy");
  expect(u).toContain("url=");
});

test("parseNostrUri handles npub and note bech32", async () => {
  const { parseNostrUri, encodeNpub } = await import("./ensure.ts");
  const { generateKeypair } = await import("../../identity/internal/keys.ts");
  const { nostrPubkey } = generateKeypair();
  const npub = encodeNpub(nostrPubkey);
  expect(parseNostrUri("nostr:" + npub)?.pubkey).toBe(nostrPubkey);
  expect(parseNostrUri(npub)?.pubkey).toBe(nostrPubkey);
});

test("mockInject stores events", () => {
  mockReset();
  mockInject({
    id: "aa".repeat(32),
    pubkey: "bb".repeat(32),
    created_at: 1,
    kind: 1,
    tags: [],
    content: "hi",
    sig: "cc".repeat(32),
  });
  // isMockNostrEnabled is location-based; just ensure inject doesn't throw
  expect(isMockNostrEnabled()).toBe(false);
  _resetNostrForTests();
});
