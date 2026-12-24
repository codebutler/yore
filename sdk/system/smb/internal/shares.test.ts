// Unit tests for SMB path normalization (names.ts) and ShareHost security/drop-box
// invariants (shares.ts).

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { FILE_ATTR, NTSTATUS } from "./types.ts";
import {
  isValidGuestCreateName,
  matchSmbPattern,
  parseSmbRelativePath,
  parseUncSharePath,
} from "./names.ts";
import {
  ACCESS_MASK,
  CREATE_DISP,
  CREATE_OPT,
  MAX_OPEN_HANDLES,
  ShareHost,
  shareSpecs,
  SmbStatusError,
  type ShareVfs,
} from "./shares.ts";

const enc = new TextEncoder();

/** Minimal in-memory ShareVfs fixture for deterministic unit testing. */
function makeMemVfs(
  initial: Array<{ path: string; type: "folder" | "file"; body?: string; hidden?: boolean }>,
): {
  vfs: ShareVfs;
  files: Map<string, FileEntry & { _bytes?: Uint8Array }>;
} {
  let nextId = 1;
  const byId = new Map<string, FileEntry & { _bytes?: Uint8Array }>();
  const byPath = new Map<string, FileEntry & { _bytes?: Uint8Array }>();

  const put = (item: {
    path: string;
    type: "folder" | "file";
    body?: string;
    hidden?: boolean;
  }) => {
    const id = `id-${String(nextId++)}`;
    const name = item.path.slice(item.path.lastIndexOf("/") + 1) || "/";
    const parent = item.path.slice(0, item.path.lastIndexOf("/")) || "/";
    const bytes = item.body !== undefined ? enc.encode(item.body) : undefined;
    const rec: FileEntry & { _bytes?: Uint8Array } = {
      id,
      name,
      path: item.path,
      parent,
      type: item.type,
      size: bytes?.length ?? 0,
      modifiedAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      ...(item.hidden ? { hidden: true } : {}),
      _bytes: bytes,
    };
    byId.set(id, rec);
    byPath.set(item.path, rec);
    return rec;
  };
  for (const item of initial) put(item);

  const vfs: ShareVfs = {
    list(path) {
      const out: FileEntry[] = [];
      for (const rec of byPath.values()) {
        if (rec.parent === path && rec.path !== path) out.push(rec);
      }
      return Promise.resolve(out);
    },
    stat(path) {
      return Promise.resolve(byPath.get(path) ?? null);
    },
    readBlob(path) {
      const rec = byPath.get(path);
      if (!rec) return Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
      return Promise.resolve(new Blob([rec._bytes ? rec._bytes.slice() : new Uint8Array(0)]));
    },
    async write(path, record: WriteRecord) {
      const existing = byPath.get(path);
      const blob = record.blob instanceof Blob ? record.blob : new Blob([]);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (existing) {
        existing._bytes = bytes;
        existing.size = bytes.length;
        return existing;
      }
      const id = `id-${String(nextId++)}`;
      const name = path.slice(path.lastIndexOf("/") + 1);
      const parent = path.slice(0, path.lastIndexOf("/")) || "/";
      const rec: FileEntry & { _bytes?: Uint8Array } = {
        id,
        name,
        path,
        parent,
        type: "file",
        size: bytes.length,
        modifiedAt: typeof record.modifiedAt === "number" ? record.modifiedAt : 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        _bytes: bytes,
      };
      byId.set(id, rec);
      byPath.set(path, rec);
      return rec;
    },
    renameById(id, to) {
      const rec = byId.get(id);
      if (!rec) return Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
      if (rec.path) byPath.delete(rec.path);
      const parent = rec.parent ?? "";
      const nextPath = `${parent}/${to.name}`;
      const updated = { ...rec, name: to.name, path: nextPath };
      byId.set(id, updated);
      byPath.set(nextPath, updated);
      return Promise.resolve(updated);
    },
    removeById(id) {
      const rec = byId.get(id);
      if (!rec) return Promise.resolve();
      byId.delete(id);
      if (rec.path) byPath.delete(rec.path);
      return Promise.resolve();
    },
    isWritablePath(path) {
      return !path.startsWith("/Home/ReadOnly");
    },
    beginSession() {
      return Promise.resolve({ id: "sess-1", end: () => Promise.resolve() });
    },
    pathFor(id) {
      return Promise.resolve(byId.get(id)?.path ?? null);
    },
    statById(id) {
      return Promise.resolve(byId.get(id) ?? null);
    },
    async writeById(id, record: WriteRecord) {
      const rec = byId.get(id);
      if (!rec) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      const blob = record.blob instanceof Blob ? record.blob : new Blob([]);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      rec._bytes = bytes;
      rec.size = bytes.length;
      if (typeof record.modifiedAt === "number") rec.modifiedAt = record.modifiedAt;
      return rec;
    },
  };
  return { vfs, files: byPath };
}

