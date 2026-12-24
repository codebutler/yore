// Saving again to a file from before a restart, and changing what the user lets
// machines change, through both file servers and over the real VFS (its native
// SQLite store), which has to keep the mark.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AFP,
  decodeRecord,
  OP,
  RecordReader,
  RecordWriter,
} from "../../appletalk/internal/records.ts";
import { VolumeHost, volumeSpecs } from "../../appletalk/internal/volumes.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { keptFiles } from "../../emulated/internal/kept.ts";
import type { FileEntry, FileRecord } from "../../files/internal/entries.ts";
import {
  ACCESS_MASK,
  CREATE_DISP,
  CREATE_OPT,
  ShareHost,
  shareSpecs,
  SmbStatusError,
} from "../../smb/internal/shares.ts";
import { NTSTATUS } from "../../smb/internal/types.ts";
import {
  isWithin,
  MachineChanges,
  mayChangeIn,
  type ChangeableFolders,
} from "./machine-changes.ts";
import { MachineFiles } from "./made-by-machine.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const encode = (text: string) => new TextEncoder().encode(text);
const LETTER = "/Home/Shared/Letter";

/** The folders that machines may change, and the time that the Trash goes by. */
interface Open {
  readonly shared: string[];
  readonly changeable: string[];
  now: number;
}

async function desktop(folders?: Open) {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-save-again-"));
  const files = createNativeVfs({ rootDirectory, catalog: {} });
  await files.init();
  cleanup.push(async () => {
    await files.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  });
  await files.mkdir("/Home/Shared");
  const history = { isOn: true };
  const readFork = async (path: string, name: string) => {
    const fork: unknown = await files.readFork(path, name);
    return fork instanceof Blob ? fork : null;
  };
  const changes: ChangeableFolders | undefined = folders && {
    mayChange: (path) => mayChangeIn(path, folders.shared, folders.changeable),
    holdsShare: (path) => folders.shared.some((folder) => isWithin(folder, path)),
    files: {
      stat: (p) => files.stat(p),
      list: (p, o) => files.list(p, o),
      readBlob: (p) => files.readBlob(p),
      write: (p, r) => files.write(p, r as FileRecord),
      mkdir: (p) => files.mkdir(p),
      remove: async (p) => {
        await files.remove(p);
      },
      move: (from, to, o) => files.move(from, to, o),
      patch: (p, f) => files.patch(p, f as FileRecord),
    },
    keep: (over, ids) =>
      keptFiles(
        over,
        {
          folder: () => "/Home/Trash",
          put: (p) => files.moveToTrash(p),
          restore: (p) => files.restoreFromTrash(p),
          keepVersion: async (p) => history.isOn && (await files.checkpoint(p)) !== null,
        },
        () => folders.now,
        ids,
      ),
  };
  if (folders && !(await files.stat("/Home/Trash"))) await files.mkdir("/Home/Trash");
  const vfs = {
    changes,
    list: (p: string) => files.list(p),
    stat: (p: string) => files.stat(p),
    readBlob: (p: string) => files.readBlob(p),
    readFork,
    write: (p: string, r: Parameters<typeof files.write>[1], o?: { session?: string }) =>
      files.write(p, r, o),
    patch: (p: string, f: Parameters<typeof files.patch>[1], o?: { session?: string }) =>
      files.patch(p, f, o),
    renameById: (id: string, to: { name: string }) => files.renameById(id, to),
    removeById: (id: string) => files.removeById(id),
    statById: (id: string) => files.statById(id),
    writeById: (id: string, r: Parameters<typeof files.writeById>[1], o?: { session?: string }) =>
      files.writeById(id, r, o),
    patchById: (id: string, f: Parameters<typeof files.patchById>[1], o?: { session?: string }) =>
      files.patchById(id, f, o),
    isWritablePath: (p: string) => files.isWritablePath(p),
    beginSession: (p: string) => files.beginSession(p, { app: "test" }),
    pathFor: (id: string) => files.pathFor(id),
    keepOld: async (id: string) => history.isOn && (await files.checkpointById(id)) !== null,
  };
  const has = async (path = LETTER) => (await files.readBlob(path)).text();
  const styles = async (path = LETTER) => (await readFork(path, "rsrc"))?.text();
  /** The user saves the file from a program here. */
  const change = async (text: string) => {
    const blob = new Blob([text]);
    await files.patch(LETTER, { blob, size: blob.size });
  };
  /** What its history holds. */
  const versions = async (path = LETTER) => {
    const id = (await files.stat(path))?.id ?? "";
    const rows = await files.listVersionsById(id);
    return Promise.all(
      rows.map(async ({ vid }) => {
        const blob = (await files.readVersionById(id, vid))?.snapshot.blob;
        return blob instanceof Blob ? blob.text() : "";
      }),
    );
  };
  const restore = async (text: string) => {
    const id = (await files.stat(LETTER))?.id ?? "";
    for (const { vid } of await files.listVersionsById(id)) {
      const blob = (await files.readVersionById(id, vid))?.snapshot.blob;
      if (blob instanceof Blob && (await blob.text()) === text)
        return files.restoreVersionById(id, vid);
    }
    throw new Error(`no version ${text}`);
  };
  const names = async (path = "/Home/Shared") =>
    (await files.list(path)).map(({ name }) => name ?? "").sort();
  /** The links that lead out of the shared folder. */
  const out: string[] = [];
  const mayServe = (root: string, path = root) =>
    Promise.resolve(!out.some((link) => isWithin(path, link)));
  return { files, vfs, history, has, styles, change, versions, restore, names, out, mayServe };
}
type Desktop = Awaited<ReturnType<typeof desktop>>;

