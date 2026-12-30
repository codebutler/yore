import { test, expect, spyOn } from "bun:test";
import {
  decodeNpubOrHex,
  disposeNostrSession,
  encodeNpub,
  ensureNostr,
  nostrAccount,
  _resetNostrForTests,
} from "./ensure.ts";
import { mockReset, mockInject, isMockNostrEnabled } from "./mock.ts";
import * as relays from "./relays.ts";
import { mediaProxyUrl } from "./media-url.ts";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { bindIdentityPersistence } from "../../identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../../identity/internal/identity-storage.ts";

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

/** Runs `work` with an identity kept in memory; answers the relays it called. */
async function relaysCalled(work: () => Promise<void>): Promise<string[]> {
  let stored: IdentityRecord | null = null;
  const release = bindIdentityPersistence({
    getIdentity: () => Promise.resolve(stored),
    setIdentity: (record) => {
      stored = record;
      return Promise.resolve();
    },
    readNeighborIdentity: () => Promise.resolve(null),
    writeNeighborIdentity: () => Promise.resolve(),
  });
  const called: string[] = [];
  const before = globalThis.WebSocket;
  globalThis.WebSocket = function (url: string | URL) {
    called.push(String(url));
    throw new Error("This test calls nobody.");
  } as unknown as typeof WebSocket;
  try {
    await work();
  } finally {
    globalThis.WebSocket = before;
    _resetNostrForTests();
    release();
  }
  return called;
}

test("who the user is on Nostr is answered here, without a call to a relay", async () => {
  const called = await relaysCalled(async () => {
    const { pubkey, npub, mock } = await nostrAccount();
    expect(pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(npub).toBe(encodeNpub(pubkey));
    expect(mock).toBe(false);
  });
  expect(called).toEqual([]);
});

test("a desktop under test keeps Nostr in memory, whatever its relay", async () => {
  const before = process.env["YORE_NET_TEST_RELAY"];
  try {
    for (const relay of ["ws://127.0.0.1:8765/", "a slip"]) {
      process.env["YORE_NET_TEST_RELAY"] = relay;
      const called = await relaysCalled(async () => {
        const nostr = await ensureNostr();
        expect(nostr.mock).toBe(true);
        const note = await nostr.publish({ kind: 1, content: "hello" });
        expect((await nostr.query([{ ids: [note.id] }])).map((n) => n.content)).toEqual(["hello"]);
        expect((await nostrAccount()).mock).toBe(true);
      });
      expect(called).toEqual([]);
    }
  } finally {
    if (before === undefined) delete process.env["YORE_NET_TEST_RELAY"];
    else process.env["YORE_NET_TEST_RELAY"] = before;
    mockReset();
  }
});

test("the network in memory that stood in for a failed start ends with its session", async () => {
  const failing = spyOn(relays, "userRelays").mockImplementation(() => {
    throw new Error("no relays to be read");
  });
  try {
    await relaysCalled(async () => {
      expect((await ensureNostr()).mock).toBe(true);
      expect((await nostrAccount()).mock).toBe(true);
      await disposeNostrSession();
      expect((await nostrAccount()).mock).toBe(false);
    });
  } finally {
    failing.mockRestore();
    mockReset();
  }
});
