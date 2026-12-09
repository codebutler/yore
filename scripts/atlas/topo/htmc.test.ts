import { describe, expect, test } from "bun:test";
import { filterHtmcSeries, HTMC_250K_SCALE, parseHtmcCsv } from "./htmc.ts";

describe("USGS HTMC CSV parser", () => {
  test("parses quoted CSV fields, year fallback, and normalized headers", () => {
    const csv = [
      "\uFEFFScan_ID,Map_Name,Scale,Date_On_Map,Imprint_Year,N_Lat,S_Lat,E_Long,W_Long,Primary_State,Product_URL",
      '1001,"San Francisco, ""Bay"" Area",250000,1956,1958,38.0,37.0,-122.0,-124.0,CA,https://example.test/sf.tif',
      '1002,"Seattle, North",250000,,1962,48.0,47.0,-122.0,-124.0,WA,https://example.test/sea.tif',
      '1003,"Local Quad",24000,N/A,,47.625,47.5,-122.25,-122.375,WA,https://example.test/quad.tif',
      "",
    ].join("\r\n");

    const sheets = parseHtmcCsv(csv);
    expect(sheets).toHaveLength(3);
    expect(sheets[0]).toEqual({
      scanId: "1001",
      mapName: 'San Francisco, "Bay" Area',
      scale: 250_000,
      dateOnMap: 1956,
      imprintYear: 1958,
      year: 1956,
      west: -124.0,
      south: 37.0,
      east: -122.0,
      north: 38.0,
      state: "CA",
      downloadUrl: "https://example.test/sf.tif",
    });
    expect(sheets[1]?.dateOnMap).toBe(0);
    expect(sheets[1]?.imprintYear).toBe(1962);
    expect(sheets[1]?.year).toBe(1962);
    expect(sheets[2]?.year).toBe(0);
  });

  test("prefers download_url when present and handles LF line endings", () => {
    const csv = [
      "scan_id,map_name,scale,date_on_map,imprint_year,n_lat,s_lat,e_long,w_long,primary_state,download_url,product_url",
      "2001,Boston,250000,1954,1955,43,42,-70,-72,MA,https://dl.test/bos.tif,https://prod.test/bos",
    ].join("\n");

    const sheets = parseHtmcCsv(csv);
    expect(sheets[0]?.downloadUrl).toBe("https://dl.test/bos.tif");
  });

  test("throws descriptive errors on missing columns or invalid bounds", () => {
    expect(() => parseHtmcCsv("")).toThrow(/missing header/i);
    expect(() => parseHtmcCsv("scan_id,map_name\n1,Test")).toThrow(
      /missing required column.*scale/i,
    );
    expect(() =>
      parseHtmcCsv("scan_id,map_name,scale,n_lat,s_lat,e_long,w_long\n1,Bad,-1,40,39,-70,-72"),
    ).toThrow(/scale must be positive/i);
    expect(() =>
      parseHtmcCsv(
        "scan_id,map_name,scale,n_lat,s_lat,e_long,w_long\n1,InvertedLon,250000,40,39,-74,-72",
      ),
    ).toThrow(/invalid bounds/i);
    expect(() =>
      parseHtmcCsv(
        "scan_id,map_name,scale,n_lat,s_lat,e_long,w_long\n1,InvertedLat,250000,38,39,-70,-72",
      ),
    ).toThrow(/invalid bounds/i);
  });

  test("filters by scale, state, and year range", () => {
    const csv = [
      "scan_id,map_name,scale,date_on_map,imprint_year,n_lat,s_lat,e_long,w_long,primary_state,download_url",
      "1,SF,250000,1955,1956,38,37,-122,-124,CA,https://t/1",
      "2,LA,250000,1975,1975,35,34,-118,-120,ca,https://t/2",
      "3,Seattle,250000,1962,1962,48,47,-122,-124,WA,https://t/3",
      "4,SF Quad,24000,1955,1955,37.8,37.7,-122.3,-122.5,CA,https://t/4",
      "5,Undated,250000,,,39,38,-121,-123,CA,https://t/5",
    ].join("\n");

    const sheets = parseHtmcCsv(csv);
    expect(
      filterHtmcSeries(sheets, {
        scale: HTMC_250K_SCALE,
        states: ["ca"],
        minYear: 1950,
        maxYear: 1970,
      }).map((s) => s.scanId),
    ).toEqual(["1"]);

    expect(filterHtmcSeries(sheets, { scale: 250_000 }).map((s) => s.scanId)).toEqual([
      "1",
      "2",
      "3",
      "5",
    ]);
  });
});
