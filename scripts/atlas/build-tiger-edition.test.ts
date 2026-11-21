// A failed build must exit non-zero and clean up after itself. A national
// 1999 build once died on a malformed RT1 line and a driver script reported
// it as "exit 0" (its `$?` read the status of an `echo "$(date)"`), with the
// work directory left in $TMPDIR. This drives the real script on a one-state
// mirror whose every county has a corrupted line.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { storedZip } from "./tiger/stored-zip.ts";

const FIXTURE = join(import.meta.dir, "../../test-fixtures/tiger/09007/1999");
const CT_1999 = ["09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015"];

/**
 * Runs the real build on a CT 1999 mirror whose eight counties are each the
 * 09007 fixture, `edit` changing a county's files first.
 */
function failedBuild(edit: (county: string, name: string, bytes: Buffer) => Buffer): {
  exitCode: number | null;
  stderr: string;
  work: string;
  out: string;
  cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), "tiger-fail-test-"));
  const mirror = join(root, "mirror");
  mkdirSync(join(mirror, "1999/TIGER1999/CT"), { recursive: true });
  const files = [];
  for (const c of CT_1999) {
    const members: [string, Uint8Array][] = [];
    for (const name of readdirSync(FIXTURE)) {
      const bytes = edit(c, name, gunzipSync(readFileSync(join(FIXTURE, name))));
      members.push([name.replace("09007", c).replace(/\.gz$/, ""), bytes]);
    }
    const zip = storedZip(members);
    const path = `TIGER1999/CT/tgr${c}.zip`;
    writeFileSync(join(mirror, "1999", path), zip);
    files.push({
      path,
      bytes: zip.length,
      sha256: createHash("sha256").update(zip).digest("hex"),
      source: "census",
    });
  }
  writeFileSync(join(mirror, "1999/manifest.json"), JSON.stringify({ year: 1999, files }));
  const out = join(root, "out/atlas-1999.iso");
  const work = join(root, "work");
  // A previous build's disc at --out: a failure before this run writes its
  // own leaves it alone.
  mkdirSync(join(root, "out"));
  writeFileSync(out, "previous disc");
  const r = Bun.spawnSync(
    [
      process.execPath,
      join(import.meta.dir, "build-tiger-edition.mjs"),
      "--year",
      "1999",
      "--states",
      "09",
      "--source",
      `dir:${mirror}`,
      "--any-tippecanoe",
      "--out",
      out,
      "--work",
      work,
    ],
    { env: { ...process.env, ATLAS_POOL: "2" } },
  );
  return {
    exitCode: r.exitCode,
    stderr: r.stderr.toString(),
    work,
    out,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a build that fails on a malformed record exits 1 and leaves no work directory", () => {
  // COUSUBR (columns 146–150) partly 0xFF in every RT1 (all 0xFF is a
  // counted quirk since the 1999 AK survey; partly is still malformed).
  const b = failedBuild((_c, name, bytes) =>
    name.endsWith(".RT1.gz") ? bytes.fill(0xff, 145, 149) : bytes,
  );
  try {
    expect(b.stderr).toContain("COUSUBR is not numeric");
    expect(b.stderr).toContain(`build failed; removed ${b.work}`);
    expect(b.exitCode).toBe(1);
    expect(existsSync(b.work)).toBe(false);
    expect(readFileSync(b.out, "utf8")).toBe("previous disc");
  } finally {
    b.cleanup();
  }
}, 60_000);

test("a build whose boundary copies disagree fails in the routing stage with exit 1", () => {
  // Like national 2002's failure (A21 vs A41, now resolved by keeping the
  // more major class): one county files a chain A45 that another files A41,
  // two sub-codes of one class, which nothing resolves. Line 2 of the
  // fixture's RT1 is an A41 (CFCC at columns 56–58).
  const b = failedBuild((c, name, bytes) => {
    if (c !== "09003" || !name.endsWith(".RT1.gz")) return bytes;
    const line2 = bytes.indexOf(10) + 1;
    expect(bytes.subarray(line2 + 55, line2 + 58).toString()).toBe("A41");
    bytes.write("A45", line2 + 55, "latin1");
    return bytes;
  });
  try {
    expect(b.stderr).toContain("copies disagree");
    expect(b.stderr).toContain('duplicate copies differ in cfcc: "A41" vs "A45"');
    expect(b.exitCode).toBe(1);
    expect(existsSync(b.work)).toBe(false);
  } finally {
    b.cleanup();
  }
}, 60_000);

test("a shapefile year builds the street format only", () => {
  const r = Bun.spawnSync([
    process.execPath,
    join(import.meta.dir, "build-tiger-edition.mjs"),
    "--year",
    "2010",
    "--states",
    "09",
    "--format",
    "pmtiles",
  ]);
  expect(r.stderr.toString()).toContain("shapefile years build the street format only");
  expect(r.exitCode).toBe(2);
});
