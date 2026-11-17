import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;

if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/matrix-wallpaper-gpu.test.ts:12");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.yorenet.autoConnect", "0");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/matrix-wallpaper-gpu.test.ts:18"),
    profile,
    bootUser: "Matrix",
  });
  try {
    await desktop.ready;
    const { setWallpaper } = await import("../../shell/desktop/wallpaper.ts");
    const { currentVisualId } = await import("../../sdk/system/apps.ts");
    const before = PNG.sync.read(Buffer.from(desktop.renderer.screenshot()));
    await setWallpaper("matrix");
    await Bun.sleep(750);
    assert.equal(currentVisualId(), "matrix");
    const after = PNG.sync.read(Buffer.from(desktop.renderer.screenshot()));
    assert.equal(after.width, before.width);
    assert.equal(after.height, before.height);
    if (process.env.YORE_NATIVE_MATRIX_SCREENSHOT)
      await Bun.write(process.env.YORE_NATIVE_MATRIX_SCREENSHOT, desktop.renderer.screenshot());
    // The upper-left desktop has only a pale blueprint grid. Count distinctly
    // dark-blue glyph ink, not any changed background or animated UI pixel.
    // The same crop of the pre-Matrix frame is our negative baseline.
    function glyphInk(frame: PNG): number {
      let pixels = 0;
      for (let y = 0; y < frame.height / 3; y++)
        for (let x = 0; x < frame.width / 2; x++) {
          const i = (y * frame.width + x) * 4;
          const r = required(frame.data[i], "scripts/native/matrix-wallpaper-gpu.test.ts:40");
          const g = required(frame.data[i + 1], "scripts/native/matrix-wallpaper-gpu.test.ts:41");
          const b = required(frame.data[i + 2], "scripts/native/matrix-wallpaper-gpu.test.ts:42");
          if (r < 120 && g > r && b > r + 15) pixels++;
        }
      return pixels;
    }
    const inkBefore = glyphInk(before);
    const inkAfter = glyphInk(after);
    assert.ok(
      inkAfter - inkBefore > 100,
      `Matrix ink: ${String(inkBefore)} before, ${String(inkAfter)} after`,
    );
    await setWallpaper(null);
    assert.notEqual(currentVisualId(), "matrix");
  } finally {
    await desktop.dispose();
    await desktop.closed;
    assert.equal(desktop.renderer.native.resources, 0);
  }
  console.log("MATRIX_CLOSED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native Matrix wallpaper paints stroke glyphs and retires with its session",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-matrix-gpu-"));
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "child", profile], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exit, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
        expect(output).toContain("MATRIX_CLOSED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    30_000,
  );
}
