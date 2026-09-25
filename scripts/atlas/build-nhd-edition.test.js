// scripts/atlas/build-nhd-edition.test.js
import { test, expect } from "bun:test";
import { packHydroIso, VOLUME_LABEL } from "./build-nhd-edition.mjs";
import { sha256Hex } from "../../sdk/system/packages/internal/verify.ts";

// The full build shells out to ogr2ogr + tippecanoe over multi-GB NHD state
// GDBs, so it can't run headless. We test the deterministic ISO packing layer:
// identical tile bytes → byte-identical .iso, carrying the streaming meta +
// terrain.pmtiles at the paths the app's overlay loader expects.
const FAKE_PMTILES = new Uint8Array(Array.from({ length: 4096 }, (_, i) => (i * 17 + 3) & 0xff));
const BBOX = [-125, 24, -66.5, 49.5];

test("hydro disc pack is deterministic", async () => {
  const a = packHydroIso(FAKE_PMTILES, BBOX, "unit-test");
  const b = packHydroIso(FAKE_PMTILES, BBOX, "unit-test");
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});

test("packs a valid, parseable hydro disc", async () => {
  const { parseIso } = await import("../../sdk/system/files/internal/iso9660.ts");
  const iso = packHydroIso(FAKE_PMTILES, BBOX, "unit-test");
  const parsed = await parseIso(iso);
  expect(parsed.volumeLabel).toBe(VOLUME_LABEL);
  const names = (parsed.root.children || []).map((c) => c.name).sort();
  expect(names).toContain("terrain.pmtiles");
  expect(names).toContain("meta.json");
});
