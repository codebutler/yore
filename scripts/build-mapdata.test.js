import { expect, test } from "bun:test";
import { convertRoads, convertTowns, routingRoads } from "./build-mapdata.mjs";

/** @typedef {[number, number, ...number[]]} Position */
/** @param {Position[]} coordinates */
const line = (coordinates) => ({ type: /** @type {const} */ ("LineString"), coordinates });
/** @param {Record<string, unknown> & {type: string}} properties
 * @param {Position[]} coordinates */
const feat = (properties, coordinates) => ({
  properties: { sov_a3: "USA", ...properties },
  geometry: line(coordinates),
});

test("keeps level, toll, expressway and alt name", () => {
  const out = convertRoads([
    feat(
      {
        name: "I-80",
        type: "Major Highway",
        level: "Interstate",
        toll: 0,
        expressway: 1,
        namealt: "Eisenhower",
      },
      [
        [-100, 40],
        [-99, 40.5],
      ],
    ),
    feat(
      {
        name: "US-1",
        type: "Secondary Highway",
        level: "Federal",
        toll: 1,
        expressway: 0,
        namealt: "",
      },
      [
        [-80, 30],
        [-80, 31],
      ],
    ),
    feat(
      { name: "Ferry", type: "Ferry Route", level: "Ferry", toll: 0, expressway: 0, namealt: null },
      [
        [-90, 40],
        [-89, 40],
      ],
    ),
    feat({ name: "X", type: "Road", level: null }, [
      [-90, 41],
      [-89, 41],
    ]),
    feat({ name: "Out", type: "Road", level: "State" }, [
      [10, 10],
      [11, 11],
    ]),
    feat({ name: "Mex", type: "Road", sov_a3: "MEX" }, [
      [-100, 30],
      [-99, 30],
    ]),
  ]);
  expect(out).toEqual([
    {
      name: "I-80",
      type: "Major Highway",
      lvl: "I",
      xw: 1,
      alt: "Eisenhower",
      pts: [
        [-100, 40],
        [-99, 40.5],
      ],
    },
    {
      name: "US-1",
      type: "Secondary Highway",
      lvl: "US",
      toll: 1,
      pts: [
        [-80, 30],
        [-80, 31],
      ],
    },
    {
      name: "Ferry",
      type: "Ferry Route",
      lvl: "F",
      pts: [
        [-90, 40],
        [-89, 40],
      ],
    },
    {
      name: "X",
      type: "Road",
      lvl: "O",
      pts: [
        [-90, 41],
        [-89, 41],
      ],
    },
  ]);
});

test("routing roads keep every vertex at 5 decimals and MultiLineString parts apart", () => {
  const out = routingRoads([
    {
      properties: {
        sov_a3: "USA",
        name: "A1A",
        type: "Road",
        level: "State",
        toll: 1,
        expressway: 0,
      },
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [
            [-80.1234567, 30.1],
            [-80.1, 30.1000001],
            [-80.0, 30.1],
          ],
          [
            [-79, 31],
            [-78.9, 31],
          ],
        ],
      },
    },
  ]);
  expect(out.length).toBe(2);
  expect(out[0].pts).toEqual([
    [-80.12346, 30.1],
    [-80.1, 30.1],
    [-80, 30.1],
  ]);
  expect(out[1]).toMatchObject({ name: "A1A", type: "Road", lvl: "S", toll: 1 });
  expect(out[1].xw).toBeUndefined();
});

test("road fixes match one feature by uident and properties", async () => {
  const { applyRoadFixes } = await import("./build-mapdata.mjs");
  const { readFileSync } = await import("node:fs");
  const { fixes } =
    /** @type {{fixes: {uident: number, match: Record<string, unknown>, set: Record<string, unknown>}[]}} */ (
      JSON.parse(readFileSync(new URL("./atlas/ne-road-fixes.json", import.meta.url), "utf8"))
    );
  const york = fixes.find((f) => f.uident === 110805);
  expect(york?.set).toEqual({ name: "80" });
  /** @type {Position[]} */
  const coords = [
    [-97.594896, 40.820865],
    [-97.044396, 40.822602],
  ];
  const base = { name: "70", level: "Interstate", type: "Major Highway" };
  const [fixed, other, renamed] = applyRoadFixes(
    [
      feat({ ...base, uident: 110805 }, coords),
      feat({ ...base, uident: 110806 }, coords),
      // Same uident but a different label: a new release; not touched.
      feat({ ...base, name: "76", uident: 110805 }, coords),
    ],
    fixes,
  );
  expect(routingRoads([fixed])[0].name).toBe("80");
  expect(other.properties.name).toBe("70");
  expect(renamed.properties.name).toBe("76");
});

test("convertTowns keeps US places inside the box with state, population and rank", () => {
  /** @param {Record<string, unknown> & {NAME: string}} props
   * @param {Position} coordinates */
  const pt = (props, coordinates) => ({
    properties: { ADM0_A3: "USA", ...props },
    geometry: { type: /** @type {const} */ ("Point"), coordinates },
  });
  const out = convertTowns([
    pt(
      { NAME: "Rawlins", ADM1NAME: "Wyoming", POP_MAX: 8533, SCALERANK: 7 },
      [-107.234292, 41.790665],
    ),
    pt({ NAME: "Denver", ADM1NAME: "Colorado", POP_MAX: 2000000, SCALERANK: 1 }, [-104.99, 39.74]),
    pt({ NAME: "Anchorage", ADM1NAME: "Alaska", POP_MAX: 300000, SCALERANK: 3 }, [-149.9, 61.2]),
    {
      properties: { ADM0_A3: "CAN", NAME: "Calgary", POP_MAX: 1 },
      geometry: { type: "Point", coordinates: [-100, 40] },
    },
  ]);
  expect(out.map((t) => t.name)).toEqual(["Denver", "Rawlins"]);
  expect(out[1]).toEqual({
    name: "Rawlins",
    state: "Wyoming",
    lon: -107.234,
    lat: 41.791,
    pop: 8533,
    rank: 7,
  });
});
