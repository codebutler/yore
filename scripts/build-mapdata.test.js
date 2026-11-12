import { expect, test } from "bun:test";
import { convertRoads } from "./build-mapdata.mjs";

const line = (coordinates) => ({ type: "LineString", coordinates });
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
