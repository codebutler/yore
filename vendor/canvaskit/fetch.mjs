#!/usr/bin/env bun
// Reproduce the upstream loader/WASM pair without editing generated code.
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv[2] !== "--upstream-control")
  throw new Error(
    "Patched CanvasKit must be refreshed with build-source.sh; pass --upstream-control only to reproduce the unpatched npm control",
  );
if (!process.argv[3])
  throw new Error(
    "usage: fetch.mjs --upstream-control <separate-output-directory> [cached-package.tgz]",
  );
const version = "0.42.0";
const integrity =
  "N3ikotmzYwDVAcpQKDMptBT2P5pIEWS9ywdmrQA2awwaMF9cxKEFuxZZHv9ay1Em9kDjxDsPtwUzDm1uNj136g==";
const url = `https://registry.npmjs.org/canvaskit-wasm/-/canvaskit-wasm-${version}.tgz`;
const dest = resolve(process.argv[3]);
if (dest === resolve(fileURLToPath(new URL(".", import.meta.url))))
  throw new Error("Upstream control output must be separate from vendor/canvaskit");
const temp = await mkdtemp(join(tmpdir(), "yore-canvaskit-"));
try {
  const archive = process.argv[4]
    ? await readFile(process.argv[4])
    : new Uint8Array(await (await fetch(url)).arrayBuffer());
  if (createHash("sha512").update(archive).digest("base64") !== integrity) {
    throw new Error("CanvasKit package integrity mismatch");
  }
  const tarball = join(temp, "package.tgz");
  await writeFile(tarball, archive);
  const extract = Bun.spawn(["tar", "-xzf", tarball, "-C", temp]);
  if (await extract.exited) throw new Error("CanvasKit extraction failed");
  await mkdir(dest, { recursive: true });
  const files = {
    "bin/canvaskit.js": "canvaskit.cjs",
    "bin/canvaskit.wasm": "canvaskit.wasm",
    "types/index.d.ts": "canvaskit.d.cts",
    LICENSE: "LICENSE",
  };
  const hashes = {};
  for (const [source, target] of Object.entries(files)) {
    await copyFile(join(temp, "package", source), join(dest, target));
    hashes[target] = createHash("sha256")
      .update(await readFile(join(dest, target)))
      .digest("hex");
  }
  await writeFile(
    join(dest, "manifest.json"),
    JSON.stringify({ version, url, integrity: `sha512-${integrity}`, sha256: hashes }, null, 2) +
      "\n",
  );
  await writeFile(
    join(dest, "SOURCE.md"),
    `# CanvasKit ${version}\n\nUnmodified Skia npm release from ${url}. BSD-3-Clause; see LICENSE.\n\nRefresh with \`bun vendor/canvaskit/fetch.mjs [cached-package.tgz]\`.\nThe script verifies npm SHA-512 before copying the matching loader, WASM,\nand official declarations. Artifact SHA-256 values are in manifest.json.\nThe .cjs extension exposes the upstream UMD loader to the CPU host.\nThe loader supports locateFile; this release does not expose wasmBinary or\ninstantiateWasm overrides. Browser presentation needs its own loader adapter.\nNo v2 assets or generated-code edits are used.\n`,
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
