// Conformance + laziness contract for the xorriso-built / JS-parsed ISO pair
// (issue #293). The builder (iso-builder.ts) shells out to xorriso; the parser
// (iso9660.js) reads the result in the browser. These two halves MUST stay
// compatible — this locks the coupling down with a deliberately gnarly disc:
//   - deep nesting, a multi-sector directory (the bug that motivated #293),
//     long unicode filenames, a multi-extent file, and an empty file,
//   - exercised in all three name modes (Rock Ridge, Joliet-only, plain).
// Plus a proof that dirs/subdirs/files are read LAZILY: parsing slices only
// directory sectors (never file extents), and readBlob slices only the one
// file requested.
import { test, expect } from "bun:test";
import { buildIso } from "../../../../scripts/lib/iso-builder.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { parseIso, type IsoNode } from "./iso9660.ts";
import { createIsoFs } from "./backends/iso-fs.ts";

// A wide directory that overflows a single 2048-byte directory extent — the
// exact shape (376-file encyclopedia) that the old hand-rolled builder
// silently truncated.
const WIDE: Record<string, string> = {};
for (let i = 0; i < 400; i++) {
  WIDE[`/wide/entry-${String(i).padStart(3, "0")}.txt`] = `entry ${String(i)}`;
}

const FILES: Record<string, string> = {
  ...WIDE,
  "/wide/index.json": '{"count":400}',
  "/README.txt": "top-level readme",
  // Deep nesting.
  "/a/b/c/d/e/leaf.txt": "bottom of the tree",
  // Long unicode name (Rock Ridge / Joliet preserve it).
  "/docs/Café Résumé — naïve façade.txt": "accented",
  // Multi-extent file (> one 2048-byte sector).
  "/big.bin": "X".repeat(10_000),
  // Empty file (zero-length extent).
  "/empty.txt": "",
};

function walk(root: IsoNode) {
  const out = new Map<string, IsoNode>();
  (function rec(node: IsoNode, path: string) {
    for (const c of node.children || []) {
      const p = path + "/" + c.name;
      if (c.isDir) rec(c, p);
      else out.set(p, c);
    }
  })(root, "");
  return out;
}

// Slice-tracking stand-in for a Blob: records every (start,end) range the
// parser / backend actually reads, so we can assert what was NOT read.
function trackingSource(bytes: Uint8Array<ArrayBuffer>) {
  const reads: [number, number][] = [];
  return Object.assign(new Blob([bytes]), {
    reads,
    // Mirror real Blob.slice(start, end, contentType): record the range and
    // return a real Blob (so callers can .text()/.arrayBuffer() it). iso-fs now
    // returns the slice lazily, third arg = mime type.
    slice(start = 0, end?: number, type?: string) {
      reads.push([start, end ?? bytes.length]);
      return new Blob([bytes.slice(start, end ?? bytes.length)], { type });
    },
  });
}

test("xorriso → parser round-trip: every file lists + reads byte-exact (Rock Ridge)", async () => {
  const image = buildIso({ volumeLabel: "GNARLY", files: FILES, joliet: true, rockRidge: true });
  const iso = await parseIso(image);
  expect(iso.nameSource).toBe("rockridge");
  const found = walk(iso.root);

  // Every input path is present (the multi-sector dir keeps all 401 entries).
  for (const path of Object.keys(FILES)) {
    const node = requireFixture(found.get(path), `missing ${path}`);
    expect(node, `missing ${path}`).toBeTruthy();
    const content = new TextDecoder().decode(
      image.subarray(node.lba * 2048, node.lba * 2048 + node.size),
    );
    expect(content).toBe(FILES[path]);
  }
  expect([...found.keys()].filter((p) => p.startsWith("/wide/")).length).toBe(401);
});

test("Joliet-only and plain modes also round-trip the full tree", async () => {
  for (const [joliet, rockRidge, src] of [
    [true, false, "joliet"],
    [false, false, "primary"],
  ] as const) {
    const image = buildIso({ volumeLabel: "MODES", files: FILES, joliet, rockRidge });
    const iso = await parseIso(image);
    expect(iso.nameSource).toBe(src);
    const found = walk(iso.root);
    // Count matches regardless of name mangling (plain mode upper-cases names).
    expect(found.size).toBe(Object.keys(FILES).length);
    // Spot-check content via the wide dir's overflow survives every mode.
    expect([...found.keys()].filter((p) => /\/wide\//i.test(p)).length).toBe(401);
  }
});

test("parsing reads directory sectors lazily — never the file extents", async () => {
  const image = buildIso({ volumeLabel: "LAZY", files: FILES, joliet: true, rockRidge: true });
  const src = trackingSource(image);
  const iso = await parseIso(src);
  const found = walk(iso.root);

  // Extent byte-ranges of the non-empty files. Parsing must not touch them.
  const fileRanges = [...found.values()]
    .filter((n) => n.size > 0)
    .map((n) => [n.lba * 2048, n.lba * 2048 + n.size]);
  expect(fileRanges.length).toBeGreaterThan(400);

  for (const [rs, re] of src.reads) {
    for (const [fs, fe] of fileRanges) {
      const overlaps = rs < fe && fs < re;
      expect(
        overlaps,
        `parse read [${String(rs)},${String(re)}) overlapped file extent [${String(fs)},${String(fe)})`,
      ).toBe(false);
    }
  }
  // And it didn't slurp the whole image either: total bytes read < image size.
  const totalRead = src.reads.reduce((n, [s, e]) => n + (e - s), 0);
  expect(totalRead).toBeLessThan(image.length);
});

test("readBlob slices only the requested file's extent", async () => {
  const image = buildIso({ volumeLabel: "LAZYREAD", files: FILES, joliet: true, rockRidge: true });
  const parsed = await parseIso(image);
  const src = trackingSource(image);
  const fs = createIsoFs({ blob: src, parsed, key: "1", rootName: "Disc" });

  src.reads.length = 0; // ignore anything touched during setup (nothing should)
  const blob = await fs.readBlob("/big.bin");
  expect(await blob.text()).toBe("X".repeat(10_000));

  // Exactly one slice, and it lies within big.bin's extent.
  const big = requireFixture(walk(parsed.root).get("/big.bin"), "missing big.bin");
  const start = big.lba * 2048;
  expect(src.reads.length).toBe(1);
  const [rs, re] = src.reads[0];
  expect(rs).toBe(start);
  expect(re).toBe(start + big.size);
});
