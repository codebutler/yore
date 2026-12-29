// A Mac program's files stay whole: over the real files, with their history and the
// Trash. A renamed file keeps its resource fork. The engine copies a file that gets
// its first type or resource fork and then deletes the original, and it does not
// hear that the copy failed: here it does so in a storage that runs full.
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
import { keptFiles, type KeptFiles } from "../../sdk/system/emulated/internal/kept.ts";
import { encodeFInfo } from "../../sdk/system/files/mac.ts";
import { encodeRequest, OP, viewsOf } from "../../sdk/system/kernel/futex.ts";
import {
  macVolumeBacking,
  type MacStorage,
  type MacVfsApi,
  type MacVolumeBacking,
} from "./mac-volume-backing.ts";
import { createMacVolumeServicer } from "./mac-volume-servicer.ts";
import { MovedAside, type NoteStore, type PutBack } from "./moved-aside.ts";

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
  const back: PutBack[] = [];
  const notes = noteStore();
  const storage: MacStorage = {
    onFailed: (isFull) => void told.push(isFull ? "full" : "failed"),
    onPutBack: (files) => void back.push(...files),
    aside: new MovedAside(notes, "this page"),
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
  return { vfs, tree, files, mac, storage, notes, told, back, fill, names, isWhole };
}

/** What outlives the page. */
function noteStore(): NoteStore & { text: string | null } {
  const store = {
    text: null as string | null,
    read: () => store.text,
    write: (text: string | null) => {
      store.text = text;
    },
  };
  return store;
}

const FORK = "the pictures and the styles";
const MAC_RECORD = { type: "file", macType: "ttro", macCreator: "ttxt", finderFlags: 0 };

/** What the engine does with a file whose type and fork are on its record: the file
 *  first, then each of its helper files. */
async function engineRenames(mac: MacVolumeBacking, from: string, to: string): Promise<void> {
  const helper = (kind: string, path: string) => {
    const cut = path.lastIndexOf("/") + 1;
    return `${path.slice(0, cut)}.${kind}/${path.slice(cut)}`;
  };
  await mac.move(from, to);
  await mac.move(helper("rsrc", from), helper("rsrc", to)).catch(() => {});
  await mac.move(helper("finf", from), helper("finf", to)).catch(() => {});
}

/** What the engine does; what fails it does not notice. */
async function engineCopies(mac: MacVolumeBacking): Promise<void> {
  await mac.move("Letter", ENGINE_NAME);
  await mac.write("Letter", 0, new Uint8Array(0));
  await mac.truncate("Letter", TEXT.length).catch(() => {});
  await mac.write("Letter", 0, bytes(TEXT)).catch(() => {});
}

test("a file keeps its type and its resource fork when it is renamed or moved", async () => {
  const { vfs, mac, told, names } = await macWithLetter();
  try {
    await vfs.mkdir(`${DISK}/Kept`);
    await vfs.write(`${DISK}/Story`, {
      ...MAC_RECORD,
      blob: new Blob([TEXT]),
      forks: { rsrc: new Blob([FORK]) },
    });
    const isWhole = async (path: string) => {
      expect(await vfs.readText(`${DISK}/${path}`)).toBe(TEXT);
      expect(await (await vfs.readFork(`${DISK}/${path}`, "rsrc"))?.text()).toBe(FORK);
      expect(await vfs.stat(`${DISK}/${path}`)).toMatchObject(MAC_RECORD);
    };
    await engineRenames(mac, "Story", "Old Story");
    expect(new TextDecoder().decode(await mac.read(".rsrc/Old Story", 0))).toBe(FORK);
    await mac.settle();
    await isWhole("Old Story");

    await engineRenames(mac, "Old Story", "Kept/Old Story");
    await mac.settle();
    await isWhole("Kept/Old Story");

    // What was not stored yet goes along.
    await mac.write(".rsrc/Letter", 0, bytes(FORK));
    await engineRenames(mac, "Letter", "Note");
    await mac.settle();
    expect(await (await vfs.readFork(`${DISK}/Note`, "rsrc"))?.text()).toBe(FORK);

    // A file under a name that was deleted a moment ago keeps its own.
    await mac.remove("Note");
    await mac.remove(".rsrc/Note");
    await engineRenames(mac, "Kept/Old Story", "Note");
    await mac.settle();
    await isWhole("Note");
    expect(await names(DISK)).toEqual(["Kept", "Note"]);
    expect(told).toEqual([]);
  } finally {
    await vfs.dispose();
  }
});

