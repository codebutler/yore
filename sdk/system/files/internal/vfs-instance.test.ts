import { fixturePromise, rejection } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
import { bindFileSystem } from "./files-binding.ts";
import { invalidate } from "./changes.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { nativeDiskCapacity } from "../../../../scripts/native/disk-capacity.ts";
import { availableDiskBytes } from "../../../platform/native/real-files.ts";

import { followById } from "../follow.ts";
import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { applicationVfs, createVfsInstance, type BackendFs } from "./vfs-instance.ts";
import { appVolumes } from "../../apps/internal/app-volumes.ts";
import type { NativeFileCatalog } from "../../apps/internal/native-file-volume.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { defaultLiveWriterRegistry, liveWriteSizes } from "./open-write.ts";

const catalog = Object.freeze({
  fixture: Object.freeze({
    label: "Fixture",
    kind: "app",
    category: "app",
    module: () => fixturePromise(() => ({})),
  }),
}) satisfies NativeFileCatalog;

test("a native desktop VFS exposes an in-flight boot copy through the shared writer registry", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-live-writer-"));
  const vfs = createNativeVfs({
    rootDirectory,
    catalog: {},
    liveWriters: defaultLiveWriterRegistry(),
  });
  const path = "/Home/Documents/boot-copy.bin";
  try {
    await vfs.init();
    const writer = await vfs.openWrite(path, { deferPersistence: true });
    await writer.write(new Uint8Array([1, 2, 3]));
    expect(liveWriteSizes()).toContainEqual({ path, size: 3 });
    await writer.close();
    expect(liveWriteSizes().some((entry) => entry.path === path)).toBe(false);
  } finally {
    await vfs.dispose();
  }
});

test("large native writes require confirmed space, including headroom", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-capacity-"));
  let available = 0;
  let fail = false;
  const vfs = createNativeVfs({
    rootDirectory,
    catalog: {},
    storageEstimate: () => {
      return fixturePromise(() => {
        if (fail) throw new Error("statfs failed");
        return { kind: "disk", available };
      });
    },
  });
  try {
    await vfs.init();
    const headroom = 256 * 1024 * 1024;
    available = headroom + 100;
    expect(await vfs.storageQuotaShortfall(100)).toBeNull();
    expect(await vfs.storageQuotaShortfall(101)).toContain("Not enough disk space");
    fail = true;
    expect(await vfs.storageQuotaShortfall(100)).toContain("Couldn’t check the free space");
    expect(await vfs.storageQuotaShortfall(0)).toBeNull();
  } finally {
    await vfs.dispose();
  }
});

test("missing or malformed capacity estimates cannot authorize a large write", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-unknown-capacity-"));
  const withoutEstimate = createNativeVfs({ rootDirectory, catalog: {} });
  const malformed = createNativeVfs({
    rootDirectory: mkdtempSync(join(tmpdir(), "yore-vfs-bad-capacity-")),
    catalog: {},
    storageEstimate: () => fixturePromise(() => ({ kind: "disk", available: NaN })),
  });
  try {
    await withoutEstimate.init();
    await malformed.init();
    expect(await withoutEstimate.storageQuotaShortfall(100)).toContain("did not start");
    expect(await malformed.storageQuotaShortfall(100)).toContain("did not start");
  } finally {
    await Promise.all([withoutEstimate.dispose(), malformed.dispose()]);
  }
});

test("native capacity uses space available to the process on its profile filesystem", async () => {
  expect(availableDiskBytes({ bavail: 3n, bsize: 4096n })).toBe(12_288);
  expect(availableDiskBytes({ bavail: 1n << 60n, bsize: 4096n })).toBe(Number.MAX_SAFE_INTEGER);
  expect(() => availableDiskBytes({ bavail: -1n, bsize: 4096n })).toThrow();
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-statfs-"));
  const capacity = await nativeDiskCapacity(rootDirectory);
  expect(capacity.kind).toBe("disk");
  expect(capacity.available).toBeGreaterThan(0);
  expect(Number.isSafeInteger(capacity.available)).toBe(true);
  {
    expect(nativeDiskCapacity(join(rootDirectory, "missing"))).rejects.toThrow();
    await Promise.resolve();
  }
});

test("native app VFS keeps document sessions and restored versions across profile reopen", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-native-app-history-"));
  const first = createNativeVfs({ rootDirectory, catalog });
  let fileId = "";
  let namedVersion = 0;
  try {
    await first.init();
    const files = applicationVfs(first);
    const file = await files.write("/Home/Documents/drawing", {
      type: "file",
      body: "first",
    });
    fileId = requireFixture(file.id, "vfs-instance.test.ts:120: expected file.id");
    const session = await files.beginSessionById(fileId, { app: "brush" });
    expect(session.open).toBe(true);
    expect((await files.listSessionsById(fileId)).map((row) => row.sid)).toContain(session.id);
    await files.writeById(fileId, { type: "file", body: "second" }, { session: session.id });
    namedVersion = requireFixture(
      await session.checkpoint({ label: "Keep this" }),
      'vfs-instance.test.ts:125: expected (await session.checkpoint({ label: "Keep this" }))',
    ).vid;
    await files.writeById(fileId, { type: "file", body: "third" }, { session: session.id });
    await session.end();
    expect(
      (await files.listSessionsById(fileId)).find((row) => row.sid === session.id)?.endReason,
    ).toBe("close");
    expect((await files.readVersionById(fileId, namedVersion))?.snapshot.body).toBe("second");
  } finally {
    await first.dispose();
  }

  const reopened = createNativeVfs({ rootDirectory, catalog });
  try {
    await reopened.init();
    const files = applicationVfs(reopened);
    expect((await files.readById(fileId)).body).toBe("third");
    expect(
      (await files.listVersionsById(fileId)).find((row) => row.vid === namedVersion)?.label,
    ).toBe("Keep this");
    await files.restoreVersionById(fileId, namedVersion);
    expect((await files.readById(fileId)).body).toBe("second");
    expect((await files.stat("/Home/Documents/drawing"))?.id).toBe(fileId);
    expect((await files.listVersionsById(fileId)).length).toBeGreaterThan(1);
  } finally {
    await reopened.dispose();
  }
});

