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
  "canvaskit.cjs": "a7bdd74aca6b161a74e2dfba87c9d2d2924f5bdf887b27b326eb029f897d3767",
  "canvaskit.wasm": "c93bbd05c415b691126a41ee0c01e904c9e78536d3a132e694b03e69fc229805",
  "canvaskit.d.cts": "ff7f7fdfcadf769e2142e86bef452b5ec12094bd5adbc5b92a6d781ca9f10ff0",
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
    "css-line-height.patch": "40746d8b083d8269c0e7f3849a9c5ef7e67e3a5eae673246df5fca13e760dd61",
    "memory.patch": "7183b206ae5e71b942bf72fce59e9bec695b9c94ddf8942dea8983d2ae3f4bc9",
    "mesh.patch": "be8dda7c1495edf83ce668bdf5ad3e09a1419a0c8ba20d847174fe306bd39272",
    "paragraph-cache-unresolved.patch":
      "edb094494d0752576ec1c13d451e8ac6f0ff258babc0e54ced993aa44659b589",
    "svg.patch": "69247c3d75887345e256e85653f4172444ba887dd0ca9c1486fdbb574d080352",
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
    "svg",
  ],
  sha256,
};
await writeFile(`${root}/manifest.json`, `${JSON.stringify(recipe, null, 2)}\n`);