test("a fork is given to another file only when it is stored there", async () => {
  let isFull = true;
  const { vfs, files, storage } = await macWithLetter();
  const mac = macVolumeBacking(
    {
      ...files,
      patch: (path, fields) => (isFull ? Promise.reject(noRoom()) : files.patch(path, fields)),
    },
    DISK,
    storage,
  );
  try {
    await vfs.write(`${DISK}/Story`, {
      ...MAC_RECORD,
      blob: new Blob([TEXT]),
      forks: { rsrc: new Blob([FORK]) },
    });
    const fork = async (name: string) =>
      (await vfs.readFork(`${DISK}/${name}`, "rsrc"))?.text() ?? null;
    const move = () =>
      mac.move(".rsrc/Story", ".rsrc/Letter").then(
        () => true,
        () => false,
      );
    expect(await move()).toBe(false);
    expect(await fork("Story")).toBe(FORK);
    isFull = false;
    expect(await move()).toBe(true);
    await mac.settle();
    expect([await fork("Story"), await fork("Letter")]).toEqual([null, FORK]);
  } finally {
    await vfs.dispose();
  }
});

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

test("a file that is left under the engine's name goes back beside the copy", async () => {
  const { vfs, mac, notes, back, fill, names, isWhole } = await macWithLetter({
    throwAway: () => Promise.reject(noRoom()),
  });
  try {
    await fill(10);
    await engineCopies(mac);
    const cut = await vfs.readText(`${DISK}/Letter`);
    await mac.remove(ENGINE_NAME).catch(() => {});
    await mac.settle();

    expect(await names(DISK)).toEqual(["Letter", "Letter (2)"]);
    await isWhole(`${DISK}/Letter (2)`);
    expect(await vfs.readText(`${DISK}/Letter`)).toBe(cut);
    expect(back).toEqual([{ name: "Letter", now: "Letter (2)" }]);
    expect(notes.text).toBeNull();
  } finally {
    await vfs.dispose();
  }
});

test("a file whose new form can't even be made has its name again", async () => {
  const { vfs, mac, fill, names, isWhole } = await macWithLetter({
    write: () => Promise.reject(noRoom()),
  });
  try {
    await fill();
    await mac.move("Letter", ENGINE_NAME);
    await mac.write("Letter", 0, new Uint8Array(0)).catch(() => {});
    await mac.settle(); // the program ended there
    expect(await names(DISK)).toEqual(["Letter"]);
    await isWhole(`${DISK}/Letter`);
  } finally {
    await vfs.dispose();
  }
});

test("a file has its name again when the Mac is ended right after the engine moved it", async () => {
  const { vfs, mac, notes, back, names, isWhole } = await macWithLetter();
  try {
    await mac.move("Letter", ENGINE_NAME);
    await mac.settle();
    expect(await names(DISK)).toEqual(["Letter"]);
    await isWhole(`${DISK}/Letter`);
    expect(back).toEqual([{ name: "Letter", now: "Letter" }]);
    expect(notes.text).toBeNull();
  } finally {
    await vfs.dispose();
  }
});

test("a Mac that is ended while a file is moved waits for the move", async () => {
  const { vfs, files, storage, notes, names, isWhole } = await macWithLetter();
  const reached = Promise.withResolvers<null>();
  const held = Promise.withResolvers<null>();
  const slow: MacVfsApi = {
    ...files,
    move: async (...args) => {
      reached.resolve(null);
      await held.promise;
      return files.move(...args);
    },
  };
  const servicer = createMacVolumeServicer(
    {},
    { mounts: [{ prefix: "/mac", rootDir: DISK, files: slow }], autoDrain: false, storage },
  );
  try {
    const to = bytes(`/mac/${ENGINE_NAME}`);
    encodeRequest(viewsOf(servicer.sab), OP.MOVE, {
      path: "/mac/Letter",
      argLen: to.length,
      data: to,
    });
    const served = servicer.serviceOnce();
    await reached.promise;
    const stopped = servicer.stop();
    held.resolve(null);
    await Promise.all([served, stopped]);

    expect(await names(DISK)).toEqual(["Letter"]);
    await isWhole(`${DISK}/Letter`);
    expect(notes.text).toBeNull();
  } finally {
    held.resolve(null);
    await vfs.dispose();
  }
});

test("a file the engine was copying when the page was closed goes back at the next start", async () => {
  const { vfs, files, mac, notes, names, isWhole } = await macWithLetter();
  try {
    // Right after the rename, with nothing under the old name.
    await mac.move("Letter", ENGINE_NAME);
    // Another Mac of the same page leaves it alone.
    expect(await new MovedAside(notes, "this page").putBackEarlier(files)).toEqual([]);
    expect(await new MovedAside(notes, "a later page").putBackEarlier(files)).toEqual([
      { name: "Letter", now: "Letter" },
    ]);
    await isWhole(`${DISK}/Letter`);

    // In the middle of the copy.
    await mac.move("Letter", ENGINE_NAME);
    await mac.write("Letter", 0, bytes("all of"));
    expect(await new MovedAside(notes, "a later page").putBackEarlier(files)).toEqual([
      { name: "Letter", now: "Letter (2)" },
    ]);
    expect(await names(DISK)).toEqual(["Letter", "Letter (2)"]);
    expect(await vfs.readText(`${DISK}/Letter`)).toBe("all of");
    await isWhole(`${DISK}/Letter (2)`);
    expect(notes.text).toBeNull();
  } finally {
    await vfs.dispose();
  }
});

