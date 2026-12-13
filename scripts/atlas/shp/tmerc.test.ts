import { describe, expect, test } from "bun:test";
import { parsePrj } from "./prj.ts";
import { tmercInverse } from "./tmerc.ts";

const KENYA_PRJ =
  'PROJCS["Arc_1960_UTM_Zone_37N",GEOGCS["GCS_Arc_1960",DATUM["D_Arc_1960",SPHEROID["Clarke_1880_RGS",6378249.145,293.465]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",39.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

describe("tmercInverse", () => {
  test("parses and projects Arc 1960 UTM Zone 37N (Kenya) to WGS84", () => {
    const crs = parsePrj(KENYA_PRJ, "kenya.prj", ["Arc1960"]);
    expect(crs.kind).toBe("tmerc");
    if (crs.kind !== "tmerc") return;
    const project = tmercInverse(crs);
    // Nairobi (~36.8219 E, -1.2921 N) in Arc 1960 UTM 37N (false northing 0):
    // easting ≈ 257,745 m, northing ≈ -142,606 m.
    const [lon, lat] = project(257745, -142606);
    expect(lon).toBeCloseTo(36.822, 2);
    expect(lat).toBeCloseTo(-1.292, 2);
  });

  test("projects WGS84 UTM central meridian origin accurately", () => {
    const prj =
      'PROJCS["WGS_1984_UTM_Zone_37N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",39.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
    const crs = parsePrj(prj, "wgs.prj");
    expect(crs.kind).toBe("tmerc");
    if (crs.kind !== "tmerc") return;
    const [lon, lat] = tmercInverse(crs)(500000, 0);
    expect(lon).toBeCloseTo(39.0, 9);
    expect(lat).toBeCloseTo(0.0, 9);
  });
});
