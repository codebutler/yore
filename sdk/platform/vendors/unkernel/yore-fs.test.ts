import { expect, test } from "bun:test";
import { portFs, serveFsOverPort } from "./yore-fs.ts";
import type { NinePVfs } from "../../../../vendor/linux-wasm/runtime/ninep/server.ts";

test("Yore files over a transferred port", async () => {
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
    stop();
    port2.close();
  }
});
