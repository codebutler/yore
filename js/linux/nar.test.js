// @ts-nocheck
// Tests for the NAR (Nix Archive) codec (Phase E/N2). Headless (bun): pure logic.
import { test, expect, describe } from "bun:test";
import { encodeNar, decodeNar, filesToNode, nodeToFiles } from "./nar.js";

const b = (s) => new TextEncoder().encode(s);
const str = (u8) => new TextDecoder().decode(u8);

describe("nar (encode/decode)", () => {
  test("a single regular file round-trips, with the spec's exact byte length", () => {
    const node = { type: "regular", executable: false, contents: b("hi") };
    const nar = encodeNar(node);
    // Hand-computed from the spec: str() = 8-byte len + bytes + NUL pad to 8.
    //   "nix-archive-1"(24) ( (16) "type"(16) "regular"(16) "contents"(16) "hi"(16) )(16)
    expect(nar.length).toBe(24 + 16 * 6);
    expect(str(nar.subarray(8, 21))).toBe("nix-archive-1");
    const back = decodeNar(nar);
    expect(back.type).toBe("regular");
    expect(back.executable).toBe(false);
    expect(str(back.contents)).toBe("hi");
  });

  test("executable + empty + nested directories round-trip exactly", () => {
    const tree = {
      type: "directory",
      entries: {
        bin: {
          type: "directory",
          entries: { prog: { type: "regular", executable: true, contents: b("\0asm...") } },
        },
        empty: { type: "regular", executable: false, contents: new Uint8Array(0) },
        share: {
          type: "directory",
          entries: { "d.txt": { type: "regular", executable: false, contents: b("data") } },
        },
      },
    };
    const back = decodeNar(encodeNar(tree));
    expect(back).toEqual(tree);
    expect(back.entries.bin.entries.prog.executable).toBe(true);
    expect(back.entries.empty.contents.length).toBe(0);
  });

  test("symlink nodes round-trip", () => {
    const tree = {
      type: "directory",
      entries: { link: { type: "symlink", target: "/nix/store/abc-foo" } },
    };
    expect(decodeNar(encodeNar(tree))).toEqual(tree);
  });

  test("directory entries are emitted sorted — insertion order doesn't change the bytes", () => {
    const mk = (names) => ({
      type: "directory",
      entries: Object.fromEntries(names.map((n) => [n, { type: "regular", contents: b(n) }])),
    });
    const a = encodeNar(mk(["a", "b", "c"]));
    const z = encodeNar(mk(["c", "a", "b"]));
    expect(a).toEqual(z); // reproducible regardless of key order
  });

  test("filesToNode / nodeToFiles bridge the flat store map", () => {
    const files = { "bin/cbhello": b("PROG"), "share/x": b("X") };
    const node = filesToNode(files, (p) => p.startsWith("bin/"));
    expect(node.entries.bin.entries.cbhello.executable).toBe(true);
    expect(node.entries.share.entries.x.executable).toBe(false);
    // Flatten the decoded NAR back to the same map.
    const flat = nodeToFiles(decodeNar(encodeNar(node)));
    expect(Object.keys(flat).sort()).toEqual(["bin/cbhello", "share/x"]);
    expect(str(flat["bin/cbhello"])).toBe("PROG");
  });

  test("decode rejects a corrupt header", () => {
    const nar = encodeNar({ type: "regular", contents: b("x") });
    nar[8] = "X".charCodeAt(0); // smash the magic
    expect(() => decodeNar(nar)).toThrow();
  });
});
