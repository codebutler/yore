// bun scripts/atlas/streetfinder/qualify.ts <western ISO> <eastern ISO>
// Read-only. Compare complete images and inventories before decoding metro data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";
import { readMap, verifyIndex } from "./read.ts";

export async function verifiedDisc(path: string, disc: string) {
  const [header, count, ...rows] = disc.split("\n");
  const pin = /^(\S+) +(\d+) bytes +SHA-256 ([a-f0-9]{64})$/.exec(header ?? "");
  assert.ok(pin);
  assert.equal(statSync(path).size, Number(pin[2]), "ISO size mismatch");
  const image = readFileSync(path);
  assert.equal(createHash("sha256").update(image).digest("hex"), pin[3], "ISO SHA-256 mismatch");
  const files = new Map<string, IsoNode>();
  function visit(nodes: IsoNode[], parent: string) {
    for (const node of nodes) {
      const name = parent + "/" + node.name;
      if (node.isDir) visit(node.children ?? [], name);
      else {
        assert.ok(!files.has(name), "duplicate ISO path");
        files.set(name, node);
      }
    }
  }
  visit((await parseIso(image)).root.children, "");
  assert.equal(count, String(rows.length) + " regular files (bytes, path)");
  assert.deepEqual(
    [...files].map(([name, node]) => String(node.size) + " " + name).sort(),
    rows.sort(),
    "ISO inventory mismatch",
  );
  return { image, files, label: pin[1] };
}

if (import.meta.main) {
  const manifest = readFileSync(
    new URL(
      "../../../docs/superpowers/specs/atlas-cdrom-catalogue/streetfinder/1996.txt",
      import.meta.url,
    ),
    "utf8",
  );
  const paths = process.argv.slice(2);
  assert.equal(paths.length, 2, "Pass the western and eastern ISO paths, in that order");
  const discs = manifest.trim().split(/\n\s*\n/);
  assert.equal(discs.length, 2);
  const triples = new Map<string, string>();
  let identical = 0;
  let differing = 0;
  for (const [i, disc] of discs.entries()) {
    const path = paths[i];
    assert.ok(path);
    const { image, files, label } = await verifiedDisc(path, disc);
    function member(name: string) {
      const node = files.get(name);
      assert.ok(node, "missing member " + name);
      const start = node.lba * 2048;
      assert.ok(start + node.size <= image.length, "member crosses ISO end");
      return image.subarray(start, start + node.size);
    }
    let metros = 0;
    let verifiedIndexes = 0;
    for (const name of files.keys()) {
      if (!name.startsWith("/MAPDATA/") || !name.endsWith(".MAP")) continue;
      const stem = name.slice(0, -4);
      const map = member(name),
        ann = member(stem + ".ANN"),
        idx = member(stem + ".IDX");
      readMap(map, ann);
      if (i === 1 && stem === "/MAPDATA/WV/CRW_WV/CRW_WV") {
        const entry = 8 + 370 * 6;
        assert.equal(idx.readUInt32LE(entry), idx.length);
        assert.equal(idx.readUInt16LE(entry + 4), 984);
        assert.throws(() => verifyIndex(idx), /packed page fits/);
      } else {
        verifyIndex(idx);
        verifiedIndexes++;
      }
      const signature = [map, ann, idx]
        .map((bytes) => createHash("sha256").update(bytes).digest("hex"))
        .join("/");
      const previous = triples.get(stem);
      if (previous === signature) identical++;
      else if (previous !== undefined) differing++;
      triples.set(stem, signature);
      metros++;
    }
    console.log(label, { files: files.size, metros, verifiedIndexes });
  }
  console.log({
    distinctMetroPaths: triples.size,
    identicalRepeatedTriples: identical,
    differingRepeatedTriples: differing,
  });
}