test("what was seen is changed only while it is as it was", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-native-app-sight-"));
  const files = createNativeVfs({ rootDirectory, catalog });
  const letter = "/Home/Documents/letter";
  const came = () => new Blob(["came"]);
  const refused = async (change: () => Promise<unknown>) => {
    expect(await rejection(change())).toMatchObject({ code: "EBUSY" });
  };
  try {
    await files.init();
    const free = await files.sightOf(letter);
    await files.write(letter, { type: "file", body: "one" });
    await refused(() => free.write(came()));
    const before = await files.sightOf(letter);
    await Bun.sleep(2);
    await files.write(letter, { type: "file", body: "two" });
    await refused(() => before.write(came()));
    await refused(() => before.rename("other"));
    await refused(() => before.moveToTrash(new Map()));
    expect(await files.readText(letter)).toBe("two");

    const { left, there } = await (await files.sightOf(letter)).rename("two");
    await left.write(came());
    expect(await files.readText(letter)).toBe("came");
    await there.write(new Blob(["came too"]));
    expect(await files.readText("/Home/Documents/two")).toBe("came too");

    // A folder goes with what was seen in it, and with nothing else.
    await files.mkdir("/Home/Documents/Trip");
    await files.write("/Home/Documents/Trip/plan", { type: "file", body: "plan" });
    const trip = await files.sightOf("/Home/Documents/Trip");
    const plan = await files.sightOf("/Home/Documents/Trip/plan");
    await refused(() => trip.moveToTrash(new Map()));
    expect(await files.readText("/Home/Documents/Trip/plan")).toBe("plan");
    const again = await files.sightOf("/Home/Documents/Trip");
    await again.moveToTrash(new Map([["plan", plan]]));
    expect(await files.stat("/Home/Documents/Trip")).toBeNull();
  } finally {
    await files.dispose();
  }
});

test("upload source dispatches mounted range reads without asking for a full Blob", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-upload-source-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  let reads = 0,
    closed = 0;
  const backend: BackendFs = {
    list() {
      return fixturePromise(() => {
        return [];
      });
    },
    stat() {
      return fixturePromise(() => {
        return { type: "file", name: "payload.bin", size: 1_000_000_000 };
      });
    },
    readBlob() {
      return fixturePromise(() => {
        throw new Error("eager read is forbidden");
      });
    },
    openReadSource() {
      return fixturePromise(() => {
        return {
          size: 1_000_000_000,
          read(offset, length) {
            return fixturePromise(() => {
              reads++;
              expect(length).toBe(65536);
              return Uint8Array.of(offset % 256);
            });
          },
          close() {
            return fixturePromise(() => {
              closed++;
            });
          },
        };
      });
    },
  };
  try {
    await vfs.init();
    vfs.mount("/Stream", backend);
    const source = await vfs.openReadSource("/Stream/payload.bin");
    if (source instanceof Blob) throw new Error("Expected mounted range source");
    expect(source.size).toBe(1_000_000_000);
    expect(Array.from(await source.read(65536, 65536))).toEqual([0]);
    await source.close();
    expect(reads).toBe(1);
    expect(closed).toBe(1);
  } finally {
    await vfs.dispose();
  }
});

test("a backend's readsBytes keeps record bytes for the paths it does not serve", async () => {
  // The Neighbors composite streams one source's files and not another's:
  // the paths it does not serve must read exactly as they would from a
  // backend with no readBlob (YoreNet's body-in-record reads, data: URLs).
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-reads-bytes-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  const served: string[] = [];
  const backend: BackendFs = {
    list() {
      return fixturePromise(() => {
        return [];
      });
    },
    stat(sub) {
      return fixturePromise(() => {
        if (sub === "/body.txt")
          return { id: "b", type: "note", name: "body.txt", path: sub, body: "inline" };
        if (sub === "/pic.png")
          return {
            id: "p",
            type: "image",
            name: "pic.png",
            path: sub,
            body: "data:image/png;base64,AA==",
          };
        return { id: "s", type: "file", name: "stream.bin", path: sub, size: 3 };
      });
    },
    readsBytes: (sub) => sub === "/stream.bin",
    readBlob(sub) {
      return fixturePromise(() => {
        served.push(sub);
        return new Blob(["abc"]);
      });
    },
    openReadSource(sub) {
      return fixturePromise(() => {
        served.push("range " + sub);
        return {
          size: 3,
          read: () => fixturePromise(() => Uint8Array.of(97)),
          close: () => {
            return fixturePromise(() => {});
          },
        };
      });
    },
  };
  try {
    await vfs.init();
    vfs.mount("/Mixed", backend);
    expect(await (await vfs.readBlob("/Mixed/body.txt")).text()).toBe("inline");
    expect(await vfs.readURL("/Mixed/pic.png")).toBe("data:image/png;base64,AA==");
    expect(await vfs.openReadSource("/Mixed/body.txt")).toBeInstanceOf(Blob);
    expect(served).toEqual([]);
    expect(await (await vfs.readBlob("/Mixed/stream.bin")).text()).toBe("abc");
    const source = await vfs.openReadSource("/Mixed/stream.bin");
    expect(source instanceof Blob).toBe(false);
    expect(served).toEqual(["/stream.bin", "range /stream.bin"]);
  } finally {
    await vfs.dispose();
  }
});

