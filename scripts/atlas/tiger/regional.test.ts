import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { required } from "../../../sdk/std/testing/required.ts";
import { buildSearchIndex, search } from "../../../apps/atlas/search-index.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { openTigerSource } from "../../../apps/atlas/tiger/plan.ts";
import { buildRegionalDisc } from "../regional.ts";
import { isoMeta, isoReader, tigerFilesFromIso } from "./iso-files.ts";

test("the Amsterdam installation fixture supplies named, draw-only WGS84 streets", async () => {
  const bytes = readFileSync(
    join(import.meta.dir, "../../../test-fixtures/atlas-europe-amsterdam.iso"),
  );
  expect(isoMeta(await isoReader(bytes))).toMatchObject({
    region: "europe",
    tiger: { year: 2005 },
    builtFrom: "Atlas schematic Amsterdam fixture",
  });
  const files = await tigerFilesFromIso(bytes);
  expect(files.graph).toBeNull();
  const src = await openTigerSource(files);
  const index = buildSearchIndex({ streets: src.streets, roads: [], cities: [], pins: [] });
  expect(search(index, "Damrak").groups).toMatchObject([
    {
      kind: "streets",
      items: [
        {
          label: "Damrak",
          lon: 4.8956,
          lat: 52.3758,
          extent: [4.8928, 52.3733, 4.8989, 52.3774],
        },
      ],
    },
  ]);
});

test("regional chains retain aliases, signed coordinates and optional side ranges", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-region-test-"));
  try {
    const out = join(dir, "disc.iso");
    const edition = {
      region: "test",
      year: 1998,
      supplier: "Test survey",
      volumeLabel: "Test roads",
    };
    const roads = [
      {
        district: "AR",
        draw: "L",
        names: ["Calle Sur", "Sur"],
        points: [
          [-58.4, -34.6],
          [-58.39, -34.59],
        ],
        ranges: [{ side: "L", from: 1, to: 19 }],
      },
    ];
    buildRegionalDisc(edition, roads, out);
    const bytes = readFileSync(out);
    buildRegionalDisc(edition, roads, out);
    expect(bytes.equals(readFileSync(out))).toBe(true);
    const files = await tigerFilesFromIso(bytes);
    const src = await openTigerSource(files);
    expect(src.streets?.map((st) => st.name)).toEqual(["Calle Sur", "Sur"]);
    const shard = await openAddressShard(required(files.address.AR, "AR address shard"), (id) =>
      src.homeTile(id),
    );
    const entry = required((await shard.lookup("CALLE SUR"))[0], "Calle Sur range");
    expect(entry).toMatchObject({ from: 1, to: 19, side: "L" });
    // The compact street grid stores the centre of each 20 µdegree cell.
    expect(await src.chainPoints(entry.tlid)).toEqual([
      [-58399990, -34599990],
      [-58389990, -34589990],
    ]);
    expect(() => {
      buildRegionalDisc(
        edition,
        [
          {
            ...roads[0],
            points: [
              [50, 100],
              [52, 102],
            ],
          },
        ],
        out,
      );
    }).toThrow();
    expect(bytes.equals(readFileSync(out))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
