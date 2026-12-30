import { expect, mock, test } from "bun:test";
import { diskBlob, diskOf } from "../../../std/testing/disk-blob.ts";
import { portFs, serveFsOverPort } from "./yore-fs.ts";
import type { NinePVfs } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";
import { bindTestStorage } from "../../storage-test-fixture.ts";

function fixture() {
  const files = new Map([["/note", new Blob(["hello"])]]);
  const record = (path: string) => ({
    path,
    name: path.slice(1),
    type: "file",
    size: files.get(path)?.size,
  });
  function blob(path: string) {
    const b = files.get(path);
    if (!b) throw new Error("ENOENT: " + path);
    return b;
  }
  function code(error: unknown) {
    return error instanceof Error && "code" in error ? error.code : undefined;
  }
  const vfs: NinePVfs = {
    stat(path) {
      return Promise.resolve(
        path === "/" ? { path, name: "/", type: "folder" } : files.has(path) ? record(path) : null,
      );
    },
    list: () => Promise.resolve([...files.keys()].map(record)),
    readBlob: (path) => Promise.resolve(blob(path)),
    write(path, rec) {
      if (path === "/locked") throw Object.assign(new Error(), { code: "EROFS" });
      if (!rec.blob) throw new Error("expected blob");
      files.set(path, rec.blob);
      return Promise.resolve();
    },
    move(src, dst) {
      files.set(dst, blob(src));
      files.delete(src);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    remove: (path) => Promise.resolve(files.delete(path)),
  };
  return { files, vfs, blob, code };
}
test("Yore files over a transferred port", async () => {
  const { files, vfs, blob, code } = fixture();
  const { port1, port2 } = new MessageChannel();
  const stop = serveFsOverPort(vfs, port1);
  const fs = portFs(port2);
  try {
    files.set("/Linux", new Blob());
    expect(await Promise.resolve(fs.getattr("/Linux")).catch(code)).toBe("ENOENT");
    expect(await fs.readdir("/")).toEqual([{ name: "note", type: "file" }]);
    const f = await fs.open("/note", { read: true, write: true, append: false, truncate: false });
    expect(new TextDecoder().decode(await f.read(1, 3))).toBe("ell");
    await f.write(0, new TextEncoder().encode("j"));
    await f.close();
    expect(await blob("/note").text()).toBe("jello");
    expect(await Promise.resolve(fs.create("/locked")).catch(code)).toBe("EROFS");
    await fs.rename("/note", "/new");
    expect(await blob("/new").text()).toBe("jello");
    expect(await Promise.resolve(fs.getattr("/note")).catch(code)).toBe("ENOENT");
  } finally {
    await stop();
    port2.close();
  }
});

test("sequential writes stream each byte once and shutdown closes the writer", async () => {
  const { vfs, files } = fixture(),
    parts: Uint8Array<ArrayBuffer>[] = [];
  let opens = 0;
  vfs.openWrite = (path, options) => {
    opens++;
    const prefix = options.append ? (files.get(path) ?? new Blob()) : new Blob();
    return Promise.resolve({
      get size() {
        return prefix.size + parts.length;
      },
      write(bytes) {
        parts.push(bytes.slice());
        return Promise.resolve();
      },
      truncate: () => Promise.resolve(),
      close: () => Promise.resolve(),
      flush() {
        files.set(path, new Blob([prefix, ...parts]));
        return Promise.resolve();
      },
    });
  };
  const { port1, port2 } = new MessageChannel(),
    stop = serveFsOverPort(vfs, port1),
    fs = portFs(port2);
  try {
    const f = await fs.create("/stream");
    for (let i = 0; i < 128; i++) await f.write(i, Uint8Array.of(i));
    await stop();
    expect(opens).toBe(1);
    expect(parts.map((p) => p.length)).toEqual(Array<number>(128).fill(1));
    expect(files.get("/stream")?.size).toBe(128);
  } finally {
    port2.close();
  }
});

test("independent paths progress while a stat stalls; stopping rejects pending calls and saves dirty handles", async () => {
  const { vfs, files, code } = fixture();
  const stat = vfs.stat.bind(vfs);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vfs.stat = async (path) => {
    if (path === "/slow") await gate;
    return stat(path);
  };
  const { port1, port2 } = new MessageChannel(),
    stop = serveFsOverPort(vfs, port1),
    fs = portFs(port2);
  try {
    const slow = fs.getattr("/slow").catch(code);
    const f = await fs.create("/other");
    await f.write(0, Uint8Array.of(42));
    const stopping = stop();
    expect(await slow).toBe("EIO");
    await stopping;
    expect(files.get("/other")?.size).toBe(1);
    expect(await fs.getattr("/note").catch(code)).toBe("EIO");
  } finally {
    release();
    port2.close();
  }
}, 5000);

test("loss of the peer rejects an outstanding worker operation", async () => {
  const { code } = fixture(),
    { port1, port2 } = new MessageChannel(),
    fs = portFs(port2);
  port1.onmessage = () => {
    port1.close();
  };
  try {
    expect(await fs.getattr("/pending").catch(code)).toBe("EIO");
  } finally {
    fs.close();
  }
}, 1500);
test("renaming an open file orders queued writes and unlink detaches its handle", async () => {
  const { vfs, blob, files } = fixture(),
    { port1, port2 } = new MessageChannel(),
    fs = portFs(port2),
    stop = serveFsOverPort(vfs, port1);
  try {
    const f = await fs.create("/a");
    await Promise.all([
      f.write(0, Uint8Array.of(1)),
      fs.rename("/a", "/b"),
      f.write(1, Uint8Array.of(2)),
      f.fsync(),
    ]);
    expect([...new Uint8Array(await blob("/b").arrayBuffer())]).toEqual([1, 2]);
    await Promise.all([fs.remove("/b", false), f.write(0, Uint8Array.of(3)), f.close()]);
    expect(files.has("/b")).toBe(false);
  } finally {
    await stop();
    fs.close();
  }
});

test("an alias is resolved by the guest without reading its target on the host", async () => {
  const { vfs, code } = fixture();
  let reads = 0;
  vfs.stat = (path) => {
    if (path === "/link")
      return Promise.resolve({ path, name: "link", type: "alias", target: "/Linux" });
    if (path === "/Desktop/doc-link")
      return Promise.resolve({
        path,
        name: "doc-link",
        type: "alias",
        target: "/Home/Documents/a.txt",
      });
    if (path === "/note") return Promise.resolve({ path, name: "note", type: "file", size: 5 });
    return Promise.resolve(null);
  };
  vfs.readBlob = () => {
    reads++;
    return Promise.resolve(new Blob());
  };
  const { port1, port2 } = new MessageChannel(),
    fs = portFs(port2),
    stop = serveFsOverPort(vfs, port1);
  try {
    expect(await fs.readlink("/link")).toBe("Linux");
    expect(await fs.readlink("/Desktop/doc-link")).toBe("../Home/Documents/a.txt");
    expect((await fs.getattr("/Desktop/doc-link")).mode).toBe(0o777);
    expect((await fs.getattr("/Desktop/doc-link")).size).toBe("../Home/Documents/a.txt".length);
    expect(await fs.readlink("/note").catch(code)).toBe("EINVAL");
    expect(
      await fs
        .open("/link", { read: true, write: false, append: false, truncate: false })
        .catch(code),
    ).toBe("ELOOP");
    expect(await fs.getattr("/Linux").catch(code)).toBe("ENOENT");
    expect(reads).toBe(0);
  } finally {
    await stop();
    fs.close();
  }
});

test("mkdir, remove, EEXIST, ENOTDIR, EISDIR, ENOTEMPTY, truncate, append, caps, and setattr", async () => {
  const dirs = new Set<string>(["/"]);
  const files = new Map<string, Blob>([["/note", new Blob(["hello"])]]);
  const code = (error: unknown) =>
    error instanceof Error && "code" in error ? error.code : undefined;
  const vfs: NinePVfs = {
    stat(path) {
      if (dirs.has(path))
        return Promise.resolve({ path, name: path.split("/").pop() || "/", type: "folder" });
      const b = files.get(path);
      if (b)
        return Promise.resolve({
          path,
          name: path.split("/").pop() ?? "",
          type: "file",
          size: b.size,
        });
      return Promise.resolve(null);
    },
    list(path) {
      const prefix = path === "/" ? "/" : path + "/";
      const out = [];
      for (const d of dirs) {
        if (d === "/" || !d.startsWith(prefix)) continue;
        const rest = d.slice(prefix.length);
        if (!rest.includes("/")) out.push({ path: d, name: rest, type: "folder" });
      }
      for (const [p, b] of files) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        if (!rest.includes("/")) out.push({ path: p, name: rest, type: "file", size: b.size });
      }
      return Promise.resolve(out);
    },
    readBlob: (path) => Promise.resolve(files.get(path) ?? new Blob()),
    write: (path, rec) => {
      files.set(path, rec.blob ?? new Blob());
      return Promise.resolve();
    },
    move: (src, dst) => {
      const b = files.get(src);
      if (b) {
        files.set(dst, b);
        files.delete(src);
      }
      return Promise.resolve();
    },
    mkdir: (path) => {
      dirs.add(path);
      return Promise.resolve();
    },
    remove: (path) => {
      dirs.delete(path);
      files.delete(path);
      return Promise.resolve();
    },
  };
  const { port1, port2 } = new MessageChannel();
  const stop = serveFsOverPort(vfs, port1, ["/Linux"], (p) => p !== "/readonly");
  const fs = portFs(port2);
  try {
    // Default modes: file 0o644, dir 0o755
    expect((await fs.getattr("/note")).mode).toBe(0o644);
    expect((await fs.getattr("/")).mode).toBe(0o755);

    // mkdir & EEXIST & ENOTDIR & EISDIR & ENOTEMPTY
    await fs.mkdir("/sub");
    expect(await fs.mkdir("/sub").catch(code)).toBe("EEXIST");
    expect(await fs.create("/note").catch(code)).toBe("EEXIST");
    expect(await fs.readdir("/note").catch(code)).toBe("ENOTDIR");
    expect(
      await fs
        .open("/sub", { read: true, write: false, append: false, truncate: false })
        .catch(code),
    ).toBe("EISDIR");
    expect(await fs.remove("/note", true).catch(code)).toBe("ENOTDIR");
    expect(await fs.remove("/sub", false).catch(code)).toBe("EISDIR");
    const nested = await fs.create("/sub/a");
    await nested.write(0, new TextEncoder().encode("x"));
    await nested.close();
    expect(await fs.remove("/sub", true).catch(code)).toBe("ENOTEMPTY");
    await fs.remove("/sub/a", false);
    await fs.remove("/sub", true);
    expect(await fs.getattr("/sub").catch(code)).toBe("ENOENT");

    // Truncate shrink + zero-fill grow + EROFS on read-only handle & read-only path
    const ro = await fs.open("/note", { read: true, write: false, append: false, truncate: false });
    expect(await ro.setattr({ size: 2 }).catch(code)).toBe("EROFS");
    await ro.close();
    expect(
      await fs
        .open("/note", { read: true, write: false, append: false, truncate: true })
        .catch(code),
    ).toBe("EROFS");
    const noteBytes = async () => {
      const b = files.get("/note");
      if (!b) throw new Error("expected /note");
      return [...new Uint8Array(await b.arrayBuffer())];
    };
    await fs.setattr("/note", { size: 2 });
    expect(await files.get("/note")?.text()).toBe("he");
    await fs.setattr("/note", { size: 5 });
    expect(await noteBytes()).toEqual([104, 101, 0, 0, 0]);

    // Append mode always writes at end regardless of offset
    const app = await fs.open("/note", { read: true, write: true, append: true, truncate: false });
    await app.write(0, new TextEncoder().encode("!"));
    expect((await app.getattr()).size).toBe(6);
    await app.close();
    expect(await noteBytes()).toEqual([104, 101, 0, 0, 0, 33]);

    // setattr mode / uid / gid / mtimeMs preserved across getattr & rename, rejected on EROFS
    await fs.setattr("/note", { mode: 0o750, uid: 1000, gid: 1000, mtimeMs: 1_700_000_000_000 });
    expect(await fs.getattr("/note")).toMatchObject({
      mode: 0o750,
      uid: 1000,
      gid: 1000,
      mtimeMs: 1_700_000_000_000,
    });
    await fs.rename("/note", "/moved");
    expect(await fs.getattr("/moved")).toMatchObject({ mode: 0o750, uid: 1000, gid: 1000 });
    files.set("/readonly", new Blob(["ro"]));
    expect(await fs.setattr("/readonly", { mode: 0o777 }).catch(code)).toBe("EROFS");

    // Caps: negative / non-integer offsets fail EIO; >1 MiB reads/writes are capped to 1 MiB
    const fh = await fs.open("/moved", { read: true, write: true, append: false, truncate: false });
    expect(await fh.read(-1, 4).catch(code)).toBe("EIO");
    expect(await fh.read(0.5, 4).catch(code)).toBe("EIO");
    expect(await fh.write(-1, Uint8Array.of(1)).catch(code)).toBe("EIO");
    const big = new Uint8Array(1024 * 1024 + 10);
    expect(await fh.write(0, big)).toBe(1024 * 1024);
    await fh.close();
  } finally {
    await stop();
    fs.close();
  }
});