test("Apps presents installed Wap copies read only while Home holds their editable source", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-apps-readonly-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    const path = "/Apps/Games/Puzzle.wap";
    await vfs.mkdir("/Home/Library/apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps");
    await vfs.mkdir("/Home/Library/apps/Installed Apps/Games");
    const backing = "/Home/Library/apps/Installed Apps/Games/Puzzle.wap";
    const created = await vfs.write(backing, {
      type: "wap",
      body: "version: 11\n",
      creator: "wrench",
    });
    expect((await vfs.list("/Apps")).map((entry) => entry.name)).toContain("Fixture.app");
    expect((await vfs.list("/Apps/Games")).map((entry) => entry.name)).toContain("Puzzle.wap");
    expect((await vfs.stat(path))?.writable).toBe(false);
    expect((await vfs.stat(path))?.id).toBe("listing:" + path);
    expect(await vfs.readText(path)).toBe("version: 11\n");
    {
      expect(vfs.write(path, { type: "wap", body: "changed" })).rejects.toThrow("read-only");
      await Promise.resolve();
    }
    {
      expect(vfs.patch(path, { body: "changed" })).rejects.toThrow("read-only");
      await Promise.resolve();
    }
    {
      expect(vfs.remove(path)).rejects.toThrow("read-only");
      await Promise.resolve();
    }
    await vfs.patch(backing, { body: "version: 12\n" });
    await vfs.checkpointById(
      requireFixture(created.id, "vfs-instance.test.ts:220: expected created.id"),
      { label: "Edited project" },
    );
    const versions = await vfs.listVersionsById(
      requireFixture(created.id, "vfs-instance.test.ts:221: expected created.id"),
    );
    expect(versions.length).toBeGreaterThan(0);
    expect(await vfs.readText(path)).toBe("version: 12\n");
    await vfs.remove(backing);
    expect(await vfs.stat(path)).toBeNull();
    expect((await vfs.stat("/Apps/Fixture.app"))?.appId).toBe("fixture");
  } finally {
    await vfs.dispose();
  }
});

test("Apps rejects mutation of native files", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-apps-readonly-guard-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    expect((await vfs.stat("/Apps/Fixture.app"))?.appId).toBe("fixture");
    {
      expect(vfs.write("/Apps/Fixture.app", { type: "app" })).rejects.toThrow("read-only");
      await Promise.resolve();
    }
    {
      expect(vfs.remove("/Apps/Fixture.app")).rejects.toThrow("read-only");
      await Promise.resolve();
    }
  } finally {
    await vfs.dispose();
  }
});

test("native app volumes expose bundled Waps with launch identities from YAML", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-native-bundled-waps-"));
  const game = requireFixture(
    SHIPPED_WRAP_PROJECTS.find((item) => item.path.startsWith("/Apps/Games/")),
    'vfs-instance.test.ts:247: expected SHIPPED_WRAP_PROJECTS.find((item) => item.path.startsWith("/Apps/Games/"))',
  );
  const vfs = createNativeVfs({
    rootDirectory,
    catalog: {},
    bundledWaps: [...SHIPPED_WRAP_PROJECTS.filter((item) => item.path.endsWith("/Calc.wap")), game],
    readBundledBody: (url) => readFile(fileURLToPath(url), "utf8"),
  });
  try {
    await vfs.init();
    const calc = await vfs.stat("/Apps/Accessories/Calc.wap");
    expect(calc?.appId).toBe("calc");
    expect(calc?.launchable).toBe(true);
    expect(calc?.writable).toBe(false);
    // A bundled file is one the desktop ships: its program is trusted.
    expect(calc?.shipped).toBe(true);
    const gameEntry = await vfs.stat(game.path);
    expect(typeof gameEntry?.appId).toBe("string");
    expect(gameEntry?.launchable).toBe(true);
  } finally {
    await vfs.dispose();
  }
});

test("Apps exposes installed Waps inside custom nested folders", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-apps-custom-folders-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  try {
    await vfs.init();
    for (const folder of [
      "/Home/Library/apps",
      "/Home/Library/apps/Installed Apps",
      "/Home/Library/apps/Installed Apps/Custom",
      "/Home/Library/apps/Installed Apps/Custom/Nested",
    ])
      await vfs.mkdir(folder);
    await vfs.write("/Home/Library/apps/Installed Apps/Custom/Nested/Demo.wap", {
      type: "wap",
      body: "version: 11\n",
      appId: "demo",
      launchable: true,
      // A user's file cannot claim to ship with the desktop.
      shipped: true,
    });
    expect((await vfs.list("/Apps")).map((entry) => entry.name)).toContain("Custom");
    expect((await vfs.list("/Apps/Custom")).map((entry) => entry.name)).toContain("Nested");
    const path = "/Apps/Custom/Nested/Demo.wap";
    expect((await vfs.list("/Apps/Custom/Nested")).map((entry) => entry.name)).toContain(
      "Demo.wap",
    );
    expect((await vfs.stat(path))?.appId).toBe("demo");
    expect((await vfs.stat(path))?.shipped).toBeUndefined();
    expect(await vfs.readText(path)).toBe("version: 11\n");
  } finally {
    await vfs.dispose();
  }
});

