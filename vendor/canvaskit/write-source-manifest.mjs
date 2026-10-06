#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL(".", import.meta.url));
const files = ["canvaskit.cjs", "canvaskit.wasm", "canvaskit.d.cts", "LICENSE"];
const sha256 = Object.fromEntries(
  await Promise.all(
    files.map(async (name) => [
      name,
      createHash("sha256")
        .update(await readFile(`${root}/${name}`))
        .digest("hex"),
    ]),
  ),
);
const expected = {
  "canvaskit.cjs": "61c45f5f2be36413d69893709a75794d48312bfe42e49821461b55c3be6dda7a",
  "canvaskit.wasm": "44ecb6a9c31d218cd01c294530c23711bdbd7f26c04425de19d2355f7e96c260",
  "canvaskit.d.cts": "f6dc5fb5d6ceacbb0c64a7a260d1890022f9089e04a9b0fc403bb06a1f4150cf",
  LICENSE: "5f787c1dee3c56547f09ccc2906ab5f5293c4d8dd6c8654e573216c38e908dbd",
};
for (const name of files)
  if (sha256[name] !== expected[name]) throw new Error(`CanvasKit ${name} hash mismatch`);
const recipe = {
  version: "0.42.0",
  sourceCommit: "e2def78fa232884d4aedcf3ad92d4a0dd673b898",
  emsdkCommit: "c69d433d8509c5c64564c2f0d054bf102a5cf67e",
  emscripten: "4.0.7",
  image:
    "docker.io/emscripten/emsdk@sha256:8acec700a48dbff5250afc1e3ee545b7c002b689043ee82c277de6481a237fd7",
  patches: {
    "css-line-height.patch": "377e9462fb011ce68ddb943c14fbeb386c67d25a7d22164b04ad44d0f1c78fbf",
    "memory.patch": "7183b206ae5e71b942bf72fce59e9bec695b9c94ddf8942dea8983d2ae3f4bc9",
  },
  flags: [
    "release",
    "no_skottie",
    "no_sksl_trace",
    "no_alias_font",
    "no_effects_deserialization",
    "no_encode_jpeg",
    "no_encode_webp",
    "legacy_draw_vertices",
    "no_embedded_font",
  ],
  sha256,
};
await writeFile(`${root}/manifest.json`, `${JSON.stringify(recipe, null, 2)}\n`);
