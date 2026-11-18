import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createNearest, describePlace, type NearestRoadSource } from "./nearest.ts";

describe("nearest road and town", () => {
  const roads: NearestRoadSource[] = [
    {
      name: "80",
      lvl: "I",
      pts: [
        [-106, 41.3],
        [-105, 41.3],
      ],
    },
    {
      name: "470",
      lvl: "S",
      pts: [
        [-105.1, 39.6],
        [-104.8, 39.6],
      ],
    },
    {
      name: "",
      lvl: "F",
      type: "Ferry Route",
      pts: [
        [-105.6, 41.32],
        [-105.5, 41.32],
      ],
    },
  ];
  const towns = [
    { name: "Laramie", state: "Wyoming", lon: -105.59, lat: 41.31 },
    { name: "Littleton", state: "Colorado", lon: -105.0, lat: 39.6 },
  ];
  const near = createNearest({ roads, towns });

  test("names the road under the point and the town nearby", () => {
    expect(describePlace(near(-105.59, 41.33))).toBe("I-80 near Laramie, WY");
  });
  test("a state route takes the nearby town's state", () => {
    expect(near(-104.95, 39.61).road).toBe("CO-470");
  });
  test("ferries are not roads; far away names nothing", () => {
    expect(near(-105.55, 41.32).road).toBe("I-80");
    expect(describePlace(near(-90, 35))).toBe("");
  });
  test("with no town cutoff, the nearest town is named however far", () => {
    expect(near(-90, 35, Infinity).town).toBe("Littleton, CO");
    expect(near(-106, 41.3, Infinity).town).toBe("Laramie, WY");
  });
});

describe("nearest on the real data", () => {
  const us = JSON.parse(readFileSync(new URL("us.json", import.meta.url), "utf8")) as {
    roads: NearestRoadSource[];
    towns: { name: string; state: string; lon: number; lat: number }[];
  };
  test("builds and answers well inside a status-bar budget", () => {
    const t0 = performance.now();
    const near = createNearest(us);
    const buildMs = performance.now() - t0;
    // I-80 just east of Laramie.
    expect(describePlace(near(-105.55, 41.3))).toMatch(/^I-80 near Laramie, WY$/);
    const t1 = performance.now();
    let n = 0;
    for (let lon = -124; lon < -67; lon += 0.57)
      for (let lat = 25; lat < 49; lat += 0.6) {
        near(lon, lat);
        n++;
      }
    const queryMs = (performance.now() - t1) / n;
    console.log(`[atlas-nearest] build ${buildMs.toFixed(1)} ms, query ${queryMs.toFixed(3)} ms`);
    // Timing is asserted off CI only: the shared runner is several times slower
    // than an idle machine. The log line above still reports it.
    if (!process.env.CI) {
      expect(buildMs).toBeLessThan(50);
      expect(queryMs).toBeLessThan(2);
    }
  });
});
