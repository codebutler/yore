import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { manifest } from "../../apps/atlas/manifest.ts";
import {
  decodeTopoDirectory,
  readTopoHeader,
  selectTopoTiles,
  type TopoTileInput,
} from "../../apps/atlas/topo/format.ts";
import { getPackage } from "../../sdk/system/packages/internal/registry.ts";
import { assembleTopoDisc, TOPO_FILE, VOLUME_LABEL } from "./build-topo-disc.mjs";
import { isoMeta, isoReader } from "./tiger/iso-files.ts";

const BUILD_MS = 60_000;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const fakePng = (tag: number): Uint8Array =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag]);

describe("the atlas-topo disc builder", () => {
  test(
    "assembles a deterministic ISO and reads back ATT1 tiles and meta.json",
    async () => {
      const tiles: TopoTileInput[] = [
        {
          z: 6,
          west: -124,
          south: 37,
          east: -122,
          north: 38,
          year: 1956,
          scale: 250_000,
          sheet: "San Francisco",
          mime: 0,
          bytes: fakePng(1),
        },
        {
          z: 6,
          west: -124,
          south: 37,
          east: -122,
          north: 38,
          year: 1978,
          scale: 250_000,
          sheet: "San Francisco",
          mime: 1,
          bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        },
        {
          z: 8,
          west: -122.5,
          south: 37.5,
          east: -122.0,
          north: 38.0,
          year: 0,
          scale: 24_000,
          sheet: "Oakland West",
          mime: 2,
          bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
        },
      ];

      const a = assembleTopoDisc({ tiles, scale: 250_000 });
      const b = assembleTopoDisc({ tiles: tiles.slice().reverse(), scale: 250_000 });
      expect(a.report.volumeLabel).toBe(VOLUME_LABEL);
      expect(a.report.years).toEqual([1956, 1978]);
      expect(sha(a.iso)).toBe(sha(b.iso));

      const file = await isoReader(a.iso);
      const meta = isoMeta(file);
      expect(meta).toEqual({
        format: "topo",
        topo: {
          file: TOPO_FILE,
          tiles: 3,
          scale: 250_000,
          years: [1956, 1978],
        },
      });

      const bin = file(`/${TOPO_FILE}`);
      const hdr = readTopoHeader(bin);
      expect(hdr.count).toBe(3);
      const rawDir = new Uint8Array(
        inflateRawSync(bin.subarray(hdr.dirOffset, hdr.dirOffset + hdr.dirLen)),
      );
      const index = decodeTopoDirectory(rawDir, hdr.dirOffset);
      expect(index.count).toBe(3);

      const picked1960 = selectTopoTiles(index, [-123.5, 37.2, -122.2, 37.9], 2.0, 1960);
      expect(picked1960.map((t) => t.year)).toEqual([1956]);
      const tileEntry = picked1960[0];
      expect(tileEntry).toBeDefined();
      if (!tileEntry) throw new Error("expected selected tile");
      expect(bin.subarray(tileEntry.offset, tileEntry.offset + tileEntry.length)).toEqual(
        fakePng(1),
      );
    },
    BUILD_MS,
  );

  test(
    "CLI builds ISO + JSON report from --tiles-manifest",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "atlas-topo-test-"));
      try {
        const tilePath = join(dir, "sf-1956.png");
        writeFileSync(tilePath, fakePng(42));
        const manifestPath = join(dir, "tiles.json");
        writeFileSync(
          manifestPath,
          JSON.stringify([
            {
              z: 6,
              west: -124,
              south: 37,
              east: -122,
              north: 38,
              year: 1956,
              sheet: "San Francisco",
              file: "sf-1956.png",
            },
          ]),
        );
        const outIso = join(dir, "atlas-topo.iso");
        const proc = Bun.spawnSync(
          [
            "bun",
            "scripts/atlas/build-topo-disc.mjs",
            "--tiles-manifest",
            manifestPath,
            "--out",
            outIso,
          ],
          { cwd: process.cwd() },
        );
        expect(proc.exitCode).toBe(0);

        const isoBytes = new Uint8Array(readFileSync(outIso));
        const report = JSON.parse(readFileSync(`${outIso}.json`, "utf8")) as {
          bytes: number;
          sha256: string;
          tiles: number;
          years: [number, number] | null;
        };
        expect(report.bytes).toBe(isoBytes.length);
        expect(report.sha256).toBe(sha(isoBytes));
        expect(report.tiles).toBe(1);
        expect(report.years).toEqual([1956, 1956]);

        const file = await isoReader(isoBytes);
        const hdr = readTopoHeader(file(`/${TOPO_FILE}`));
        expect(hdr.count).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    BUILD_MS,
  );
});

describe("the atlas-topo package", () => {
  test("registry row aligns with un-published placeholder", () => {
    expect(getPackage("atlas-topo")).toEqual({
      pkgId: "atlas-topo",
      title: "Atlas Historical Topo",
      isoName: "atlas-topo.iso",
      channel: true,
      url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-topo/1.iso",
      bytes: 0,
      sha256: "0".repeat(64),
      version: 1,
      volumeName: "Atlas Topo",
    });
  });

  test("Atlas manifest lists atlas-topo under Extras (optional)", () => {
    expect(manifest.packages.find((p) => p.id === "atlas-topo")).toMatchObject({
      optional: true,
      group: "Extras",
    });
  });
});
