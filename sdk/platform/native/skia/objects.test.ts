import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("the shared native Skia object graph has no Bun FFI loader", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "objects.ts")],
    target: "browser",
    write: false,
    metafile: true,
  });
  expect(result.logs).toEqual([]);
  expect(result.success).toBe(true);
  expect(Object.keys(result.metafile.inputs)).not.toContain("sdk/platform/native/skia/ffi.ts");
}, 30000);