async function expectSmbStatus(promise: Promise<unknown>, expectedStatus: number): Promise<void> {
  try {
    await promise;
    throw new Error(`expected SmbStatusError(0x${expectedStatus.toString(16)}), resolved instead`);
  } catch (err) {
    expect(err).toBeInstanceOf(SmbStatusError);
    expect((err as SmbStatusError).status).toBe(expectedStatus);
  }
}

describe("SMB path normalization and pattern matching", () => {
  test("parses normal paths, root, default ::$DATA, and rejects traversal/ADS", () => {
    expect(parseSmbRelativePath("")).toEqual({ ok: true, segments: [], stream: null });
    expect(parseSmbRelativePath("\\")).toEqual({ ok: true, segments: [], stream: null });
    expect(parseSmbRelativePath("Sub\\Readme.txt")).toEqual({
      ok: true,
      segments: ["Sub", "Readme.txt"],
      stream: null,
    });
    expect(parseSmbRelativePath("Readme.txt::$DATA")).toEqual({
      ok: true,
      segments: ["Readme.txt"],
      stream: null,
    });
    expect(parseSmbRelativePath("Readme.txt:Zone.Identifier:$DATA")).toEqual({
      ok: true,
      segments: ["Readme.txt"],
      stream: "Zone.Identifier:$DATA",
    });
    expect(parseSmbRelativePath("..\\secret.txt").ok).toBe(false);
    expect(parseSmbRelativePath("a/b").ok).toBe(false);
    expect(isValidGuestCreateName(".hidden")).toBe(false);
    expect(isValidGuestCreateName("Report.txt")).toBe(true);
    expect(parseUncSharePath("\\\\YORE\\Shared")).toEqual({ server: "YORE", share: "Shared" });
  });

  test("matches Windows/DOS wildcard patterns case-insensitively", () => {
    expect(matchSmbPattern("README.TXT", "*")).toBe(true);
    expect(matchSmbPattern("README.TXT", "*.txt")).toBe(true);
    expect(matchSmbPattern("README.TXT", "read??.txt")).toBe(true);
    expect(matchSmbPattern("README.TXT", "other.*")).toBe(false);
    expect(matchSmbPattern("foo", 'foo"')).toBe(true); // DOS_DOT matches end of name
  });
});

