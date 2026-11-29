import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("Calc view reaches its real controls without importing the complete widget catalog", async () => {
  const root = resolve(import.meta.dir, "../..");
  const result = await Bun.build({
    entrypoints: [resolve(root, "apps/calc/view.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile.inputs);
  for (const required of [
    "apps/calc/engine.ts",
    "sdk/gui/internal/widgets/box.ts",
    "sdk/gui/internal/widgets/button.ts",
    "sdk/gui/internal/widgets/text.ts",
  ])
    expect(inputs).toContain(required);
  for (const unrelated of [
    "sdk/gui/toolkit.ts",
    "sdk/gui/internal/text-collaboration.ts",
    "vendor/yjs/yjs.mjs",
    "sdk/gui/internal/widgets/design-surface.ts",
    "sdk/gui/internal/widgets/document-layout.ts",
    "sdk/gui/internal/widgets/media-controls.ts",
  ])
    expect(inputs).not.toContain(unrelated);
});
