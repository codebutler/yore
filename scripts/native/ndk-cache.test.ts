import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NDKEvent } from "../../vendor/ndk/ndk.mjs";
import {
  exportNdkCacheTransfer,
  type NdkCacheRow,
} from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";
import { stageNdkCacheTransfer } from "./stage-ndk-cache-transfer.ts";
import { NativeNdkCache } from "./ndk-cache.ts";
import { startNativeDesktop } from "./desktop.ts";
import { ensureNostr } from "../../sdk/system/nostr/internal/ensure.ts";

test("native NDK reads transferred events, profiles, drafts and decrypted content, then persists updates", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-native-ndk-test-"));
  const id = "a".repeat(64);
  const wrapper = "b".repeat(64);
  const pubkey = "c".repeat(64);
  const raw = {
    id,
    pubkey,
    kind: 1,
    created_at: 123,
    tags: [["t", "Yore"]],
    content: "hello",
    sig: "d".repeat(128),
  };
  const event = new NDKEvent(undefined, raw);
  const rows: NdkCacheRow[] = [
    { store: "decryptedEvents", key: wrapper, value: { id: wrapper, event: JSON.stringify(raw) } },
    {
      store: "events",
      key: id,
      value: { id, pubkey, kind: 1, createdAt: 123, event: event.serialize(false, true) },
    },
    { store: "profiles", key: pubkey, value: { pubkey, name: "Ada", cachedAt: 10 } },
    {
      store: "unpublishedEvents",
      key: id,
      value: { id, event: raw, relays: { "wss://relay.example": false } },
    },
  ];
  try {
    const transfer = join(root, "ndk.ndjson");
    const chunks: Uint8Array[] = [];
    for await (const chunk of exportNdkCacheTransfer(
      true,
      180,
      // oxlint-disable-next-line typescript/require-await -- The exporter contract requires an AsyncIterable; preserve asynchronous fixture delivery.
      (async function* () {
        yield* rows;
      })(),
    ))
      chunks.push(chunk);
    await writeFile(transfer, new Uint8Array(await new Blob(chunks).arrayBuffer()));
    const profile = join(root, "stage");
    await stageNdkCacheTransfer(transfer, profile);
    const cache = new NativeNdkCache(profile);
    try {
      const received: { event: { id: string; content: string }; fromCache: boolean }[] = [];
      await cache.query({
        filters: [{ authors: [pubkey], kinds: [1], "#t": ["yore"] }],
        eventReceived: (found, _relay, fromCache) =>
          received.push({ event: found as { id: string; content: string }, fromCache }),
      });
      expect(
        received.map(({ event: found, fromCache }) => [found.id, found.content, fromCache]),
      ).toEqual([[id, "hello", true]]);
      const newerId = "f".repeat(64);
      await cache.setEvent(
        new NDKEvent(undefined, {
          ...raw,
          id: newerId,
          created_at: 124,
          content: "newer",
        }),
        [],
      );
      const newest: string[] = [];
      await cache.query({
        filters: [{ authors: [pubkey], kinds: [1], limit: 1 }],
        eventReceived: (found) => newest.push((found as { id: string }).id),
      });
      expect(newest).toEqual([newerId]);
      expect(cache.fetchProfileSync(pubkey)?.name).toBe("Ada");
      expect((await cache.getProfiles({ contains: "ada" })).has(pubkey)).toBe(true);
      expect(
        (await cache.getUnpublishedEvents()).map(({ event: draft, relays }) => [
          (draft as { id: string }).id,
          relays,
        ]),
      ).toEqual([[id, ["wss://relay.example"]]]);
      expect(((await cache.getDecryptedEvent(wrapper)) as { content: string }).content).toBe(
        "hello",
      );
      const metadata = new NDKEvent(undefined, {
        id: "e".repeat(64),
        pubkey,
        kind: 0,
        created_at: 124,
        tags: [],
        content: JSON.stringify({ name: "Ada Byron", display_name: "Ada B." }),
      });
      await cache.setEvent(metadata, []);
      expect(cache.fetchProfileSync(pubkey)?.displayName).toBe("Ada B.");
      cache.saveProfile(pubkey, { name: "Ada Lovelace" });
      cache.saveNip05("ada@example.test", { pubkey });
      await cache.addDecryptedEvent("new-wrapper", event);
      await cache.discardUnpublishedEvent(id);
    } finally {
      cache.close();
    }
    const reopened = new NativeNdkCache(profile);
    try {
      expect(reopened.fetchProfileSync(pubkey)?.name).toBe("Ada Lovelace");
      expect(await reopened.loadNip05("ada@example.test")).toEqual({ pubkey });
      expect(((await reopened.getDecryptedEvent("new-wrapper")) as { id: string }).id).toBe(id);
      expect(await reopened.getUnpublishedEvents()).toEqual([]);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "darwin" || !process.env.YORE_SKIA_FFI_LIBRARY)(
  "native desktop binds its SQLite NDK cache and a second profile gets a fresh adapter",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yore-native-ndk-session-test-"));
    const library = required(
      process.env.YORE_SKIA_FFI_LIBRARY,
      "scripts/native/ndk-cache.test.ts:131",
    );
    try {
      const adapters: unknown[] = [];
      for (const name of ["first", "second"]) {
        const profile = join(root, name);
        if (name === "first") {
          const source = join(root, "session-ndk.ndjson");
          const parts: Uint8Array[] = [];
          for await (const part of exportNdkCacheTransfer(
            true,
            180,
            // oxlint-disable-next-line typescript/require-await -- The exporter contract requires an AsyncIterable; preserve asynchronous fixture delivery.
            (async function* () {
              yield {
                store: "unpublishedEvents" as const,
                key: "draft-1",
                value: {
                  id: "draft-1",
                  event: {
                    id: "draft-1",
                    pubkey: "a".repeat(64),
                    kind: 1,
                    created_at: 1,
                    tags: [],
                    content: "pending",
                  },
                  relays: {},
                },
              };
            })(),
          ))
            parts.push(part);
          await writeFile(source, new Uint8Array(await new Blob(parts).arrayBuffer()));
          await stageNdkCacheTransfer(source, profile);
        }
        const desktop = await startNativeDesktop({
          library,
          profile,
          bootUser: "NDK Cache Test",
          headless: { scale: 1 },
        });
        try {
          await desktop.ready;
          const handle = await ensureNostr();
          const adapter = (handle.ndk as { cacheAdapter?: unknown } | null)?.cacheAdapter;
          expect(adapter).toBeInstanceOf(NativeNdkCache);
          expect((await (adapter as NativeNdkCache).getUnpublishedEvents()).length).toBe(
            name === "first" ? 1 : 0,
          );
          adapters.push(adapter);
        } finally {
          await desktop.dispose();
          await desktop.closed;
        }
      }
      expect(adapters[0]).not.toBe(adapters[1]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
