import { expect, test } from "bun:test";
import { portFs, serveFsOverPort } from "./yore-fs.ts";
import type { NinePVfs } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";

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
  vfs.stat = (path) => Promise.resolve({ path, name: "link", type: "alias", target: "/Linux" });
  vfs.readBlob = () => {
    reads++;
    return Promise.resolve(new Blob());
  };
  const { port1, port2 } = new MessageChannel(),
    fs = portFs(port2),
    stop = serveFsOverPort(vfs, port1);
  try {
    expect(await fs.readlink("/link")).toBe("/Linux");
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