test("interleaved read and append reuses the openWrite writer without reopening", async () => {
  const { vfs, files } = fixture();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let opens = 0;
  let closes = 0;
  vfs.openWrite = (path, options) => {
    opens++;
    const prefix = options.append ? (files.get(path) ?? new Blob()) : new Blob();
    let written = 0;
    return Promise.resolve({
      get size() {
        return prefix.size + written;
      },
      write(bytes) {
        parts.push(bytes.slice());
        written += bytes.byteLength;
        return Promise.resolve();
      },
      truncate: () => Promise.resolve(),
      close: () => {
        closes++;
        return Promise.resolve();
      },
      flush() {
        files.set(path, new Blob([prefix, ...parts]));
        return Promise.resolve();
      },
    });
  };
  const { port1, port2 } = new MessageChannel();
  const stop = serveFsOverPort(vfs, port1);
  const fs = portFs(port2);
  try {
    const f = await fs.create("/log");
    await f.write(0, new TextEncoder().encode("one\n"));
    expect(new TextDecoder().decode(await f.read(0, 10))).toBe("one\n");
    await f.write(4, new TextEncoder().encode("two\n"));
    expect(new TextDecoder().decode(await f.read(0, 10))).toBe("one\ntwo\n");
    expect(opens).toBe(1);
    expect(closes).toBe(0);
    await f.close();
    expect(opens).toBe(1);
    expect(closes).toBe(1);
  } finally {
    await stop();
    fs.close();
  }
});

