function parseJson(text: string): unknown {
  return JSON.parse(text);
}
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportNdkCacheTransfer,
  parseNdkCacheTransfer,
  type NdkCacheRow,
} from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";
import { stageNdkCacheTransfer } from "./stage-ndk-cache-transfer.ts";

async function transfer(rows: readonly NdkCacheRow[], present = true): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of exportNdkCacheTransfer(
    present,
    present ? 180 : 0,
    // oxlint-disable-next-line typescript/require-await -- Streaming fixture preserves asynchronous iteration and rejection scheduling.
    (async function* () {
      yield* rows;
    })(),
  ))
    parts.push(part);
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

test("NDK cache transfer stages exact rows, including unpublished and decrypted events", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-ndk-transfer-test-"));
  try {
    const rows: NdkCacheRow[] = [
      {
        store: "decryptedEvents",
        key: "wrapper-1",
        value: { id: "wrapper-1", event: JSON.stringify({ content: "private note" }) },
      },
      {
        store: "eventRelays",
        key: ["event-1", "wss://relay.example"],
        value: { eventId: "event-1", relayUrl: "wss://relay.example", seenAt: 1 },
      },
      {
        store: "events",
        key: "event-1",
        value: { id: "event-1", pubkey: "pubkey-1", kind: 1, event: "x".repeat(256_000) },
      },
      {
        store: "unpublishedEvents",
        key: "pending-1",
        value: { id: "pending-1", event: { content: "unsent draft" }, relays: [] },
      },
    ];
    const source = join(root, "ndk.ndjson");
    await writeFile(source, await transfer(rows));
    const stage = join(root, "stage");
    await stageNdkCacheTransfer(source, stage);
    const receipt: unknown = JSON.parse(
      await readFile(join(stage, "ndk-cache-import-receipt.json"), "utf8"),
    );
    expect(receipt).toMatchObject({
      schema: 1,
      section: "ndk-cache",
      present: true,
      version: 180,
      count: 4,
      stores: { decryptedEvents: 1, eventRelays: 1, events: 1, unpublishedEvents: 1 },
    });
    if (receipt === null || typeof receipt !== "object" || !("sha256" in receipt))
      throw new Error("NDK receipt has no digest");
    expect(receipt.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(join(stage, "yore-ndk-cache.sqlite3"))).mode & 0o777).toBe(0o600);
    const db = new Database(join(stage, "yore-ndk-cache.sqlite3"), { readonly: true });
    try {
      const stored = db
        .query<{ store: string; key: string; value: string }, []>(
          "SELECT store, key, value FROM cache_record ORDER BY store, key",
        )
        .all();
      expect(
        stored.map((row) => ({
          store: row.store,
          key: parseJson(row.key),
          value: parseJson(row.value),
        })),
      ).toEqual(rows);
    } finally {
      db.close();
    }
    const corrupt = new TextDecoder()
      .decode(await transfer(rows))
      .replace("unsent draft", "lost draft!");
    await writeFile(source, corrupt);
    {
      expect(stageNdkCacheTransfer(source, join(root, "bad"))).rejects.toThrow(
        "digest or counts differ",
      );
      await Promise.resolve();
    }
    expect(await readdir(root)).not.toContain("bad");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("NDK cache transfer rejects missing, duplicate and nonportable records", async () => {
  const empty = await transfer([], false);
  const parser = parseNdkCacheTransfer(
    // oxlint-disable-next-line typescript/require-await -- Streaming fixture preserves asynchronous iteration and rejection scheduling.
    (async function* () {
      yield empty;
    })(),
  );
  expect((await parser.next()).value).toMatchObject({ count: 0, present: false, version: 0 });
  const row: NdkCacheRow = { store: "events", key: "one", value: { id: "one" } };
  {
    expect(transfer([row, row])).rejects.toThrow("Duplicate NDK cache key");
    await Promise.resolve();
  }
  {
    expect(
      transfer([{ store: "events", key: "one", value: { id: "one", when: new Date() } }]),
    ).rejects.toThrow("nonportable value");
    await Promise.resolve();
  }
  {
    expect(transfer([{ store: "events", key: "other", value: { id: "one" } }])).rejects.toThrow(
      "key differs",
    );
    await Promise.resolve();
  }
});

test("NDK staging refuses an existing directory without deleting it", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-ndk-transfer-test-"));
  try {
    const source = join(root, "ndk.ndjson");
    const stage = join(root, "existing");
    await writeFile(source, await transfer([]));
    await mkdir(stage);
    await writeFile(join(stage, "keep.txt"), "unchanged");
    {
      expect(stageNdkCacheTransfer(source, stage)).rejects.toThrow();
      await Promise.resolve();
    }
    expect(await readFile(join(stage, "keep.txt"), "utf8")).toBe("unchanged");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
