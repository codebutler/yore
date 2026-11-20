import { describe, expect, test } from "bun:test";
import {
  albersForward,
  albersInverse,
  albersParams,
  toLonLat,
  type AlbersParams,
} from "./albers.ts";
import { parsePrj } from "./prj.ts";

// USGS PP 1395, Clarke 1866 worked example.
const SNYDER: AlbersParams = {
  a: 6378206.4,
  e2: 0.00676866,
  lon0: -96,
  lat0: 23,
  lat1: 29.5,
  lat2: 45.5,
  x0: 0,
  y0: 0,
};
const ATACK = albersParams({
  kind: "albers",
  datum: "NAD83",
  a: 6378137,
  invF: 298.257222101,
  lon0: -96,
  lat0: 37.5,
  lat1: 29.5,
  lat2: 45.5,
  x0: 0,
  y0: 0,
});

describe("albers", () => {
  test("Snyder's forward example", () => {
    const [x, y] = albersForward(SNYDER, -75, 35);
    expect(Math.abs(x - 1885472.7)).toBeLessThan(0.1);
    expect(Math.abs(y - 1535925.0)).toBeLessThan(0.1);
  });
  test("inverse round-trips", () => {
    const [x, y] = albersForward(SNYDER, -75, 35);
    const [lon, lat] = albersInverse(SNYDER, x, y);
    expect(Math.abs(lon + 75)).toBeLessThan(1e-9);
    expect(Math.abs(lat - 35)).toBeLessThan(1e-9);
  });
  test("Atack's origin is the latitude of origin", () => {
    const [lon, lat] = albersInverse(ATACK, 0, 0);
    expect(Math.abs(lon + 96)).toBeLessThan(1e-9);
    expect(Math.abs(lat - 37.5)).toBeLessThan(1e-9);
  });
  test("the canals' Middlesex Canal vertex", () => {
    const [lon, lat] = albersInverse(ATACK, 1987307.1685219184, 834965.9510610458);
    expect(Math.abs(lon + 71.34407)).toBeLessThan(1e-5);
    expect(Math.abs(lat - 42.64019)).toBeLessThan(1e-5);
  });
  test("does not converge on NaN", () => {
    expect(() => albersInverse(ATACK, Number.NaN, 0)).toThrow(/did not converge/);
  });
  test("toLonLat: identity for geographic, inverse for Albers", () => {
    const g = parsePrj(
      'GEOGCS["g",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.25722356]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]',
      "g.prj",
    );
    expect(toLonLat(g)(-71.5, 42.5)).toEqual([-71.5, 42.5]);
    const [lon, lat] = toLonLat({
      kind: "albers",
      datum: "NAD83",
      a: 6378137,
      invF: 298.257222101,
      lon0: -96,
      lat0: 37.5,
      lat1: 29.5,
      lat2: 45.5,
      x0: 0,
      y0: 0,
    })(0, 0);
    expect(lon).toBeCloseTo(-96, 9);
    expect(lat).toBeCloseTo(37.5, 9);
  });
});
