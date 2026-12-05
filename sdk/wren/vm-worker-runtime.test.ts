import { required as strictFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("the shared Wren worker runtime leaves drawing realization to its entry", async () => {
  const result = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./vm-worker-runtime.ts", import.meta.url))],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(result.logs).toEqual([]);
  const files = Object.keys(strictFixture(result.metafile, "expected result.metafile").inputs);
  expect(files).toContain("sdk/wren/main.ts");
  expect(files).toContain("sdk/wren/generated/local.ts");
  for (const file of files) {
    expect(file).not.toMatch(/vendor\/canvaskit\//);
    expect(file).not.toBe("sdk/platform/drawing/canvaskit-surface.ts");
    expect(file).not.toBe("sdk/platform/drawing/surface-host.ts");
    expect(file).not.toBe("sdk/platform/worker-frame-publisher.ts");
    expect(file).not.toBe("sdk/platform/engine-wasm.ts");
    // YoreOS's entry (vm-worker.ts) hands in the debugger; a packaged app's
    // worker carries none.
    expect(file).not.toBe("sdk/wren/debug-engine.ts");
  }
});
