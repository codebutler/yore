// read.ts: each dump format, with synthetic rows. A residential row is
// counted and never returned; a malformed one is counted and dropped.

import { describe, expect, test } from "bun:test";
import { clean, emptyCounts, readLine, splitCsv, streamLines } from "./read.ts";
import { listingLine, parseListingLine } from "./spill.ts";

describe("splitCsv", () => {
  test("quoted fields, doubled quotes, bare fields", () => {
    expect(splitCsv('"a","b ""c""",d,""')).toEqual(["a", 'b "c"', "d", ""]);
    expect(splitCsv('"open')).toBeNull();
    expect(splitCsv('"a"x,"b"')).toBeNull();
  });
});

describe("clean", () => {
  test("cuts a field at its first control byte", () => {
    expect(clean("IL\x03\x0c309-555-0100\x03\x02")).toBe("IL");
    expect(clean("  12   Main  St ")).toBe("12 Main St");
  });
});

describe("readLine", () => {
  test("pd95: business kept, residential counted only", () => {
    const c = emptyCounts();
    const b = readLine(
      "pd95",
      1995,
      '"ELM DINER","12 MAIN ST","MIDDLETOWN","CT","06457-1234","B","581208","860-555-0100",""',
      c,
    );
    expect(b).toMatchObject({
      name: "ELM DINER",
      zip: "06457",
      zip4: "1234",
      sic: ["581208"],
      phone: "8605550100",
    });
    const r = readLine("pd95", 1995, '"X","1 A ST","B","CT","06457","R","","860-555-0101",""', c);
    expect(r).toBeNull();
    expect(c).toMatchObject({
      rows: 2,
      business: 1,
      residential: 1,
      malformed: 0,
      byState: { CT: 1 },
    });
  });

  test("procd96: house and street joined, no SIC", () => {
    const c = emptyCounts();
    const l = readLine(
      "procd96",
      1996,
      '"Elm Diner","","12","Main St","","Middletown","CT","06457-1234","860-555-0100","B","11/94","2nd Edition 1995","","","",""',
      c,
    );
    expect(l).toMatchObject({ street: "12 Main St", sic: [], city: "Middletown" });
  });

  test("pd97: tabs, and a garbled state field is cut at its control bytes", () => {
    const c = emptyCounts();
    const l = readLine(
      "pd97",
      1998,
      "ELM DINER\t12 MAIN ST \tMIDDLETOWN\tCT\x03\x0c860-555-0100\x03\x02\t06457\t860-555-0100\x03\x02\tB\t581208",
      c,
    );
    expect(l).toMatchObject({ st: "CT", phone: "8605550100", sic: ["581208"] });
  });

  test("sp2000: the header row is no row; coordinates and precision kept", () => {
    const c = emptyCounts();
    const cols = (over: Record<number, string>) =>
      Array.from({ length: 27 }, (_, i) => `"${over[i] ?? ""}"`).join(",");
    expect(readLine("sp2000", 2000, cols({ 16: "Business Indicator" }), c)).toBeNull();
    const l = readLine(
      "sp2000",
      2000,
      cols({
        2: "Elm Diner",
        3: "12 Main St",
        7: "Middletown",
        8: "CT",
        9: "06457",
        10: "860-555-0100",
        11: "06/1991",
        12: "581208",
        16: "B",
        17: "41.55",
        18: "-72.65",
        19: "3",
      }),
      c,
    );
    expect(l).toMatchObject({ since: "06/1991", lat: 41.55, lon: -72.65, prec: 3 });
    expect(c.rows).toBe(1);
  });

  test("a row that is neither B nor R, or has a bad ZIP, is malformed", () => {
    const c = emptyCounts();
    readLine("pd97", 1997, "A\tB\tC\tCT\t0645\t860-555-0100\tB\t581208", c);
    readLine("pd97", 1997, "A\tB\tC\tCT\t06457\t860-555-0100\tX\t581208", c);
    readLine("pd97", 1997, "too\tfew", c);
    expect(c).toMatchObject({ malformed: 3, business: 0 });
  });
});

describe("streamLines and the spill format", () => {
  test("lines of a Latin-1 stream, CRLF and a last line without one", async () => {
    const bytes = new Uint8Array([0x61, 0x0d, 0x0a, 0xe9, 0x0a, 0x62]);
    const out: string[] = [];
    for await (const l of streamLines(new Blob([bytes]).stream())) out.push(l);
    expect(out).toEqual(["a", "é", "b"]);
  });

  test("a listing survives its spill line", () => {
    const l = {
      year: 2000 as const,
      name: "Elm Diner",
      street: "12 Main St",
      city: "Middletown",
      st: "CT",
      zip: "06457",
      zip4: "",
      phone: "8605550100",
      sic: ["581208", "581222"],
      since: "06/1991",
      lon: -72.65,
      lat: 41.55,
      prec: 3,
    };
    expect(parseListingLine(listingLine(l))).toEqual(l);
  });
});
