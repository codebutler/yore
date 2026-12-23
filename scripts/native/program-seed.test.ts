// The packaged GPU program seed: whole, written by the Skia this tree pins, and
// carried by every packaged app.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  mergeProgramFiles,
  PROGRAM_FILE_FORMAT,
  PROGRAM_FILE_HEADER,
  readProgramFile,
} from "./program-seed.ts";
import { PROGRAM_SEED, sharedUiAssets } from "./scriptc/standalone/build-app.ts";

const repository = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repository));

test("the seed is this Skia's, whole, with each program once", () => {
  const pin: unknown = JSON.parse(read("vendor/skia/manifest.json").toString());
  if (typeof pin !== "object" || !pin || !("commit" in pin) || typeof pin.commit !== "string")
    throw new Error("vendor/skia/manifest.json names no commit");
  const revision = Number.parseInt(pin.commit.slice(0, 8), 16);
  // A Skia bump changes both: the constant, and the seed recorded with it
  // (program-seed.ts says how).
  expect(read("sdk/platform/native/skia/bindings.cc").toString()).toContain(
    `kSkiaRevision = 0x${pin.commit.slice(0, 8)};`,
  );
  const seed = readProgramFile(read(PROGRAM_SEED));
  expect(seed.revision).toBe(revision);
  expect(seed.format).toBe(PROGRAM_FILE_FORMAT);
  expect(seed.programs.length).toBeGreaterThan(40);
  const keys = new Set(seed.programs.map(({ key }) => key.toString("base64")));
  expect(keys.size).toBe(seed.programs.length);
});

test("every packaged app carries the seed", () => {
  expect(sharedUiAssets()).toContain(PROGRAM_SEED);
});

test("program files merge in order, each program once, from one Skia only", () => {
  const seed = read(PROGRAM_SEED);
  expect(mergeProgramFiles([seed, seed]).equals(seed)).toBe(true);
  expect(mergeProgramFiles([seed.subarray(0, PROGRAM_FILE_HEADER), seed]).equals(seed)).toBe(true);
  const other = Buffer.from(seed);
  other.writeUInt32LE(1, 12);
  expect(() => mergeProgramFiles([seed, other])).toThrow("different Skia builds");
  expect(() => readProgramFile(seed.subarray(0, seed.length - 1))).toThrow("inside a record");
});
