import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// hostFS backend unit tests — exercised against a fake FileSystemHandle
// tree (the real File System Access API is Chromium-only; Playwright
// covers the live path via an OPFS handle). The fakes mirror the pieces
// of the spec the backend touches: getDirectoryHandle / getFileHandle
// (NotFoundError on miss), values(), getFile(), createWritable(),
// removeEntry(), and FileSystemFileHandle.move().

import { describe, expect, test } from "bun:test";
import { YoreError } from "../../../../std/errors.ts";
import { createHostFs } from "./host-fs.ts";
import {
  HostDirectoryError,
  type HostDirectoryGrant,
  type HostDirectoryNode,
  type HostDirectoryOperations,
} from "../../../../platform/host-directory.ts";

// The record shape hostFS's list()/stat() resolve to (mirrors host-fs.js's
// dirRecord()/fileRecord() — file-only fields are optional since a folder
// row omits them).
interface HostRecord {
  id: string;
  type: string;
  name: string;
  path: string;
  mime?: string;
  size?: number;
  modifiedAt?: number;
  origName?: string;
  icon?: string;
}

function notFound() {
  const err = new Error("not found");
  err.name = "NotFoundError";
  return err;
}

type FakeEntry = FakeFile | FakeDir;

class FakeFile {
  kind = "file" as const;
  name: string;
  type: string;
  blob: Blob;
  lastModified: number;
  _parent: FakeDir | null = null;

  constructor(name: string, content = "", type = "") {
    this.name = name;
    this.type = type;
    this.blob = new Blob([content], { type });
    this.lastModified = 1234567890000;
  }
  getFile() {
    return fixturePromise(() => {
      return new File([this.blob], this.name, { type: this.type, lastModified: this.lastModified });
    });
  }
  createWritable() {
    return fixturePromise(() => {
      const chunks: BlobPart[] = [];
      return {
        write: (data: BlobPart) => fixturePromise(() => void chunks.push(data)),
        close: () => {
          return fixturePromise(() => {
            this.blob = new Blob(chunks, { type: this.type });
          });
        },
        abort: async () => {},
      };
    });
  }
  move(destDir: FakeDir, newName: string) {
    return fixturePromise(() => {
      this._parent?.children.delete(this.name);
      this.name = newName;
      this._parent = destDir;
      destDir.children.set(newName, this);
    });
  }
}

class FakeDir {
  kind = "directory" as const;
  name: string;
  children: Map<string, FakeEntry>;

  constructor(name: string) {
    this.name = name;
    this.children = new Map();
  }
  getDirectoryHandle(name: string, { create }: { create?: boolean } = {}) {
    return fixturePromise(() => {
      const child = this.children.get(name);
      if (child?.kind === "directory") return child;
      if (child) throw Object.assign(new Error("is a file"), { name: "TypeMismatchError" });
      if (!create) throw notFound();
      const dir = new FakeDir(name);
      this.children.set(name, dir);
      return dir;
    });
  }
  getFileHandle(name: string, { create }: { create?: boolean } = {}) {
    return fixturePromise(() => {
      const child = this.children.get(name);
      if (child?.kind === "file") return child;
      if (child) throw Object.assign(new Error("is a dir"), { name: "TypeMismatchError" });
      if (!create) throw notFound();
      const file = new FakeFile(name);
      file._parent = this;
      this.children.set(name, file);
      return file;
    });
  }
  removeEntry(name: string) {
    return fixturePromise(() => {
      if (!this.children.has(name)) throw notFound();
      this.children.delete(name);
    });
  }
  // The platform API is an async iterable even when this in-memory fixture is ready.
  // oxlint-disable-next-line typescript/require-await
  async *values() {
    yield* this.children.values();
  }
  file(name: string): FakeFile {
    const child = requireFixture(this.children.get(name), `expected file ${name}`);
    if (child.kind !== "file") throw new Error(`expected file ${name}`);
    return child;
  }
  directory(name: string): FakeDir {
    const child = requireFixture(this.children.get(name), `expected directory ${name}`);
    if (child.kind !== "directory") throw new Error(`expected directory ${name}`);
    return child;
  }
  // Test convenience: seed a file with content.
  addFile(name: string, content: string, type: string) {
    const f = new FakeFile(name, content, type);
    f._parent = this;
    this.children.set(name, f);
    return f;
  }
  addDir(name: string) {
    const d = new FakeDir(name);
    this.children.set(name, d);
    return d;
  }
}

