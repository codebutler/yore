import { required as strictFixture } from "../../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
test("the static worker surface host contains native drawing and no browser realization", async () => {
  const result = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./drawing-surface-host.ts", import.meta.url))],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(result.logs).toEqual([]);
  const files = Object.keys(strictFixture(result.metafile, "expected result.metafile").inputs);
  expect(files).toContain("sdk/platform/native/skia/objects.ts");
  expect(files).toContain("sdk/platform/drawing/skia-surface.ts");
  expect(files).toContain("sdk/platform/drawing/command-surface.ts");
  expect(files).toContain("sdk/platform/drawing/queued-surface-host.ts");
  for (const file of files) {
    expect(file).not.toMatch(/vendor\/canvaskit\//);
    expect(file).not.toBe("sdk/platform/drawing/canvaskit-surface.ts");
    expect(file).not.toBe("sdk/platform/drawing/surface-host.ts");
    expect(file).not.toBe("sdk/platform/worker-frame-publisher.ts");
    expect(file).not.toBe("sdk/platform/native/skia/ffi.ts");
  }
});
