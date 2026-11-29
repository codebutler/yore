import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestServiceStorage } from "../../sdk/platform/service-storage-test-fixture.ts";
import { exportProfileStorage } from "../../sdk/platform/profile-transfer.ts";
import type { StorageHost } from "../../sdk/platform/storage-host.ts";
import { exportDiskJournalTransfer } from "../../sdk/system/files/internal/disk-journal-transfer.ts";
import { createNativeSqliteUserFsStorage } from "../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts";
import { USER_FS_ROOT_ID } from "../../sdk/system/files/internal/user-fs-contract.ts";
import { inventoryUserFs } from "../../sdk/system/files/internal/user-fs-inventory.ts";
import { exportUserFsTransfer } from "../../sdk/system/files/internal/user-fs-transfer.ts";
import { generateKeypair } from "../../sdk/system/identity/internal/keys.ts";
import { sealIdentityTransfer } from "../../sdk/system/identity/internal/identity-transfer.ts";
import {
  exportLocalMediaTransfer,
  mediaSha256,
} from "../../sdk/system/nostr/internal/local-media-transfer.ts";
import { exportNdkCacheTransfer } from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";
import { inspectBrowserProfileOwners } from "../profile/inspect-browser-profile.ts";
import { composeNativeProfileTransfer } from "./compose-profile-transfer.ts";
import { createNativeDiskJournal } from "./disk-journal.ts";
import { createNativeIdentity, createNativeStorage, startNativeDesktop } from "./desktop.ts";

