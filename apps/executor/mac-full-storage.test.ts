// A Mac program's files when the storage is full. The engine copies a file that
// gets its first type or resource fork and then deletes the original, and it does
// not hear that the copy failed. Here it does so over the real files, with their
// history and the Trash, in a storage that runs full.
import { expect, test } from "bun:test";
import { createFetchFileContentHost } from "../../sdk/platform/fetch-file-content.ts";
import { appVolumes } from "../../sdk/system/apps/internal/app-volumes.ts";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../sdk/system/files/internal/backends/memory-tree-store.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
} from "../../sdk/system/files/internal/backends/tree-user-fs.ts";
import { createVfsInstance } from "../../sdk/system/files/internal/vfs-instance.ts";
import { encodeFInfo } from "../../sdk/system/files/mac.ts";
import {
  macVolumeBacking,
  type MacStorage,
  type MacVfsApi,
  type MacVolumeBacking,
} from "./mac-volume-backing.ts";

const DISK = "/Home/Mac";
const TEXT = "all of the letter ".repeat(50);
const ENGINE_NAME = "a1b2-c3d4-e5f6-0718";

const noRoom = () => Object.assign(new Error("Quota exceeded"), { name: "QuotaExceededError" });
const bytes = (text: string) => new TextEncoder().encode(text);

async function macWithLetter(change: Partial<MacVfsApi> = {}) {
  const tree = createMemoryByteTree();
  const userFs = createTreeUserFs(
    createTreeUserFsStorage({ tree, meta: createMemoryMetaStore(), name: "tree:full-storage" }),
  );
  const vfs = createVfsInstance({
    userFs,
    mountedVolumes: appVolumes(userFs, {}),
    fileContent: createFetchFileContentHost(new URL("../../", import.meta.url)),
  });
  await vfs.init();
  await vfs.mkdir("/Home/Trash");
  await vfs.mkdir(DISK);
  await vfs.write(`${DISK}/Letter`, { type: "file", blob: new Blob([TEXT]) });
  await vfs.checkpoint(`${DISK}/Letter`, { label: "first" });

  const told: string[] = [];
  const storage: MacStorage = {
    onFailed: (isFull) => void told.push(isFull ? "full" : "failed"),
  };
  const files = {
    ...vfs,
    throwAway: (path: string, was: string) => vfs.moveToTrash(path, was),
    ...change,
  } as unknown as MacVfsApi;
  const mac = macVolumeBacking(files, DISK, storage);

  /** Only `room` more bytes fit. */
  const fill = async (room = 0) => {
    const sizes = await Promise.all(
      tree.paths().map(async (path) => (await tree.stat(path))?.size ?? 0),
    );
    tree.quota = sizes.reduce((all, size) => all + size, room);
  };
  const names = async (path: string) =>
    (await vfs.list(path)).map(({ name }) => String(name)).sort((a, b) => a.localeCompare(b));
  /** The letter and its history are at `path`. */
  const isWhole = async (path: string) => {
    expect(await vfs.readText(path)).toBe(TEXT);
    expect((await vfs.listVersions(path)).map(({ label }) => label)).toContain("first");
  };
  return { vfs, tree, mac, storage, told, fill, names, isWhole };
}

/** What the engine does; what fails it does not notice. */
async function engineCopies(mac: MacVolumeBacking): Promise<void> {
  await mac.move("Letter", ENGINE_NAME);
  await mac.write("Letter", 0, new Uint8Array(0));
  await mac.truncate("Letter", TEXT.length).catch(() => {});
  await mac.write("Letter", 0, bytes(TEXT)).catch(() => {});
}

test("a file whose copy did not fit is in the Trash as itself, with its history", async () => {
  const { vfs, mac, told, fill, names, isWhole } = await macWithLetter();
  try {
    await fill(10);
    await engineCopies(mac);
    await mac.remove(ENGINE_NAME);

    expect(await names("/Home/Trash")).toEqual(["Letter"]);
    await isWhole("/Home/Trash/Letter");
    expect(told).toEqual(["full"]);

    // What the engine left holds the name: neither replaces the other.
    const cut = await vfs.readText(`${DISK}/Letter`);
    const back = await vfs.restoreFromTrash("/Home/Trash/Letter");
    expect(back).toBe(`${DISK}/Letter (2)`);
    await isWhole(back);
    expect(await vfs.readText(`${DISK}/Letter`)).toBe(cut);
  } finally {
    await vfs.dispose();
  }
});

test("a file that can't go to the Trash is not deleted", async () => {
  const { vfs, mac, fill, names, isWhole } = await macWithLetter({
    throwAway: () => Promise.reject(noRoom()),
  });
  try {
    await fill(10);
    await engineCopies(mac);
    const refused = await mac.remove(ENGINE_NAME).then(
      () => false,
      () => true,
    );
    expect(refused).toBe(true);
    expect(await names("/Home/Trash")).toEqual([]);
    await isWhole(`${DISK}/${ENGINE_NAME}`);
  } finally {
    await vfs.dispose();
  }
});

