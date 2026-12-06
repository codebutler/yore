import { describe, expect, test } from "bun:test";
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
}) {
  const rootName = options.rootName ?? "yorefs";
  const rootNode: FakeDirNode = { kind: "directory", children: new Map() };
  const dirHandles = new WeakMap<FakeDirNode, FileSystemDirectoryHandle>();
  const handleToDirNode = new WeakMap<FileSystemDirectoryHandle, FakeDirNode>();
  const writableCalls: string[] = [];
  const writerCalls: Array<{ path: string; append: boolean }> = [];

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
      getDirectoryHandle(name: string, opts?: FileSystemGetDirectoryOptions) {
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
});