/** An old Mac at a file server that was just started. */
function mac({ vfs, mayServe }: Desktop, quietMs = 5000) {
  const host = new VolumeHost({
    vfs,
    mayServe,
    volumes: volumeSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
    storeTimes: { quietMs },
  });
  cleanup.push(() => host.close());
  let id = 1;
  const call = async (op: number, fill: (w: RecordWriter) => RecordWriter) => {
    const reply = decodeRecord(
      await host.handle({ id: id++, op, status: 0, payload: fill(new RecordWriter()).done() }),
    );
    return { status: reply.status, r: new RecordReader(reply.payload) };
  };
  const at = (w: RecordWriter) => w.u16(1).u32(2);
  const open = async (name: string, rsrc = 0) => {
    const { status, r } = await call(OP.forkOpen, (w) => at(w).str(name).u8(rsrc).u16(3));
    return { status, fork: status === 0 ? r.u32() : 0 };
  };
  const write = async (fork: number, text: string, at = 0) =>
    (await call(OP.forkWrite, (w) => w.u32(fork).u64(at).bytes(encode(text)))).status;
  const empty = async (fork: number) =>
    (await call(OP.forkSetLength, (w) => w.u32(fork).u64(0))).status;
  const close = async (fork: number) => (await call(OP.forkClose, (w) => w.u32(fork))).status;
  return {
    open,
    write,
    empty,
    close,
    create: async (name: string) =>
      (await call(OP.volumeCreateFile, (w) => at(w).str(name))).status,
    remove: async (name: string) => (await call(OP.volumeDelete, (w) => at(w).str(name))).status,
    rename: async (name: string, to: string) =>
      (await call(OP.volumeRename, (w) => at(w).str(name).str(to))).status,
    /** As a program does: opens the file, empties it and writes it anew. */
    async save(name: string, text: string, rsrc = 0) {
      const { status, fork } = await open(name, rsrc);
      if (status) return status;
      return (await empty(fork)) || (await write(fork, text)) || (await close(fork));
    },
    folder: async (name: string) => {
      const { status, r } = await call(OP.volumeCreateDirectory, (w) => at(w).str(name));
      return { status, id: status === 0 ? r.u32() : 0 };
    },
    move: async (name: string, folder: number) =>
      (await call(OP.volumeMove, (w) => at(w).str(name).u32(folder).str(""))).status,
    stop: () => host.close(),
  };
}

/** A Windows guest at one. */
function windows({ vfs, mayServe }: Desktop, quietMs = 5000) {
  const host = new ShareHost({
    vfs,
    mayServe,
    shares: shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
    isShared: () => true,
    storeTimes: { quietMs },
  });
  cleanup.push(() => host.close());
  const open = (createDisposition: number, createOptions = 0, relativePath = "Letter") =>
    host.open({
      ownerSession: "guest",
      shareName: "Shared",
      relativePath,
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition,
      createOptions,
    });
  return {
    host,
    open,
    async remove(path = "Letter") {
      const { handleId } = await open(CREATE_DISP.OPEN, CREATE_OPT.DELETE_ON_CLOSE, path);
      await host.closeHandle(handleId);
    },
    async rename(path: string, to: string, replaces = false) {
      const { handleId } = await open(CREATE_DISP.OPEN, 0, path);
      try {
        await host.rename(handleId, to, replaces);
      } finally {
        await host.closeHandle(handleId);
      }
    },
    async save(text: string, how: number = CREATE_DISP.OVERWRITE_IF, path = "Letter") {
      const { handleId } = await open(how, 0, path);
      if (how === CREATE_DISP.OPEN) await host.setEndOfFile(handleId, 0);
      await host.write(handleId, 0, encode(text));
      await host.closeHandle(handleId);
    },
  };
}

async function refused(
  call: Promise<unknown>,
  status: number = NTSTATUS.ACCESS_DENIED,
): Promise<void> {
  const error = await call.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SmbStatusError);
  expect((error as SmbStatusError).status).toBe(status);
}