function parentPath(sub: string) {
  const i = sub.lastIndexOf("/");
  return i <= 0 ? "/" : sub.slice(0, i);
}

function baseName(sub: string) {
  return sub.slice(sub.lastIndexOf("/") + 1);
}

function makeAccess(
  root: FakeDir,
  ensurePermission: (mode: "read" | "readwrite") => Promise<void> = async () => {},
): HostDirectoryOperations {
  async function dirAt(sub: string, create = false) {
    let dir = root;
    for (const part of sub.split("/").filter(Boolean))
      dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  }

  async function resolve(
    sub: string,
  ): Promise<{ entry: FakeEntry; parent: FakeDir | null; name: string } | null> {
    if (sub === "/") return { entry: root, parent: null, name: root.name };
    let parent: FakeDir;
    try {
      parent = await dirAt(parentPath(sub));
    } catch {
      return null;
    }
    const name = baseName(sub);
    const entry = parent.children.get(name);
    return entry ? { entry, parent, name } : null;
  }

  async function node(found: { entry: FakeEntry; name: string }): Promise<HostDirectoryNode> {
    if (found.entry.kind === "directory") return { kind: "directory", name: found.name };
    const file = await found.entry.getFile();
    return {
      kind: "file",
      name: found.name,
      mime: file.type,
      size: file.size,
      modifiedAt: file.lastModified,
    };
  }

  async function writeFile(sub: string, content: Blob) {
    const parent = await dirAt(parentPath(sub));
    const file = await parent.getFileHandle(baseName(sub), { create: true });
    const writable = await file.createWritable();
    await writable.write(content);
    await writable.close();
  }

  return {
    async list(grant, sub) {
      void grant;
      await ensurePermission("read");
      const found = await resolve(sub);
      if (!found) throw new HostDirectoryError(`No such path: ${sub}`, "ENOENT");
      if (found.entry.kind !== "directory")
        throw new HostDirectoryError(`Not a directory: ${sub}`, "ENOTDIR");
      const rows: HostDirectoryNode[] = [];
      for await (const entry of found.entry.values())
        rows.push(await node({ entry, name: entry.name }));
      return rows.sort((a, b) => a.name.localeCompare(b.name));
    },
    async stat(grant, sub) {
      void grant;
      await ensurePermission("read");
      const found = await resolve(sub);
      return found ? node(found) : null;
    },
    async readBlob(grant, sub) {
      void grant;
      await ensurePermission("read");
      const found = await resolve(sub);
      if (!found) throw new HostDirectoryError(`No such path: ${sub}`, "ENOENT");
      if (found.entry.kind !== "file")
        throw new HostDirectoryError(`Is a directory: ${sub}`, "EISDIR");
      return found.entry.getFile();
    },
    async write(grant, sub, content) {
      void grant;
      await ensurePermission("readwrite");
      await writeFile(sub, content);
    },
    async mkdir(grant, sub) {
      void grant;
      await ensurePermission("readwrite");
      if (sub !== "/") await dirAt(sub, true);
    },
    async patch(grant, sub, content) {
      void grant;
      await ensurePermission("readwrite");
      const found = await resolve(sub);
      if (!found) throw new HostDirectoryError(`No such path: ${sub}`, "ENOENT");
      if (found.entry.kind === "file") await writeFile(sub, content);
    },
    async remove(grant, sub) {
      void grant;
      await ensurePermission("readwrite");
      if (sub === "/") throw new HostDirectoryError("Cannot remove the volume root", "EBUSY");
      const found = await resolve(sub);
      if (!found) throw new HostDirectoryError(`No such path: ${sub}`, "ENOENT");
      await requireFixture(found.parent, "host-fs.test.ts:231: expected found.parent").removeEntry(
        found.name,
        { recursive: true },
      );
    },
    async move(grant, source, destination) {
      void grant;
      await ensurePermission("readwrite");
      if (source === "/") throw new HostDirectoryError("Cannot move the volume root", "EBUSY");
      const found = await resolve(source);
      if (!found) throw new HostDirectoryError(`No such path: ${source}`, "ENOENT");
      if (found.entry.kind !== "file")
        throw new HostDirectoryError("Host folders cannot be renamed or moved", "ENOTSUP");
      const parent = await dirAt(parentPath(destination));
      await found.entry.move(parent, baseName(destination));
    },
  };
}

