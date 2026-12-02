import { expect, test } from "bun:test";
import { compileRecords, snapshot } from "./build-cshapes-disc.ts";

test("the civil dates include the last day, changing the polygons and capital together", () => {
  const ring: [number, number][] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [0, 0],
  ];
  const old = {
    cntry_name: "A",
    capname: "Old City",
    caplat: 0,
    caplong: 0,
    gwsyear: 1980,
    gwsmonth: 1,
    gwsday: 1,
    gweyear: 1990,
    gwemonth: 10,
    gweday: 2,
  };
  const rows = compileRecords([
    { properties: old, geometry: { type: "Polygon", coordinates: [ring] } },
    {
      properties: {
        ...old,
        capname: "New City",
        gwsyear: 1990,
        gwsmonth: 10,
        gwsday: 3,
        gweyear: 2019,
        gwemonth: 12,
        gweday: 31,
      },
      geometry: { type: "MultiPolygon", coordinates: [[ring], [ring]] },
    },
  ]);
  expect(snapshot(rows, 19901002).capitals.map((c) => c.name)).toEqual(["Old City"]);
  expect(snapshot(rows, 19901003).countries).toHaveLength(2);
  expect(snapshot(rows, 19901003).capitals.map((c) => c.name)).toEqual(["New City"]);
  expect(snapshot(rows, 20200101).countries).toEqual([]);
});