test("hidden Home records remain addressable without appearing in listings", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-hidden-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    const path = "/Home/Documents/Private";
    await vfs.mkdir(path);
    await vfs.patch(path, { hidden: true });
    expect((await vfs.list("/Home/Documents")).map((entry) => entry.name)).not.toContain("Private");
    expect((await vfs.stat(path))?.hidden).toBe(true);
    await vfs.write(`${path}/note.txt`, { type: "file", body: "still accessible" });
    expect(await vfs.readText(`${path}/note.txt`)).toBe("still accessible");
  } finally {
    await vfs.dispose();
  }
});

test("readTexts reads many files at once as readText reads each, null where there is none", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-texts-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    // A folder with enough files to be listed once, and one looked up by name.
    await vfs.mkdir("/Home/Many");
    await vfs.mkdir("/Home/Few");
    const paths: string[] = [];
    for (let i = 0; i < 40; i++) {
      const path = `/Home/Many/task ${String(i)}`;
      await vfs.write(path, { type: "task", body: JSON.stringify({ id: i }) });
      paths.push(path);
    }
    await vfs.write("/Home/Few/a.txt", { type: "file", body: "plain" });
    await vfs.writeBlob("/Home/Few/b.bin", new TextEncoder().encode("from a blob"));
    paths.push(
      "/Home/Few/a.txt",
      "/Home/Few/b.bin",
      "/Home/Few/missing",
      "/Home/Many",
      "/Nowhere/x",
    );
    const texts = await vfs.readTexts(paths);
    expect(texts.length).toBe(paths.length);
    for (let i = 0; i < 40; i++)
      expect(texts[i]).toBe(await vfs.readText(requireFixture(paths[i], "expected paths[i]")));
    expect(texts.slice(40)).toEqual(["plain", "from a blob", null, null, null]);
  } finally {
    await vfs.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

test("Games omits an empty Beta folder and shows it when a beta game exists", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-beta-"));
  const empty = createNativeVfs({ rootDirectory, catalog });
  try {
    await empty.init();
    expect((await empty.list("/Apps/Games")).map(({ name }) => name)).not.toContain("Beta");
  } finally {
    await empty.dispose();
  }

  const withBeta = createNativeVfs({
    rootDirectory,
    catalog: {
      ...catalog,
      beta: { label: "Beta Game", kind: "app", category: "game-beta" },
    },
  });
  try {
    await withBeta.init();
    expect((await withBeta.list("/Apps/Games")).map(({ name }) => name)).toContain("Beta");
    expect((await withBeta.list("/Apps/Games/Beta")).map(({ name }) => name)).toContain(
      "Beta Game.app",
    );
  } finally {
    await withBeta.dispose();
  }
});

