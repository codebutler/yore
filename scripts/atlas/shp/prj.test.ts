import { describe, expect, test } from "bun:test";
import { parsePrj } from "./prj.ts";

const ATACK =
  'PROJCS["USA_Contiguous_Albers_Equal_Area_Conic",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Albers"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-96.0],PARAMETER["Standard_Parallel_1",29.5],PARAMETER["Standard_Parallel_2",45.5],PARAMETER["Latitude_Of_Origin",37.5],UNIT["Meter",1.0]]';
// The standard ESRI strings of the Newberry and NHPN files (neither is committed in full).
const NEWBERRY =
  'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const NHPN =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.25722356]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]';

describe("parsePrj", () => {
  test("Atack's Albers", () => {
    expect(parsePrj(ATACK, "a.prj")).toEqual({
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
  });
  test("Newberry NAD83 and NHPN WGS84 are geographic", () => {
    expect(parsePrj(NEWBERRY, "n.prj")).toEqual({ kind: "geographic", datum: "NAD83" });
    expect(parsePrj(NHPN, "h.prj")).toEqual({ kind: "geographic", datum: "WGS84" });
  });
  test("unsupported projections throw, naming the file", () => {
    const tm = ATACK.replace('"Albers"', '"Transverse_Mercator"');
    expect(() => parsePrj(tm, "tm.prj")).toThrow(/tm\.prj.*unsupported projection/);
    expect(() =>
      parsePrj(NEWBERRY.replace("D_North_American_1983", "D_North_American_1927"), "27.prj"),
    ).toThrow(/unsupported projection/);
    expect(() =>
      parsePrj(ATACK.replace('UNIT["Meter",1.0]', 'UNIT["Foot",0.3048]'), "f.prj"),
    ).toThrow(/unsupported projection/);
    expect(() =>
      parsePrj(ATACK.replace('UNIT["Meter",1.0]', 'UNIT["Meter",2.0]'), "f.prj"),
    ).toThrow(/unsupported projection/);
  });
  test("a missing Albers parameter or broken WKT throws", () => {
    expect(() => parsePrj(ATACK.replace("Latitude_Of_Origin", "Nope"), "p.prj")).toThrow(
      /p\.prj.*Latitude_Of_Origin/,
    );
    expect(() => parsePrj('GEOGCS["x"', "b.prj")).toThrow(/b\.prj.*malformed/);
    expect(() => parsePrj("", "e.prj")).toThrow(/malformed/);
  });
});