const HALF = "x".repeat(6 * 1024 * 1024);
const COPY = "Letter (incomplete)";
async function until(check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A desktop with a letter that a Mac saved before its server was restarted. */
async function withLetter() {
  const here = await desktop();
  const before = mac(here);
  expect(await before.create("Letter")).toBe(0);
  expect(await before.save("Letter", "plain", 1)).toBe(0);
  expect(await before.save("Letter", "yesterday")).toBe(0);
  await before.stop();
  return here;
}

test("a new resource fork is seen where the file's time does not say so", async () => {
  const machines = new MachineFiles();
  const entry: FileEntry = { id: "letter", type: "file", size: 5, modifiedAt: 1000 };
  const fork = (text: string) => new Blob([text]);
  machines.stored(entry, await machines.with(null, "letter", "rsrc", encode("plain")));
  const areTheirs = (rsrc: Blob | null) =>
    machines.areTheirs(entry, {
      data: () => Promise.resolve(fork("hello")),
      rsrc: () => Promise.resolve(rsrc),
    });
  expect(await areTheirs(fork("plain"))).toBe(true);
  // The user's, and as long.
  expect(await areTheirs(fork("fancy"))).toBe(false);
  // This disk keeps no such fork.
  expect(await areTheirs(null)).toBe(true);
});

describe("an old Mac", () => {
  test("saves again, and the old text is in the history", async () => {
    const here = await withLetter();
    expect(await mac(here).save("Letter", "today")).toBe(0);
    expect(await here.has()).toBe("today");
    expect(await here.styles()).toBe("plain");
    expect(await here.versions()).toContain("yesterday");
    // And once more, after the next restart: also its styles.
    const later = mac(here);
    expect(await later.save("Letter", "bold", 1)).toBe(0);
    expect(await later.save("Letter", "tomorrow")).toBe(0);
    expect(await here.has()).toBe("tomorrow");
    expect(await here.styles()).toBe("bold");
    expect(await here.versions()).toContain("today");
  });

  test("saves again to a file the user has renamed", async () => {
    const here = await withLetter();
    await here.files.rename(LETTER, "/Home/Shared/Post");
    expect(await mac(here).save("Post", "today")).toBe(0);
    expect(await here.has("/Home/Shared/Post")).toBe("today");
  });

  test("may not once the user has changed the file, nor change a copy or the user's own", async () => {
    const here = await withLetter();
    await here.files.copy(LETTER, "/Home/Shared/Copy");
    const own = new Blob(["my own"]);
    await here.files.write("/Home/Shared/Own", { type: "file", blob: own, size: own.size });
    await here.change("mine now");
    const now = mac(here);
    for (const name of ["Letter", "Copy", "Own"])
      expect(await now.save(name, "today")).toBe(AFP.accessDenied);
    expect(await here.has()).toBe("mine now");
    expect(await here.has("/Home/Shared/Copy")).toBe("yesterday");
    expect(await here.has("/Home/Shared/Own")).toBe("my own");
  });

  test("may not go on once the user has changed the file it has open", async () => {
    const here = await withLetter();
    const now = mac(here);
    const { fork } = await now.open("Letter");
    await here.change("mine now");
    expect(await now.write(fork, "today")).toBe(AFP.accessDenied);
    await now.close(fork);
    expect(await here.has()).toBe("mine now");
  });

  test("hears it at the close when the user changed the file meanwhile, and loses nothing", async () => {
    const here = await withLetter();
    const now = mac(here);
    const { fork } = await now.open("Letter");
    expect(await now.empty(fork)).toBe(0);
    expect(await now.write(fork, "today")).toBe(0);
    await here.change("mine now");
    expect(await now.close(fork)).toBe(AFP.accessDenied);
    expect(await here.has()).toBe("mine now");
    expect(await here.has(`/Home/Shared/${COPY}`)).toBe("today");
    expect(await here.styles(`/Home/Shared/${COPY}`)).toBe("plain");
    // The copy is the user's.
    expect(await mac(here).save(COPY, "more")).toBe(AFP.accessDenied);
  });

  test("has the same rule for a file it has only just made", async () => {
    const here = await desktop();
    const now = mac(here);
    await now.create("Letter");
    expect(await now.save("Letter", "plain", 1)).toBe(0);
    expect(await now.save("Letter", "first")).toBe(0);
    // A new name, a colour: the file is the Mac's still.
    await here.files.rename(LETTER, "/Home/Shared/Post");
    await here.files.rename("/Home/Shared/Post", LETTER);
    const colour: FileEntry = { finderFlags: 4 };
    await here.files.patch(LETTER, colour);
    expect(await now.save("Letter", "second")).toBe(0);
    const { fork } = await now.open("Letter");
    expect(await now.empty(fork)).toBe(0);
    expect(await now.write(fork, "third")).toBe(0);
    await here.change("mine now");
    expect(await now.close(fork)).toBe(AFP.accessDenied);
    expect(await here.has(`/Home/Shared/${COPY}`)).toBe("third");
    for (const status of [
      await now.save("Letter", "fourth"),
      await now.rename("Letter", "Post"),
      await now.remove("Letter"),
    ])
      expect(status).toBe(AFP.accessDenied);
    expect(await here.has()).toBe("mine now");
  });

  test("may not once the user has restored an earlier version", async () => {
    const here = await withLetter();
    const now = mac(here);
    expect(await now.save("Letter", "today")).toBe(0);
    const { fork } = await now.open("Letter");
    await here.restore("yesterday");
    expect(await now.write(fork, "today again")).toBe(AFP.accessDenied);
    await now.close(fork);
    expect(await now.save("Letter", "today again")).toBe(AFP.accessDenied);
    expect(await here.has()).toBe("yesterday");
  });

  test("leaves the old file whole when a save gets too long after a pause", async () => {
    const here = await withLetter();
    const now = mac(here, 30);
    const { fork } = await now.open("Letter");
    expect(await now.empty(fork)).toBe(0);
    expect(await now.write(fork, HALF)).toBe(0);
    await until(async () => (await here.files.stat(LETTER))?.size === HALF.length);
    expect(await now.write(fork, HALF, HALF.length)).toBe(AFP.diskFull);
    expect(await here.has()).toBe("yesterday");
    expect(await now.close(fork)).toBe(AFP.diskFull);
    expect(await here.has()).toBe("yesterday");
    expect(await here.names()).toEqual(["Letter"]);
    // It is a machine's still.
    expect(await now.save("Letter", "today")).toBe(0);
  });

  test("is refused before the first byte when the old text can't be kept", async () => {
    const here = await withLetter();
    here.history.isOn = false;
    const now = mac(here);
    const { fork } = await now.open("Letter");
    expect(await now.empty(fork)).toBe(AFP.accessDenied);
    expect(await now.write(fork, "today")).toBe(AFP.accessDenied);
    await now.close(fork);
    expect(await here.has()).toBe("yesterday");
    expect((await here.files.list("/Home/Shared")).map(({ name }) => name)).toEqual(["Letter"]);
  });

  test("is refused where a second save would push the first out of the history", async () => {
    const here = await desktop();
    const before = mac(here);
    const long = "x".repeat(10 * 1024 * 1024 + 1);
    await before.create("Letter");
    expect(await before.save("Letter", long)).toBe(0);
    await before.stop();
    expect(await mac(here).save("Letter", "today")).toBe(AFP.accessDenied);
    expect((await here.files.readBlob(LETTER)).size).toBe(long.length);
  });

  test("may not delete or rename what it made before, where there is no Trash", async () => {
    const here = await withLetter();
    const now = mac(here);
    expect(await now.remove("Letter")).toBe(AFP.accessDenied);
    expect(await now.rename("Letter", "Post")).toBe(AFP.accessDenied);
    // Also not after it has saved to it.
    expect(await now.save("Letter", "today")).toBe(0);
    expect(await now.remove("Letter")).toBe(AFP.accessDenied);
  });
});

describe("a Windows guest", () => {
  test("saves again to a Mac's file, and what only the Mac knows of it stays", async () => {
    const here = await withLetter();
    for (const [how, text] of [
      [CREATE_DISP.OVERWRITE_IF, "today"],
      [CREATE_DISP.OPEN, "tomorrow"],
    ] as const) {
      const old = await here.has();
      const guest = windows(here);
      await guest.save(text, how);
      await guest.host.close();
      expect(await here.has()).toBe(text);
      expect(await here.styles()).toBe("plain");
      expect(await here.versions()).toContain(old);
    }
    // And the Mac again to the guest's.
    expect(await mac(here).save("Letter", "the day after")).toBe(0);
  });

  test("may not once the user has changed the file", async () => {
    const here = await withLetter();
    const guest = windows(here);
    const { handleId } = await guest.open(CREATE_DISP.OPEN);
    await here.change("mine now");
    await refused(guest.host.write(handleId, 0, encode("today")));
    await refused(guest.save("today"));
    expect(await here.has()).toBe("mine now");
  });

  test("hears it at the close when the user changed the file meanwhile, and loses nothing", async () => {
    const here = await withLetter();
    const guest = windows(here);
    const { handleId } = await guest.open(CREATE_DISP.OVERWRITE_IF);
    await guest.host.write(handleId, 0, encode("today"));
    await here.change("mine now");
    await refused(guest.host.closeHandle(handleId));
    expect(await here.has()).toBe("mine now");
    expect(await here.has(`/Home/Shared/${COPY}`)).toBe("today");
  });

  test("has the same rule for a file it has only just made", async () => {
    const here = await desktop();
    const guest = windows(here);
    await guest.save("first");
    await guest.save("second");
    const { handleId } = await guest.open(CREATE_DISP.OPEN);
    await guest.host.write(handleId, 0, encode("third!"));
    await here.change("mine now");
    await refused(guest.host.closeHandle(handleId));
    expect(await here.has(`/Home/Shared/${COPY}`)).toBe("third!");
    await refused(guest.save("fourth"));
    await refused(guest.open(CREATE_DISP.OPEN, CREATE_OPT.DELETE_ON_CLOSE));
    expect(await here.has()).toBe("mine now");
  });

  test("leaves the old file whole when a save gets too long after a pause", async () => {
    const here = await withLetter();
    const guest = windows(here, 30);
    const { handleId } = await guest.open(CREATE_DISP.OVERWRITE_IF);
    await guest.host.write(handleId, 0, encode(HALF));
    await until(async () => (await here.files.stat(LETTER))?.size === HALF.length);
    await refused(guest.host.write(handleId, HALF.length, encode(HALF)), NTSTATUS.DISK_FULL);
    expect(await here.has()).toBe("yesterday");
    await refused(guest.host.closeHandle(handleId), NTSTATUS.DISK_FULL);
    expect(await here.names()).toEqual(["Letter"]);
    await guest.save("today");
    expect(await here.has()).toBe("today");
  });

  test("changes nothing when it only sets the file's time", async () => {
    const here = await withLetter();
    const guest = windows(here);
    const { handleId } = await guest.open(CREATE_DISP.OPEN);
    await here.change("mine now");
    await guest.host.setBasicInfo(handleId, 1000);
    await guest.host.closeHandle(handleId);
    expect(await here.has()).toBe("mine now");
    expect(await here.names()).toEqual(["Letter"]);
  });

  test("is refused before anything is taken when the old text can't be kept", async () => {
    const here = await withLetter();
    here.history.isOn = false;
    const guest = windows(here);
    await refused(guest.save("today"));
    await refused(guest.save("today", CREATE_DISP.OPEN));
    await guest.host.close();
    expect(await here.has()).toBe("yesterday");
  });

  test("may not delete or rename it, where there is no Trash", async () => {
    const here = await withLetter();
    const guest = windows(here);
    await refused(guest.open(CREATE_DISP.OPEN, CREATE_OPT.DELETE_ON_CLOSE));
    const { handleId } = await guest.open(CREATE_DISP.OPEN);
    await refused(guest.host.setDeleteOnClose(handleId, true));
    await refused(guest.host.rename(handleId, "Post", false));
    await guest.host.closeHandle(handleId);
    expect(await here.has()).toBe("yesterday");
  });
});

test("the innermost shared folder says whether machines may change a file", () => {
  const shared = ["/", "/Work", "/Work/Plans"];
  const may = (path: string, ...changeable: string[]) => mayChangeIn(path, shared, changeable);
  expect(may("/Work/a", "/Work")).toBe(true);
  expect(may("/Work", "/Work")).toBe(true);
  expect(may("/Workshop/a", "/Work")).toBe(false);
  expect(may("/Workshop/a", "/")).toBe(true);
  expect(may("/Work/a", "/")).toBe(false);
  expect(may("/Work/Plans/a", "/", "/Work")).toBe(false);
  // Ticked, but shared no longer.
  expect(mayChangeIn("/Music/a", ["/Work"], ["/Music"])).toBe(false);
});

/** A desktop with a letter of the user's, which has a place and one version. */
async function withOwn(isTicked = true) {
  const folders: Open = {
    shared: ["/Home/Shared"],
    changeable: isTicked ? ["/Home/Shared"] : [],
    now: 0,
  };
  const here = await desktop(folders);
  const blob = new Blob(["mine"]);
  const own: FileRecord & { x: number } = { type: "file", x: 40 };
  await here.files.write(LETTER, { ...own, blob, size: blob.size });
  const id = (await here.files.stat(LETTER))?.id;
  /** It is the same file still, and what it had is in its history. */
  const isOwn = async (text: string) => {
    expect(await here.has()).toBe(text);
    expect(await here.files.stat(LETTER)).toMatchObject({ id: id ?? "", x: 40 });
    expect(await here.versions()).toContain("mine");
    expect(await here.names("/Home/Trash")).toEqual([]);
  };
  return { ...here, folders, id, isOwn };
}

describe("in a folder that machines may change, an old Mac", () => {
  test("saves to the user's file, which stays the user's", async () => {
    const here = await withOwn();
    const now = mac(here);
    expect(await now.save("Letter", "today")).toBe(0);
    await here.isOwn("today");
    expect(await now.save("Letter", "tomorrow")).toBe(0);
    here.folders.changeable.length = 0;
    expect(await now.save("Letter", "no more")).toBe(AFP.accessDenied);
    await here.isOwn("tomorrow");
  });

  test("keeps what the user saves while the Mac has the file open", async () => {
    const here = await withOwn();
    const now = mac(here);
    const { fork } = await now.open("Letter");
    expect(await now.empty(fork)).toBe(0);
    expect(await now.write(fork, "today")).toBe(0);
    await here.change("mine now");
    expect(await now.close(fork)).toBe(0);
    await here.isOwn("today");
    expect(await here.versions()).toContain("mine now");
  });

  test("is refused before the first byte when no version can be kept", async () => {
    const here = await withOwn();
    here.history.isOn = false;
    expect(await mac(here).save("Letter", "today")).toBe(AFP.accessDenied);
    expect(await here.has()).toBe("mine");
    expect(await here.names()).toEqual(["Letter"]);
  });

  test("saves by deleting it and writing a new one, or renaming one to it", async () => {
    for (const isRenamed of [false, true]) {
      const here = await withOwn();
      const now = mac(here);
      if (isRenamed) {
        expect(await now.create("Temp")).toBe(0);
        expect(await now.save("Temp", "today")).toBe(0);
      }
      expect(await now.remove("Letter")).toBe(0);
      if (isRenamed) expect(await now.rename("Temp", "Letter")).toBe(0);
      else {
        expect(await now.create("Letter")).toBe(0);
        expect(await now.save("Letter", "today")).toBe(0);
      }
      await here.isOwn("today");
      expect(await here.names()).toEqual(["Letter"]);
      // And the Mac finds it there.
      expect(await now.save("Letter", "tomorrow")).toBe(0);
      await here.isOwn("tomorrow");
    }
  });

  test("replaces it by one that is too long to save again", async () => {
    const here = await withOwn();
    const now = mac(here);
    expect(await now.remove("Letter")).toBe(0);
    expect(await now.create("Letter")).toBe(0);
    const { fork } = await now.open("Letter");
    expect(await now.write(fork, HALF)).toBe(0);
    expect(await now.write(fork, HALF, HALF.length)).toBe(0);
    expect(await now.close(fork)).toBe(0);
    expect((await here.has()).length).toBe(2 * HALF.length);
    expect((await here.files.stat(LETTER))?.id).toBe(here.id);
    // Now it is like any other: the next save would push the old text out.
    expect(await now.save("Letter", "again")).not.toBe(0);
    expect((await here.has()).length).toBe(2 * HALF.length);
    expect(await here.versions()).toContain("mine");
  });

  test("puts what it deletes in the Trash, and a new file later is a new one", async () => {
    const here = await withOwn();
    const now = mac(here);
    expect(await now.remove("Letter")).toBe(0);
    expect(await here.names("/Home/Trash")).toEqual(["Letter"]);
    here.folders.now += 60_000;
    expect(await now.create("Letter")).toBe(0);
    expect((await here.files.stat(LETTER))?.id).not.toBe(here.id);
    expect(await here.has("/Home/Trash/Letter")).toBe("mine");
  });

  test("makes folders, moves into them, and deletes only empty ones", async () => {
    const here = await withOwn();
    const now = mac(here);
    const { status, id } = await now.folder("Post");
    expect(status).toBe(0);
    expect(await now.move("Letter", id)).toBe(0);
    expect((await here.files.stat("/Home/Shared/Post/Letter"))?.id).toBe(here.id);
    expect(await now.remove("Post")).not.toBe(0);
    await here.files.rename("/Home/Shared/Post/Letter", LETTER);
    expect(await mac(here).remove("Post")).toBe(0);
    expect(await here.names()).toEqual(["Letter"]);
  });

  test("leaves a shared folder in it alone", async () => {
    const here = await withOwn();
    await here.files.mkdir("/Home/Shared/Inner");
    here.folders.shared.push("/Home/Shared/Inner");
    const now = mac(here);
    expect(await now.remove("Inner")).toBe(AFP.accessDenied);
    expect(await now.rename("Inner", "Outer")).toBe(AFP.accessDenied);
    expect(await here.names()).toEqual(["Inner", "Letter"]);
  });
});

describe("in a folder that machines may change, a Windows guest", () => {
  test("saves to the user's file, which stays the user's", async () => {
    const here = await withOwn();
    const guest = windows(here);
    await guest.save("today");
    await here.isOwn("today");
    await guest.save("tomorrow", CREATE_DISP.OPEN);
    here.folders.changeable.length = 0;
    await refused(guest.save("no more"));
    await here.isOwn("tomorrow");
  });

  test("is refused before the first byte when no version can be kept", async () => {
    const here = await withOwn();
    here.history.isOn = false;
    const guest = windows(here);
    await refused(guest.save("today"));
    await refused(guest.save("today", CREATE_DISP.OPEN));
    expect(await here.has()).toBe("mine");
  });

  test("saves by renaming a new file over it, or by deleting it first", async () => {
    for (const deletes of [false, true]) {
      const here = await withOwn();
      const guest = windows(here);
      await guest.save("today", CREATE_DISP.CREATE, "~temp");
      if (deletes) await guest.remove();
      await guest.rename("~temp", "Letter", !deletes);
      await here.isOwn("today");
      expect((await here.files.stat("/Home/Shared/Letter"))?.origName).toBe("Letter");
      expect(await here.names()).toEqual(["Letter"]);
      await guest.save("tomorrow");
      await here.isOwn("tomorrow");
    }
  });

  test("goes on writing to a file that it renames over the user's", async () => {
    const here = await withOwn();
    const { host, open } = windows(here);
    const { handleId } = await open(CREATE_DISP.CREATE, 0, "~temp");
    await host.write(handleId, 0, encode("to"));
    await host.rename(handleId, "Letter", true);
    await host.write(handleId, 2, encode("day"));
    await host.closeHandle(handleId);
    await here.isOwn("today");
    expect(await here.names()).toEqual(["Letter"]);
  });

  test("does not rename over a file that is open", async () => {
    const here = await withOwn();
    const guest = windows(here);
    await guest.save("today", CREATE_DISP.CREATE, "~temp");
    const { handleId } = await guest.open(CREATE_DISP.OPEN);
    await refused(guest.rename("~temp", "Letter", true));
    await guest.host.closeHandle(handleId);
    expect(await here.has()).toBe("mine");
  });

  test("puts what it deletes in the Trash", async () => {
    const here = await withOwn();
    await windows(here).remove();
    expect(await here.names()).toEqual([]);
    expect(await here.has("/Home/Trash/Letter")).toBe("mine");
  });

  test("makes folders and files in them, moves, and deletes only empty ones", async () => {
    const here = await withOwn();
    const guest = windows(here);
    const { handleId } = await guest.open(CREATE_DISP.CREATE, CREATE_OPT.DIRECTORY_FILE, "Post");
    await guest.host.closeHandle(handleId);
    await guest.save("new", CREATE_DISP.CREATE, "Post\\Card");
    await guest.rename("Letter", "Post\\Letter");
    expect(await here.names("/Home/Shared/Post")).toEqual(["Card", "Letter"]);
    expect((await here.files.stat("/Home/Shared/Post/Letter"))?.id).toBe(here.id);
    await refused(guest.remove("Post"), NTSTATUS.DIRECTORY_NOT_EMPTY);
    await refused(guest.rename("Post", "Post\\Inner"));
    await guest.remove("Post\\Card");
    await guest.remove("Post\\Letter");
    await guest.remove("Post");
    expect(await here.names()).toEqual([]);
  });

  test("keeps a note a note", async () => {
    const here = await withOwn();
    await here.files.write("/Home/Shared/List", { type: "note", body: "milk" });
    const guest = windows(here);
    await guest.save("milk, bread", CREATE_DISP.OPEN, "List");
    expect((await here.files.stat("/Home/Shared/List"))?.type).toBe("note");
    expect(await here.has("/Home/Shared/List")).toBe("milk, bread");
  });
});

test("a document whose program keeps it as text stays one, however a machine saves it", async () => {
  const PAGE = "/Home/Shared/Page";
  type Save = (here: Desktop, text: string) => Promise<unknown>;
  const saves: Save[] = [
    (here, text) => mac(here).save("Page", text),
    async (here, text) => {
      const now = mac(here);
      await now.remove("Page");
      await now.create("Page");
      return now.save("Page", text);
    },
    async (here, text) => {
      const now = mac(here);
      await now.create("Temp");
      await now.save("Temp", text);
      await now.remove("Page");
      return now.rename("Temp", "Page");
    },
    (here, text) => windows(here).save(text, CREATE_DISP.OPEN, "Page"),
    async (here, text) => {
      const guest = windows(here);
      await guest.save(text, CREATE_DISP.CREATE, "~temp");
      await guest.rename("~temp", "Page", true);
    },
  ];
  for (const save of saves) {
    const here = await withOwn();
    const page: FileRecord & { creator: string; mime: string } = {
      type: "page",
      creator: "page",
      mime: "text/html",
      body: "<p>one</p>",
    };
    await here.files.write(PAGE, page);
    const id = (await here.files.stat(PAGE))?.id ?? "";
    await save(here, "<p>two</p>");
    expect(await here.files.stat(PAGE)).toMatchObject({ ...page, id, body: "<p>two</p>" });
    expect(await here.names()).toEqual(["Letter", "Page"]);
  }
});

describe("in a folder that machines may only add to", () => {
  test("the user's files are left alone", async () => {
    const here = await withOwn(false);
    const now = mac(here);
    for (const status of [
      await now.save("Letter", "today"),
      await now.remove("Letter"),
      await now.rename("Letter", "Post"),
      (await now.folder("Post")).status,
    ])
      expect(status).toBe(AFP.accessDenied);
    const guest = windows(here);
    await refused(guest.save("today"));
    await refused(guest.remove());
    await refused(guest.rename("Letter", "Post"));
    await refused(guest.open(CREATE_DISP.CREATE, CREATE_OPT.DIRECTORY_FILE, "Post"));
    expect(await here.has()).toBe("mine");
    expect(await here.names()).toEqual(["Letter"]);
  });

  test("a machine renames and deletes what machines made, also earlier", async () => {
    const here = await withOwn(false);
    const before = mac(here);
    expect(await before.create("Card")).toBe(0);
    expect(await before.save("Card", "yesterday")).toBe(0);
    await before.stop();
    const id = (await here.files.stat("/Home/Shared/Card"))?.id;
    expect(await mac(here).rename("Card", "Post")).toBe(0);
    const guest = windows(here);
    await guest.rename("Post", "Card");
    expect((await here.files.stat("/Home/Shared/Card"))?.id).toBe(id);
    await guest.remove("Card");
    expect(await here.names("/Home/Trash")).toEqual(["Card"]);
    // One that is written anew at once is that file, and a machine's still.
    await guest.save("today", CREATE_DISP.CREATE, "Card");
    expect((await here.files.stat("/Home/Shared/Card"))?.id).toBe(id);
    expect(await mac(here).save("Card", "tomorrow")).toBe(0);
  });

  test("a new file that the user changed at once goes to the Trash, not for good", async () => {
    const here = await withOwn(false);
    const guest = windows(here);
    await guest.save("first", CREATE_DISP.CREATE, "Card");
    await guest.remove("Card");
    expect(await here.names("/Home/Trash")).toEqual([]);
    await guest.save("first", CREATE_DISP.CREATE, "Card");
    const blob = new Blob(["mine now"]);
    await here.files.patch("/Home/Shared/Card", { blob, size: blob.size });
    here.folders.changeable.push("/Home/Shared");
    await guest.remove("Card");
    expect(await here.has("/Home/Trash/Card")).toBe("mine now");
  });
});

describe("in a folder that machines may change, a link that leads out of it", () => {
  const INSIDE = "/Home/Shared/Sub/Card";
  const OUTSIDE = "/Home/Shared/docs/Card";
  async function withLink() {
    const here = await withOwn();
    for (const path of [INSIDE, OUTSIDE]) {
      await here.files.mkdir(path.slice(0, path.lastIndexOf("/")));
      const blob = new Blob(["mine"]);
      await here.files.write(path, { type: "file", blob, size: blob.size });
    }
    here.out.push("/Home/Shared/docs");
    const isWhole = async () => {
      expect(await here.has()).toBe("mine");
      expect(await here.has(INSIDE)).toBe("mine");
      expect(await here.has(OUTSIDE)).toBe("mine");
      expect(await here.names("/Home/Shared/docs")).toEqual(["Card"]);
      expect(await here.names("/Home/Trash")).toEqual([]);
    };
    return { ...here, isWhole };
  }

  test("lets an old Mac change nothing, also when a folder becomes one", async () => {
    const here = await withLink();
    const now = mac(here);
    expect(await now.remove("docs\0Card")).toBe(AFP.objectNotFound);
    expect(await now.rename("docs\0Card", "Post")).toBe(AFP.objectNotFound);
    expect(await now.save("docs\0Card", "today")).toBe(AFP.objectNotFound);
    // The name is taken, though no machine sees by what.
    expect(await now.create("docs")).toBe(AFP.objectExists);

    const { fork } = await now.open("Sub\0Card");
    const { id } = await now.folder("New");
    here.out.push("/Home/Shared/Sub", "/Home/Shared/New");
    expect(await now.write(fork, "today")).toBe(AFP.objectNotFound);
    expect(await now.move("Letter", id)).toBe(AFP.objectNotFound);
    await now.stop();
    await here.isWhole();
  });

  test("lets a Windows guest change nothing, also when a folder becomes one", async () => {
    const here = await withLink();
    const guest = windows(here);
    const fails = (call: Promise<unknown>) => expect(call).rejects.toBeInstanceOf(SmbStatusError);
    await fails(guest.remove("docs\\Card"));
    await fails(guest.save("today", CREATE_DISP.OVERWRITE_IF, "docs\\Card"));
    await fails(guest.save("today", CREATE_DISP.CREATE, "docs\\New"));
    await fails(guest.rename("Letter", "docs\\Letter"));
    await fails(guest.save("today", CREATE_DISP.CREATE, "docs"));

    const { handleId } = await guest.open(CREATE_DISP.OPEN, 0, "Sub\\Card");
    here.out.push("/Home/Shared/Sub");
    await fails(guest.host.write(handleId, 0, encode("today")));
    await fails(guest.host.rename(handleId, "Card", false));
    await fails(guest.host.setDeleteOnClose(handleId, true));
    await guest.host.closeHandle(handleId);
    await here.isWhole();
  });

  test("is asked about right before each change", async () => {
    const here = await withLink();
    const card = await here.files.stat(INSIDE);
    const sub = await here.files.stat("/Home/Shared/Sub");
    if (!card || !sub) throw new Error("no file");
    const changes = new MachineChanges(
      {
        write: (path, record) => here.files.write(path, record),
        removeById: (id) => here.files.removeById(id),
        renameById: (id, to) => here.files.renameById(id, to),
        isInShare: () => Promise.resolve(false),
        isMachines: () => Promise.resolve(false),
        isOpen: () => false,
      },
      here.vfs.changes,
      new MachineFiles(),
    );
    const calls = [
      () => changes.create("/Home/Shared/Sub/New", { type: "file", size: 0 }),
      () => changes.makeFolder("/Home/Shared/Sub/Folder"),
      () => changes.remove(INSIDE, card),
      () => changes.move(INSIDE, "/Home/Shared/Card", card),
      () => changes.removeFolder("/Home/Shared/Sub", sub),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "ENOENT" });
    await here.isWhole();
    expect(await here.names("/Home/Shared/Sub")).toEqual(["Card"]);
  });
});
