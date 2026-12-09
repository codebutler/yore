import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atIndex, must } from "../../../apps/atlas/must.ts";
import { inHawaiiGrid, nad27ToNad83Covered, oldHawaiianToNad83 } from "../tiger/datum.ts";
import { readAgfParks, readStreetsIsoParks } from "./agf-parks.ts";

interface SyntheticRecord {
  label: string;
  parts: { flag: 0 | 1; pts: readonly [number, number][] }[];
}

function buildAgfPair(records: readonly SyntheticRecord[]): {
  index: Uint8Array;
  geometry: Uint8Array;
} {
  const HEADER = 0xfe;
  const STRIDE = 73;
  const geomStart = 0x100;
  const chunks = Array.from({ length: geomStart }, () => 0);
  const index = new Uint8Array(HEADER + records.length * STRIDE + 2);
  const idxDv = new DataView(index.buffer);
  const latin1 = new TextEncoder();

  const pushU32 = (v: number) => {
    chunks.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  };
  const pushI32 = (v: number) => {
    pushU32(v | 0);
  };

  for (let i = 0; i < records.length; i++) {
    const rec = atIndex(records, i);
    const geomOff = chunks.length;
    pushU32(rec.parts.length);
    for (let p = 0; p < rec.parts.length; p++) {
      const part = atIndex(rec.parts, p);
      if (p > 0) pushU32(part.flag);
      pushU32(part.pts.length);
      for (const [x, y] of part.pts) {
        pushI32(x);
        pushI32(y);
      }
    }
    const geomLen = chunks.length - geomOff;

    const nameOff = chunks.length;
    const rawLabel = latin1.encode(rec.label);
    for (const b of rawLabel) chunks.push(b);
    chunks.push(0);
    const nameLen = rawLabel.length + 1;

    const at = HEADER + i * STRIDE;
    idxDv.setUint32(at + 2, nameOff, true);
    idxDv.setUint16(at + 6, nameLen, true);
    idxDv.setUint32(at + 8, geomOff, true);
    idxDv.setUint16(at + 12, geomLen, true);
  }

  const geometry = new Uint8Array(chunks);
  new DataView(geometry.buffer).setUint32(0xb2, records.length, true);
  return { index, geometry };
}

describe("agf-parks", () => {
  test("parses outer rings, holes, CONUS/HI/AK datum shifts, and blank-state Alaska inference", () => {
    // 1) CONUS multi-part park with a hole (Yosemite area)
    const conusOuter: [number, number][] = [
      [-119_600_000, 37_700_000],
      [-119_500_000, 37_700_000],
      [-119_500_000, 37_800_000],
    ];
    const conusHole: [number, number][] = [
      [-119_580_000, 37_720_000],
      [-119_520_000, 37_720_000],
      [-119_520_000, 37_780_000],
    ];
    // 2) Hawaii park using Old Hawaiian -> NAD83 shift
    const hiPts: [number, number][] = [
      [-155_500_000, 19_400_000],
      [-155_450_000, 19_400_000],
      [-155_450_000, 19_450_000],
    ];
    const [hiLon0, hiLat0] = atIndex(hiPts, 0);
    expect(inHawaiiGrid(hiLon0, hiLat0)).toBe(true);
    // 3) Blank-state Alaska park (mirrors Wrangell-St. Elias in US_PARKS)
    const akPts: [number, number][] = [
      [-140_330_000, 59_730_000],
      [-140_200_000, 59_730_000],
      [-140_200_000, 59_800_000],
    ];

    const { index, geometry } = buildAgfPair([
      {
        label: "Yosemite Valley   \x04CA",
        parts: [
          { flag: 0, pts: conusOuter },
          { flag: 1, pts: conusHole },
        ],
      },
      {
        label: "Hawaii Volcanoes\x04HI",
        parts: [{ flag: 0, pts: hiPts }],
      },
      {
        label: "Wrangell-St Elias National Par",
        parts: [{ flag: 0, pts: akPts }],
      },
    ]);

    const rows = readAgfParks(index, geometry, 0);
    expect(rows).toHaveLength(3);
    const r0 = atIndex(rows, 0);
    expect(r0.name).toBe("Yosemite Valley");
    expect(r0.state).toBe("CA");
    expect(r0.tier).toBe(0);
    expect(r0.rings).toHaveLength(2);
    expect(atIndex(r0.rings, 0).hole).toBe(false);
    expect(atIndex(r0.rings, 1).hole).toBe(true);
    const conusExpected = must(
      nad27ToNad83Covered(-119_600_000, 37_700_000),
      "CONUS point in NAD27 grid",
    );
    expect(atIndex(r0.rings, 0).lon[0]).toBeCloseTo(conusExpected[0] / 1e6, 6);
    expect(atIndex(r0.rings, 0).lat[0]).toBeCloseTo(conusExpected[1] / 1e6, 6);

    const r1 = atIndex(rows, 1);
    expect(r1.state).toBe("HI");
    const hiExpected = oldHawaiianToNad83(hiLon0, hiLat0);
    expect(atIndex(r1.rings, 0).lon[0]).toBeCloseTo(hiExpected[0] / 1e6, 6);
    expect(atIndex(r1.rings, 0).lat[0]).toBeCloseTo(hiExpected[1] / 1e6, 6);

    const r2 = atIndex(rows, 2);
    expect(r2.name).toBe("Wrangell-St Elias National Par");
    expect(r2.state).toBe("AK");
  });

  test("rejects malformed index or unsupported part flags", () => {
    const { index, geometry } = buildAgfPair([
      {
        label: "Bad Park\x04CT",
        parts: [
          {
            flag: 0,
            pts: [
              [-72_660_000, 41_550_000],
              [-72_650_000, 41_550_000],
              [-72_650_000, 41_560_000],
            ],
          },
          {
            flag: 0,
            pts: [
              [-72_640_000, 41_550_000],
              [-72_630_000, 41_550_000],
              [-72_630_000, 41_560_000],
            ],
          },
        ],
      },
    ]);
    expect(() => readAgfParks(index.subarray(0, index.length - 1), geometry, 1)).toThrow(
      /invalid Atlas\*GIS parks index/,
    );

    const geomOff = new DataView(index.buffer).getUint32(0xfe + 8, true);
    // Corrupt part 1 flag from 0 to 9.
    const corruptGeom = geometry.slice();
    new DataView(corruptGeom.buffer).setUint32(geomOff + 4 + 4 + 3 * 8, 9, true);
    expect(() => readAgfParks(index, corruptGeom, 1)).toThrow(/unsupported part flag/);
  });

  test("readStreetsIsoParks rejects an ISO whose sha256 does not match STREETS_ISO_SHA256", () => {
    const dir = mkdtempSync(join(tmpdir(), "bad-streets-iso-"));
    try {
      const fakeIso = join(dir, "fake.iso");
      writeFileSync(fakeIso, "not-a-streets-iso");
      expect(() => readStreetsIsoParks(fakeIso)).toThrow(/not the STREETS disc/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
