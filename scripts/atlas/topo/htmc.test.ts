import { describe, expect, test } from "bun:test";
import {
  dedupeHtmcByQuadYear,
  filterHtmcSeries,
  HTMC_250K_SCALE,
  overviewCellsForSheets,
  parseHtmcCsv,
  topoTilePixelSize,
} from "./htmc.ts";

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

  test("parses real USGS historicaltopo.csv column names and prefers geotiff_url", () => {
    const csv = [
      "scan_id,map_name,primary_state,westbc,eastbc,northbc,southbc,date_on_map,imprint_year,map_scale,product_url,geotiff_url",
      "305904,Andalusia,Alabama,-88.0,-86.0,32.0,31.0,1953,1973,250000,https://prod.test/al.pdf,https://tif.test/al.tif",
    ].join("\n");

    const sheets = parseHtmcCsv(csv);
    expect(sheets).toEqual([
      {
        scanId: "305904",
        mapName: "Andalusia",
        scale: 250_000,
        dateOnMap: 1953,
        imprintYear: 1973,
        year: 1953,
        west: -88,
        south: 31,
        east: -86,
        north: 32,
        state: "Alabama",
        downloadUrl: "https://tif.test/al.tif",
      },
    ]);
  });

  test("dedupes by (quad, year) preferring latest imprintYear and builds overview cells", () => {
    const csv = [
      "scan_id,map_name,primary_state,westbc,eastbc,northbc,southbc,date_on_map,imprint_year,map_scale,geotiff_url",
      "10,Andalusia,Alabama,-88,-86,32,31,1953,1960,250000,https://t/10",
      "20,Andalusia,Alabama,-88,-86,32,31,1953,1973,250000,https://t/20",
      "30,Andalusia,Alabama,-88,-86,32,31,1970,1971,250000,https://t/30",
      "40,Montgomery,Alabama,-88,-86,33,32,1965,1966,250000,https://t/40",
    ].join("\n");

    const deduped = dedupeHtmcByQuadYear(parseHtmcCsv(csv));
    expect(deduped.map((s) => s.scanId)).toEqual(["20", "30", "40"]);

    const cells = overviewCellsForSheets(deduped, 8, 4);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toMatchObject({
      west: -88,
      south: 28,
      east: -80,
      north: 32,
      year: 1970,
    });
    expect(cells[0]?.sheets.map((s) => s.scanId)).toEqual(["30"]);
    expect(cells[1]).toMatchObject({
      west: -88,
      south: 32,
      east: -80,
      north: 36,
      year: 1965,
    });
    expect(cells[1]?.sheets.map((s) => s.scanId)).toEqual(["40"]);

    const csvTwoInSameCell = [
      "scan_id,map_name,primary_state,westbc,eastbc,northbc,southbc,date_on_map,imprint_year,map_scale,geotiff_url",
      "10,North Quad,Alabama,-88,-86,32,31,1970,1971,250000,https://t/10",
      "20,South Quad,Alabama,-88,-86,31,30,1965,1966,250000,https://t/20",
    ].join("\n");
    const cellsWithBoth = overviewCellsForSheets(parseHtmcCsv(csvTwoInSameCell), 8, 4);
    expect(cellsWithBoth).toHaveLength(1);
    expect(cellsWithBoth[0]?.year).toBe(1970);
    expect(cellsWithBoth[0]?.sheets.map((s) => s.scanId)).toEqual(["20", "10"]);
  });

  test("computes cos(midLat)-compensated multiples-of-8 pixel dimensions", () => {
    expect(topoTilePixelSize(-88, 31, -86, 32, 400)).toEqual([680, 400]);
    expect(topoTilePixelSize(-150, 60, -147, 61, 400)).toEqual([592, 400]);
    expect(topoTilePixelSize(-73, 41, -72.9, 41.05, 100)).toEqual([64, 64]);
  });
});
