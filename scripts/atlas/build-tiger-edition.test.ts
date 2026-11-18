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
import { crc32, gunzipSync } from "node:zlib";

const FIXTURE = join(import.meta.dir, "../../test-fixtures/tiger/09007/1999");
const CT_1999 = ["09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015"];

/** A zip of `files`, stored (no compression): enough for `unzip -p`. */
function storedZip(files: [name: string, bytes: Uint8Array][]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = new TextEncoder().encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 10, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, n.length, true);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 10, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, n.length, true);
    dir.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    central.push(new Uint8Array(dir.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return Buffer.concat([...parts, ...central, new Uint8Array(end.buffer)]);
}

test("a build that fails on a malformed record exits 1 and leaves no work directory", () => {
  const root = mkdtempSync(join(tmpdir(), "tiger-fail-test-"));
  try {
    const mirror = join(root, "mirror");
    const dir = join(mirror, "1999/TIGER1999/CT");
    mkdirSync(dir, { recursive: true });
    const files = [];
    for (const c of CT_1999) {
      const members: [string, Uint8Array][] = [];
      for (const name of readdirSync(FIXTURE)) {
        let bytes: Uint8Array = gunzipSync(readFileSync(join(FIXTURE, name)));
        if (name.endsWith(".RT1.gz")) {
          // The real failure: COUSUBR (columns 146–150) of 0xFF bytes.
          bytes = Buffer.from(bytes);
          bytes.fill(0xff, 145, 150);
        }
        members.push([name.replace("09007", c.slice(0, 5)).replace(/\.gz$/, ""), bytes]);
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
    // A previous build's disc at --out: a failure before this run writes
    // its own leaves it alone.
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
    const stderr = r.stderr.toString();
    expect(stderr).toContain("COUSUBR is not numeric");
    expect(stderr).toContain(`build failed; removed ${work}`);
    expect(r.exitCode).toBe(1);
    expect(existsSync(work)).toBe(false);
    expect(readFileSync(out, "utf8")).toBe("previous disc");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
