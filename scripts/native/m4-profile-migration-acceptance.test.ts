import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesToHex } from "../../sdk/std/hex.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import type { HostDirectoryGrant } from "../../sdk/platform/host-directory.ts";
import { exportProfileStorage } from "../../sdk/platform/profile-transfer.ts";
import { createTestServiceStorage } from "../../sdk/platform/service-storage-test-fixture.ts";
import type { StorageHost } from "../../sdk/platform/storage-host.ts";
import {
  inspectBrowserProfileOwners,
  type BrowserHostMountInventory,
} from "../../sdk/platform/profile-bundle.ts";
import { createNativeHostDirectory, readNativeHostMountStore } from "./host-directory.ts";
import { exportDiskJournalTransfer } from "../../sdk/system/files/internal/disk-journal-transfer.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../sdk/system/files/internal/backends/memory-tree-store.ts";
import { createNativeSqliteUserFsStorage } from "../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
  HOME_DIR,
} from "../../sdk/system/files/internal/backends/tree-user-fs.ts";
import type { ByteTree } from "../../sdk/system/files/internal/backends/tree-store.ts";
import { USER_FS_ROOT_ID } from "../../sdk/system/files/internal/user-fs-contract.ts";
import { inventoryUserFs } from "../../sdk/system/files/internal/user-fs-inventory.ts";
import { bindIdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import { generateKeypair } from "../../sdk/system/identity/internal/keys.ts";
import {
  exportLocalMediaTransfer,
  mediaSha256,
} from "../../sdk/system/nostr/internal/local-media-transfer.ts";
import { exportNdkCacheTransfer } from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";
import {
  writeBrowserProfileBundle,
  type BundleByteWriter,
} from "../../sdk/system/profile-migration/internal/browser-exporter.ts";
import { createNativeProfileMigrationHost } from "../../sdk/system/profile-migration/internal/native-host.ts";
import { composeNativeProfileBundle } from "./compose-profile-transfer.ts";
import {
  createNativeIdentity,
  createNativeServiceStorage,
  createNativeStorage,
  startNativeDesktop,
} from "./desktop.ts";
import { createNativeDiskJournal } from "./disk-journal.ts";

async function expectRejects(promise: Promise<unknown>, match?: string): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  if (match) expect((caught as Error).message).toContain(match);
}

async function* asyncItems<T>(items: readonly T[]): AsyncGenerator<T> {
  await Promise.resolve();
  for (const item of items) yield item;
}

/** Wrap MemoryTree so reads return File instances (matching OPFS getFile()). */
function opfsShapedTree(inner: ByteTree): ByteTree {
  return {
    ...inner,
    async read(path) {
      const blob = await inner.read(path);
      const name = path.slice(path.lastIndexOf("/") + 1) || "file";
      return new File([await blob.arrayBuffer()], name, {
        type: blob.type,
        lastModified: 1_700_000_000_000,
      });
    },
  };
}

function fileBundleWriter(destination: string): BundleByteWriter & { aborted: boolean } {
  const chunks: Uint8Array[] = [];
  const state = {
    aborted: false,
    write(bytes: Uint8Array): Promise<void> {
      chunks.push(bytes.slice());
      return Promise.resolve();
    },
    async close(): Promise<void> {
      const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const part of chunks) {
        out.set(part, offset);
        offset += part.byteLength;
      }
      await writeFile(destination, out);
    },
    abort(): Promise<void> {
      state.aborted = true;
      chunks.length = 0;
      return Promise.resolve();
    },
  };
  return state;
}

