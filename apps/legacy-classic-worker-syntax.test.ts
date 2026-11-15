import { expect, test } from "bun:test";
import { Script } from "node:vm";
import { readFileSync } from "node:fs";
import { transform } from "../vendor/sucrase/sucrase.mjs";

for (const path of [
  "../sdk/lib/doom/internal/doom-worker.ts",
  "../sdk/platform/vendors/doom-pthread.ts",
  "dosbox/dosbox-worker.ts",
  "scummvm/scummvm-worker.ts",
  "tic80/tic80-worker.ts",
]) {
  test(`${path} remains parseable as a classic worker after service-worker transpilation`, () => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const { code } = transform(source, {
      transforms: ["typescript"],
      disableESTransforms: true,
      filePath: path,
    });
    // Parse as a whole classic script without executing worker code.
    expect(() => new Script(code, { filename: path })).not.toThrow();
  });
}
