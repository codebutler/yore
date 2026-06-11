// @ts-nocheck
// Tests for the real NAR decompressors (Phase E/N2). Headless (bun): imports the
// vendored liblzma-wasm (vendor/xz-decompress/) — which runs fine under bun — and
// decompresses a committed `xz -9` fixture, asserting it round-trips to the NAR.
import { test, expect, describe } from "bun:test";
import { xzDecompress, decompressors } from "./nix-decompress.js";
import { encodeNar, filesToNode, decodeNar } from "./nar.js";

const str = (u8) => new TextDecoder().decode(u8);

// The exact NAR the fixture below was built from (deterministic — encodeNar
// sorts dir entries), so the test reconstructs the expected bytes rather than
// committing a second copy. Keep in sync with scripts that regenerate FIX_XZ_B64.
function fixtureNar() {
  return encodeNar(
    filesToNode(
      {
        "bin/hello": new TextEncoder().encode("cbfixture wasm-ish payload AAAAAAAAAA"),
        "share/readme": new TextEncoder().encode("a nar fixture for the xz decompressor test\n"),
      },
      (p) => p.startsWith("bin/"),
    ),
  );
}

// `xz -9` of fixtureNar() (268 bytes), base64. Regenerate: build the NAR, pipe
// through `xz -9`, `base64 -w0`.
const FIX_XZ_B64 =
  "/Td6WFoAAATm1rRGAgAhARwAAAAQz1jM4AOXAMxdAAaANh/vps6/droaek8r6qRTJO2hIwRx/1u/l2m68ym+JXpxK+m02g1+mo+dXiRt4hQG2Q3fBgNl2mCa65AB1oHhhoJhXSCoEx5SSquQrcgp3cXSJkfotzl3zF/Nw52CaCByD0+cPmvvaUX5Rr9DEQWinPq36V/5Wetdx0pyqK5Yi8xZ8RCU/FqMsQGfaIYSjzktGfqhssPgJq2Lo/68A93jmbrxomoj6BJ9+dsJI4Fn/vlDU+WsaAk6trtTTZHAr8wU7ShAvwbt3NJFsAC1w+AAt09plQAB6AGYBwAATLuZebHEZ/sCAAAAAARZWg==";

const xzBytes = () => Uint8Array.from(atob(FIX_XZ_B64), (c) => c.charCodeAt(0));

describe("nix-decompress (real liblzma-wasm)", () => {
  test("xzDecompress round-trips an `xz -9` fixture back to the NAR", async () => {
    const out = await xzDecompress(xzBytes());
    expect(out).toEqual(fixtureNar());
  });

  test("the decompressed NAR decodes to the expected file tree", async () => {
    const node = decodeNar(await xzDecompress(xzBytes()));
    expect(node.type).toBe("directory");
    expect(str(node.entries.bin.entries.hello.contents)).toBe(
      "cbfixture wasm-ish payload AAAAAAAAAA",
    );
    expect(node.entries.bin.entries.hello.executable).toBe(true);
    expect(str(node.entries.share.entries.readme.contents)).toBe(
      "a nar fixture for the xz decompressor test\n",
    );
  });

  test("the decompressor table exposes none + xz", () => {
    expect(typeof decompressors.none).toBe("function");
    expect(typeof decompressors.xz).toBe("function");
  });
});
