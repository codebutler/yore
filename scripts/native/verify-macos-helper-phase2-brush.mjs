#!/opt/homebrew/bin/bun
import { z } from "zod";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const drawPath = process.env.YORE_NATIVE_BRUSH_DRAW_EVIDENCE;
const reopenPath = process.env.YORE_NATIVE_BRUSH_REOPEN_EVIDENCE;
const outputPath = process.env.YORE_NATIVE_BRUSH_COMBINED_EVIDENCE;
/** @param {string} name @param {string|undefined} value */
function evidencePath(name, value) {
  assert.ok(typeof value === "string" && value.startsWith("/private/tmp/"), `${name} is required`);
  return value;
}
const brushSchema = z.looseObject({
  mode: z.enum(["draw", "reopen"]),
  inode: z.string(),
  path: z.string(),
  recordType: z.string(),
  bodySha256: z.string(),
  bodyPngSha256: z.string(),
  canvasPngSha256: z.string(),
});
const evidenceSchema = z.looseObject({
  classification: z.string(),
  helperPid: z.number(),
  childPid: z.number(),
  child: z.looseObject({ catalog: z.looseObject({ brushAcceptance: brushSchema }) }),
  provenance: z.looseObject({
    bundle: z.string(),
    bundledBinaryHashes: z.record(z.string(), z.string()),
    brushVfsRoot: z.string(),
    packageRecordSha256: z.string(),
  }),
  nativeSurfaceBitmap: z.looseObject({
    path: z.string(),
    bytes: z.number(),
    sha256: z.string(),
    classification: z.string(),
    visualInspectionRequired: z.boolean(),
  }),
  cleanup: z.looseObject({
    helperGone: z.boolean(),
    childGone: z.boolean(),
    stdoutNaturalEof: z.boolean(),
    stderrNaturalEof: z.boolean(),
  }),
});
/** @param {string} path */
const readEvidence = async (path) =>
  evidenceSchema.parse(JSON.parse(await readFile(resolve(path), "utf8")));
const checkedDrawPath = evidencePath("YORE_NATIVE_BRUSH_DRAW_EVIDENCE", drawPath);
const checkedReopenPath = evidencePath("YORE_NATIVE_BRUSH_REOPEN_EVIDENCE", reopenPath);
const checkedOutputPath = evidencePath("YORE_NATIVE_BRUSH_COMBINED_EVIDENCE", outputPath);

const draw = await readEvidence(checkedDrawPath);
const reopen = await readEvidence(checkedReopenPath);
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
    probe: resolve(checkedDrawPath),
    nativeSurfaceBitmap: draw.nativeSurfaceBitmap,
    helperPid: draw.helperPid,
    childPid: draw.childPid,
  },
  reopen: {
    probe: resolve(checkedReopenPath),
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
await writeFile(resolve(checkedOutputPath), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence));