function makeMemoryStorageHost(entries: [string, string][]): StorageHost {
  const map = new Map(entries);
  return {
    local: {
      get: (key) => map.get(key) ?? null,
      set: (key, value) => {
        map.set(key, value);
      },
      delete: (key) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
      entries: () => [...map.entries()],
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
}

test.skipIf(process.platform !== "darwin")(
  "M4 real-profile OPFS unified export -> native import preserves every owner and reauthorizes host mounts",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "yore-m4-opfs-"));
    const docsDir = join(scratch, "HostDocuments");
    const projectsDir = join(scratch, "HostProjects");
    const bundlePath = join(scratch, "real-profile.yoreprofile");
    const targetReauth = join(scratch, "native-profile-reauth");
    const targetDeferred = join(scratch, "native-profile-deferred");
    const passphrase = "a-real-m4-transfer-passphrase-2026";
    const keys = generateKeypair();
    const neighborIdentity = {
      pubkey: keys.nostrPubkey,
      hostname: "yore-opfs-mac",
      sharedPaths: ["/Home/Shared"],
      sharingEnabled: true,
      createdTs: 1_700_000_000_000,
    };

    try {
      await mkdir(docsDir);
      await mkdir(projectsDir);
      await writeFile(join(docsDir, "readme.txt"), "host docs live content");
      await writeFile(join(projectsDir, "app.ts"), "export const ok = true;\n");

      // 1. Build a rich OPFS-shaped TreeUserFsStorage (including >64 KiB File, forks, versions, sessions, trash, unrowed file)
      const rawTree = createMemoryByteTree();
      const tree = opfsShapedTree(rawTree);
      const meta = createMemoryMetaStore();
      const treeStorage = createTreeUserFsStorage({
        tree,
        meta,
        name: "opfs:yorefs",
        ownerId: "browser-tab-1",
        aliveOwners: () => Promise.resolve(new Set(["browser-tab-1"])),
      });
      const vfs = createTreeUserFs(treeStorage);
      await vfs.init();

      await vfs.mkdir("/Documents");
      await vfs.mkdir("/Trash");
      const note = await vfs.write("/Documents/journal.txt", {
        type: "note",
        body: "first draft",
      });
      const session = await vfs.beginSessionById(note.id, { app: "text" });
      await vfs.write(
        "/Documents/journal.txt",
        { type: "note", body: "revised draft" },
        { session: session.sid },
      );
      await vfs.checkpointById(note.id, "v1-final");
      await vfs.write(
        "/Documents/journal.txt",
        { type: "note", body: "latest draft" },
        { session: session.sid },
      );
      await vfs.endSession(session.sid);

      // >64 KiB binary file (larger than INLINE_BLOB_BYTES -> tests File -> Blob conversion!)
      const largeBytes = new Uint8Array(96 * 1024);
      for (let i = 0; i < largeBytes.length; i++) largeBytes[i] = (i * 31) & 0xff;
      const largeFile = await vfs.write("/Documents/big.bin", {
        type: "file",
        blob: new Blob([largeBytes], { type: "application/octet-stream" }),
        mime: "application/octet-stream",
        size: largeBytes.byteLength,
      });

      // Named resource fork (forks.rsrc)
      const forkBytes = new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 1, 2, 3, 4]);
      const forked = await vfs.write("/Documents/classic.mac", {
        type: "file",
        blob: new Blob([new Uint8Array([10, 20, 30])], { type: "application/octet-stream" }),
        mime: "application/octet-stream",
        size: 3,
        forks: { rsrc: new Blob([forkBytes], { type: "application/octet-stream" }) },
      });

      // Append-built multi-part file
      const multiPart = await vfs.write("/Documents/stream.bin", {
        type: "file",
        blobs: [new Blob([new Uint8Array([1, 2, 3])]), new Blob([new Uint8Array([4, 5, 6])])],
        mime: "application/octet-stream",
        size: 6,
      });

      // Trashed record with trashOrigPath metadata
      const trashed = await vfs.write("/Trash/deleted-note.txt", {
        type: "note",
        body: "recoverable content",
        trashOrigPath: "/Documents/deleted-note.txt",
      });

      // Unrowed ordinary file directly in OPFS home/
      await rawTree.write(`${HOME_DIR}/Documents/unrowed.txt`, new Blob(["plain opfs file"]));

      // 2. Populate local settings + every service database
      const settingsHost = makeMemoryStorageHost([
        ["yore.theme", "dark"],
        ["yore.appearance.accent", "teal"],
        ["yore.desktop.positions", '{"notes":{"x":120,"y":80}}'],
        ["yore.audio.volume", "0.75"],
      ]);
      const services = createTestServiceStorage();
      const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const imageSha = await mediaSha256(imageBytes);
      const imageUrl = `https://yore.example/media/${imageSha}`;
      await services.transaction("nostr", ["uploads"], "readwrite", (tx) =>
        tx.put("uploads", "up-1", {
          id: "up-1",
          sha256: imageSha,
          url: imageUrl,
          server: "https://yore.example (local)",
          mime: "image/png",
          size: imageBytes.byteLength,
          uploadedAt: 1000,
          sourceApp: "chirp",
        }),
      );
      await services.transaction("web", ["kv", "kv-versions"], "readwrite", async (tx) => {
        await tx.put("kv", "site:title", "Yore Personal");
        await tx.put("kv-versions", "site:title:1", { value: "Old Title", ts: 900 });
      });
      await services.transaction("beacon", ["mine"], "readwrite", (tx) =>
        tx.put("mine", "feed-1", { url: "https://example.com/rss" }),
      );
      await services.transaction("chirp", ["profiles"], "readwrite", (tx) =>
        tx.put("profiles", keys.nostrPubkey, { name: "Ada" }),
      );
      await services.transaction("chat", ["buddies", "messages"], "readwrite", async (tx) => {
        await tx.put("buddies", "bob", { pubkey: "b".repeat(64), alias: "Bob" });
        await tx.put("messages", "room:lobby\u00000000000000001000", { text: "hello!" });
      });

      // 3. Browser owner inventory (OPFS yore-files + redownloadable caches + nonempty yore-host-mounts!)
      const ownerInventory = await inspectBrowserProfileOwners({
        indexedDB: {
          databases: () =>
            promiseFrom(() => [
              { name: "yore-files" },
              { name: "yore-identity" },
              { name: "yore-netfs" },
              { name: "yore-nostr" },
              { name: "yore-netweb" },
              { name: "yore-program-beacon" },
              { name: "yore-program-chirp" },
              { name: "yore-program-wire" },
              { name: "yore-program-chat" },
              { name: "yore-host-mounts" },
              { name: "yore-linux-disk-mmu" },
              { name: "yore-linux-disk-nommu" },
              { name: "yore-ndk-cache" },
            ]),
        },
        caches: {
          keys: () =>
            promiseFrom(() => ["yore-media-local-v1", "webllm/model", "linux-debian-20260401"]),
        },
        localStorage: { length: 4 },
      });
      const hostMounts: BrowserHostMountInventory = {
        schema: 1,
        owner: "yore-host-mounts",
        grants: [
          { key: "grant-docs", name: "Documents" },
          { key: "grant-proj", name: "Projects" },
          { key: "grant-usb", name: "OldUSB" },
        ],
      };

      const releaseIdentity = bindIdentityPersistence({
        getIdentity: () =>
          promiseFrom(() => ({
            ...keys,
            screenName: "Ada",
            profile: "Builder of Yore",
            prefs: { font: "vt323" },
          })),
        setIdentity: () => promiseFrom(() => Promise.reject(new Error("read-only export"))),
        readNeighborIdentity: () => promiseFrom(() => neighborIdentity),
        writeNeighborIdentity: () =>
          promiseFrom(() => Promise.reject(new Error("read-only export"))),
      });

      // 4. Export ONE single unified atomic `.yoreprofile` archive!
      const writer = fileBundleWriter(bundlePath);
      const progressSteps: string[] = [];
      let receipt;
      try {
        receipt = await writeBrowserProfileBundle(writer, passphrase, {
          filename: "real-profile.yoreprofile",
          onProgress: (p) => progressSteps.push(p.step),
          deps: {
            inspectOwners: () => Promise.resolve(ownerInventory),
            inspectHostMounts: () => Promise.resolve(hostMounts),
            homeBackend: () => Promise.resolve("opfs"),
            inventoryHome: () => inventoryUserFs(treeStorage),
            exportStorage: () => exportProfileStorage(settingsHost, services),
            exportDiskJournal: () =>
              exportDiskJournalTransfer(
                asyncItems([
                  {
                    mode: "mmu" as const,
                    path: "/Home/Library/Linux/disks/vdb.journal/frame-00000001/chunk-00000000",
                    blob: new Blob([new Uint8Array([9, 8, 7, 6])]),
                  },
                  {
                    mode: "nommu" as const,
                    path: "/Home/Library/Linux/disks/vdb-nommu.journal/frame-00000001/chunk-00000000",
                    blob: new Blob([new Uint8Array([5, 4, 3])]),
                  },
                ]),
              ),
            exportLocalMedia: (origin) =>
              exportLocalMediaTransfer(
                origin,
                asyncItems([{ url: imageUrl, mime: "image/png", blob: new Blob([imageBytes]) }]),
              ),
            exportNdkCache: () =>
              exportNdkCacheTransfer(
                true,
                180,
                asyncItems([
                  {
                    store: "unpublishedEvents" as const,
                    key: "ev-draft-1",
                    value: { id: "ev-draft-1", event: { kind: 1, content: "queued post" } },
                  },
                ]),
              ),
            origin: () => "https://yore.example",
            now: () => 1_700_000_000_000,
            createBundleId: () => "m4-acceptance-bundle-1",
          },
        });
      } finally {
        releaseIdentity();
        await treeStorage.dispose();
      }

      expect(writer.aborted).toBe(false);
      expect(receipt.homeBackend).toBe("opfs");
      expect(receipt.hostMountGrants).toHaveLength(3);
      expect(progressSteps.at(-1)).toBe("Profile archive saved.");

      // 5. Importing WITHOUT host-mount resolution must refuse and name all three folders
      await expectRejects(
        composeNativeProfileBundle(bundlePath, join(scratch, "blocked"), {
          identityPassphrase: passphrase,
        }),
        "native reauthorization: Documents, Projects, OldUSB",
      );

      // 6. Import WITH explicit CLI-style reauthorize + dismiss decisions
      await composeNativeProfileBundle(bundlePath, targetReauth, {
        identityPassphrase: passphrase,
        hostMountReauthorizations: {
          "grant-docs": { action: "reauthorize", path: docsDir },
          "grant-proj": { action: "reauthorize", path: projectsDir },
          "grant-usb": { action: "dismiss" },
        },
      });

      const importReceipt = JSON.parse(
        await readFile(join(targetReauth, "profile-import-receipt.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(importReceipt).toMatchObject({
        schema: 1,
        localSettingCount: 4,
        browserHostMounts: "reauthorized",
        skippedRedownloadableCaches: ["linux-debian-20260401", "webllm/model"],
        bundle: {
          bundleId: "m4-acceptance-bundle-1",
          homeBackend: "opfs",
        },
      });

      // Verify local settings
      const nativeSettings = createNativeStorage(targetReauth);
      try {
        expect(nativeSettings.local.get("yore.theme")).toBe("dark");
        expect(nativeSettings.local.get("yore.appearance.accent")).toBe("teal");
        expect(nativeSettings.local.get("yore.audio.volume")).toBe("0.75");
      } finally {
        nativeSettings.dispose();
      }

      // Verify service DBs
      const nativeServices = createNativeServiceStorage(targetReauth);
      try {
        const kvVal = await nativeServices.transaction("web", ["kv"], "readonly", (tx) =>
          tx.get("kv", "site:title"),
        );
        expect(kvVal).toBe("Yore Personal");
        const buddy = await nativeServices.transaction("chat", ["buddies"], "readonly", (tx) =>
          tx.get("buddies", "bob"),
        );
        expect(buddy).toEqual({ pubkey: "b".repeat(64), alias: "Bob" });
      } finally {
        await nativeServices.dispose();
      }

      // Verify identity + private key + neighbor settings
      const nativeId = createNativeIdentity(targetReauth);
      try {
        const loaded = await nativeId.getIdentity();
        expect(loaded?.nostrPubkey).toBe(keys.nostrPubkey);
        expect(bytesToHex(required(loaded?.nostrPrivKey, "privkey"))).toBe(
          bytesToHex(keys.nostrPrivKey),
        );
        expect(loaded?.screenName).toBe("Ada");
        expect(await nativeId.readNeighborIdentity()).toEqual(neighborIdentity);
      } finally {
        nativeId.dispose();
      }

      // Verify OPFS Home VFS transferred faithfully into Native SQLite VFS
      const nativeFs = createNativeSqliteUserFsStorage({ rootDirectory: targetReauth });
      try {
        await nativeFs.ready();
        const loadedNote = await nativeFs.read((tx) => tx.getRecord(note.id));
        expect(loadedNote?.body).toBe("latest draft");
        const versions = await nativeFs.read((tx) => tx.listVersions(note.id));
        expect(versions.length).toBeGreaterThanOrEqual(2);
        expect(versions.some((v) => v.label === "v1-final")).toBe(true);
        const sessions = await nativeFs.read((tx) => tx.allSessions());
        expect(sessions.some((s) => s.recordId === note.id)).toBe(true);

        // >64 KiB file bytes intact!
        const loadedLarge = await nativeFs.read((tx) => tx.getRecord(largeFile.id));
        const loadedLargeBytes = new Uint8Array(
          await required(loadedLarge?.blob as Blob | undefined, "large blob").arrayBuffer(),
        );
        expect(loadedLargeBytes).toEqual(largeBytes);

        // Named resource fork intact!
        const loadedForked = await nativeFs.read((tx) => tx.getRecord(forked.id));
        const rsrc = (loadedForked?.forks as Record<string, Blob> | undefined)?.rsrc;
        expect(new Uint8Array(await required(rsrc, "rsrc fork").arrayBuffer())).toEqual(forkBytes);

        // Multi-part append stream intact!
        const loadedMulti = await nativeFs.read((tx) => tx.getRecord(multiPart.id));
        const multiBytes =
          loadedMulti?.blob instanceof Blob
            ? new Uint8Array(await loadedMulti.blob.arrayBuffer())
            : new Uint8Array(
                await new Blob((loadedMulti?.blobs as Blob[] | undefined) ?? []).arrayBuffer(),
              );
        expect(multiBytes).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));

        // Trash metadata intact!
        const loadedTrashed = await nativeFs.read((tx) => tx.getRecord(trashed.id));
        expect(loadedTrashed?.trashOrigPath).toBe("/Documents/deleted-note.txt");

        // Unrowed OPFS file intact!
        const allHeaders = await nativeFs.read((tx) => tx.allRecordHeaders());
        const unrowedHeader = required(
          allHeaders.find((h) => h.name === "unrowed.txt"),
          "unrowed.txt header",
        );
        const unrowedRec = required(
          await nativeFs.read((tx) => tx.getRecord(unrowedHeader.id)),
          "unrowed.txt record",
        );
        const unrowedText =
          typeof unrowedRec.body === "string"
            ? unrowedRec.body
            : await required(unrowedRec.blob as Blob | undefined, "unrowed.txt blob").text();
        expect(unrowedText).toBe("plain opfs file");
      } finally {
        await nativeFs.dispose();
      }

      // Verify Linux disk journals (both modes)
      const disk = createNativeDiskJournal(targetReauth);
      expect(
        new Uint8Array(
          await required(
            await disk.read(
              "mmu",
              "/Home/Library/Linux/disks/vdb.journal/frame-00000001/chunk-00000000",
            ),
            "mmu chunk",
          ).arrayBuffer(),
        ),
      ).toEqual(new Uint8Array([9, 8, 7, 6]));
      expect(
        new Uint8Array(
          await required(
            await disk.read(
              "nommu",
              "/Home/Library/Linux/disks/vdb-nommu.journal/frame-00000001/chunk-00000000",
            ),
            "nommu chunk",
          ).arrayBuffer(),
        ),
      ).toEqual(new Uint8Array([5, 4, 3]));

      // Verify local media
      expect(new Uint8Array(await readFile(join(targetReauth, "local-media", imageSha)))).toEqual(
        imageBytes,
      );

      // Verify NDK cache unpublished event
      const ndkDb = new Database(join(targetReauth, "yore-ndk-cache.sqlite3"), { readonly: true });
      try {
        const row = ndkDb
          .query<{ value: string }, []>(
            "SELECT value FROM cache_record WHERE store='unpublishedEvents'",
          )
          .get();
        expect(JSON.parse(required(row, "ndk unpublished row").value)).toEqual({
          id: "ev-draft-1",
          event: { kind: 1, content: "queued post" },
        });
      } finally {
        ndkDb.close();
      }

      // Verify reauthorized host mounts work natively!
      const hostDir = createNativeHostDirectory(targetReauth);
      const remembered = await hostDir.rememberedHostDirectories();
      expect(remembered).toHaveLength(2);
      const docsGrant = required(
        remembered.find((g) => hostDir.hostDirectoryKey(g) === "grant-docs"),
        "docs grant",
      );
      expect(await (await hostDir.operations.readBlob(docsGrant, "/readme.txt")).text()).toBe(
        "host docs live content",
      );

      // 7. Import WITH --defer-host-mounts and exercise interactive native reauthorization flow!
      await composeNativeProfileBundle(bundlePath, targetDeferred, {
        identityPassphrase: passphrase,
        hostMountReauthorizations: "defer-all",
      });
      const deferredHostDir = createNativeHostDirectory(targetDeferred, {
        pickFolder: () => Promise.resolve(docsDir),
      });
      const mounted: string[] = [];
      const migrationHost = createNativeProfileMigrationHost(deferredHostDir, {
        mountGrant: ({ grant }: { grant?: HostDirectoryGrant } = {}) => {
          const name = grant ? deferredHostDir.hostDirectoryName(grant) : "none";
          const path = `/${name}`;
          mounted.push(path);
          return Promise.resolve(path);
        },
      });
      const beforeStatus = await migrationHost.inspectStatus();
      expect(beforeStatus.pendingHostMounts.map((g) => g.key)).toEqual([
        "grant-docs",
        "grant-proj",
        "grant-usb",
      ]);
      expect(beforeStatus.authorizedHostMounts).toEqual([]);

      const reauthResult = await migrationHost.reauthorizeHostMount?.("grant-docs");
      expect(reauthResult).toEqual({ mountedPath: "/HostDocuments" });
      expect(mounted).toEqual(["/HostDocuments"]);
      await migrationHost.dismissHostMount?.("grant-usb");
      const afterStatus = await migrationHost.inspectStatus();
      expect(afterStatus.pendingHostMounts.map((g) => g.key)).toEqual(["grant-proj"]);
      expect(afterStatus.authorizedHostMounts.map((g) => g.key)).toEqual(["grant-docs"]);
      const persistedStore = await readNativeHostMountStore(targetDeferred);
      expect(persistedStore.grants.find((g) => g.key === "grant-usb")?.status).toBe("dismissed");

      // Optional native Skia clean-launch verification when local dylib is provided
      const library = process.env.YORE_SKIA_FFI_LIBRARY;
      if (library) {
        const desktop = await startNativeDesktop({
          library,
          profile: targetReauth,
          bootUser: "Ada",
          headless: { scale: 1 },
        });
        try {
          await desktop.ready;
          expect(desktop.renderer.screenshot().length).toBeGreaterThan(100);
        } finally {
          await desktop.dispose();
          await desktop.closed;
        }
      }

      // Confirm zero leftover staging/unpack directories
      const leftovers = (await readdir(scratch)).filter(
        (name) =>
          name.startsWith(".yore-profile-import-") || name.startsWith(".yore-profile-unpack-"),
      );
      expect(leftovers).toEqual([]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== "darwin")(
  "M4 IndexedDB fallback bundle export/import, corrupt/truncated archive recovery, and concurrent-mutation abort",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "yore-m4-idb-recovery-"));
    const sourceRoot = join(scratch, "source-idb-vfs");
    const bundlePath = join(scratch, "idb-profile.yoreprofile");
    const target = join(scratch, "native-idb");
    const passphrase = "another-valid-m4-passphrase-2026";
    const keys = generateKeypair();

    try {
      await mkdir(sourceRoot);
      const sourceFs = createNativeSqliteUserFsStorage({ rootDirectory: sourceRoot });
      await sourceFs.ready();
      const settingsHost = makeMemoryStorageHost([["yore.theme", "light"]]);
      const services = createTestServiceStorage();
      const inventory = await inspectBrowserProfileOwners({
        indexedDB: {
          databases: () => promiseFrom(() => [{ name: "yore-vfs" }, { name: "yore-identity" }]),
        },
        caches: { keys: () => promiseFrom(() => []) },
        localStorage: { length: 1 },
      });

      let releaseIdentity = bindIdentityPersistence({
        getIdentity: () => promiseFrom(() => ({ ...keys, screenName: "Grace" })),
        setIdentity: () => promiseFrom(() => Promise.reject(new Error("read-only"))),
        readNeighborIdentity: () => promiseFrom(() => null),
        writeNeighborIdentity: () => promiseFrom(() => Promise.reject(new Error("read-only"))),
      });

      try {
        // 1. Concurrent mutation during export must abort writer without finalizing archive
        const abortedPath = join(scratch, "aborted.yoreprofile");
        const abortedWriter = fileBundleWriter(abortedPath);
        let exportCalls = 0;
        await expectRejects(
          writeBrowserProfileBundle(abortedWriter, passphrase, {
            deps: {
              inspectOwners: () => Promise.resolve(inventory),
              inspectHostMounts: () =>
                Promise.resolve({ schema: 1, owner: "yore-host-mounts", grants: [] }),
              homeBackend: () => Promise.resolve("indexeddb"),
              inventoryHome: () => inventoryUserFs(sourceFs),
              exportStorage: () => {
                exportCalls++;
                if (exportCalls === 2) settingsHost.local.set("yore.theme", "mutated");
                return exportProfileStorage(settingsHost, services);
              },
              exportDiskJournal: () => exportDiskJournalTransfer(asyncItems([])),
              exportLocalMedia: (origin) => exportLocalMediaTransfer(origin, asyncItems([])),
              exportNdkCache: () => exportNdkCacheTransfer(false, 0, asyncItems([])),
              origin: () => "https://yore.example",
            },
          }),
          "Preferences or service databases changed during export",
        );
        expect(abortedWriter.aborted).toBe(true);
        expect(await Bun.file(abortedPath).exists()).toBe(false);

        // Concurrent identity mutation also aborts cleanly
        settingsHost.local.set("yore.theme", "light");
        const idAbortedWriter = fileBundleWriter(abortedPath);
        await expectRejects(
          writeBrowserProfileBundle(idAbortedWriter, passphrase, {
            deps: {
              inspectOwners: () => Promise.resolve(inventory),
              inspectHostMounts: () =>
                Promise.resolve({ schema: 1, owner: "yore-host-mounts", grants: [] }),
              homeBackend: () => Promise.resolve("indexeddb"),
              inventoryHome: () => {
                releaseIdentity();
                releaseIdentity = bindIdentityPersistence({
                  getIdentity: () => promiseFrom(() => ({ ...keys, screenName: "Grace" })),
                  setIdentity: () => promiseFrom(() => Promise.reject(new Error("read-only"))),
                  readNeighborIdentity: () => promiseFrom(() => null),
                  writeNeighborIdentity: () =>
                    promiseFrom(() => Promise.reject(new Error("read-only"))),
                });
                return inventoryUserFs(sourceFs);
              },
              exportStorage: () => exportProfileStorage(settingsHost, services),
              exportDiskJournal: () => exportDiskJournalTransfer(asyncItems([])),
              exportLocalMedia: (origin) => exportLocalMediaTransfer(origin, asyncItems([])),
              exportNdkCache: () => exportNdkCacheTransfer(false, 0, asyncItems([])),
              origin: () => "https://yore.example",
            },
          }),
        );
        expect(idAbortedWriter.aborted).toBe(true);

        // 2. Clean IndexedDB fallback unified bundle export -> native import
        // Also simulate a fresh browser profile where opening service DBs inside
        // exportStorage lazily creates declared empty service databases once.
        let serviceDbsOpened = false;
        const freshOwners = async () =>
          inspectBrowserProfileOwners({
            indexedDB: {
              databases: () =>
                promiseFrom(() =>
                  serviceDbsOpened
                    ? [
                        { name: "yore-vfs" },
                        { name: "yore-identity" },
                        { name: "yore-netweb" },
                        { name: "yore-program-beacon" },
                        { name: "yore-program-chirp" },
                        { name: "yore-program-wire" },
                        { name: "yore-program-chat" },
                      ]
                    : [{ name: "yore-vfs" }, { name: "yore-identity" }],
                ),
            },
            caches: { keys: () => promiseFrom(() => []) },
            localStorage: { length: 1 },
          });
        const writer = fileBundleWriter(bundlePath);
        const receipt = await writeBrowserProfileBundle(writer, passphrase, {
          deps: {
            inspectOwners: freshOwners,
            inspectHostMounts: () =>
              Promise.resolve({ schema: 1, owner: "yore-host-mounts", grants: [] }),
            homeBackend: () => Promise.resolve("indexeddb"),
            inventoryHome: () => inventoryUserFs(sourceFs),
            exportStorage: () => {
              serviceDbsOpened = true;
              return exportProfileStorage(settingsHost, services);
            },
            exportDiskJournal: () => exportDiskJournalTransfer(asyncItems([])),
            exportLocalMedia: (origin) => exportLocalMediaTransfer(origin, asyncItems([])),
            exportNdkCache: () => exportNdkCacheTransfer(false, 0, asyncItems([])),
            origin: () => "https://yore.example",
          },
        });
        expect(receipt.homeBackend).toBe("indexeddb");
        expect(receipt.ownerCount).toBe(7);
      } finally {
        releaseIdentity();
        await sourceFs.dispose();
      }

      // Import via CLI auto-detecting `.yoreprofile` bundle format
      const cli = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "compose-profile-transfer.ts"),
          bundlePath,
          target,
        ],
        { stdin: new Blob([passphrase]), stdout: "pipe", stderr: "pipe" },
      );
      const [code, stderr] = await Promise.all([cli.exited, new Response(cli.stderr).text()]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      const receipt = JSON.parse(
        await readFile(join(target, "profile-import-receipt.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(receipt).toMatchObject({
        browserHostMounts: "absent",
        bundle: { homeBackend: "indexeddb" },
      });

      // 3. Recovery: truncated archive, corrupt archive, wrong passphrase, existing target, symlink target
      const rawBundle = await readFile(bundlePath);
      const truncated = join(scratch, "truncated.yoreprofile");
      await writeFile(truncated, rawBundle.subarray(0, Math.floor(rawBundle.length * 0.6)));
      await expectRejects(
        composeNativeProfileBundle(truncated, join(scratch, "from-truncated"), {
          identityPassphrase: passphrase,
        }),
      );

      const corrupt = join(scratch, "corrupt.yoreprofile");
      const mutated = Buffer.from(rawBundle);
      mutated[Math.floor(mutated.length / 2)] ^= 0xff;
      await writeFile(corrupt, mutated);
      await expectRejects(
        composeNativeProfileBundle(corrupt, join(scratch, "from-corrupt"), {
          identityPassphrase: passphrase,
        }),
      );

      // Whole in itself, with the user's keys in it, but not as it was signed.
      const lines = rawBundle.toString("utf8").trimEnd().split("\n");
      const footer = JSON.parse(lines.pop() ?? "") as unknown[];
      const signedAs = async (name: string, ...signature: unknown[]) => {
        const path = join(scratch, `${name}.yoreprofile`);
        const last = JSON.stringify([...footer.slice(0, 4), ...signature]);
        await writeFile(path, [...lines, last, ""].join("\n"));
        return path;
      };
      const wrong = await signedAs("wrong", { pubkey: keys.nostrPubkey, sig: "0".repeat(128) });
      await expectRejects(
        composeNativeProfileBundle(wrong, join(scratch, "from-wrong"), {
          identityPassphrase: passphrase,
        }),
        "changed after its export",
      );
      // One of an older Yore has no signature: it comes, and the receipt says so.
      const unsigned = join(scratch, "from-unsigned");
      await composeNativeProfileBundle(await signedAs("unsigned"), unsigned, {
        identityPassphrase: passphrase,
      });
      expect(
        JSON.parse(await readFile(join(unsigned, "profile-import-receipt.json"), "utf8")),
      ).toMatchObject({ bundle: { signedBy: null } });

      await expectRejects(
        composeNativeProfileBundle(bundlePath, join(scratch, "wrong-pass"), {
          identityPassphrase: "totally-wrong-passphrase-123456",
        }),
      );

      await expectRejects(
        composeNativeProfileBundle(bundlePath, target, { identityPassphrase: passphrase }),
        "Profile destination exists",
      );

      const link = join(scratch, "linked-dest");
      await symlink(target, link);
      await expectRejects(
        composeNativeProfileBundle(bundlePath, link, { identityPassphrase: passphrase }),
        "Profile destination exists",
      );

      // Zero orphaned staging directories left behind after all failures
      const leftovers = (await readdir(scratch)).filter(
        (name) =>
          name.startsWith(".yore-profile-import-") || name.startsWith(".yore-profile-unpack-"),
      );
      expect(leftovers).toEqual([]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test("M4 native SQLite schema upgrade (v1 -> v2) retains user data and refuses future downgrade", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-m4-upgrade-"));
  const v1Dir = join(scratch, "v1-profile");
  const futureDir = join(scratch, "future-profile");
  try {
    await mkdir(v1Dir);
    const dbPath = join(v1Dir, "yore-user-fs.sqlite3");
    const db = new Database(dbPath, { create: true });
    try {
      db.run(`
        CREATE TABLE metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT;
        CREATE TABLE blobs (
          id TEXT PRIMARY KEY NOT NULL CHECK(length(id) > 0 AND instr(id, char(0)) = 0),
          mime TEXT NOT NULL CHECK(instr(mime, char(0)) = 0),
          size INTEGER NOT NULL CHECK(size >= 0 AND size = length(bytes)),
          bytes BLOB NOT NULL
        ) STRICT;
        CREATE TABLE records (
          id TEXT PRIMARY KEY NOT NULL CHECK(length(id) > 0 AND instr(id, char(0)) = 0),
          parent_id TEXT CHECK(parent_id IS NULL OR (length(parent_id) > 0 AND instr(parent_id, char(0)) = 0)),
          name TEXT NOT NULL CHECK(instr(name, char(0)) = 0),
          type TEXT NOT NULL CHECK(length(type) > 0 AND instr(type, char(0)) = 0),
          modified_at REAL NOT NULL,
          payload TEXT NOT NULL CHECK(json_valid(payload)),
          UNIQUE(parent_id, name)
        ) STRICT;
        CREATE INDEX records_by_parent ON records(parent_id, id);
        CREATE TABLE versions (
          vid INTEGER PRIMARY KEY AUTOINCREMENT,
          record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          ts REAL NOT NULL,
          size INTEGER NOT NULL CHECK(size >= 0),
          snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
        ) STRICT;
        CREATE INDEX versions_by_record ON versions(record_id, vid);
        CREATE TABLE record_blobs (
          record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
          blob_id TEXT NOT NULL REFERENCES blobs(id),
          PRIMARY KEY(record_id, blob_id)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE version_blobs (
          vid INTEGER NOT NULL REFERENCES versions(vid) ON DELETE CASCADE,
          blob_id TEXT NOT NULL REFERENCES blobs(id),
          PRIMARY KEY(vid, blob_id)
        ) STRICT, WITHOUT ROWID;
      `);
      db.query(
        "INSERT INTO metadata(key, value) VALUES ('schema_version', '1'), ('codec_version', '1')",
      ).run();
      db.query(
        "INSERT INTO records(id, parent_id, name, type, modified_at, payload) VALUES (?, NULL, '', 'folder', 100, '[\"object\",[]]')",
      ).run(USER_FS_ROOT_ID);
      db.query(
        "INSERT INTO records(id, parent_id, name, type, modified_at, payload) VALUES ('note-v1', ?, 'legacy.txt', 'note', 200, ?)",
      ).run(
        USER_FS_ROOT_ID,
        JSON.stringify(["object", [["body", ["string", "survived v1 upgrade"]]]]),
      );
      db.query(
        "INSERT INTO versions(vid, record_id, ts, size, snapshot) VALUES (1, 'note-v1', 150, 12, ?)",
      ).run(
        JSON.stringify([
          "object",
          [
            ["body", ["string", "older v1 body"]],
            ["id", ["string", "note-v1"]],
            ["modifiedAt", ["number", 150]],
            ["name", ["string", "legacy.txt"]],
            ["parentId", ["string", USER_FS_ROOT_ID]],
            ["type", ["string", "note"]],
          ],
        ]),
      );
      db.run("PRAGMA application_id = 1498760787"); // 0x59554653 ("YUFS")
      db.run("PRAGMA user_version = 1");
    } finally {
      db.close();
    }

    // Opening with current NativeSqliteUserFsStorage upgrades v1 -> v2 atomically and retains all rows
    const upgraded = createNativeSqliteUserFsStorage({ rootDirectory: v1Dir });
    try {
      await upgraded.ready();
      const rec = await upgraded.read((tx) => tx.getRecord("note-v1"));
      expect(rec?.body).toBe("survived v1 upgrade");
      const versions = await upgraded.read((tx) => tx.listVersions("note-v1"));
      expect(versions).toHaveLength(1);
      expect(versions[0]?.snapshot.body).toBe("older v1 body");
      expect(await upgraded.read((tx) => tx.allSessions())).toEqual([]);
    } finally {
      await upgraded.dispose();
    }

    // Verify upgraded user_version is now 2
    const check = new Database(dbPath, { readonly: true });
    try {
      const uv = check.query<{ user_version: number }, []>("PRAGMA user_version").get();
      expect(uv?.user_version).toBe(2);
    } finally {
      check.close();
    }

    // Opening a future schema version (downgrade) must refuse cleanly!
    await mkdir(futureDir);
    const futureDbPath = join(futureDir, "yore-user-fs.sqlite3");
    await writeFile(futureDbPath, await readFile(dbPath));
    const bump = new Database(futureDbPath);
    try {
      bump.run("PRAGMA user_version = 99");
    } finally {
      bump.close();
    }
    const refused = createNativeSqliteUserFsStorage({ rootDirectory: futureDir });
    try {
      await expectRejects(refused.ready(), "schema version mismatch");
    } finally {
      await refused.dispose();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
