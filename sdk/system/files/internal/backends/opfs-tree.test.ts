import { describe, expect, test } from "bun:test";
import { OPFS_ENCODED_PREFIX, encodeOpfsSegment } from "./opfs-segment.ts";
import { createOpfsTree, type OpfsWriter } from "./opfs-tree.ts";

interface FakeDirNode {
  readonly kind: "directory";
  readonly children: Map<string, FakeNode>;
}

interface FakeFileNode {
  readonly kind: "file";
  bytes: Uint8Array;
  modifiedAt: number;
}

type FakeNode = FakeDirNode | FakeFileNode;

function domError(name: string, message: string): DOMException {
  return new DOMException(message, name);
}

const failure = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  );

function createFakeOpfs(options: {
  readonly hasCreateWritable: boolean;
  readonly hasMove: boolean;
  readonly rootName?: string;
  readonly failWrite?: (path: readonly string[]) => Error | null;
  /** Emulate Chromium's Linux C/POSIX locale OPFS bug where non-ASCII segments
   *  resolve to "" (the parent directory itself) and backslashes throw TypeError. */
  readonly simulateLinuxCLocale?: boolean;
}) {
  const rootName = options.rootName ?? "yorefs";
  const rootNode: FakeDirNode = { kind: "directory", children: new Map() };
  const dirHandles = new WeakMap<FakeDirNode, FileSystemDirectoryHandle>();
  const handleToDirNode = new WeakMap<FileSystemDirectoryHandle, FakeDirNode>();
  const writableCalls: string[] = [];
  const writerCalls: Array<{ path: string; append: boolean }> = [];

  const hasNonAscii = (name: string) => {
    for (let i = 0; i < name.length; i++) {
      if (name.charCodeAt(i) > 0x7f) return true;
    }
    return false;
  };
  const checkSegmentForCLocale = (name: string, kind: "file" | "dir" | "remove") => {
    if (!options.simulateLinuxCLocale) return null;
    if (name.includes("\\")) throw new TypeError(`Name is not allowed: ${name}`);
    if (hasNonAscii(name)) {
      if (kind === "file") {
        throw domError(
          "TypeMismatchError",
          "The path supplied exists, but was not an entry of requested type.",
        );
      }
      if (kind === "remove") {
        throw domError("InvalidModificationError", "Cannot remove parent directory via empty path");
      }
      return "self" as const;
    }
    return null;
  };

  function resolveDir(path: readonly string[], create: boolean): FakeDirNode {
    let at = rootNode;
    for (const seg of path) {
      let child = at.children.get(seg);
      if (!child) {
        if (!create) throw domError("NotFoundError", `${seg} not found`);
        child = { kind: "directory", children: new Map() };
        at.children.set(seg, child);
      }
      if (child.kind !== "directory") throw domError("TypeMismatchError", `${seg} is a file`);
      at = child;
    }
    return at;
  }

  function findDirNode(handle: FileSystemDirectoryHandle): FakeDirNode {
    const found = handleToDirNode.get(handle);
    if (!found) throw new Error("Unknown directory handle");
    return found;
  }

  function makeFileHandle(
    parentNode: FakeDirNode,
    name: string,
    node: FakeFileNode,
  ): FileSystemFileHandle {
    let currentParent = parentNode;
    let currentName = name;
    const handle: Record<string, unknown> = {
      kind: "file",
      get name() {
        return currentName;
      },
      isSameEntry: (other: FileSystemHandle) => Promise.resolve(other === (handle as unknown)),
      getFile: () =>
        Promise.resolve(
          new File([new Uint8Array(node.bytes)], currentName, {
            lastModified: node.modifiedAt,
          }),
        ),
    };
    if (options.hasCreateWritable) {
      handle.createWritable = () => {
        writableCalls.push(currentName);
        const chunks: Uint8Array[] = [];
        return Promise.resolve({
          async write(data: Blob | Uint8Array | string) {
            if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
            else if (data instanceof Uint8Array) chunks.push(new Uint8Array(data));
            else chunks.push(new TextEncoder().encode(data));
          },
          close() {
            const total = chunks.reduce((sum, c) => sum + c.length, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
              merged.set(c, offset);
              offset += c.length;
            }
            node.bytes = merged;
            node.modifiedAt = Date.now();
            return Promise.resolve();
          },
          abort: () => Promise.resolve(),
        });
      };
    }
    if (options.hasMove) {
      handle.move = (destDir: FileSystemDirectoryHandle, destName: string) => {
        const destNode = findDirNode(destDir);
        currentParent.children.delete(currentName);
        destNode.children.set(destName, node);
        currentParent = destNode;
        currentName = destName;
        return Promise.resolve();
      };
    }
    return handle as unknown as FileSystemFileHandle;
  }

  function makeDirHandle(dirNode: FakeDirNode, dirName: string): FileSystemDirectoryHandle {
    const existing = dirHandles.get(dirNode);
    if (existing) return existing;
    const handle = {
      kind: "directory",
      name: dirName,
      isSameEntry(other: FileSystemHandle) {
        return Promise.resolve(handleToDirNode.get(other as FileSystemDirectoryHandle) === dirNode);
      },
      getDirectoryHandle(name: string, opts?: FileSystemGetDirectoryOptions) {
        try {
          if (checkSegmentForCLocale(name, "dir") === "self") {
            return Promise.resolve(handle as unknown as FileSystemDirectoryHandle);
          }
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        let child = dirNode.children.get(name);
        if (!child) {
          if (!opts?.create) return Promise.reject(domError("NotFoundError", `${name} not found`));
          child = { kind: "directory", children: new Map() };
          dirNode.children.set(name, child);
        }
        if (child.kind !== "directory")
          return Promise.reject(domError("TypeMismatchError", `${name} is a file`));
        return Promise.resolve(makeDirHandle(child, name));
      },
      getFileHandle(name: string, opts?: FileSystemGetFileOptions) {
        try {
          checkSegmentForCLocale(name, "file");
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        let child = dirNode.children.get(name);
        if (!child) {
          if (!opts?.create) return Promise.reject(domError("NotFoundError", `${name} not found`));
          child = { kind: "file", bytes: new Uint8Array(0), modifiedAt: Date.now() };
          dirNode.children.set(name, child);
        }
        if (child.kind !== "file")
          return Promise.reject(domError("TypeMismatchError", `${name} is a directory`));
        return Promise.resolve(makeFileHandle(dirNode, name, child));
      },
      removeEntry(name: string, opts?: FileSystemRemoveOptions) {
        try {
          checkSegmentForCLocale(name, "remove");
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        const child = dirNode.children.get(name);
        if (!child) return Promise.reject(domError("NotFoundError", `${name} not found`));
        if (child.kind === "directory" && child.children.size > 0 && !opts?.recursive)
          return Promise.reject(domError("InvalidModificationError", `${name} is not empty`));
        dirNode.children.delete(name);
        return Promise.resolve();
      },
      async *entries(): AsyncIterableIterator<[string, FileSystemHandle]> {
        await Promise.resolve();
        for (const [name, node] of dirNode.children) {
          yield [
            name,
            node.kind === "directory"
              ? makeDirHandle(node, name)
              : makeFileHandle(dirNode, name, node),
          ];
        }
      },
    } as unknown as FileSystemDirectoryHandle;
    dirHandles.set(dirNode, handle);
    handleToDirNode.set(handle, dirNode);
    return handle;
  }

  const writer: OpfsWriter = {
    kind: "sync-handle",
    async write(path, data, append) {
      writerCalls.push({ path: path.join("/"), append });
      const err = options.failWrite?.(path);
      if (err) throw err;
      const rel = path[0] === rootName ? path.slice(1) : path;
      const name = rel.at(-1);
      if (name === undefined) throw new TypeError("Missing filename");
      if (options.simulateLinuxCLocale) {
        for (const seg of rel.slice(0, -1)) {
          if (seg.includes("\\")) throw new TypeError(`Name is not allowed: ${seg}`);
          if (hasNonAscii(seg)) throw domError("TypeMismatchError", `Non-ASCII dir: ${seg}`);
        }
        checkSegmentForCLocale(name, "file");
      }
      const dirNode = resolveDir(rel.slice(0, -1), false);
      const nextBytes = new Uint8Array(await data.arrayBuffer());
      const existing = dirNode.children.get(name);
      if (existing && existing.kind === "directory")
        throw domError("TypeMismatchError", `${name} is a directory`);
      if (append && existing?.kind === "file") {
        const merged = new Uint8Array(existing.bytes.length + nextBytes.length);
        merged.set(existing.bytes);
        merged.set(nextBytes, existing.bytes.length);
        existing.bytes = merged;
        existing.modifiedAt = Date.now();
      } else {
        dirNode.children.set(name, {
          kind: "file",
          bytes: nextBytes,
          modifiedAt: Date.now(),
        });
      }
    },
    truncate: () => Promise.resolve(),
    dispose: () => Promise.resolve(),
  };

  return {
    root: makeDirHandle(rootNode, rootName),
    rootNode,
    writer,
    writableCalls,
    writerCalls,
    resolveDir,
  };
}

describe("createOpfsTree", () => {
  test("uses createWritable for replacements when supported", async () => {
    const opfs = createFakeOpfs({ hasCreateWritable: true, hasMove: true });
    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      swapDir: ["private", "stage"],
      supportsCreateWritable: true,
    });
    await tree.mkdir("home");
    await tree.write("home/a.txt", new Blob(["hello"]));
    expect(opfs.writableCalls).toEqual(["a.txt"]);
    expect(opfs.writerCalls).toEqual([]);
    expect(await (await tree.read("home/a.txt")).text()).toBe("hello");
  });

  test("stages replacements in swapDir via sync-handle and move when createWritable is missing (Safari 18)", async () => {
    const opfs = createFakeOpfs({ hasCreateWritable: false, hasMove: true });
    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      swapDir: ["private", "stage"],
      supportsCreateWritable: false,
    });
    await tree.mkdir("home");
    await tree.mkdir("private/stage");
    await tree.write("home/a.txt", new Blob(["first"]));
    await tree.write("home/a.txt", new Blob(["second"]));

    expect(opfs.writableCalls).toEqual([]);
    expect(opfs.writerCalls.length).toBe(2);
    expect(opfs.writerCalls[0]?.path).toMatch(/^yorefs\/private\/stage\/\.opfs-write-/);
    expect(opfs.writerCalls[1]?.path).toMatch(/^yorefs\/private\/stage\/\.opfs-write-/);
    expect(await (await tree.read("home/a.txt")).text()).toBe("second");
    expect(await tree.list("private/stage")).toEqual([]);
  });

  test("cleans up staged temp file and preserves existing or absent destination if sync-handle write fails", async () => {
    let shouldFail = false;
    const opfs = createFakeOpfs({
      hasCreateWritable: false,
      hasMove: true,
      failWrite: () => (shouldFail ? domError("QuotaExceededError", "disk full") : null),
    });
    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      swapDir: ["private", "stage"],
      supportsCreateWritable: false,
    });
    await tree.mkdir("home");
    await tree.mkdir("private/stage");
    await tree.write("home/a.txt", new Blob(["original"]));

    shouldFail = true;
    const existingErr = await failure(tree.write("home/a.txt", new Blob(["partial"])));
    expect(existingErr?.message).toBe("disk full");
    expect(await (await tree.read("home/a.txt")).text()).toBe("original");
    expect(await tree.list("private/stage")).toEqual([]);

    const missingErr = await failure(tree.write("home/brand-new.txt", new Blob(["partial"])));
    expect(missingErr?.message).toBe("disk full");
    expect(await tree.stat("home/brand-new.txt")).toBeNull();
    expect(await tree.list("private/stage")).toEqual([]);
  });

  test("writes directly through sync-handle when target is already inside swapDir", async () => {
    const opfs = createFakeOpfs({ hasCreateWritable: false, hasMove: true });
    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      swapDir: ["private", "stage"],
      supportsCreateWritable: false,
    });
    await tree.mkdir("private");
    await tree.mkdir("private/stage");
    await tree.mkdir("private/stage/op-1");
    await tree.write("private/stage/op-1/data.bin", new Blob(["staged"]));

    expect(opfs.writerCalls).toEqual([
      { path: "yorefs/private/stage/op-1/data.bin", append: false },
    ]);
    expect(await (await tree.read("private/stage/op-1/data.bin")).text()).toBe("staged");
  });

  test("falls back cleanly when neither createWritable nor move is available", async () => {
    const opfs = createFakeOpfs({ hasCreateWritable: false, hasMove: false });
    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      swapDir: ["private", "stage"],
      supportsCreateWritable: false,
    });
    await tree.mkdir("home");
    await tree.mkdir("private/stage");
    await tree.write("home/plain.txt", new Blob(["fallback"]));

    const paths = opfs.writerCalls.map((c) => c.path);
    expect(paths).toHaveLength(2);
    expect(paths[0]).toMatch(/^yorefs\/private\/stage\/\.opfs-write-/);
    expect(paths[1]).toBe("yorefs/home/plain.txt");
    expect(await (await tree.read("home/plain.txt")).text()).toBe("fallback");
    expect(await tree.list("private/stage")).toEqual([]);
  });

  test("throws NotSupportedError when createWritable is unavailable and writer is not sync-handle", async () => {
    const opfs = createFakeOpfs({ hasCreateWritable: false, hasMove: true });
    const writableOnly: OpfsWriter = { ...opfs.writer, kind: "writable" };
    const tree = createOpfsTree(opfs.root, ["yorefs"], writableOnly, {
      swapDir: ["private", "stage"],
      supportsCreateWritable: false,
    });
    await tree.mkdir("home");
    const err = await failure(tree.write("home/a.txt", new Blob(["x"])));
    expect(err?.name).toBe("NotSupportedError");
  });

  test("handles non-ASCII, backslash, and prefix-colliding filenames under Linux C-locale OPFS restrictions", async () => {
    const opfs = createFakeOpfs({
      hasCreateWritable: false,
      hasMove: true,
      simulateLinuxCLocale: true,
    });
    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      supportsCreateWritable: false,
    });
    const certName = "NetLock_Arany_=Class_Gold=_Főtanúsítvány.pem";
    const unitName = "dev-disk-by\\x2duuid-1234.device";
    const prefixedName = `${OPFS_ENCODED_PREFIX}literal`;
    const utf8Dir = "café-dir";

    await tree.mkdir("home/etc/ssl/certs");
    // Missing non-ASCII stat must return null (not mistake parent dir for existing child!)
    expect(await tree.stat(`home/etc/ssl/certs/${certName}`)).toBeNull();

    await tree.write(`home/etc/ssl/certs/${certName}`, new Blob(["cert-data"]));
    await tree.write(`home/etc/ssl/certs/${unitName}`, new Blob(["unit-data"]));
    await tree.write(`home/etc/ssl/certs/${prefixedName}`, new Blob(["prefixed-data"]));
    await tree.mkdir(`home/${utf8Dir}`);
    await tree.write(`home/${utf8Dir}/${certName}`, new Blob(["nested"]));
    await tree.write(`home/${utf8Dir}/${certName}`, new Blob(["-appended"]), { append: true });

    // Logical names round-trip cleanly through stat, read, list, move, remove
    expect((await tree.stat(`home/etc/ssl/certs/${certName}`))?.name).toBe(certName);
    expect(await (await tree.read(`home/etc/ssl/certs/${certName}`)).text()).toBe("cert-data");
    expect(await (await tree.read(`home/etc/ssl/certs/${unitName}`)).text()).toBe("unit-data");
    expect(await (await tree.read(`home/etc/ssl/certs/${prefixedName}`)).text()).toBe(
      "prefixed-data",
    );
    expect(await (await tree.read(`home/${utf8Dir}/${certName}`)).text()).toBe("nested-appended");

    const listed = (await tree.list("home/etc/ssl/certs")).map((e) => e.name).sort();
    expect(listed).toEqual([certName, prefixedName, unitName].sort());

    // Raw OPFS directory only holds pure ASCII encoded keys
    const certsDir = opfs.resolveDir(["home", "etc", "ssl", "certs"], false);
    for (const rawKey of certsDir.children.keys()) {
      expect(/^[\x20-\x5b\x5d-\x7e]+$/.test(rawKey)).toBe(true);
    }

    // Move and remove non-ASCII entries cleanly without ever invoking removeEntry on raw non-ASCII
    const movedName = "Főtanúsítvány-moved.pem";
    await tree.move(`home/etc/ssl/certs/${certName}`, `home/etc/ssl/certs/${movedName}`);
    expect(await tree.stat(`home/etc/ssl/certs/${certName}`)).toBeNull();
    expect(await (await tree.read(`home/etc/ssl/certs/${movedName}`)).text()).toBe("cert-data");
    await tree.remove(`home/etc/ssl/certs/${movedName}`);
    expect(await tree.stat(`home/etc/ssl/certs/${movedName}`)).toBeNull();
    // Removing a missing non-ASCII path is a safe no-op
    await tree.remove(`home/etc/ssl/certs/${certName}`);
    expect(await tree.stat("home/etc/ssl/certs")).not.toBeNull();
  });

  test("preserves backward compatibility with pre-existing legacy literal non-ASCII OPFS entries", async () => {
    const opfs = createFakeOpfs({ hasCreateWritable: true, hasMove: true });
    // Pre-seed raw unencoded non-ASCII file and directory (as created on macOS before encoding)
    const homeDir = opfs.resolveDir(["home"], true);
    const legacyDir: FakeDirNode = { kind: "directory", children: new Map() };
    legacyDir.children.set("café.txt", {
      kind: "file",
      bytes: new TextEncoder().encode("legacy-bytes"),
      modifiedAt: 1234,
    });
    homeDir.children.set("résumé", legacyDir);

    const tree = createOpfsTree(opfs.root, ["yorefs"], opfs.writer, {
      supportsCreateWritable: true,
    });

    expect((await tree.stat("home/résumé/café.txt"))?.size).toBe(12);
    expect(await (await tree.read("home/résumé/café.txt")).text()).toBe("legacy-bytes");
    expect((await tree.list("home/résumé")).map((e) => e.name)).toEqual(["café.txt"]);

    // Overwriting migrates the leaf to the encoded key and drops the old literal file
    await tree.write("home/résumé/café.txt", new Blob(["updated-bytes"]));
    expect(await (await tree.read("home/résumé/café.txt")).text()).toBe("updated-bytes");
    expect(legacyDir.children.has("café.txt")).toBe(false);
    expect(legacyDir.children.has(encodeOpfsSegment("café.txt"))).toBe(true);
    expect((await tree.list("home/résumé")).map((e) => e.name)).toEqual(["café.txt"]);
  });
});
