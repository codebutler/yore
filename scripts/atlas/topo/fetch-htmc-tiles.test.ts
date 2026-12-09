import { describe, expect, test } from "bun:test";
import {
  buildGdalExpandArgs,
  buildGdalJpegArgs,
  buildGdalWarpArgs,
  CD_BUDGET_BYTES,
  parseCliArgs,
} from "../fetch-htmc-tiles.mjs";

describe("HTMC tile fetcher helpers", () => {
  test("buildGdalExpandArgs handles paletted, grayscale, and RGB/RGBA sources", () => {
    expect(
      buildGdalExpandArgs({
        srcPath: "/tmp/in.tif",
        vrtPath: "/tmp/out.vrt",
        bandCount: 1,
        hasColorTable: true,
      }),
    ).toEqual(["-q", "-of", "VRT", "-expand", "rgb", "/tmp/in.tif", "/tmp/out.vrt"]);

    expect(
      buildGdalExpandArgs({
        srcPath: "/tmp/in.tif",
        vrtPath: "/tmp/out.vrt",
        bandCount: 1,
        hasColorTable: false,
      }),
    ).toEqual(["-q", "-of", "VRT", "-b", "1", "-b", "1", "-b", "1", "/tmp/in.tif", "/tmp/out.vrt"]);

    expect(
      buildGdalExpandArgs({
        srcPath: "/tmp/in.tif",
        vrtPath: "/tmp/out.vrt",
        bandCount: 3,
        hasColorTable: false,
      }),
    ).toBeNull();
  });

  test("buildGdalWarpArgs and buildGdalJpegArgs construct exact GDAL flags", () => {
    expect(
      buildGdalWarpArgs({
        srcPath: "/tmp/in.vrt",
        dstPath: "/tmp/warp.tif",
        west: -88,
        south: 31,
        east: -86,
        north: 32,
        width: 680,
        height: 400,
      }),
    ).toEqual([
      "-q",
      "-overwrite",
      "-t_srs",
      "EPSG:4326",
      "-te",
      "-88",
      "31",
      "-86",
      "32",
      "-ts",
      "680",
      "400",
      "-r",
      "bilinear",
      "-dstnodata",
      "255",
      "/tmp/in.vrt",
      "/tmp/warp.tif",
    ]);

    expect(
      buildGdalJpegArgs({ srcPath: "/tmp/warp.tif", dstPath: "/tmp/tile.jpg", quality: 72 }),
    ).toEqual([
      "-q",
      "-of",
      "JPEG",
      "-co",
      "QUALITY=72",
      "-b",
      "1",
      "-b",
      "2",
      "-b",
      "3",
      "/tmp/warp.tif",
      "/tmp/tile.jpg",
    ]);
  });

  test("parseCliArgs parses defaults, flags, and rejects invalid arguments", () => {
    expect(parseCliArgs([])).toEqual({
      out: "data/atlas/_dist/atlas-topo.iso",
      states: [],
      pxPerDeg: 400,
      quality: 72,
      jobs: 4,
      maxBytes: CD_BUDGET_BYTES,
      overviews: true,
    });

    expect(
      parseCliArgs([
        "--out",
        "/tmp/topo.iso",
        "--work-dir",
        "/tmp/work",
        "--states",
        "Connecticut, Rhode Island",
        "--max-sheets",
        "10",
        "--px-per-deg",
        "300",
        "--quality",
        "68",
        "--jobs",
        "2",
        "--max-bytes",
        "500000000",
        "--no-overviews",
      ]),
    ).toEqual({
      out: "/tmp/topo.iso",
      workDir: "/tmp/work",
      states: ["Connecticut", "Rhode Island"],
      maxSheets: 10,
      pxPerDeg: 300,
      quality: 68,
      jobs: 2,
      maxBytes: 500_000_000,
      overviews: false,
    });

    expect(() => parseCliArgs(["--quality", "5"])).toThrow(/quality/i);
    expect(() => parseCliArgs(["--unknown"])).toThrow(/unknown argument/i);
  });
});
