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
  "canvaskit.cjs": "2e6e8dde8e553d4c9e0745103c17eaf996e6184dd7249d08abb9481713a65d1c",
  "canvaskit.wasm": "ec66764178299662d4c249a3f03cac9db4e660521ef8da7fa06b2084b92fb7da",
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
  patchSha256: "8261eb69ffadaa5fad628f4008c7aae5a5b083da7b2e0654962099e847582fc8",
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
