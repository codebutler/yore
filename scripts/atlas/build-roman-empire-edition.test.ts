import { describe, expect, test } from "bun:test";
import { decodeGpkgLines3395, epsg3395ToWgs84 } from "./build-roman-empire-edition.ts";

describe("Roman Empire Itiner-e GeoPackage helpers", () => {
  test("epsg3395ToWgs84 matches exact forward EPSG:3395 for Rome and origin", () => {
    // Exact forward EPSG:3395 for Rome (12.4851° E, 41.8928° N)
    const a = 6378137.0;
    const f = 1 / 298.257223563;
    const e = Math.sqrt(2 * f - f * f);
    const phi = (41.8928 * Math.PI) / 180;
    const xRome = ((12.4851 * Math.PI) / 180) * a;
    const yRome =
      a *
      Math.log(
        Math.tan(Math.PI / 4 + phi / 2) *
          Math.pow((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi)), e / 2),
      );
    const [lonRome, latRome] = epsg3395ToWgs84(xRome, yRome);
    expect(lonRome).toBeCloseTo(12.4851, 6);
    expect(latRome).toBeCloseTo(41.8928, 6);

    // Origin
    const [lon0, lat0] = epsg3395ToWgs84(0, 0);
    expect(lon0).toBeCloseTo(0, 6);
    expect(lat0).toBeCloseTo(0, 6);
  });

  test("decodeGpkgLines3395 decodes a GeoPackage MultiLineStringZ blob", () => {
    // GP header (8 bytes, flags=0x01 => little-endian, no envelope) +
    // WKB MultiLineStringZ (5 + 4 bytes) + 1 LineStringZ (5 + 4 + 2*24 bytes)
    const buf = new Uint8Array(8 + 9 + 9 + 48);
    const dv = new DataView(buf.buffer);
    buf[0] = 0x47;
    buf[1] = 0x50;
    buf[3] = 0x01; // little-endian, envelope type 0
    let off = 8;
    buf[off] = 1;
    dv.setUint32(off + 1, 1005, true); // MultiLineStringZ
    off += 5;
    dv.setUint32(off, 1, true); // 1 part
    off += 4;
    buf[off] = 1;
    dv.setUint32(off + 1, 1002, true); // LineStringZ
    off += 5;
    dv.setUint32(off, 2, true); // 2 vertices
    off += 4;
    dv.setFloat64(off, 0, true);
    dv.setFloat64(off + 8, 0, true);
    dv.setFloat64(off + 16, 10, true);
    off += 24;
    dv.setFloat64(off, 1389835.2, true);
    dv.setFloat64(off + 8, 5116395.5, true);
    dv.setFloat64(off + 16, 20, true);

    const lines = decodeGpkgLines3395(buf);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveLength(2);
    expect(lines[0]?.[0]?.[0]).toBeCloseTo(0, 5);
    expect(lines[0]?.[1]?.[0]).toBeCloseTo(12.4851, 3);
    expect(lines[0]?.[1]?.[1]).toBeCloseTo(41.8928, 3);
  });
});
