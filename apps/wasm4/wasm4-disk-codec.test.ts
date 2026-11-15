import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { decodeLegacyWasm4Disk } from "./wasm4-disk-codec.ts";

test("WASM-4 localStorage disks decode in their original byte order", () => {
  expect([
    ...requiredFixtureValue(
      decodeLegacyWasm4Disk("00000"),
      'WASM-4 localStorage disks decode in their original byte order requires decodeLegacyWasm4Disk("00000")',
    ),
  ]).toEqual([0, 0, 0, 0]);
  expect([
    ...requiredFixtureValue(
      decodeLegacyWasm4Disk("00001"),
      'WASM-4 localStorage disks decode in their original byte order requires decodeLegacyWasm4Disk("00001")',
    ),
  ]).toEqual([0, 0, 0, 1]);
  expect([
    ...requiredFixtureValue(
      decodeLegacyWasm4Disk("000a0"),
      'WASM-4 localStorage disks decode in their original byte order requires decodeLegacyWasm4Disk("000a0")',
    ),
  ]).toEqual([0, 0, 3, 82]);
  expect(decodeLegacyWasm4Disk("bad")).toBeNull();
  expect(decodeLegacyWasm4Disk("#####")).toBeNull();
});