test("yore-fs debug flag is cached once at serveFsOverPort startup, not read per request", async () => {
  const backing = new Map<string, string>();
  const getItem = mock((key: string) => backing.get(key) ?? null);
  const unbind = bindTestStorage({
    getItem,
    setItem(key: string, value: string) {
      backing.set(key, value);
    },
    removeItem(key: string) {
      backing.delete(key);
    },
  });
  const { vfs } = fixture();
  const { port1, port2 } = new MessageChannel();
  const stop = serveFsOverPort(vfs, port1);
  const fs = portFs(port2);
  try {
    const callsAfterStart = getItem.mock.calls.length;
    await fs.getattr("/note");
    await fs.readdir("/");
    await fs.getattr("/note");
    expect(getItem.mock.calls.length).toBe(callsAfterStart);
  } finally {
    await stop();
    fs.close();
    unbind();
  }
});

test("a file written through is not read back, and one that is lost is told and let go", async () => {
  const { files, vfs, blob, code } = fixture();
  const readBlob = vfs.readBlob.bind(vfs);
  let reads = 0;
  vfs.readBlob = (path) => {
    reads++;
    return readBlob(path);
  };
  const enc = new TextEncoder();
  let fails: "" | "open" | "write" | "close" | "flush" = "";
  // As a file elsewhere: it is at its place once it is closed.
  vfs.openWrite = (path, options) => {
    if (fails === "open") return Promise.reject(Object.assign(new Error(), { code: "EACCES" }));
    let kept = options.append ? (files.get(path) ?? new Blob()) : new Blob();
    let over = false;
    const act = (what: typeof fails) => {
      if (fails === what) over = true;
      return over ? Promise.reject(Object.assign(new Error(), { code: "ENOSPC" })) : null;
    };
    return Promise.resolve({
      get size() {
        return kept.size;
      },
      get over() {
        return over;
      },
      write(bytes: Uint8Array<ArrayBuffer>) {
        const failure = act("write");
        if (failure) return failure;
        kept = new Blob([kept, bytes.slice()]);
        return Promise.resolve();
      },
      truncate: () => Promise.resolve(),
      flush: () => act("flush") ?? Promise.resolve(),
      close() {
        const failure = act("close");
        if (!failure) files.set(path, kept);
        return failure ?? Promise.resolve();
      },
    });
  };
  const { port1, port2 } = new MessageChannel();
  const stop = serveFsOverPort(vfs, port1);
  const fs = portFs(port2);
  const how = { read: true, write: true, append: false, truncate: false };
  const text = async (file: { read(at: number, count: number): unknown }) =>
    new TextDecoder().decode((await file.read(0, 100)) as Uint8Array);
  try {
    const made = await fs.create("/a");
    await made.write(0, enc.encode("one "));
    await made.write(4, enc.encode("two"));
    await made.close();
    expect(await blob("/a").text()).toBe("one two");
    expect(reads).toBe(0);
    // Read while it is open, and after it is removed.
    const open = await fs.create("/b");
    await open.write(0, enc.encode("some"));
    expect(await text(open)).toBe("some");
    await open.write(4, enc.encode(" more"));
    await fs.remove("/b", false);
    expect(await text(open)).toBe("some more");
    await open.close();
    expect(files.has("/b")).toBe(false);
    // An open that is to empty a file, and cannot, says so.
    fails = "open";
    expect(await fs.open("/a", { ...how, truncate: true }).catch(code)).toBe("EACCES");
    expect(await blob("/a").text()).toBe("one two");
    // Nor is it emptied for another program that has it open, whether that one
    // only reads it or has written something that is not kept yet.
    for (const write of [false, true]) {
      fails = "";
      const other = await fs.open("/a", { ...how, write });
      if (write) await other.write(0, enc.encode("One"));
      const now = write ? "One two" : "one two";
      fails = "open";
      expect(await fs.open("/a", { ...how, truncate: true }).catch(code)).toBe("EACCES");
      fails = "";
      expect(await text(other)).toBe(now);
      await other.close();
      expect(await blob("/a").text()).toBe(now);
    }
    await fs.setattr("/a", { size: 0 });
    const back = await fs.open("/a", how);
    await back.write(0, enc.encode("one two"));
    await back.close();
    // A write that failed: the next one to open the file gets what is there.
    fails = "write";
    const lost = await fs.open("/a", { ...how, truncate: true });
    expect(await lost.write(0, enc.encode("new")).catch(code)).toBe("ENOSPC");
    fails = "";
    expect(await lost.write(0, enc.encode("new")).catch(code)).toBe("EIO");
    expect(await Promise.resolve(lost.read(0, 1)).catch(code)).toBe("EIO");
    const again = await fs.open("/a", how);
    expect(await text(again)).toBe("one two");
    await again.close();
    await lost.close();
    // So with one that is lost at its close.
    const late = await fs.open("/a", { ...how, truncate: true });
    await late.write(0, enc.encode("newer"));
    fails = "close";
    expect(await Promise.resolve(late.close()).catch(code)).toBe("ENOSPC");
    fails = "";
    expect(await Promise.resolve(fs.getattr("/a"))).toMatchObject({ size: 7 });
    await fs.remove("/a", false);
    expect(files.has("/a")).toBe(false);
  } finally {
    await stop();
  }
});

