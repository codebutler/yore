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
  "canvaskit.cjs": "bfdbcfac2c63b81ec95f550740343f347fcdfc9b36b47b6f0f1e38193f2ecd47",
  "canvaskit.wasm": "ab3a0f92a9b152ccff0333518c0a9d65414a461cdb8ce09d8021f86888d71c6b",
  "canvaskit.d.cts": "4e76bf070bc050035dff52d2301631e56641a3445cb9c2bd66133a3f27096001",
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
    "css-line-height.patch": "8261eb69ffadaa5fad628f4008c7aae5a5b083da7b2e0654962099e847582fc8",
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
