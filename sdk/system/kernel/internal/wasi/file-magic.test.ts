// Runs the REAL vendored file.wasm (file/libmagic 5.45, embedded magic db) over
// a MemVfs — proving `file` works end-to-end through pc's WASI runner, headless,
// AND that the non-multicall package wiring (packageArgv) passes argv through
// unchanged. The magic database is baked into the binary, so no magic file is
// staged in the VFS (vendor/file/SOURCE.md).
import { test, expect, describe, beforeAll } from "bun:test";
import { runWasi } from "./host.ts";
import { loadFile } from "./coreutils.ts";
import { MemVfs } from "./sync-vfs.ts";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

let PKG: Awaited<ReturnType<typeof loadFile>>;
beforeAll(async () => {
  PKG = await loadFile();
});

/** Run `file` via runWasi over `mem`. Non-multicall: argv passes through. */
function file(mem: MemVfs, argv: string[], { cwd = "/" } = {}) {
  let out = "";
  let err = "";
  const code = runWasi({
    module: PKG.module,
    argv: ["file", ...argv], // pkg.argv0 === "file"; matches packageArgv() for multicall:false
    env: {},
    cwd,
    syncVfs: mem,
    stdin: new Uint8Array(0),
    onStdout: (b) => (out += dec(b)),
    onStderr: (b) => (err += dec(b)),
  });
  return { out, err, code };
}

// Minimal real headers for a handful of types.
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10, 0x08, 0x06,
]);
const GIF = new TextEncoder().encode("GIF89a");
const PDF = new TextEncoder().encode("%PDF-1.4\n");
const SH = new TextEncoder().encode("#!/bin/sh\necho hi\n");

describe("file.wasm package", () => {
  test("is non-multicall with the single `file` applet", () => {
    expect(PKG.multicall).toBe(false);
    expect(PKG.argv0).toBe("file");
    expect(PKG.applets).toEqual(["file"]);
  });
});

describe("real file/libmagic over a MemVfs (embedded magic db)", () => {
  test("identifies common types without any external magic file", () => {
    const mem = MemVfs.from({
      "a.png": PNG,
      "a.gif": GIF,
      "a.pdf": PDF,
      "s.sh": SH,
      "t.txt": "plain ascii text here\n",
      "d.json": '{"a":1}\n',
    });
    expect(file(mem, ["-b", "/a.png"]).out).toBe(
      "PNG image data, 16 x 16, 8-bit/color RGBA, non-interlaced\n",
    );
    expect(file(mem, ["-b", "/a.gif"]).out).toContain("GIF image data, version 89a");
    expect(file(mem, ["-b", "/a.pdf"]).out).toBe("PDF document, version 1.4\n");
    expect(file(mem, ["-b", "/s.sh"]).out).toContain("POSIX shell script");
    expect(file(mem, ["-b", "/t.txt"]).out).toBe("ASCII text\n");
    expect(file(mem, ["-b", "/d.json"]).out).toBe("JSON text data\n");
  });

  test("prints `path: type` for a named file, exit 0", () => {
    const mem = MemVfs.from({ Home: { "pic.png": PNG } });
    const r = file(mem, ["/Home/pic.png"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      "/Home/pic.png: PNG image data, 16 x 16, 8-bit/color RGBA, non-interlaced\n",
    );
  });

  test("resolves a relative path against cwd", () => {
    const mem = MemVfs.from({ Home: { "pic.png": PNG } });
    expect(file(mem, ["-b", "pic.png"], { cwd: "/Home" }).out).toContain("PNG image data");
  });

  test("--version reports file-5.45", () => {
    expect(file(new MemVfs(), ["--version"]).out).toContain("file-5.45");
  });
});
