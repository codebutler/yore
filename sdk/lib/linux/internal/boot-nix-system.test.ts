import { expect, test } from "bun:test";
import { bootNixSystem } from "../../../../vendor/linux-wasm/runtime/boot-nix-system.ts";

test("bytes-mode without squashfs does not construct a URL from a null base", async () => {
  let captured: { squashfs?: ArrayBuffer; nixCache?: unknown } | undefined;
  await bootNixSystem({
    vmlinux: new Uint8Array([1, 2, 3]),
    initramfs: new Uint8Array([4, 5, 6]),
    nixCacheBaseUrl: "https://example.test/nix-cache",
    vfs: {},
    _bootLinux: async (opts: { squashfs?: ArrayBuffer; nixCache?: unknown }) => {
      captured = opts;
      return { kill() {} };
    },
  });
  expect(captured?.squashfs).toBeUndefined();
  expect(captured?.nixCache).toBeDefined();
});