test("a file too large to be held in memory is changed where it is", async () => {
  const { vfs, code } = fixture();
  const files = new Map([["/big", "0123456789"]]);
  const disk = diskOf(files);
  vfs.stat = (path) =>
    Promise.resolve(
      files.has(path) ? { path, name: "big", type: "file", size: files.get(path)?.length } : null,
    );
  vfs.readBlob = (path) => Promise.resolve(diskBlob(files.get(path) ?? ""));
  vfs.write = () => {
    throw new Error("written whole");
  };
  vfs.openWrite = disk.openWrite;
  const { port1, port2 } = new MessageChannel();
  const stop = serveFsOverPort(vfs, port1);
  const fs = portFs(port2);
  const enc = new TextEncoder();
  try {
    const f = await fs.open("/big", { read: true, write: true, append: false, truncate: false });
    await f.write(2, enc.encode("XY"));
    expect(files.get("/big")).toBe("01XY456789");
    expect(new TextDecoder().decode(await f.read(1, 4))).toBe("1XY4");
    await f.write(10, enc.encode("!"));
    await f.setattr({ size: 12 });
    await f.setattr({ size: 5 });
    await f.write(0, enc.encode("ab"));
    expect(new TextDecoder().decode(await f.read(0, 100))).toBe("abXY4");
    disk.fail(Object.assign(new Error("full"), { code: "ENOSPC" }));
    expect(await Promise.resolve(f.write(1, enc.encode("c"))).catch(code)).toBe("ENOSPC");
    // Its fsync waits for the disk, hears what goes wrong there, and may ask again.
    expect(await Promise.resolve(f.fsync()).catch(code)).toBe("ENOSPC");
    disk.fail(null);
    expect(disk.done).not.toContain("sync");
    await f.fsync();
    expect(disk.done.filter((what) => what === "sync")).toHaveLength(1);
    await f.fsync(); // nothing was written since
    expect(disk.done.filter((what) => what === "sync")).toHaveLength(1);
    await f.close();
    expect(files.get("/big")).toBe("abXY4");
    expect(disk.done.filter((what) => what === "open")).toHaveLength(1);
    expect(disk.done.at(-1)).toBe("close");
  } finally {
    await stop();
    port2.close();
  }
});