describe("ShareHost drop-box & security invariants", () => {
  test("asks at each use whether what the folder leads to may be given", async () => {
    const { vfs } = makeMemVfs([
      { path: "/Home/Shared", type: "folder" },
      { path: "/Home/Shared/Hello.txt", type: "file", body: "hello world" },
    ]);
    const specs = shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home");
    let isGiven = true;
    const host = new ShareHost({
      vfs,
      shares: specs,
      isShared: () => true,
      mayServe: () => Promise.resolve(isGiven),
    });
    const open = () =>
      host.open({
        ownerSession: "s1",
        shareName: "Shared",
        relativePath: "Hello.txt",
        desiredAccess: ACCESS_MASK.FILE_READ_DATA,
        createDisposition: CREATE_DISP.OPEN,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      });
    const { handleId } = await open();
    isGiven = false;
    expect(await open().catch(() => "refused")).toBe("refused");
    expect(await host.read(handleId, 0, 5).catch(() => "refused")).toBe("refused");
  });

  test("a link in a share that leads out of it is not there", async () => {
    const { vfs, files } = makeMemVfs([
      { path: "/Home/Shared", type: "folder" },
      { path: "/Home/Shared/Sub", type: "folder" },
      { path: "/Home/Shared/Sub/a.txt", type: "file", body: "hello" },
      { path: "/Home/Shared/docs", type: "folder" },
      { path: "/Home/Shared/docs/b.txt", type: "file", body: "private" },
      { path: "/Home/Shared/key", type: "file", body: "private" },
      { path: "/Home/Shared/near.txt", type: "file", body: "hello" },
    ]);
    for (const [name, to] of [
      ["docs", "/Home/Documents"],
      ["key", "/Home/Documents/key"],
      ["near.txt", "/Home/Shared/Sub/a.txt"],
    ])
      Object.assign(files.get(`/Home/Shared/${name ?? ""}`) ?? {}, { linkTarget: to });
    const out = ["/Home/Shared/docs", "/Home/Shared/key"];
    const host = new ShareHost({
      vfs,
      shares: shareSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home"),
      isShared: () => true,
      mayServe: (root, path = root) =>
        Promise.resolve(!out.some((link) => path === link || path.startsWith(`${link}/`))),
    });
    const open = (relativePath: string, createOptions = 0) =>
      host.open({
        ownerSession: "s1",
        shareName: "Shared",
        relativePath,
        desiredAccess: ACCESS_MASK.FILE_READ_DATA,
        createDisposition: CREATE_DISP.OPEN,
        createOptions,
      });
    const root = await open("", CREATE_OPT.DIRECTORY_FILE);
    const names = (await host.queryDirectory(root.handleId, "*")).map((item) => item.name);
    expect(names).toEqual([".", "..", "Sub", "near.txt"]);
    await expectSmbStatus(open("docs"), NTSTATUS.OBJECT_NAME_NOT_FOUND);
    await expectSmbStatus(open("docs\\b.txt"), NTSTATUS.OBJECT_PATH_NOT_FOUND);
    await expectSmbStatus(open("key"), NTSTATUS.OBJECT_NAME_NOT_FOUND);

    // A folder on the way becomes such a link once a file in it is open.
    const { handleId } = await open("Sub\\a.txt");
    expect((await host.read(handleId, 0, 5)).length).toBe(5);
    out.push("/Home/Shared/Sub");
    await expectSmbStatus(host.read(handleId, 0, 5), NTSTATUS.OBJECT_NAME_NOT_FOUND);
  });

  test("lists non-hidden files, reads case-insensitively, and enforces drop-box writes", async () => {
    const { vfs, files } = makeMemVfs([
      { path: "/Home/Shared", type: "folder" },
      { path: "/Home/Shared/Hello.txt", type: "file", body: "hello world" },
      { path: "/Home/Shared/Secret.txt", type: "file", body: "hidden", hidden: true },
      { path: "/Home/Shared/.env", type: "file", body: "x" },
      { path: "/Home/Shared/Sub", type: "folder" },
      { path: "/Home/ReadOnly", type: "folder" },
    ]);
    const specs = shareSpecs(["/Shared", "/ReadOnly"], (p) => vfs.isWritablePath(p), "/Home");
    const host = new ShareHost({ vfs, shares: specs, isShared: () => true });

    // List root excludes hidden files; a name with a dot at its start comes
    // marked as hidden.
    const dir = await host.open({
      ownerSession: "s1",
      shareName: "Shared",
      relativePath: "",
      desiredAccess: ACCESS_MASK.FILE_READ_DATA,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: CREATE_OPT.DIRECTORY_FILE,
    });
    const entries = await host.queryDirectory(dir.handleId, "*");
    expect(entries.map((e) => e.name).sort()).toEqual([".", "..", ".env", "Hello.txt", "Sub"]);
    const marked = entries.filter((e) => (e.attributes & FILE_ATTR.HIDDEN) !== 0);
    expect(marked.map((e) => e.name)).toEqual([".env"]);
    await host.closeHandle(dir.handleId);

    // Case-insensitive read
    const rd = await host.open({
      ownerSession: "s1",
      shareName: "Shared",
      relativePath: "hello.txt",
      desiredAccess: ACCESS_MASK.FILE_READ_DATA,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    const got = await host.read(rd.handleId, 0, 100);
    expect(new TextDecoder().decode(got)).toBe("hello world");
    await host.closeHandle(rd.handleId);

    // Existing file cannot be overwritten
    await expectSmbStatus(
      host.open({
        ownerSession: "s1",
        shareName: "Shared",
        relativePath: "Hello.txt",
        desiredAccess: ACCESS_MASK.FILE_WRITE_DATA,
        createDisposition: CREATE_DISP.OVERWRITE_IF,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      }),
      NTSTATUS.ACCESS_DENIED,
    );

    // Subfolder creation is refused (drop box)
    await expectSmbStatus(
      host.open({
        ownerSession: "s1",
        shareName: "Shared",
        relativePath: "Sub\\new.txt",
        desiredAccess: ACCESS_MASK.FILE_WRITE_DATA,
        createDisposition: CREATE_DISP.CREATE,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      }),
      NTSTATUS.ACCESS_DENIED,
    );

    // Read-only share refuses creation
    await expectSmbStatus(
      host.open({
        ownerSession: "s1",
        shareName: "ReadOnly",
        relativePath: "new.txt",
        desiredAccess: ACCESS_MASK.FILE_WRITE_DATA,
        createDisposition: CREATE_DISP.CREATE,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      }),
      NTSTATUS.MEDIA_WRITE_PROTECTED,
    );

    // ADS query returns OBJECT_NAME_NOT_FOUND cleanly
    await expectSmbStatus(
      host.open({
        ownerSession: "s1",
        shareName: "Shared",
        relativePath: "Hello.txt:Zone.Identifier:$DATA",
        desiredAccess: ACCESS_MASK.FILE_READ_DATA,
        createDisposition: CREATE_DISP.OPEN,
        createOptions: 0,
      }),
      NTSTATUS.OBJECT_NAME_NOT_FOUND,
    );

    // Create + write + commit new drop-box file
    const wr = await host.open({
      ownerSession: "s1",
      shareName: "Shared",
      relativePath: "Dropped.txt",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition: CREATE_DISP.CREATE,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    expect(host.filesBeingWritten).toBe(0);
    await host.write(wr.handleId, 0, enc.encode("from windows"));
    expect(host.filesBeingWritten).toBe(1);
    await host.closeHandle(wr.handleId);
    expect(host.filesBeingWritten).toBe(0);
    expect(new TextDecoder().decode(files.get("/Home/Shared/Dropped.txt")?._bytes)).toBe(
      "from windows",
    );

    // What a guest had written is stored when the server closes
    const partial = await host.open({
      ownerSession: "s1",
      shareName: "Shared",
      relativePath: "HalfCopied.bin",
      desiredAccess: ACCESS_MASK.GENERIC_WRITE,
      createDisposition: CREATE_DISP.CREATE,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    await host.write(partial.handleId, 0, enc.encode("partial"));
    expect(files.has("/Home/Shared/HalfCopied.bin")).toBe(true);
    await host.close();
    expect(files.get("/Home/Shared/HalfCopied.bin")?._bytes).toEqual(enc.encode("partial"));
    expect(SmbStatusError).toBeDefined();
  });

  test("a file that could not be deleted is not said to be gone", async () => {
    const { vfs, files } = makeMemVfs([{ path: "/Home/Shared", type: "folder" }]);
    let trouble: "look" | "remove" | null = null;
    const broken = () => Promise.reject(Object.assign(new Error("EIO: disk"), { code: "EIO" }));
    const host = new ShareHost({
      vfs: {
        ...vfs,
        statById: (id) => (trouble === "look" ? broken() : vfs.statById(id)),
        removeById: (id) => (trouble === "remove" ? broken() : vfs.removeById(id)),
      },
      shares: shareSpecs(["/Shared"], () => true, "/Home"),
      isShared: () => true,
    });
    const open = (createDisposition: number) =>
      host.open({
        ownerSession: "s1",
        shareName: "Shared",
        relativePath: "Letter.txt",
        desiredAccess: ACCESS_MASK.GENERIC_WRITE | ACCESS_MASK.DELETE,
        createDisposition,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      });
    const made = await open(CREATE_DISP.CREATE);
    await host.write(made.handleId, 0, enc.encode("text"));
    await host.closeHandle(made.handleId);

    for (const what of ["look", "remove"] as const) {
      const { handleId } = await open(CREATE_DISP.OPEN);
      await host.setDeleteOnClose(handleId, true);
      trouble = what;
      await expectSmbStatus(host.closeHandle(handleId), NTSTATUS.ACCESS_DENIED);
      trouble = null;
      expect(files.has("/Home/Shared/Letter.txt")).toBe(true);
    }

    // It is the machine's still: once more, and it goes.
    const { handleId } = await open(CREATE_DISP.OPEN);
    await host.setDeleteOnClose(handleId, true);
    expect(await host.closeHandle(handleId)).toBeNull();
    expect(files.has("/Home/Shared/Letter.txt")).toBe(false);
    // One that is gone already is no error.
    const again = await open(CREATE_DISP.CREATE);
    await host.setDeleteOnClose(again.handleId, true);
    await vfs.removeById(files.get("/Home/Shared/Letter.txt")?.id ?? "");
    expect(await host.closeHandle(again.handleId)).toBeNull();
    await host.close();
  });

  test("what a machine that is gone has open is closed for one that needs the room", async () => {
    const { vfs, files } = makeMemVfs([
      { path: "/Home/Shared", type: "folder" },
      { path: "/Home/Shared/Hello.txt", type: "file", body: "hello" },
    ]);
    let asked = 0;
    let room: () => Promise<void> = () => Promise.resolve();
    const host = new ShareHost({
      vfs,
      shares: shareSpecs(["/Shared"], () => true, "/Home"),
      isShared: () => true,
      makeRoom: () => {
        asked++;
        return room();
      },
    });
    const open = (connId: string, relativePath: string, isNew = false) =>
      host.open({
        ownerSession: `${connId}:1`,
        shareName: "Shared",
        relativePath,
        desiredAccess: isNew ? ACCESS_MASK.GENERIC_WRITE : ACCESS_MASK.FILE_READ_DATA,
        createDisposition: isNew ? CREATE_DISP.CREATE : CREATE_DISP.OPEN,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      });
    const letter = await open("smb-1", "Letter.txt", true);
    await host.write(letter.handleId, 0, enc.encode("half"));
    expect(host.useOf("smb-1")).toEqual({ isOpen: true, isWriting: true });
    // (Not one whose name only begins the same.)
    expect(host.useOf("smb-10")).toEqual({ isOpen: false, isWriting: false });
    for (let i = 1; i < MAX_OPEN_HANDLES; i++) await open("smb-10", "Hello.txt");
    expect(host.useOf("smb-10")).toEqual({ isOpen: true, isWriting: false });
    expect(asked).toBe(0);
    await expectSmbStatus(open("smb-2", "Hello.txt"), NTSTATUS.SHARING_VIOLATION);
    expect(asked).toBe(1);
    room = () => host.closeConnection("smb-1");
    await open("smb-2", "Hello.txt");
    expect(host.useOf("smb-1")).toEqual({ isOpen: false, isWriting: false });
    expect(host.useOf("smb-10").isOpen).toBe(true);
    // What it had written is stored first.
    expect(files.get("/Home/Shared/Letter.txt")?._bytes).toEqual(enc.encode("half"));
    await host.close();
  });
});

describe("a disk that hangs", () => {
  /** Two shares with a letter open in each; `hang` stops all writing on the first. */
  async function two() {
    const { vfs, files } = makeMemVfs([
      { path: "/Home/Usb", type: "folder" },
      { path: "/Home/Public", type: "folder" },
    ]);
    let disk: Promise<void> | null = null;
    let answer = () => {};
    const notices: string[] = [];
    const host = new ShareHost({
      vfs: {
        ...vfs,
        writeById: async (id, record, options) => {
          if ((await vfs.pathFor(id))?.startsWith("/Home/Usb/")) await disk;
          return vfs.writeById(id, record, options);
        },
      },
      shares: shareSpecs(["/Usb", "/Public"], () => true, "/Home"),
      isShared: () => true,
      tell: ({ title, text }) => notices.push(`${title}: ${text}`),
      storeTimes: { quietMs: 10_000, latestMs: 10_000, retryMs: 10_000 },
      folderTimes: { silentMs: 60, storeMs: 60, stuckMs: 20 },
    });
    const letter = async (shareName: string) => {
      const { handleId } = await host.open({
        ownerSession: "smb-1:1",
        shareName,
        relativePath: "Letter.txt",
        desiredAccess: ACCESS_MASK.GENERIC_WRITE,
        createDisposition: CREATE_DISP.CREATE,
        createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
      });
      await host.write(handleId, 0, enc.encode("Dear"));
      return handleId;
    };
    const handles = [await letter("Usb"), await letter("Public")] as const;
    ({ promise: disk, resolve: answer } = Promise.withResolvers<void>());
    const has = (path: string) => new TextDecoder().decode(files.get(path)?._bytes);
    return { host, notices, handles, has, answer };
  }

  test("a save on it fails in time, and one on another disk is stored", async () => {
    const { host, handles, has, answer } = await two();
    const [usb, home] = handles;
    const flushing = expectSmbStatus(host.flush(usb), NTSTATUS.CANCELLED);
    // (Given up before it began: the file is closed all the same, later.)
    const closing = expectSmbStatus(host.closeHandle(usb), NTSTATUS.CANCELLED);
    await host.closeHandle(home);
    expect(has("/Home/Public/Letter.txt")).toBe("Dear");
    await flushing;
    await closing;
    expect(host.useOf("smb-1").isOpen).toBe(true);
    answer();
    await host.stored();
    expect(has("/Home/Usb/Letter.txt")).toBe("Dear");
    expect(host.useOf("smb-1").isOpen).toBe(false);
  });

  test("the stop stores what the others hold, and tells of what it does not", async () => {
    const { host, notices, has, answer } = await two();
    await host.close();
    expect(has("/Home/Public/Letter.txt")).toBe("Dear");
    expect(has("/Home/Usb/Letter.txt")).toBe("");
    expect(notices.filter((text) => text.startsWith("Not Saved"))).toEqual([
      "Not Saved: “Letter.txt” was not saved. Save it again on the machine.",
    ]);
    answer();
  });

  test("the stop tells of one that is being closed when it comes", async () => {
    for (const cutOff of [false, true]) {
      const { host, notices, handles, answer } = await two();
      // (Nobody waits for the second: its connection has ended.)
      if (cutOff) await host.closeSessionHandles("smb-1:1");
      else await expectSmbStatus(host.closeHandle(handles[0]), NTSTATUS.CANCELLED);
      await host.close();
      expect(notices.filter((text) => text.startsWith("Not Saved"))).toEqual([
        "Not Saved: “Letter.txt” was not saved. Save it again on the machine.",
      ]);
      answer();
    }
  });
});