test("who follows a file hears when a folder it is in is renamed, put in the Trash or deleted", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-follow-folder-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  const settle = () => Bun.sleep(20);
  try {
    await vfs.init();
    await vfs.mkdir("/Home/Documents/Work");
    await vfs.mkdir("/Home/Documents/Work/2026");
    await vfs.mkdir("/Home/Documents/Work 2");
    const write = (path: string) => vfs.write(path, { type: "file", body: path });
    const files = {
      deep: await write("/Home/Documents/Work/2026/deep.txt"),
      moved: await write("/Home/Documents/Work/moved.txt"),
      beside: await write("/Home/Documents/Work 2/beside.txt"),
    };
    const heard: string[] = [];
    const stops = Object.entries(files).map(([name, file]) =>
      followById(vfs, file.id, {
        onPath: (path) => heard.push(`${name} ${String(path)}`),
        onGone: () => heard.push(`${name} gone`),
      }),
    );
    await settle();
    await vfs.move("/Home/Documents/Work", "/Home/Documents/Job");
    await settle();
    expect(heard).toEqual([
      "deep /Home/Documents/Job/2026/deep.txt",
      "moved /Home/Documents/Job/moved.txt",
    ]);
    // What leaves the folder first is not told of it any more.
    await vfs.move("/Home/Documents/Job/moved.txt", "/Home/Documents/moved.txt");
    await settle();
    heard.length = 0;
    const inTrash = await vfs.moveToTrash("/Home/Documents/Job");
    await settle();
    expect(heard).toEqual([`deep ${inTrash}/2026/deep.txt`]);
    heard.length = 0;
    await vfs.emptyTrash();
    await settle();
    expect(heard).toEqual(["deep gone"]);
    for (const stop of stops) stop();
  } finally {
    await vfs.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

test("two native VFS instances isolate mounts, records, subscriptions, and disposal", async () => {
  const firstRoot = mkdtempSync(join(tmpdir(), "yore-vfs-instance-a-"));
  const secondRoot = mkdtempSync(join(tmpdir(), "yore-vfs-instance-b-"));
  const first = createNativeVfs({ rootDirectory: firstRoot, catalog });
  const second = createNativeVfs({ rootDirectory: secondRoot, catalog });
  const firstEvents: unknown[] = [];
  const secondEvents: unknown[] = [];
  try {
    await Promise.all([first.init(), second.init()]);
    expect(first.listMounts().map(({ path }) => path)).toEqual(["/Home", "/Apps", "/System"]);
    expect(second.listMounts().map(({ path }) => path)).toEqual(["/Home", "/Apps", "/System"]);
    expect((await first.list("/Apps")).map(({ name }) => name)).toContain("Fixture.app");

    first.watch("/Home", (event) => firstEvents.push(event));
    second.watch("/Home", (event) => secondEvents.push(event));
    const firstRecord = await first.write("/Home/Documents/isolation.txt", {
      type: "file",
      body: "first",
    });
    expect(await second.stat("/Home/Documents/isolation.txt")).toBeNull();
    expect(firstEvents).toHaveLength(1);
    expect(secondEvents).toHaveLength(0);

    const followed: unknown[] = [];
    let resolveFollow!: () => void;
    const followObserved = new Promise<void>((resolve) => {
      resolveFollow = resolve;
    });
    const unfollow = followById(first, firstRecord.id, {
      onChange: (entry) => {
        followed.push(entry);
        resolveFollow();
      },
    });
    await second.write("/Home/Documents/isolation.txt", { type: "file", body: "second" });
    expect(followed).toHaveLength(0);
    await first.writeById(firstRecord.id, { type: "file", body: "updated" });
    await followObserved;
    expect(followed).toHaveLength(1);
    unfollow();

    const firstWriter = await first.openWrite("/Home/Documents/live.bin", {
      deferPersistence: true,
    });
    const secondWriter = await second.openWrite("/Home/Documents/live.bin", {
      deferPersistence: true,
    });
    await firstWriter.write(new Uint8Array([1, 2, 3]));
    await secondWriter.write(new Uint8Array([4]));
    expect((await first.stat("/Home/Documents/live.bin"))?.size).toBe(3);
    expect((await second.stat("/Home/Documents/live.bin"))?.size).toBe(1);
    await Promise.all([firstWriter.close(), secondWriter.close()]);

    const firstDisposal = first.dispose();
    expect(first.dispose()).toBe(firstDisposal);
    await firstDisposal;
    expect(() => first.stat("/Home")).toThrow("VFS instance is disposed");
    expect((await second.read("/Home/Documents/isolation.txt")).body).toBe("second");
  } finally {
    await first.dispose().catch(() => {});
    await second.dispose().catch(() => {});
  }
});

test("public exports use the explicitly bound original browser instance", async () => {
  const browser = { ...(await import("../../files.ts")), ...(await import("./browser-files.ts")) };
  const release = bindFileSystem(await import("./browser-file-operations.ts"));
  try {
    expect({
      frozen: Object.isFrozen(browser.vfs),
      hasInit: "init" in browser.vfs,
      hasDispose: "dispose" in browser.vfs,
      statIdentity: browser.vfs.stat === browser.vfs.stat,
    }).toEqual({ frozen: true, hasInit: false, hasDispose: false, statIdentity: true });
    expect(browser.listMounts()).toEqual([
      { path: "/Home", backend: "userFS", writable: "yes" },
      { path: "/Neighbors", backend: "neighbors", writable: "partial" },
    ]);
    const events: unknown[] = [];
    const unsubscribe = browser.watch("/Home", (event) => events.push(event));
    invalidate("/Home/Desktop", { kind: "browser-regression" });
    unsubscribe.cancel();
    expect(events).toEqual([{ path: "/Home/Desktop", kind: "browser-regression" }]);
  } finally {
    release();
  }
});

test("dispose drains an admitted readURL before revoking its late object URL", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-instance-late-url-"));
  const baseUserFs = createNativeSqliteUserFs({ rootDirectory });
  let delayStat = false;
  let statEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    statEntered = resolve;
  });
  let releaseStat!: () => void;
  const statReleased = new Promise<void>((resolve) => {
    releaseStat = resolve;
  });
  const userFs = {
    ...baseUserFs,
    async stat(path: string) {
      if (delayStat && path === "/Documents/late-url.bin") {
        statEntered();
        await statReleased;
      }
      return baseUserFs.stat(path);
    },
  };
  const instance = createVfsInstance({
    userFs,
    mountedVolumes: appVolumes(userFs, catalog),
    fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  });
  let url: string | null = null;
  try {
    await instance.init();
    await instance.write("/Home/Documents/late-url.bin", {
      type: "file",
      blob: new Blob(["late-owned-url"]),
    });
    delayStat = true;
    const read = instance.readURL("/Home/Documents/late-url.bin");
    await entered;
    const disposal = instance.dispose();
    releaseStat();
    url = await read;
    await disposal;
    {
      expect(fetch(url)).rejects.toThrow();
      await Promise.resolve();
    }
  } finally {
    releaseStat();
    await instance.dispose().catch(() => {});
    if (url) URL.revokeObjectURL(url);
  }
});

test("image URLs follow blob overwrites while legacy data URLs remain readable", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-image-url-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  const path = "/Home/Documents/image.png";
  try {
    await vfs.init();
    const first = await vfs.write(path, {
      type: "image",
      blob: new Blob(["first"], { type: "image/png" }),
      mime: "image/png",
    });
    const firstUrl = await vfs.readURL(path);
    expect(await (await fetch(firstUrl)).text()).toBe("first");
    await vfs.writeById(requireFixture(first.id, "vfs-instance.test.ts:489: expected first.id"), {
      type: "image",
      blob: new Blob(["second"], { type: "image/png" }),
      mime: "image/png",
    });
    const secondUrl = await vfs.readURL(path);
    expect(secondUrl).not.toBe(firstUrl);
    expect(await (await fetch(secondUrl)).text()).toBe("second");
    const legacyUrl = "data:image/png;base64,AA==";
    await vfs.write("/Home/Documents/legacy.png", { type: "image", body: legacyUrl });
    expect(await vfs.readURL("/Home/Documents/legacy.png")).toBe(legacyUrl);
  } finally {
    await vfs.dispose();
  }
});

