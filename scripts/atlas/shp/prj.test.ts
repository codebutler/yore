import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parsePrj } from "./prj.ts";

const ATACK =
  'PROJCS["USA_Contiguous_Albers_Equal_Area_Conic",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Albers"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-96.0],PARAMETER["Standard_Parallel_1",29.5],PARAMETER["Standard_Parallel_2",45.5],PARAMETER["Latitude_Of_Origin",37.5],UNIT["Meter",1.0]]';
// The real .prj strings, as fetched (test-fixtures/atlas-history/ct/SOURCES.md).
// NEWBERRY is the CT state file's; NEWBERRY_US is Gen001's, which is WGS84.
const NEWBERRY =
  'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const NEWBERRY_US =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const NHPN =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.25722356]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]';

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
    expect(parsePrj(NEWBERRY_US, "u.prj")).toEqual({ kind: "geographic", datum: "WGS84" });
    expect(parsePrj(NHPN, "h.prj")).toEqual({ kind: "geographic", datum: "WGS84" });
  });
  test("the committed fixtures' .prj files are the strings above", () => {
    const d = "test-fixtures/atlas-history/ct";
    expect(readFileSync(`${d}/canals.prj`, "utf8")).toBe(ATACK);
    expect(readFileSync(`${d}/rail.prj`, "utf8")).toBe(ATACK);
    expect(readFileSync(`${d}/steamboat.prj`, "utf8")).toBe(ATACK);
    expect(readFileSync(`${d}/newberry.prj`, "utf8")).toBe(NEWBERRY);
    expect(readFileSync(`${d}/nhpn.prj`, "utf8").trimEnd()).toBe(NHPN);
  });
  test("unsupported projections throw, naming the file", () => {
    const lcc = ATACK.replace('"Albers"', '"Lambert_Conformal_Conic"');
    expect(() => parsePrj(lcc, "lcc.prj")).toThrow(/lcc\.prj.*unsupported projection/);
    expect(() =>
      parsePrj(NEWBERRY.replace("D_North_American_1983", "D_North_American_1927"), "27.prj"),
    ).toThrow(/27\.prj.*unsupported projection/);
    expect(() =>
      parsePrj(ATACK.replace('UNIT["Meter",1.0]', 'UNIT["Foot",0.3048]'), "f.prj"),
    ).toThrow(/f\.prj.*unsupported projection/);
    expect(() =>
      parsePrj(ATACK.replace('UNIT["Meter",1.0]', 'UNIT["Meter",2.0]'), "m.prj"),
    ).toThrow(/m\.prj.*unsupported projection/);
  });
  test("GDA94 is accepted only when named in datums", () => {
    const gda =
      'GEOGCS["GCS_GDA_1994",DATUM["D_GDA_1994",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
    expect(() => parsePrj(gda, "gda.prj")).toThrow(/gda\.prj.*unsupported projection/);
    expect(parsePrj(gda, "gda.prj", ["GDA94"])).toEqual({
      kind: "geographic",
      datum: "GDA94",
    });
  });
  test("a missing Albers parameter or broken WKT throws", () => {
    expect(() => parsePrj(ATACK.replace("Latitude_Of_Origin", "Nope"), "p.prj")).toThrow(
      /p\.prj.*Latitude_Of_Origin/,
    );
    expect(() => parsePrj('GEOGCS["x"', "b.prj")).toThrow(/b\.prj.*malformed/);
    expect(() => parsePrj("", "e.prj")).toThrow(/e\.prj.*malformed/);
  });
  test("Old Hawaiian is read only when the caller names it, and only on Clarke 1866", () => {
    const oh =
      'GEOGCS["GCS_Old_Hawaiian",DATUM["D_Old_Hawaiian",SPHEROID["Clarke_1866",6378206.4,294.9786982]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
    expect(() => parsePrj(oh, "oh.prj")).toThrow(/oh\.prj.*unsupported projection.*D_Old_Hawaiian/);
    expect(parsePrj(oh, "oh.prj", ["OldHawaiian"])).toEqual({
      kind: "geographic",
      datum: "OldHawaiian",
    });
    expect(() => parsePrj(NEWBERRY, "n.prj", ["OldHawaiian"])).toThrow(/unsupported projection/);
    expect(() =>
      parsePrj(oh.replace("6378206.4", "6378249.145"), "c.prj", ["OldHawaiian"]),
    ).toThrow(/c\.prj.*Clarke 1866/);
  });
});
