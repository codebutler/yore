// scripts/build-atlas-data-iso.test.js
import { test, expect } from "bun:test";
import { buildIso } from "../sdk/system/files/internal/iso-builder.ts";
import { sha256Hex } from "../sdk/system/packages/internal/verify.ts";
import { buildAtlasDiscFiles, VOLUME_LABEL } from "./build-atlas-data-iso.mjs";

// A tiny synthetic dataset exercising every layer (incl. the optional ones the
// --from-base bootstrap omits) so the shard layout + determinism are covered
// without depending on the committed fixture.
const DATASET = {
  bbox: [-125, 24, -66.5, 49.5],
  states: [
    {
      name: "Test",
      rings: [
        [
          [-100, 40],
          [-99, 40],
          [-99, 41],
          [-100, 40],
        ],
      ],
    },
  ],
  lakes: [
    {
      rings: [
        [
          [-90, 45],
          [-89, 45],
          [-89, 46],
          [-90, 45],
        ],
      ],
    },
  ],
  roads: [
    {
      pts: [
        [-100, 40],
        [-95, 41],
        [-90, 42],
      ],
    },
  ],
  cities: [{ lon: -97, lat: 40, name: "Testville", state: "NE", pop: 1000, cap: 1 }],
  counties: [
    {
      name: "Testco",
      state: "31",
      rings: [
        [
          [-99, 40],
          [-98, 40],
          [-98, 41],
          [-99, 40],
        ],
      ],
    },
  ],
  secondaryRoads: [
    {
      pts: [
        [-98, 40],
        [-97, 40],
      ],
      cls: "S",
    },
  ],
  builtFrom: "unit-test",
};

test("atlas-data disc build is deterministic", async () => {
  const a = buildIso({ volumeLabel: VOLUME_LABEL, files: buildAtlasDiscFiles(DATASET) });
  const b = buildIso({ volumeLabel: VOLUME_LABEL, files: buildAtlasDiscFiles(DATASET) });
  expect(await sha256Hex(a)).toBe(await sha256Hex(b));
});

test("disc layout includes a shard per present layer", () => {
  const files = buildAtlasDiscFiles(DATASET);
  for (const path of [
    "/meta.json",
    "/geometry/states.json",
    "/geometry/counties.json",
    "/water/lakes.json",
    "/roads/primary.json",
    "/roads/secondary.json",
    "/places/cities.json",
  ]) {
    expect(files[path]).toBeInstanceOf(Uint8Array);
  }
});

test("optional layers are omitted when absent", () => {
  const lean = {
    bbox: DATASET.bbox,
    states: DATASET.states,
    lakes: DATASET.lakes,
    roads: DATASET.roads,
    cities: DATASET.cities,
    builtFrom: "lean",
  };
  const files = buildAtlasDiscFiles(lean);
  expect(files["/geometry/counties.json"]).toBeUndefined();
  expect(files["/roads/secondary.json"]).toBeUndefined();
  expect(files["/geometry/states.json"]).toBeInstanceOf(Uint8Array);
});