test("a notification may dispose reentrantly without losing an accepted mount owner", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-instance-reentrant-"));
  const instance = createNativeVfs({ rootDirectory, catalog });
  let backendDisposals = 0;
  const backend: BackendFs = {
    name: "reentrantFixture",
    list() {
      return fixturePromise(() => {
        return [];
      });
    },
    stat() {
      return fixturePromise(() => {
        return null;
      });
    },
    dispose() {
      backendDisposals++;
    },
  };
  let reentrantDisposal: Promise<void> | null = null;
  try {
    await instance.init();
    instance.watch("/Fixture", () => {
      reentrantDisposal = instance.dispose();
    });
    instance.mount("/Fixture", backend);
    expect(reentrantDisposal).not.toBeNull();
    expect(instance.dispose()).toBe(reentrantDisposal);
    await requireFixture<Promise<void>>(
      reentrantDisposal,
      "vfs-instance.test.ts:582: expected reentrant disposal completion",
    );
    expect(backendDisposals).toBe(1);
  } finally {
    await instance.dispose().catch(() => {});
  }
});

test("special folders share a container icon and migrate only old defaults", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-folder-icons-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    for (const path of [
      "/Home/Music",
      "/Home/Movies",
      "/Home/Library",
      "/Apps/Games",
      "/System/Toys",
      "/System/Savers",
    ]) {
      const entry = await vfs.stat(path);
      expect(entry?.icon?.base).toBe("px-folder");
      expect(entry?.icon?.inside).toBeTruthy();
    }
    for (const [path, base] of [
      ["/Home", "px-home"],
      ["/Apps", "px-blocks"],
      ["/System", "px-toolcase"],
    ]) {
      expect((await vfs.stat(path))?.icon).toEqual({ base });
    }
    expect((await vfs.stat("/Home/Trash"))?.icon).toEqual({ base: "px-trash" });
    await vfs.patch("/Home/Library", { icon: "px-library" });
    await vfs.patch("/Home/Music", { icon: null });
    await vfs.patch("/Home/Movies", { icon: { base: "px-heart" } });
    await vfs.init();
    expect((await vfs.stat("/Home/Library"))?.icon).toEqual({
      base: "px-folder",
      inside: "px-library",
    });
    expect((await vfs.stat("/Home/Music"))?.icon).toEqual({
      base: "px-folder",
      inside: "px-music",
    });
    expect((await vfs.stat("/Home/Movies"))?.icon).toEqual({ base: "px-heart" });
  } finally {
    await vfs.dispose();
  }
});

test("init seeds the launcher and startup app-data folders and moves no old data", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-app-data-seed-"));
  const vfs = createNativeVfs({ rootDirectory, catalog });
  try {
    await vfs.init();
    expect((await vfs.stat("/Home/Library/launcher"))?.type).toBe("folder");
    expect((await vfs.stat("/Home/Library/startup"))?.type).toBe("folder");
    await vfs.mkdir("/Home/Mail");
    await vfs.mkdir("/Home/Quick Launch");
    await vfs.init();
    expect((await vfs.stat("/Home/Mail"))?.type).toBe("folder");
    expect((await vfs.stat("/Home/Quick Launch"))?.type).toBe("folder");
    expect(await vfs.stat("/Home/Library/Mail")).toBeNull();
    expect(await vfs.stat("/Home/Library/mail")).toBeNull();
  } finally {
    await vfs.dispose();
  }
});

test("disposal awaits an already-ending document session before retiring its backend", async () => {
  const root = mkdtempSync(join(tmpdir(), "yore-session-drain-"));
  const base = createNativeSqliteUserFs({ rootDirectory: root });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ending = false,
    retired = false;
  const vfs = createVfsInstance({
    userFs: {
      ...base,
      async endSession(sid) {
        ending = true;
        await gate;
        return base.endSession(sid);
      },
      async dispose() {
        retired = true;
        await base.dispose();
      },
    },
  });
  await vfs.init();
  const file = await vfs.write("/Home/Documents/drain", { type: "file", body: "data" });
  const session = await vfs.beginSessionById(
    requireFixture(file.id, "vfs-instance.test.ts:605: expected file.id"),
  );
  const end = session.end();
  expect(session.end()).toBe(end);
  await Promise.resolve();
  expect(ending).toBe(true);
  const disposal = vfs.dispose();
  await Promise.resolve();
  expect(retired).toBe(false);
  release();
  await end;
  await disposal;
  expect(retired).toBe(true);
});

test("host suspension closes sessions without retiring the filesystem, and teardown removes observation", async () => {
  const root = mkdtempSync(join(tmpdir(), "yore-session-suspend-"));
  let suspend = () => {},
    removed = 0;
  const vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: root }),
    onSuspend: (callback) => {
      suspend = callback;
      return () => {
        removed++;
      };
    },
  });
  try {
    await vfs.init();
    const file = await vfs.write("/Home/Documents/suspend", { type: "file", body: "before" });
    const session = await vfs.beginSessionById(
      requireFixture(file.id, "vfs-instance.test.ts:635: expected file.id"),
    );
    await vfs.writeById(
      requireFixture(file.id, "vfs-instance.test.ts:636: expected file.id"),
      { type: "file", body: "after" },
      { session: session.id },
    );
    suspend();
    await session.end();
    expect(
      (
        await vfs.listSessionsById(
          requireFixture(file.id, "vfs-instance.test.ts:640: expected file.id"),
        )
      ).find((s) => s.sid === session.id)?.endReason,
    ).toBe("close");
    expect(
      (await vfs.readById(requireFixture(file.id, "vfs-instance.test.ts:642: expected file.id")))
        .body,
    ).toBe("after");
  } finally {
    await vfs.dispose();
  }
  expect(removed).toBe(1);
});