const testGrant = {} as HostDirectoryGrant;

function makeFs(
  build: (root: FakeDir) => void = () => {},
  opts: { ensurePermission?: (mode: "read" | "readwrite") => Promise<void> } = {},
) {
  const root = new FakeDir("Stuff");
  build(root);
  const access = makeAccess(root, opts.ensurePermission);
  const fs = createHostFs({ grant: testGrant, access, key: "t", rootName: "Stuff" });
  return { root, fs };
}

describe("hostFS read side", () => {
  test("stat / lists the volume root as a folder", async () => {
    const { fs } = makeFs();
    const rec = await fs.stat("/");
    expect(rec.type).toBe("folder");
    expect(rec.name).toBe("Stuff");
    expect(rec.id).toBe("host:t:/");
  });

  test("list returns sorted records with mime/size, ENOENT on missing dirs", async () => {
    const { fs } = makeFs((root) => {
      root.addFile("notes.txt", "hello", "text/plain");
      root.addDir("Photos").addFile("cat.png", "PNG!", "image/png");
    });
    const rows = (await fs.list("/")) as HostRecord[];
    expect(rows.map((r) => r.name)).toEqual(["notes.txt", "Photos"]);
    const [txt] = rows;
    expect(txt.type).toBe("file");
    expect(txt.mime).toBe("text/plain");
    expect(txt.size).toBe(5);
    expect(txt.modifiedAt).toBe(1234567890000);
    const inner = await fs.list("/Photos");
    expect(inner[0].path).toBe("/Photos/cat.png");
    expect(fs.list("/Nope")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("readBlob returns file bytes; EISDIR on folders", async () => {
    const { fs } = makeFs((root) => root.addFile("a.md", "# hi", "text/markdown"));
    expect(await (await fs.readBlob("/a.md")).text()).toBe("# hi");
    expect(fs.readBlob("/")).rejects.toMatchObject({ code: "EISDIR" });
  });

  test("readBlob re-types by extension when the file has no type", async () => {
    const { fs } = makeFs((root) => root.addFile("a.json", "{}", ""));
    expect((await fs.readBlob("/a.json")).type).toStartWith("application/json");
  });

  test("stat misses return null; id round-trips through statById/pathFor", async () => {
    const { fs } = makeFs((root) => root.addFile("x.txt", "x"));
    expect(await fs.stat("/nope")).toBeNull();
    const rec = await fs.stat("/x.txt");
    expect((await fs.statById(rec.id)).path).toBe("/x.txt");
    expect(await fs.pathFor(rec.id)).toBe("/x.txt");
    expect(await fs.pathFor("host:t:/gone")).toBeNull();
    expect(await fs.pathFor("other:id")).toBeNull();
    expect(fs.ownsId(rec.id)).toBe(true);
    expect(fs.ownsId("iso:1:/x")).toBe(false);
  });
});

describe("hostFS write side", () => {
  test("write serializes body text, restores stripped extensions from origName", async () => {
    const { root, fs } = makeFs();
    const rec = await fs.write("/song", { type: "music", body: "bytes", origName: "song.mp3" });
    expect(rec.path).toBe("/song.mp3");
    expect(root.children.has("song.mp3")).toBe(true);
    const named = await fs.write("/read.me", { body: "keep name", origName: "other.txt" });
    expect(named.path).toBe("/read.me");
  });

  test("write decodes data-URL bodies and passes Blobs through", async () => {
    const { root, fs } = makeFs();
    await fs.write("/pix.png", { body: "data:image/png;base64," + btoa("PNG!") });
    expect(await root.file("pix.png").blob.text()).toBe("PNG!");
    await fs.write("/raw.bin", { blob: new Blob(["RAW"]) });
    expect(await root.file("raw.bin").blob.text()).toBe("RAW");
  });

  test("a text body that begins with data: is written verbatim", async () => {
    const { root, fs } = makeFs((r) => r.addFile("n.txt", "old", "text/plain"));
    await fs.write("/notes.yaml", { type: "note", body: "data:x,y" });
    expect(await root.file("notes.yaml").blob.text()).toBe("data:x,y");
    await fs.patch("/n.txt", { body: "data: a, b" });
    expect(await root.file("n.txt").blob.text()).toBe("data: a, b");
  });

  test("mkdir creates nested folders idempotently", async () => {
    const { root, fs } = makeFs();
    const rec = await fs.mkdir("/A/B");
    expect(rec.type).toBe("folder");
    expect(root.directory("A").directory("B").kind).toBe("directory");
    await fs.mkdir("/A/B"); // no throw
  });

  test("patch rewrites content for body/blob, ignores cosmetic fields", async () => {
    const { root, fs } = makeFs((r) => r.addFile("n.txt", "old", "text/plain"));
    await fs.patch("/n.txt", { body: "new" });
    expect(await root.file("n.txt").blob.text()).toBe("new");
    const rec = await fs.patch("/n.txt", { icon: "px-foo", x: 3 });
    expect(rec.path).toBe("/n.txt");
    expect(await root.file("n.txt").blob.text()).toBe("new");
  });

  test("remove deletes files and folders; the volume root is protected", async () => {
    const { root, fs } = makeFs((r) => {
      r.addFile("f.txt", "f");
      r.addDir("D");
    });
    await fs.remove("/f.txt");
    await fs.remove("/D");
    expect(root.children.size).toBe(0);
    expect(fs.remove("/")).rejects.toMatchObject({ code: "EBUSY" });
    expect(fs.remove("/gone")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("move renames files (also across folders); folders are ENOTSUP", async () => {
    const { root, fs } = makeFs((r) => {
      r.addFile("a.txt", "a");
      r.addDir("Sub");
    });
    const rec = await fs.move("/a.txt", "/Sub/b.txt");
    expect(rec.path).toBe("/Sub/b.txt");
    expect(root.children.has("a.txt")).toBe(false);
    expect(await root.directory("Sub").file("b.txt").blob.text()).toBe("a");
    expect(fs.move("/Sub", "/Sub2")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(fs.move("/", "/X")).rejects.toMatchObject({ code: "EBUSY" });
  });

  test("a move or a rename refuses a collision unless overwrite is set", async () => {
    const { fs } = makeFs((r) => {
      r.addFile("a.txt", "source");
      r.addFile("b.txt", "target");
    });
    {
      expect(fs.renameById("host:t:/a.txt", { name: "b.txt" })).rejects.toMatchObject({
        code: "EEXIST",
      });
      expect(fs.move("/a.txt", "/b.txt")).rejects.toMatchObject({ code: "EEXIST" });
      await Promise.resolve();
    }
    expect((await fs.stat("/a.txt"))?.name).toBe("a.txt");
    expect((await fs.stat("/b.txt"))?.name).toBe("b.txt");
  });

  test("renameById renames in place and honors parentId", async () => {
    const { fs } = makeFs((r) => {
      r.addFile("a.txt", "a");
      r.addDir("Sub");
    });
    const rec = await fs.renameById("host:t:/a.txt", { name: "z.txt" });
    expect(rec.path).toBe("/z.txt");
    const moved = await fs.renameById("host:t:/z.txt", { name: "z.txt", parentId: "host:t:/Sub" });
    expect(moved.path).toBe("/Sub/z.txt");
  });
});

describe("hostFS permission gate", () => {
  test("read ops gate on 'read', mutations on 'readwrite'; denial propagates", async () => {
    const calls: ("read" | "readwrite")[] = [];
    const { fs } = makeFs((r) => r.addFile("a.txt", "a"), {
      ensurePermission: (mode: "read" | "readwrite") => fixturePromise(() => void calls.push(mode)),
    });
    await fs.list("/");
    await fs.readBlob("/a.txt");
    await fs.write("/b.txt", { body: "b" });
    await fs.remove("/b.txt");
    expect(calls.slice(0, 2)).toEqual(["read", "read"]);
    expect(calls).toContain("readwrite");

    const denied = createHostFs({
      grant: testGrant,
      key: "d",
      rootName: "X",
      access: makeAccess(new FakeDir("X"), () => {
        return fixturePromise(() => {
          throw new YoreError("No permission", "EACCES");
        });
      }),
    });
    expect(denied.list("/")).rejects.toMatchObject({ code: "EACCES" });
  });
});
