#!/opt/homebrew/bin/bun
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const drawPath = process.env.YORE_NATIVE_BRUSH_DRAW_EVIDENCE;
const reopenPath = process.env.YORE_NATIVE_BRUSH_REOPEN_EVIDENCE;
const outputPath = process.env.YORE_NATIVE_BRUSH_COMBINED_EVIDENCE;
for (const [name, value] of [
  ["YORE_NATIVE_BRUSH_DRAW_EVIDENCE", drawPath],
  ["YORE_NATIVE_BRUSH_REOPEN_EVIDENCE", reopenPath],
  ["YORE_NATIVE_BRUSH_COMBINED_EVIDENCE", outputPath],
])
  assert.ok(typeof value === "string" && value.startsWith("/private/tmp/"), `${name} is required`);

const readEvidence = async (path) => JSON.parse(await readFile(resolve(path), "utf8"));
const draw = await readEvidence(drawPath);
const reopen = await readEvidence(reopenPath);
assert.equal(draw.classification, "partial-native-brush-sdl-pass");
assert.equal(reopen.classification, "partial-native-brush-sdl-pass");
assert.equal(draw.child.catalog.brushAcceptance.mode, "draw");
assert.equal(reopen.child.catalog.brushAcceptance.mode, "reopen");
assert.equal(draw.provenance.bundle, reopen.provenance.bundle);
assert.deepEqual(draw.provenance.bundledBinaryHashes, reopen.provenance.bundledBinaryHashes);
assert.equal(draw.provenance.brushVfsRoot, reopen.provenance.brushVfsRoot);

const first = draw.child.catalog.brushAcceptance;
const second = reopen.child.catalog.brushAcceptance;
assert.equal(second.inode, first.inode);
assert.equal(second.path, first.path);
assert.equal(second.recordType, first.recordType);
assert.equal(second.bodySha256, first.bodySha256);
assert.equal(second.bodyPngSha256, first.bodyPngSha256);
assert.equal(second.canvasPngSha256, first.canvasPngSha256);
assert.equal(draw.cleanup.helperGone, true);
assert.equal(draw.cleanup.childGone, true);
assert.equal(draw.cleanup.stdoutNaturalEof, true);
assert.equal(draw.cleanup.stderrNaturalEof, true);
assert.equal(reopen.cleanup.helperGone, true);
assert.equal(reopen.cleanup.childGone, true);
assert.equal(reopen.cleanup.stdoutNaturalEof, true);
assert.equal(reopen.cleanup.stderrNaturalEof, true);

const evidence = Object.freeze({
  schema: 1,
  classification: "native-brush-sdl-synthetic-draw-save-fresh-process-reopen-pass",
  inputClassification: "synthetic-shared-router-not-physical-input",
  vfsRoot: draw.provenance.brushVfsRoot,
  bundle: draw.provenance.bundle,
  packageRecordSha256: draw.provenance.packageRecordSha256,
  inode: first.inode,
  path: first.path,
  bodySha256: first.bodySha256,
  pixelSha256: first.canvasPngSha256,
  draw: {
    probe: resolve(drawPath),
    nativeSurfaceBitmap: draw.nativeSurfaceBitmap,
    helperPid: draw.helperPid,
    childPid: draw.childPid,
  },
  reopen: {
    probe: resolve(reopenPath),
    nativeSurfaceBitmap: reopen.nativeSurfaceBitmap,
    helperPid: reopen.helperPid,
    childPid: reopen.childPid,
  },
  cleanup: {
    draw: draw.cleanup,
    reopen: reopen.cleanup,
  },
  exclusions: [
    "Synthetic shared-router pointer input only; no physical pointer proof",
    "No keyboard, IME, accessibility, VoiceOver, live-resize, sharing, export, or rename proof",
    "SDL-owned surface bitmap only; no WindowServer screenshot claim",
  ],
});
await writeFile(resolve(outputPath), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence));