test("persisted legacy null kinds and string icons remain readable alongside new records", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-legacy-file-records-"));
  const backend = createNativeSqliteUserFs({ rootDirectory });
  try {
    await backend.init();
    await backend.mkdir("/Documents");
    // Seed the old persisted shape below the typed writer boundary.
    await backend.write("/Documents/Legacy Mac", {
      type: "file",
      kind: null,
      icon: "px-apple",
      body: "legacy bytes",
      macType: "APPL",
      macCreator: "TEST",
      creator: "executor",
    });
  } finally {
    await backend.dispose();
  }
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  try {
    await vfs.init();
    const path = "/Home/Documents/Legacy Mac";
    const legacy = await vfs.stat(path);
    expect(legacy?.icon).toEqual({ base: "px-apple" });
    expect(legacy?.macType).toBe("APPL");
    expect(
      await requireFixture(await vfs.readBlob(path), "expected (await vfs.readBlob(path))").text(),
    ).toBe("legacy bytes");
    expect((await vfs.list("/Home/Documents")).find((entry) => entry.path === path)?.icon).toEqual({
      base: "px-apple",
    });
    await applicationVfs(vfs).write("/Home/Documents/New Mac", {
      type: "file",
      icon: { base: "px-apple" },
      body: "new bytes",
      macType: "APPL",
      macCreator: "TEST",
      creator: "executor",
    });
    expect((await vfs.stat("/Home/Documents/New Mac"))?.kind).toBeUndefined();
    expect((await vfs.stat("/Home/Documents/New Mac"))?.icon).toEqual(legacy?.icon);
  } finally {
    await vfs.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

test("a patch replacing a Blob, a fork or the payload, is never taken for a no-op", async () => {
  // A Blob stringifies to "{}", so a JSON comparison once called a second
  // resource fork "unchanged" and dropped it (an AppleShare Mac's Desktop
  // file kept its first 286 bytes after the Finder wrote 26,904).
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-patch-blob-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  try {
    await vfs.init();
    const path = "/Home/Desktop file";
    const entry = await vfs.write(path, { type: "file", size: 0 });
    const id = entry.id as string;
    const fork = (n: number) => ({ forks: { rsrc: new Blob([new Uint8Array(n).fill(7)]) } });
    await vfs.patchById(id, fork(286));
    expect((await vfs.readFork(path, "rsrc"))?.size).toBe(286);
    await vfs.patchById(id, fork(26_904));
    expect((await vfs.readFork(path, "rsrc"))?.size).toBe(26_904);
    await vfs.patch(path, fork(12));
    expect((await vfs.readFork(path, "rsrc"))?.size).toBe(12);
    // Plain values still compare by content: equal ones are skipped.
    await vfs.patchById(id, { macType: "TEXT", meta: { x: 1, tags: ["a"] } });
    let notified = 0;
    const watch = vfs.watch(path, () => notified++);
    await vfs.patchById(id, { macType: "TEXT", meta: { x: 1, tags: ["a"] } });
    expect(notified).toBe(0);
    await vfs.patchById(id, { meta: { x: 1, tags: ["b"] } });
    expect((await vfs.stat(path))?.meta).toEqual({ x: 1, tags: ["b"] });
    watch.cancel();
  } finally {
    await vfs.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

test("list() overlays live deferred-writer sizes just like stat()", async () => {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-vfs-live-list-size-"));
  const vfs = createNativeVfs({ rootDirectory, catalog: {} });
  try {
    await vfs.init();
    const path = "/Home/stream.bin";
    const writer = await vfs.openWrite(path, {
      append: false,
      deferPersistence: true,
      versioning: false,
    });
    await writer.write(new Uint8Array(123));
    expect((await vfs.stat(path))?.size).toBe(123);
    const listed = (await vfs.list("/Home")).find((entry) => entry.path === path);
    expect(listed?.size).toBe(123);
    await writer.close();
    expect((await vfs.list("/Home")).find((entry) => entry.path === path)?.size).toBe(123);
  } finally {
    await vfs.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

test("a file on another computer is fetched when it is read or copied, not when it is looked up", async () => {
  const root = mkdtempSync(join(tmpdir(), "yore-elsewhere-"));
  const vfs = createVfsInstance({ userFs: createNativeSqliteUserFs({ rootDirectory: root }) });
  const fetched: string[] = [];
  let written: object = {};
  const file = { id: "far:1", name: "a.txt", type: "txt", path: "/a.txt" };
  const picture = { id: "far:2", name: "b.pdf", type: "file", path: "/b.pdf" };
  const top = { id: "far:0", name: "Far", type: "folder", path: "/" };
  const whole = (record: typeof file) =>
    fixturePromise(() => {
      fetched.push(record.path);
      return record === file
        ? { ...file, body: "words" }
        : { ...picture, blob: new Blob(["%PDF"]) };
    });
  const far: BackendFs = {
    elsewhere: true,
    list: () => fixturePromise(() => [file, picture]),
    stat: (sub) =>
      fixturePromise(() => [top, file, picture].find((one) => one.path === sub) ?? null),
    read: (sub) => whole(sub === file.path ? file : picture),
    ownsId: (id) => id.startsWith("far:"),
    statById: (id) => fixturePromise(() => (id === file.id ? file : picture)),
    readById: (id) => whole(id === file.id ? file : picture),
    isWritablePath: () => true,
    write: (_sub, record) => fixturePromise(() => ((written = record), file)),
  };
  try {
    await vfs.init();
    vfs.mount("/Far", far, {});
    expect((await vfs.stat("/Far/a.txt"))?.body).toBeUndefined();
    expect((await vfs.statById("far:1"))?.path).toBe("/Far/a.txt");
    await vfs.write("/Home/link", { type: "alias", target: "/Far/a.txt" });
    expect((await vfs.resolveAlias("/Home/link"))?.path).toBe("/Far/a.txt");
    expect(fetched).toEqual([]);
    expect(await vfs.read("/Far/a.txt")).toMatchObject({ path: "/Far/a.txt", body: "words" });
    expect(await vfs.readById("far:1")).toMatchObject({ path: "/Far/a.txt", body: "words" });
    expect(await (await vfs.readBlob("/Far/b.pdf")).text()).toBe("%PDF");
    await vfs.copy("/Far/a.txt", "/Home/a.txt");
    await vfs.copy("/Far/b.pdf", "/Home/b.pdf");
    expect((await vfs.read("/Home/a.txt")).body).toBe("words");
    expect(await (await vfs.readBlob("/Home/b.pdf")).text()).toBe("%PDF");
    // Added to, it keeps what it had.
    const writer = await vfs.openWrite("/Far/a.txt", { append: true });
    await writer.write(new TextEncoder().encode(" and more"));
    await writer.close();
    const { blob, blobs } = written as { blob?: Blob; blobs?: Blob[] };
    expect(await new Blob(blobs ?? (blob ? [blob] : [])).text()).toBe("words and more");
  } finally {
    await vfs.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a record from another computer names no file of this site, nor does its copy", async () => {
  const root = mkdtempSync(join(tmpdir(), "yore-elsewhere-"));
  const vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: root }),
    fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  });
  const sent = {
    id: "far:1",
    name: "a.txt",
    type: "txt",
    path: "/a.txt",
    file: "https://example.com/a",
    body: "words",
  };
  const answer = () => fixturePromise(() => sent);
  const far: BackendFs = {
    elsewhere: true,
    list: () => fixturePromise(() => [sent]),
    stat: answer,
    read: answer,
    ownsId: (id) => id.startsWith("far:"),
    statById: answer,
    readById: answer,
  };
  try {
    await vfs.init();
    vfs.mount("/Far", far, {});
    for (const seen of [
      await vfs.stat("/Far/a.txt"),
      await vfs.read("/Far/a.txt"),
      await vfs.readById("far:1"),
      (await vfs.list("/Far"))[0],
      await vfs.copy("/Far/a.txt", "/Home/a.txt"),
      await vfs.stat("/Home/a.txt"),
    ]) {
      expect(seen?.body).toBe("words");
      expect(seen).not.toHaveProperty("file");
    }
    // Nor is an address of another site read from a record kept here.
    await vfs.write("/Home/b.txt", { type: "file", file: "https://example.com/b" });
    const refused = await vfs.readURL("/Home/b.txt").catch((error: unknown) => String(error));
    expect(refused).toContain("not a file of this site");
  } finally {
    await vfs.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a large copy from elsewhere holds its computer to what it says, and closes it", async () => {
  const MB = 1024 * 1024;
  const root = mkdtempSync(join(tmpdir(), "yore-elsewhere-"));
  let free = 100 * MB;
  const asked: number[] = [];
  const vfs = createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory: root }),
    storageEstimate: () => fixturePromise(() => ({ kind: "disk" as const, available: free })),
  });
  const file = { id: "far:1", name: "a.bin", type: "file", path: "/a.bin", size: 2 * MB };
  /** What it says when it is opened, and how much it gives of what is asked. */
  let says = file.size;
  let gives = (count: number) => count;
  let open = 0;
  const far: BackendFs = {
    elsewhere: true,
    list: () => fixturePromise(() => [file]),
    stat: (sub) => fixturePromise(() => (sub === file.path ? file : null)),
    read: () => fixturePromise(() => file),
    readsRanges: () => true,
    openReadSource: () =>
      fixturePromise(() => {
        open++;
        return {
          size: says,
          read: (_at: number, count: number) =>
            fixturePromise(() => {
              asked.push(count);
              return new Uint8Array(gives(count));
            }),
          close: () => fixturePromise(() => void open--),
        };
      }),
  };
  const copy = async () => {
    asked.length = 0;
    const why = await vfs.copy("/Far/a.bin", "/Home/a.bin").then(
      () => "copied",
      (error: unknown) => (error as { code?: string }).code,
    );
    expect(open).toBe(0);
    expect(
      (await vfs.list("/Home", { hidden: true })).some((e) => e.name?.startsWith(".copy")),
    ).toBe(false);
    return why;
  };
  try {
    await vfs.init();
    vfs.mount("/Far", far, {});
    // Room is asked for what is to be read, and what is read is what was there.
    for (says of [3 * MB, MB]) expect(await copy()).toBe("ESTALE");
    says = file.size = 2 ** 31;
    expect(await copy()).toBe("EFBIG");
    says = file.size = 2 * MB;
    free = MB;
    expect(await copy()).toBe("ENOSPC");
    expect(asked).toEqual([]);
    free = 100 * MB;
    gives = (count) => count + 1;
    expect(await copy()).toBe("EIO");
    let left = MB + 5;
    gives = (count) => {
      const now = Math.min(count, left);
      left -= now;
      return now;
    };
    expect(await copy()).toBe("EIO");
    expect(await vfs.stat("/Home/a.bin")).toBeNull();
    // Less at a time than it was asked for is no error.
    gives = (count) => Math.min(count, 700_000);
    expect(await copy()).toBe("copied");
    expect((await vfs.stat("/Home/a.bin"))?.size).toBe(2 * MB);
  } finally {
    await vfs.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
