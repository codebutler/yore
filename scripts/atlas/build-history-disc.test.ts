import { beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { getPackage } from "../../sdk/system/packages/internal/registry.ts";
import { manifest } from "../../apps/atlas/manifest.ts";
import {
  appPackages,
  bindAppRuntime,
  ownerOfPackage,
  type AppFactoryContext,
} from "../../sdk/system/apps.ts";
import { createAppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { openHistory, type FormerPlace } from "../../apps/atlas/history/format.ts";
import { readBox } from "../../apps/atlas/history/read-box.testing.ts";
import { isoMeta, isoReader } from "./tiger/iso-files.ts";
import { buildHistoryDisc, CT_FIXTURE_DIR } from "./build-history-disc.mjs";

// Building a disc shells out to xorriso and encodes every CT clip.
const BUILD_MS = 120_000;

type Report = Awaited<ReturnType<typeof buildHistoryDisc>>;

const TRANSVERSE_MERCATOR =
  'PROJCS["NAD_1983_UTM_Zone_18N",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-75.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

describe("the CT history disc", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-history-test-"));
  const out = join(dir, "ct.iso");
  let report: Report;
  let iso: Uint8Array;

  beforeAll(async () => {
    report = await buildHistoryDisc({ fixture: "ct", out });
    iso = new Uint8Array(readFileSync(out));
  }, BUILD_MS);

  test("reads back off the ISO: meta.json, history.bin and the places", async () => {
    const file = await isoReader(iso);
    const meta = isoMeta(file) as {
      format: string;
      history: {
        file: string;
        places: string;
        layers: string[];
        railYears: [number, number];
        interstateYears: [number, number];
      };
    };
    expect(meta.format).toBe("history");
    expect(meta.history).toMatchObject({
      file: "history.bin",
      places: "history/places.json.gz",
      layers: ["rail", "canal", "steamboat", "county", "interstate"],
    });
    // The CT railroad clip's InOpBy range.
    expect(meta.history.railYears).toEqual([1835, 1911]);
    // The earliest and latest opening years PR-511 gives a placed CT segment.
    expect(meta.history.interstateYears).toEqual([1943, 1990]);
    const bin = file("/history.bin");
    expect(bin.length).toBe(report.parts["history.bin"]);
    const reader = await openHistory(new Blob([bin.slice()]));
    const lines = await readBox(reader, [-180e6, -90e6, 180e6, 90e6], 0, ["canal"]);
    expect(lines[0]?.starts.length).toBe(report.onDisc.canal + 1);
    const places = JSON.parse(
      gunzipSync(file("/history/places.json.gz")).toString(),
    ) as FormerPlace[];
    expect(places.length).toBe(333);
  });

  test("counts", () => {
    expect(report.counts.canal).toBe(155);
    // The committed Newberry clip is the 21 versions covering Middletown (SOURCES.md).
    expect(report.counts.countyVersions).toBe(21);
    expect(report.counts.places).toBe(333);
    expect(report.counts.placesNoCoords).toBe(863);
    expect(report.bytes).toBe(iso.length);
    expect(report.sha256).toBe(createHash("sha256").update(iso).digest("hex"));
    // One canal opens and closes in 1847, so it draws in no year: the encoder
    // refuses it, and the report lists it.
    expect(report.refused).toEqual([
      {
        layer: "canal",
        from: 1847,
        until: 1847,
        building: null,
        at: [-85.161238, 39.902694],
        problem: "until 1847 is not after from 1847 (it never draws)",
      },
    ]);
    // The other 154 canal pieces, and the 376 railroad pieces, are joined
    // where two of them meet end to end with the same years (history/chain.ts).
    expect(report.onDisc.canal).toBe(139);
    expect(report.counts.rail).toBe(376);
    expect(report.onDisc.rail).toBe(231);
  });

  test("I-291 and I-691 are listed unplaced, by the mileage check", () => {
    for (const route of ["291", "691"]) {
      const u = report.unplaced.filter((x) => x.state === 9 && x.route === route);
      expect(u.length).toBeGreaterThan(0);
      expect(u.every((x) => x.reason === "mileage")).toBe(true);
    }
    expect(report.counts.interstateUnplaced).toBe(report.unplaced.length);
    const ix = report.interstates;
    const reasons = Object.values(ix.byReason).reduce((n, r) => n + r.segments, 0);
    expect(reasons).toBe(report.unplaced.length);
    expect(ix.placedSegments + report.unplaced.length).toBe(ix.segments);
  });

  test("the report names its sources", () => {
    const ids = new Set(report.sources.map((s) => s.id));
    for (const id of ["atack-rail", "atack-canals", "newberry-ct", "gnis-hist", "nhpn-ds6"])
      expect(ids.has(id as never)).toBe(true);
    for (const s of report.sources) expect(s.path.startsWith("test-fixtures/")).toBe(true);
  });

  test(
    "building twice gives the same bytes",
    async () => {
      const again = join(dir, "again.iso");
      const r = await buildHistoryDisc({ fixture: "ct", out: again });
      expect(r.sha256).toBe(report.sha256);
      expect(readFileSync(again + ".json", "utf8")).toBe(readFileSync(out + ".json", "utf8"));
    },
    BUILD_MS,
  );

  test("a source with an unsupported projection stops the build and writes no file", async () => {
    const bad = join(dir, "bad");
    cpSync(CT_FIXTURE_DIR, bad, { recursive: true });
    writeFileSync(join(bad, "rail.prj"), TRANSVERSE_MERCATOR);
    const target = join(dir, "bad.iso");
    // readShapefile names the file: "rail.prj: unsupported projection (PROJECTION …)".
    let threw: unknown = null;
    try {
      await buildHistoryDisc({ fixtureDir: bad, out: target });
    } catch (e) {
      threw = e;
    }
    expect(String(threw)).toMatch(/rail\.prj: unsupported projection/);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(target + ".json")).toBe(false);
    expect(existsSync(target + ".tmp")).toBe(false);
  });

  test("a fresh build equals the committed fixture, byte for byte", () => {
    const committed = readFileSync("test-fixtures/atlas-history-ct.iso");
    expect(Buffer.from(iso).equals(committed)).toBe(true);
  });

  test("the committed fixture matches its committed report", () => {
    const committed = new Uint8Array(readFileSync("test-fixtures/atlas-history-ct.iso"));
    const json = JSON.parse(readFileSync("test-fixtures/atlas-history-ct.iso.json", "utf8")) as {
      bytes: number;
      sha256: string;
    };
    expect(json.bytes).toBe(committed.length);
    expect(json.sha256).toBe(createHash("sha256").update(committed).digest("hex"));
    expect(committed.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe("the atlas-history package", () => {
  test("the registry row waits for publishing", () => {
    expect(getPackage("atlas-history")).toEqual({
      pkgId: "atlas-history",
      title: "Atlas History",
      isoName: "atlas-history.iso",
      channel: true,
      url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-history/1.iso",
      bytes: 0,
      sha256: "0".repeat(64),
      version: 1,
      volumeName: "Atlas History",
    });
  });

  test("Atlas offers it, optional", () => {
    // A runtime whose one app is Atlas, as sdk/wren/modules.test.ts binds one.
    const release = bindAppRuntime(
      createAppRuntime({
        catalog: { atlas: manifest },
        events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
        scheduling: {
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          scheduleFrame: () => () => {},
        },
        windows: { showHideMilliseconds: 0, close: () => Promise.resolve(true) },
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: () => Promise.reject(new Error("No development host")),
      }),
    );
    try {
      expect(appPackages("atlas").find((p) => p.id === "atlas-history")).toMatchObject({
        optional: true,
        group: "Extras",
      });
      expect(ownerOfPackage("atlas-history")).toBe("atlas");
    } finally {
      release();
    }
  });
});