test("a file of the user's that is only called like one of the engine's stays", async () => {
  const { vfs, files, mac, notes, back, names } = await macWithLetter();
  const own = "0123-4567-89ab-cdef";
  try {
    await vfs.write(`${DISK}/${own}`, { type: "file", blob: new Blob(["mine"]) });
    // A program's own rename: no new file under the old name comes next.
    await mac.move("Letter", ENGINE_NAME);
    await mac.list("/");
    expect(notes.text).toBeNull();
    await mac.settle();
    expect(await names(DISK)).toEqual([own, ENGINE_NAME]);

    // The engine's is gone, and another file has the name.
    await mac.move(own, "Mine");
    await mac.move("Mine", own);
    await mac.write("Mine", 0, bytes("copy"));
    await vfs.remove(`${DISK}/${own}`);
    await vfs.write(`${DISK}/${own}`, { type: "file", blob: new Blob(["another"]) });
    expect(await new MovedAside(notes, "a later page").putBackEarlier(files)).toEqual([]);
    expect(await vfs.readText(`${DISK}/${own}`)).toBe("another");
    expect(back).toEqual([]);
  } finally {
    await vfs.dispose();
  }
});

test("a file that could not be read goes to the Trash when it is deleted", async () => {
  const { vfs, mac, told, names, isWhole } = await macWithLetter({
    readBlob: () => Promise.reject(new Error("the disk failed")),
  });
  try {
    await mac.move("Letter", ENGINE_NAME);
    await mac.write("Letter", 0, new Uint8Array(0));
    await mac.read(ENGINE_NAME, 0).catch(() => {});
    await mac.remove(ENGINE_NAME);
    expect(await names("/Home/Trash")).toEqual(["Letter"]);
    await isWhole("/Home/Trash/Letter");
    expect(told).toEqual(["failed"]);
  } finally {
    await vfs.dispose();
  }
});

test("a file copied to another volume is not deleted before the copy's fork is stored", async () => {
  const { vfs, files, mac, storage, told, names, isWhole } = await macWithLetter();
  const other = macVolumeBacking(
    { ...files, patch: () => Promise.reject(noRoom()) },
    "/Home/Documents",
    storage,
  );
  try {
    await vfs.mkdir("/Home/Documents").catch(() => {});
    await other.write("Letter", 0, bytes(TEXT));
    await other.write(".rsrc/Letter", 0, bytes(FORK));
    await mac.remove("Letter");
    expect(told).toEqual(["full"]);
    expect(await names("/Home/Trash")).toEqual(["Letter"]);
    await isWhole("/Home/Trash/Letter");
  } finally {
    other.invalidateAll(); // or it goes on trying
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

/** The Mac over the files as Executor gives them to it. */
async function macWithKeptFiles() {
  const it = await macWithLetter();
  const kept = keptFiles(it.files as unknown as KeptFiles, {
    folder: () => "/Home/Trash",
    put: (path) => it.vfs.moveToTrash(path),
    restore: (path) => it.vfs.restoreFromTrash(path),
    keepVersion: async (path) => (await it.vfs.checkpoint(path)) !== null,
  });
  return { ...it, mac: macVolumeBacking(kept as unknown as MacVfsApi, DISK, it.storage) };
}

test("a file a Mac program deletes is in the Trash with its history", async () => {
  const { vfs, mac, names, isWhole } = await macWithKeptFiles();
  try {
    await mac.remove("Letter");
    expect(await names(DISK)).toEqual([]);
    await isWhole("/Home/Trash/Letter");
  } finally {
    await vfs.dispose();
  }
});

test("a file the engine copies to give it a type is the same file after it", async () => {
  const { vfs, mac, names, isWhole } = await macWithKeptFiles();
  try {
    const id = (await vfs.stat(`${DISK}/Letter`))?.id;
    await engineCopies(mac);
    await mac.write(".finf/Letter", 0, encodeFInfo(MAC_RECORD));
    await mac.write(".rsrc/Letter", 0, bytes(FORK));
    await mac.remove(ENGINE_NAME);
    await mac.settle();
    await isWhole(`${DISK}/Letter`);
    expect(await vfs.stat(`${DISK}/Letter`)).toMatchObject({ ...MAC_RECORD, id });
    expect(await (await vfs.readFork(`${DISK}/Letter`, "rsrc"))?.text()).toBe(FORK);
    expect(await names(DISK)).toEqual(["Letter"]);
    expect(await names("/Home/Trash")).toEqual([]);

    // What it writes into the file then leaves the type and the fork.
    await mac.write("Letter", 0, bytes("ALL"));
    expect(await vfs.stat(`${DISK}/Letter`)).toMatchObject({ ...MAC_RECORD, id });
    expect(await (await vfs.readFork(`${DISK}/Letter`, "rsrc"))?.text()).toBe(FORK);
  } finally {
    await vfs.dispose();
  }
});
