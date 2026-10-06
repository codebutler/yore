import { expect, test } from "bun:test";
import { audioCoreViolations } from "../../../../scripts/check-audio-core.mjs";
test("audio graph gate rejects Node imports, Buffer and addons", () => {
  for (const source of [
    "import fs from 'node:fs'",
    "await import('node:worker_threads')",
    "require('fs')",
    "Buffer.alloc(10)",
    "process.cwd()",
    "const addon='lib.node'",
  ])
    expect(audioCoreViolations(source).length).toBeGreaterThan(0);
  expect(audioCoreViolations("export const pcm = new Float32Array(128)")).toEqual([]);
});
