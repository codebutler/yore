import { expect, test } from "bun:test";
import { rdToWgs84 } from "../nwb/projection.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { parseChoice } from "../../../apps/atlas/map-choice.ts";
import { choiceOfValue, stepYear } from "../../../apps/atlas/map-picker.ts";

// Same first vertex of each wvkId in the EPSG:28992 and EPSG:4326
// GeoJSON responses from PDOK NWB WFS 2.0, nwbwegen:wegvakken.
test.each([
  [314551046, 157459.19200000167, 575533.3150000013, 5.423978045694747, 53.16649570422684],
  [242375006, 121267.92350000143, 487807.69860000163, 4.89182281927392, 52.37710185050792],
  [600375096, 176584.19559999928, 318244.0645999983, 5.693699252208196, 50.85362082128574],
] as const)("RD New agrees with PDOK within one metre on section %i", (_id, x, y, lon, lat) => {
  const [actualLon, actualLat] = rdToWgs84(x, y);
  expect(haversineMeters(actualLon, actualLat, lon, lat)).toBeLessThan(1);
});

test("the Dutch 2026 reference date can be selected, stepped to and reopened", () => {
  const choice = choiceOfValue("y:2026", 1997, "netherlands");
  expect(choice).toEqual({ map: "year", year: 2026, region: "netherlands" });
  expect(parseChoice(choice)).toEqual(choice);
  expect(stepYear({ ...choice, year: 2025 }, 1)).toEqual(choice);
  expect(stepYear(choice, 1)).toBeNull();
});
