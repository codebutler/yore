// Unit tests for SMB path normalization (names.ts) and ShareHost security/drop-box
// invariants (shares.ts).

import { describe, expect, test } from "bun:test";
import type { FileEntry, WriteRecord } from "../../files.ts";
import { NTSTATUS } from "./types.ts";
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
  test("lists non-hidden files, reads case-insensitively, and enforces drop-box writes", async () => {
    const { vfs, files } = makeMemVfs([
      { path: "/Home/Shared", type: "folder" },
      { path: "/Home/Shared/Hello.txt", type: "file", body: "hello world" },
      { path: "/Home/Shared/Secret.txt", type: "file", body: "hidden", hidden: true },
      { path: "/Home/Shared/Sub", type: "folder" },
      { path: "/Home/ReadOnly", type: "folder" },
    ]);
    const specs = shareSpecs(["/Shared", "/ReadOnly"], (p) => vfs.isWritablePath(p), "/Home");
    const host = new ShareHost({ vfs, shares: specs, isShared: () => true });

    // List root excludes hidden files
    const dir = await host.open({
      ownerSession: "s1",
      shareName: "Shared",
      relativePath: "",
      desiredAccess: ACCESS_MASK.FILE_READ_DATA,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: CREATE_OPT.DIRECTORY_FILE,
    });
    const entries = await host.queryDirectory(dir.handleId, "*");
    expect(entries.map((e) => e.name).sort()).toEqual([".", "..", "Hello.txt", "Sub"]);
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
});
