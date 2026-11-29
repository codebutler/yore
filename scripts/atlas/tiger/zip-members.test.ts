// archive.mjs `zipDataMembers`, on real zips through `unzip`: the hashes the
// Census oracle compares when a shapefile zip was re-packaged.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memberBytes, zipDataMembers } from "./archive.mjs";
import { storedZip } from "./stored-zip.ts";
import { sameDataMembers } from "./uchicago.ts";

let root = "";
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

const bytes = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => createHash("sha256").update(bytes(s)).digest("hex");

/** Writes a zip of `members` and answers its path. */
function zip(name: string, members: [string, string][]): string {
  root ||= mkdtempSync(join(tmpdir(), "zip-members-test-"));
  const path = join(root, name);
  writeFileSync(path, storedZip(members.map(([n, t]) => [n, bytes(t)])));
  return path;
}

const DATA: [string, string][] = [
  ["tl_2024_09130_edges.dbf", "dbf rows"],
  ["tl_2024_09130_edges.shp", "shapes"],
  ["tl_2024_09130_edges.shx", "index"],
  ["tl_2024_09130_edges.prj", "GEOGCS[...]"],
  ["tl_2024_09130_edges.cpg", "UTF-8"],
];

test("the data members' sha256, the metadata left out", async () => {
  const m = await zipDataMembers(
    zip("uchicago.zip", [...DATA, ["tl_2024_09130_edges.shp.iso.xml", "<metadata 2024-09/>"]]),
  );
  expect(m).toEqual(Object.fromEntries(DATA.map(([n, t]) => [n, sha(t)])));
});

test("a re-packaged zip (new metadata) has the same data; a changed .shp does not", async () => {
  const before = await zipDataMembers(
    zip("before.zip", [...DATA, ["tl_2024_09130_edges.shp.iso.xml", "<metadata 2024-09/>"]]),
  );
  const repackaged = await zipDataMembers(
    zip("after.zip", [["tl_2024_09130_edges.shp.iso.xml", "<metadata 2025-06/>"], ...DATA]),
  );
  const changed = await zipDataMembers(
    zip(
      "changed.zip",
      DATA.map(([n, t]) => [n, n.endsWith(".shp") ? "other shapes" : t]),
    ),
  );
  if (!before || !repackaged || !changed) throw new Error("no data members read");
  expect(sameDataMembers(before, repackaged)).toBe(true);
  expect(sameDataMembers(before, changed)).toBe(false);
});

test("a zip with no data members answers null", async () => {
  expect(await zipDataMembers(zip("meta.zip", [["readme.xml", "<x/>"]]))).toBeNull();
});

/** Why `memberBytes` refused the edges member, or null when it read it. */
async function refusal(path: string): Promise<string | null> {
  return memberBytes(path, "tl_2010_54013_edges.dbf").then(
    () => null,
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
}

// A download cut short or changed in flight must never become data: the
// build reads every member through `unzip -p`, which checks it.
test("memberBytes refuses a member whose bytes no longer match its CRC, and a truncated zip", async () => {
  const path = zip("tl_2010_54013_edges.zip", [
    ["tl_2010_54013_edges.dbf", "dbf rows ".repeat(40)],
  ]);
  expect(await memberBytes(path, "tl_2010_54013_edges.dbf")).toEqual(bytes("dbf rows ".repeat(40)));
  const whole = new Uint8Array(await Bun.file(path).arrayBuffer());
  const flipped = whole.slice();
  flipped[30 + "tl_2010_54013_edges.dbf".length + 5] ^= 0xff; // one payload byte
  writeFileSync(path, flipped);
  expect(await refusal(path)).toMatch(/unzip .* exited/);
  writeFileSync(path, whole.subarray(0, whole.length - 30)); // cut before the end
  expect(await refusal(path)).toMatch(/unzip .* exited/);
});
