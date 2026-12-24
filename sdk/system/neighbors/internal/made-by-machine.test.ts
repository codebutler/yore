// Saving again to a file from before a restart, through both file servers and
// over the real VFS (its native SQLite store), which has to keep the mark.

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
import type { FileEntry } from "../../files/internal/entries.ts";
import {
  ACCESS_MASK,
  CREATE_DISP,
  CREATE_OPT,
  ShareHost,
  shareSpecs,
  SmbStatusError,
} from "../../smb/internal/shares.ts";
import { NTSTATUS } from "../../smb/internal/types.ts";
import { MachineFiles } from "./made-by-machine.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const encode = (text: string) => new TextEncoder().encode(text);
const LETTER = "/Home/Shared/Letter";

async function desktop() {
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
  const vfs = {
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
  const names = async () => (await files.list("/Home/Shared")).map(({ name }) => name ?? "").sort();
  return { files, vfs, history, has, styles, change, versions, restore, names };
}
type Desktop = Awaited<ReturnType<typeof desktop>>;

/** An old Mac at a file server that was just started. */
function mac({ vfs }: Desktop, quietMs = 5000) {
  const host = new VolumeHost({
    vfs,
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
    stop: () => host.close(),
  };
}

/** A Windows guest at one. */
function windows({ vfs }: Desktop, quietMs = 5000) {
  const host = new ShareHost({
    vfs,
    shares: shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
    isShared: () => true,
    storeTimes: { quietMs },
  });
  cleanup.push(() => host.close());
  const open = (createDisposition: number, createOptions = 0) =>
    host.open({
      ownerSession: "guest",
      shareName: "Shared",
      relativePath: "Letter",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition,
      createOptions,
    });
  return {
    host,
    open,
    async save(text: string, how: number = CREATE_DISP.OVERWRITE_IF) {
      const { handleId } = await open(how);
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

  test("may not delete or rename what it made before", async () => {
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

  test("may not delete or rename it", async () => {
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
