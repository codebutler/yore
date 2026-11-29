import { required as requireFixture } from "../../../../std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { loadViu } from "./coreutils.ts";
import { runWasi } from "./host.ts";
import { MemVfs } from "./sync-vfs.ts";

let pkg: Awaited<ReturnType<typeof loadViu>>;
beforeAll(async () => {
  pkg = await loadViu();
});

// A real uncompressed BMP, with enough pixels to exercise Kitty chunking.
function bmp(width = 32, height = 32) {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const bytes = new Uint8Array(54 + stride * height);
  const v = new DataView(bytes.buffer);
  bytes.set([66, 77]);
  v.setUint32(2, bytes.length, true);
  v.setUint32(10, 54, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, width, true);
  v.setInt32(22, height, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 24, true);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      bytes.set([0, 0, 255], 54 + y * stride + x * 3);
    }
  return bytes;
}
function run(
  args: string[],
  image = bmp(),
  env: Record<string, string> = {},
  stdin = new Uint8Array(0),
) {
  const mem = MemVfs.from({ Home: {} });
  mem.write("/Home/image.bmp", 0, image);
  let out = "",
    err = "";
  const decoder = new TextDecoder();
  const code = runWasi({
    module: pkg.module,
    argv: ["viu", ...args],
    env: { TERM_PROGRAM: "Yore", TERM: "xterm-kitty", COLUMNS: "80", LINES: "24", ...env },
    cwd: "/Home",
    syncVfs: mem,
    stdin,
    onStdout: (b) => {
      out += decoder.decode(b);
    },
    onStderr: (b) => {
      err += decoder.decode(b);
    },
  });
  return { code, out, err };
}
describe("real viu WASI image viewer", () => {
  test("loads a standalone WASI package and reports upstream version", () => {
    expect(pkg.applets).toEqual(["viu"]);
    expect(pkg.multicall).toBe(false);
    expect(
      WebAssembly.Module.imports(pkg.module).every((i) => i.module === "wasi_snapshot_preview1"),
    ).toBe(true);
    expect(run(["--version"]).out).toContain("viu 1.6.1");
  });
  test("streams decoded pixels in Kitty chunks with a final terminator", () => {
    const r = run(["-w", "12", "image.bmp"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    // Kitty framing is intentionally matched byte-for-byte.
    // oxlint-disable-next-line no-control-regex
    const chunks = [...r.out.matchAll(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g)];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0][1]).toContain("t=d,q=2");
    expect(chunks[0][1]).toContain("c=12");
    expect(
      requireFixture(chunks.at(-1), "viu-wasi.test.ts:76: expected chunks.at(-1)")[1],
    ).toContain("m=0");
    const rgba = Buffer.from(chunks.map((c) => c[2]).join(""), "base64");
    expect(rgba.length).toBe(32 * 32 * 4);
    expect([...rgba.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
  });
  test("finalizes small images in the first chunk", () => {
    const r = run(["image.bmp"], bmp(1, 1));
    expect(r.code).toBe(0);
    expect(r.out).toContain("m=0;");
    expect(r.out).not.toContain("m=1;");
  });
  test("accepts image bytes from stdin", () => {
    const r = run(["-"], bmp(), {}, bmp());
    expect(r.code).toBe(0);
    expect(r.out).toContain("\x1b_Gf=32");
  });
  test("decodes PNG and a static GIF through upstream image codecs", () => {
    const png = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwgbGIA0EDD8BwBC1Ah5anaOXwAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const gif = new Uint8Array(
      Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
    );
    for (const bytes of [png, gif]) {
      const r = run(["-s", "-"], bmp(), {}, bytes);
      expect(r.code).toBe(0);
      expect(r.err).toBe("");
      expect(r.out).toContain("m=0;");
    }
  });
  test("uses blocks explicitly and on terminals without Kitty", () => {
    for (const r of [
      run(["-b", "-w", "4", "image.bmp"]),
      run(["-w", "4", "image.bmp"], bmp(), { TERM: "xterm-256color" }),
    ]) {
      expect(r.code).toBe(0);
      expect(r.out).not.toContain("\x1b_G");
      expect(r.out).toMatch(/[▀▄]/);
    }
  });
  test("honors terminal dimensions and reports missing or invalid files", () => {
    expect(run(["image.bmp"], bmp(), { COLUMNS: "10", LINES: "8" }).out).toContain("c=10");
    expect(run(["missing.png"]).code).toBe(1);
    expect(run(["image.bmp"], new Uint8Array([1, 2, 3])).code).toBe(1);
  });
});