test("a delete that is refused is told, whatever the reason", async () => {
  const { vfs, mac, told, storage, isWhole } = await macWithLetter({
    throwAway: () => Promise.reject(new Error("no Trash")),
  });
  try {
    storage.hasFailed = true;
    await mac.remove("Letter").catch(() => {});
    await mac.remove("Letter").catch(() => {});
    expect(told).toEqual(["failed"]);
    await isWhole(`${DISK}/Letter`);
  } finally {
    await vfs.dispose();
  }
});

// How many Mac programs save: a new file, the old one deleted, the new one
// renamed to its name.
test("a save into a new file that did not fit leaves the old one in the Trash", async () => {
  const { vfs, mac, told, fill, names, isWhole } = await macWithLetter();
  try {
    await fill(10);
    await mac.write("Letter temp", 0, bytes("cut"));
    await mac.write("Letter temp", 3, bytes(TEXT)).catch(() => {});
    await mac.remove("Letter");
    await mac.move("Letter temp", "Letter");

    expect(told).toEqual(["full"]);
    expect(await names(DISK)).toEqual(["Letter"]);
    expect(await vfs.readText(`${DISK}/Letter`)).toBe("cut");
    expect(await names("/Home/Trash")).toEqual(["Letter"]);
    await isWhole("/Home/Trash/Letter");
  } finally {
    await vfs.dispose();
  }
});

test("a type that does not fit is known before the next file is deleted", async () => {
  const { vfs, mac, told, names, isWhole } = await macWithLetter({
    patch: () => Promise.reject(noRoom()),
  });
  try {
    await vfs.write(`${DISK}/Other`, { type: "file", blob: new Blob(["other"]) });
    const type = encodeFInfo({ macType: "TEXT", macCreator: "ttxt", finderFlags: 0 });
    await mac.write(".finf/Other", 0, type);
    expect(told).toEqual([]); // it is stored a moment later
    await mac.remove("Letter");
    expect(told).toEqual(["full"]);
    expect(await names("/Home/Trash")).toEqual(["Letter"]);
    await isWhole("/Home/Trash/Letter");
  } finally {
    mac.invalidateAll(); // or it goes on trying
    await vfs.dispose();
  }
});

test("a type that does not fit is held, follows its file, and is given up only when the user says so", async () => {
  let isFull = true;
  const patched: [string, object][] = [];
  const { vfs, mac, storage } = await macWithLetter({
    patch: (path, fields) => {
      if (isFull) return Promise.reject(noRoom());
      patched.push([path, fields]);
      return Promise.resolve();
    },
  });
  try {
    const asked: [readonly string[], boolean][] = [];
    const answers = [true, true, false];
    storage.onUnsaved = (names, full) => {
      asked.push([names, full]);
      if (asked.length === 2) isFull = false; // room was made
      return Promise.resolve(answers[asked.length - 1] ?? false);
    };
    const type = encodeFInfo({ macType: "TEXT", macCreator: "ttxt", finderFlags: 0 });
    await mac.write(".finf/Letter", 0, type);
    await mac.move("Letter", "Note");
    expect(await mac.read(".finf/Note", 0)).toEqual(type);

    await mac.settle();
    expect(asked).toEqual([
      [["Note"], true],
      [["Note"], true],
    ]);
    expect(patched).toEqual([
      [`${DISK}/Note`, { macType: "TEXT", macCreator: "ttxt", finderFlags: 0 }],
    ]);

    isFull = true;
    await mac.write(".finf/Note", 0, type);
    await mac.settle();
    expect(asked).toHaveLength(3);
    await mac.settle(); // nothing waits any more
    expect(asked).toHaveLength(3);
  } finally {
    await vfs.dispose();
  }
});

test("a file that is replaced after a failed write goes to the Trash first", async () => {
  const { vfs, mac, fill, names, isWhole } = await macWithLetter();
  try {
    await fill(10);
    await mac.write("New", 0, bytes("cut"));
    await mac.write("New", 3, bytes(TEXT)).catch(() => {});
    await mac.move("New", "Letter");
    expect(await names("/Home/Trash")).toEqual(["Letter"]);
    await isWhole("/Home/Trash/Letter");
    expect(await vfs.readText(`${DISK}/Letter`)).toBe("cut");
  } finally {
    await vfs.dispose();
  }
});

test("without a failed write a Mac program deletes as before", async () => {
  const { vfs, mac, names } = await macWithLetter();
  try {
    await mac.remove("Letter");
    expect(await names(DISK)).toEqual([]);
    expect(await names("/Home/Trash")).toEqual([]);
  } finally {
    await vfs.dispose();
  }
});
