// scripts/atlas/build-terrain-disc.test.js
import { test, expect } from "bun:test";
import { packTerrainIso, VOLUME_LABEL } from "./build-terrain-disc.mjs";
import { sha256Hex } from "../../sdk/system/packages/internal/verify.ts";

// The full disc build shells out to tippecanoe + network Natural Earth fetches,
// so it can't run headless. What we CAN test purely is the deterministic ISO
// packing layer (the reproducibility guarantee): the same tile bytes must pack
// to a byte-identical .iso, and the archive must carry the streaming meta +
// terrain.pmtiles at the paths openTerrainSource expects.
const FAKE_PMTILES = new Uint8Array(Array.from({ length: 4096 }, (_, i) => (i * 31 + 7) & 0xff));
const BBOX = [-180, -85, 180, 85];

test("terrain disc pack is deterministic", async () => {
  const a = packTerrainIso(FAKE_PMTILES, BBOX, "unit-test");
  const b = packTerrainIso(FAKE_PMTILES, BBOX, "unit-test");
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});

test("packs a valid, parseable terrain disc", async () => {
  const { parseIso } = await import("../../sdk/system/files/internal/iso9660.ts");
  const iso = packTerrainIso(FAKE_PMTILES, BBOX, "unit-test");
  const parsed = await parseIso(iso);
  expect(parsed.volumeLabel).toBe(VOLUME_LABEL);
  const names = (parsed.root.children || []).map((c) => c.name).sort();
  expect(names).toContain("terrain.pmtiles");
  expect(names).toContain("meta.json");
});