async function bytes(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

test.skipIf(process.platform !== "darwin")(
  "six browser sections become one new profile; existing roots and failed transfers stay untouched",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "yore-profile-compose-test-"));
    const old = join(scratch, "old");
    const target = join(scratch, "new");
    const sourceRoot = join(scratch, "source-vfs");
    const passphrase = "a private test passphrase";
    try {
      await Bun.write(old, "keep");
      const settings: StorageHost = {
        local: {
          get: (key) => (key === "yore.theme" ? "dark" : null),
          set: () => {},
          delete: () => {},
          clear: () => {},
          entries: () => [["yore.theme", "dark"]],
        },
        session: {
          get: () => null,
          set: () => {},
          delete: () => {},
          clear: () => {},
          entries: () => [],
        },
        onLocalChange: () => () => {},
      };
      const storage = join(scratch, "storage.json");
      const services = createTestServiceStorage();
      await mkdir(sourceRoot);
      const fs = createNativeSqliteUserFsStorage({ rootDirectory: sourceRoot });
      await fs.ready();
      const userFs = join(scratch, "files.ndjson");
      try {
        await writeFile(userFs, await bytes(exportUserFsTransfer(await inventoryUserFs(fs))));
      } finally {
        await fs.dispose();
      }
      const keys = generateKeypair();
      const identity = join(scratch, "identity.json");
      await writeFile(
        identity,
        await sealIdentityTransfer(
          { identity: { ...keys, screenName: "Ada", profile: "", prefs: {} }, neighbors: null },
          passphrase,
        ),
      );
      const path = "/Home/Library/Linux/disks/vdb.journal/frame-00000001/chunk-00000000";
      const diskJournal = join(scratch, "disk.ndjson");
      await writeFile(
        diskJournal,
        await bytes(
          exportDiskJournalTransfer(
            // oxlint-disable-next-line typescript/require-await -- Streaming fixture preserves asynchronous iteration and rejection scheduling.
            (async function* () {
              yield { mode: "mmu" as const, path, blob: new Blob([new Uint8Array([0, 255])]) };
            })(),
          ),
        ),
      );
      const media = join(scratch, "media.ndjson");
      const image = new Uint8Array([1, 2, 3]);
      const hash = await mediaSha256(image);
      const url = `https://browser.example/media/${hash}`;
      await services.transaction("nostr", ["uploads"], "readwrite", (tx) =>
        tx.put("uploads", "upload-1", {
          id: "upload-1",
          sha256: hash,
          url,
          server: "https://browser.example (local)",
          mime: "image/png",
          size: 3,
          uploadedAt: 1,
          sourceApp: "chirp",
        }),
      );
      await writeFile(storage, JSON.stringify(await exportProfileStorage(settings, services)));
      await writeFile(
        media,
        await bytes(
          exportLocalMediaTransfer(
            "https://browser.example",
            // oxlint-disable-next-line typescript/require-await -- Streaming fixture preserves asynchronous iteration and rejection scheduling.
            (async function* () {
              yield { url, mime: "image/png", blob: new Blob([image]) };
            })(),
          ),
        ),
      );
      const ndkCache = join(scratch, "ndk.ndjson");
      await writeFile(
        ndkCache,
        await bytes(
          exportNdkCacheTransfer(
            true,
            180,
            // oxlint-disable-next-line typescript/require-await -- Streaming fixture preserves asynchronous iteration and rejection scheduling.
            (async function* () {
              yield {
                store: "unpublishedEvents" as const,
                key: "pending-1",
                value: { id: "pending-1", event: { content: "draft" } },
              };
            })(),
          ),
        ),
      );
      const inventory = await inspectBrowserProfileOwners({
        indexedDB: {
          databases: () =>
            promiseFrom(() => [
              { name: "yore-vfs" },
              { name: "yore-identity" },
              { name: "yore-host-mounts" },
              { name: "yore-linux-disk-mmu" },
              { name: "yore-ndk-cache" },
            ]),
        },
        caches: { keys: () => promiseFrom(() => ["yore-media-local-v1"]) },
        localStorage: { length: 1 },
      });
      const sources = {
        inventory,
        hostMounts: { schema: 1 as const, owner: "yore-host-mounts" as const, grants: [] },
        storage,
        userFs,
        identity,
        identityPassphrase: passphrase,
        diskJournal,
        localMedia: media,
        ndkCache,
      };
      await composeNativeProfileTransfer(sources, target);
      expect(
        JSON.parse(await readFile(join(target, "profile-import-receipt.json"), "utf8")),
      ).toMatchObject({
        schema: 1,
        localSettingCount: 1,
        browserHostMounts: "verified-empty",
      });
      const nativeSettings = createNativeStorage(target);
      try {
        expect(nativeSettings.local.get("yore.theme")).toBe("dark");
      } finally {
        nativeSettings.dispose();
      }
      const nativeIdentity = createNativeIdentity(target);
      try {
        expect((await nativeIdentity.getIdentity())?.nostrPubkey).toBe(keys.nostrPubkey);
      } finally {
        nativeIdentity.dispose();
      }
      const nativeFs = createNativeSqliteUserFsStorage({ rootDirectory: target });
      try {
        await nativeFs.ready();
        expect(await nativeFs.read((tx) => tx.getRecord(USER_FS_ROOT_ID))).toBeDefined();
      } finally {
        await nativeFs.dispose();
      }
      expect([
        ...new Uint8Array(
          await required(
            await createNativeDiskJournal(target).read("mmu", path),
            "scripts/native/compose-profile-transfer.test.ts:188",
          ).arrayBuffer(),
        ),
      ]).toEqual([0, 255]);
      expect([...new Uint8Array(await readFile(join(target, "local-media", hash)))]).toEqual([
        1, 2, 3,
      ]);
      const ndkReceipt: unknown = JSON.parse(
        await readFile(join(target, "ndk-cache-import-receipt.json"), "utf8"),
      );
      expect(ndkReceipt).toMatchObject({ present: true, version: 180, count: 1 });
      const ndkSqlite = new (await import("bun:sqlite")).Database(
        join(target, "yore-ndk-cache.sqlite3"),
        { readonly: true },
      );
      try {
        expect(
          JSON.parse(
            required(
              ndkSqlite
                .query<{ value: string }, []>(
                  "SELECT value FROM cache_record WHERE store='unpublishedEvents'",
                )
                .get(),
              "scripts/native/compose-profile-transfer.test.ts:205",
            ).value,
          ),
        ).toEqual({ id: "pending-1", event: { content: "draft" } });
      } finally {
        ndkSqlite.close();
      }
      const library = process.env.YORE_SKIA_FFI_LIBRARY;
      if (library) {
        const desktop = await startNativeDesktop({
          library,
          profile: target,
          bootUser: "Transfer Test",
          headless: { scale: 1 },
        });
        try {
          await desktop.ready;
          const screenshot = desktop.renderer.screenshot();
          expect(screenshot.length).toBeGreaterThan(100);
          if (process.env.YORE_PROFILE_TRANSFER_SCREENSHOT)
            await writeFile(process.env.YORE_PROFILE_TRANSFER_SCREENSHOT, screenshot);
        } finally {
          await desktop.dispose();
          await desktop.closed;
        }
        const reopened = createNativeIdentity(target);
        try {
          expect((await reopened.getIdentity())?.nostrPubkey).toBe(keys.nostrPubkey);
        } finally {
          reopened.dispose();
        }
      }
      const manifest = join(scratch, "manifest.json");
      await writeFile(
        manifest,
        JSON.stringify({
          schema: 1,
          inventory,
          hostMounts: sources.hostMounts,
          storage,
          userFs,
          identity,
          diskJournal,
          localMedia: media,
          ndkCache,
        }),
      );
      const cliTarget = join(scratch, "from-cli");
      const cli = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "compose-profile-transfer.ts"),
          manifest,
          cliTarget,
        ],
        { stdin: new Blob([passphrase]), stdout: "pipe", stderr: "pipe" },
      );
      const [code, stderr] = await Promise.all([cli.exited, new Response(cli.stderr).text()]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(await Bun.file(join(cliTarget, "profile-import-receipt.json")).exists()).toBe(true);
      {
        expect(composeNativeProfileTransfer(sources, target)).rejects.toThrow(
          "Profile destination exists",
        );
        await Promise.resolve();
      }
      expect(await readFile(old, "utf8")).toBe("keep");
      const link = join(scratch, "linked-profile");
      await symlink(old, link);
      {
        expect(composeNativeProfileTransfer(sources, link)).rejects.toThrow(
          "Profile destination exists",
        );
        await Promise.resolve();
      }
      const unknownInventory = await inspectBrowserProfileOwners({
        indexedDB: { databases: () => promiseFrom(() => [{ name: "unknown-program" }]) },
        caches: { keys: () => promiseFrom(() => []) },
        localStorage: { length: 1 },
      });
      {
        expect(
          composeNativeProfileTransfer(
            { ...sources, inventory: unknownInventory },
            join(scratch, "unknown-owner"),
          ),
        ).rejects.toThrow("Unknown browser storage owner");
        await Promise.resolve();
      }
      {
        expect(
          composeNativeProfileTransfer(
            { ...sources, hostMounts: undefined },
            join(scratch, "missing-grant-inventory"),
          ),
        ).rejects.toThrow("read-only grant inventory");
        await Promise.resolve();
      }
      {
        expect(
          composeNativeProfileTransfer(
            {
              ...sources,
              hostMounts: {
                schema: 1,
                owner: "yore-host-mounts",
                grants: [{ key: "documents", name: "Documents" }],
              },
            },
            join(scratch, "needs-reauthorization"),
          ),
        ).rejects.toThrow("native reauthorization: Documents");
        await Promise.resolve();
      }
      const emptyMedia = join(scratch, "empty-media.ndjson");
      await writeFile(
        emptyMedia,
        await bytes(exportLocalMediaTransfer("https://browser.example", (async function* () {})())),
      );
      {
        expect(
          composeNativeProfileTransfer(
            { ...sources, localMedia: emptyMedia },
            join(scratch, "missing-media"),
          ),
        ).rejects.toThrow("no transferred bytes");
        await Promise.resolve();
      }
      const emptyNdk = join(scratch, "empty-ndk.ndjson");
      await writeFile(
        emptyNdk,
        await bytes(exportNdkCacheTransfer(false, 0, (async function* () {})())),
      );
      {
        expect(
          composeNativeProfileTransfer(
            { ...sources, ndkCache: emptyNdk },
            join(scratch, "missing-ndk"),
          ),
        ).rejects.toThrow("NDK cache presence changed");
        await Promise.resolve();
      }
      const noNdkInventory = await inspectBrowserProfileOwners({
        indexedDB: {
          databases: () =>
            promiseFrom(() =>
              inventory.owners
                .filter((owner) => owner.kind === "indexeddb" && owner.name !== "yore-ndk-cache")
                .map((owner) => ({ name: owner.name })),
            ),
        },
        caches: {
          keys: () =>
            promiseFrom(() =>
              inventory.owners.filter((owner) => owner.kind === "cache").map((owner) => owner.name),
            ),
        },
        localStorage: { length: 1 },
      });
      const withoutNdk = join(scratch, "without-ndk");
      await composeNativeProfileTransfer(
        { ...sources, inventory: noNdkInventory, ndkCache: emptyNdk },
        withoutNdk,
      );
      expect(
        JSON.parse(await readFile(join(withoutNdk, "ndk-cache-import-receipt.json"), "utf8")),
      ).toMatchObject({ present: false, count: 0 });
      await writeFile(media, "corrupt");
      {
        expect(composeNativeProfileTransfer(sources, join(scratch, "failed"))).rejects.toThrow();
        await Promise.resolve();
      }
      expect(
        (await readdir(scratch)).some((name) => name.startsWith(".yore-profile-import-")),
      ).toBe(false);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
