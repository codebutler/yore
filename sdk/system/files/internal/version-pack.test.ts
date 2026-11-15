import { required as requiredWord } from "../../../std/testing/required.ts";
import { required as requiredFixture } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// Content-addressed version storage over an in-memory store, with the real
// codec (FastCDC + SHA-256 + deflate-raw) — the same steps user-fs.ts runs
// over IndexedDB, including the one-time conversion of full-copy versions.

import { describe, expect, test } from "bun:test";
import { decodeChunk, encodeStream } from "./chunk-codec.ts";
import {
  applyRefDelta,
  commitPack,
  flatParts,
  releaseChunks,
  shouldPack,
  sourceBytes,
  streamSources,
  uniqueBytes,
  unpackSnapshot,
  type ChunkRow,
  type EncodedSource,
  type PackStore,
  type PackableRow,
} from "./version-pack.ts";
import { pruneVersions } from "./versions-policy.ts";

function prose(n: number, seed = 7): string {
  const words = "alpha beta gamma delta form button caption click end sub dim".split(" ");
  let s = "";
  let x = seed;
  while (s.length < n) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s +=
      requiredWord(words[x % words.length], "nonempty word fixture") + (x % 9 === 0 ? "\n" : " ");
  }
  return s.slice(0, n);
}

function memory() {
  const versions = new Map<number, PackableRow>();
  const chunks = new Map<string, ChunkRow>();
  const store: PackStore = {
    getVersion: (vid) => fixturePromise(() => versions.get(vid)),
    putVersion: (row) => fixturePromise(() => void versions.set(row.vid, row)),
    getChunk: (h) => fixturePromise(() => chunks.get(h)),
    putChunk: (row) => fixturePromise(() => void chunks.set(row.hash, row)),
    deleteChunk: (h) => fixturePromise(() => void chunks.delete(h)),
  };
  let vid = 0;
  return {
    store,
    versions,
    chunks,
    // Capture a full-copy version (what the write transaction stores).
    capture(recordId: string, snapshot: Record<string, unknown>) {
      const v = ++vid;
      versions.set(v, { vid: v, recordId, snapshot: { ...snapshot } });
      return v;
    },
    // The packer: encode between transactions, then commit.
    async pack(v: number) {
      const row = requireFixture(
        versions.get(v),
        "version-pack.test.ts:58: expected versions.get(v)",
      );
      const sources = streamSources(row.snapshot);
      const encoded: EncodedSource[] = [];
      for (const s of sources) {
        encoded.push({
          source: s,
          chunks: await encodeStream(new Uint8Array(await sourceBytes(s))),
        });
      }
      return commitPack(store, v, encoded);
    },
    async read(v: number) {
      const row = requireFixture(
        versions.get(v),
        "version-pack.test.ts:70: expected versions.get(v)",
      );
      if (!row.streams) return row.snapshot;
      return unpackSnapshot(row.snapshot, row.streams, async (h) => {
        const c = requireFixture(chunks.get(h), "version-pack.test.ts:73: expected chunks.get(h)");
        return decodeChunk(c.data, c.enc);
      });
    },
    async drop(v: number) {
      await releaseChunks(
        store,
        requireFixture(versions.get(v), "version-pack.test.ts:78: expected versions.get(v)")
          .streams,
      );
      versions.delete(v);
    },
    storedBytes: () => [...chunks.values()].reduce((n, c) => n + c.data.byteLength, 0),
    refsTotal: () => [...chunks.values()].reduce((n, c) => n + c.refs, 0),
  };
}

describe("streams", () => {
  test("text bodies, blobs, append parts and forks are all streams", () => {
    const snap = {
      body: "x",
      blob: new Blob(["b"], { type: "image/png" }),
      blobs: [new Blob(["1"]), new Blob(["2"])],
      forks: { rsrc: new Blob(["r"]) },
    };
    expect(streamSources(snap).map((s) => [s.field, s.key ?? null])).toEqual([
      ["body", null],
      ["blob", null],
      ["blobs", 0],
      ["blobs", 1],
      ["fork", "rsrc"],
    ]);
  });

  test("small payloads stay inline", () => {
    expect(shouldPack({ body: "a sticky note" })).toBe(false);
    expect(shouldPack({ body: prose(10_000) })).toBe(true);
    expect(shouldPack({ target: "/Apps/Calc.app" })).toBe(false);
  });
});

describe("reference counts", () => {
  test("adding and releasing", () => {
    const cur = new Map([["a", 2]]);
    const r = applyRefDelta(
      cur,
      new Map([
        ["a", 1],
        ["b", 2],
      ]),
    );
    expect(r.put).toEqual([
      { hash: "a", refs: 3, isNew: false },
      { hash: "b", refs: 2, isNew: true },
    ]);
    expect(applyRefDelta(cur, new Map([["a", -2]])).drop).toEqual(["a"]);
  });

  test("unique bytes count a shared chunk once", () => {
    const a = { hash: "a", bytes: 10 };
    const b = { hash: "b", bytes: 5 };
    expect(uniqueBytes([[a, b], [a], [a, a]])).toBe(15);
  });
});

describe("packing", () => {
  test("round trip: text, binary with a type, append parts, forks", async () => {
    const m = memory();
    const bytes = new Uint8Array(200_000).map((_, i) => (i * 7919) & 0xff);
    const snap = {
      id: "f",
      type: "file",
      body: prose(120_000),
      blob: new Blob([bytes], { type: "application/x-thing" }),
      blobs: [new Blob([bytes.subarray(0, 9000)]), new Blob([bytes.subarray(9000)])],
      forks: { rsrc: new Blob([bytes.subarray(0, 50_000)]) },
      mime: "application/x-thing",
    };
    const v = m.capture("f", snap);
    expect(await m.pack(v)).toBe(true);
    const row = requireFixture(
      m.versions.get(v),
      "version-pack.test.ts:149: expected m.versions.get(v)",
    );
    expect(row.snapshot.body).toBeUndefined();
    expect(row.snapshot.mime).toBe("application/x-thing");
    const back = await m.read(v);
    expect(back.body).toBe(snap.body);
    expect(new Uint8Array(await (back.blob as Blob).arrayBuffer())).toEqual(bytes);
    expect((back.blob as Blob).type).toBe("application/x-thing");
    const parts = back.blobs as Blob[];
    expect(parts.length).toBe(2);
    expect((await parts[0].arrayBuffer()).byteLength).toBe(9000);
    expect((await (back.forks as Record<string, Blob>).rsrc.arrayBuffer()).byteLength).toBe(50_000);
    // Packing twice does nothing.
    expect(await m.pack(v)).toBe(false);
  });

  // 50 versions of a 128 KB file is ~6 MB through SHA-256 + deflate —
  // enough to show sharing, cheap enough for a shared CI runner. (The 5 MB
  // measurement lives in the PR, run in a real browser.) The explicit
  // timeout covers a loaded runner; nothing here asserts on time.
  test("50 small edits to a text file share almost everything", async () => {
    const m = memory();
    let text = prose(128 * 1024);
    const vids: number[] = [];
    for (let i = 0; i < 50; i++) {
      const at = 1000 + i * 2500;
      text = text.slice(0, at) + `edit ${String(i)}` + text.slice(at);
      vids.push(m.capture("f", { id: "f", type: "txt", body: text }));
    }
    await m.pack(vids[0]);
    const first = m.chunks.size;
    for (const v of vids.slice(1)) await m.pack(v);
    // Each edit re-stores about one chunk (at most the two around a moved
    // boundary); everything else is shared with the versions before it.
    expect(m.chunks.size - first).toBeLessThanOrEqual(2 * 49);
    const raw = vids.length * text.length;
    expect(m.storedBytes()).toBeLessThan(raw / 10);
    for (const v of [vids[0], vids[25], vids[49]]) {
      const back = await m.read(v);
      expect((back.body as string).length).toBeGreaterThan(128 * 1024);
    }
  }, 30_000);

  test("a copy of a file shares its chunks", async () => {
    const m = memory();
    const body = prose(300_000);
    const a = m.capture("original", { type: "txt", body });
    await m.pack(a);
    const before = m.storedBytes();
    const b = m.capture("copy", { type: "txt", body });
    await m.pack(b);
    expect(m.storedBytes()).toBe(before);
    expect(
      requireFixture(
        requireFixture(m.versions.get(b), "version-pack.test.ts:200: expected m.versions.get(b)")
          .streams,
        "version-pack.test.ts:200: expected m.versions.get(b)!.streams",
      )[0].chunks,
    ).toEqual(
      requireFixture(
        requireFixture(m.versions.get(a), "version-pack.test.ts:200: expected m.versions.get(a)")
          .streams,
        "version-pack.test.ts:200: expected m.versions.get(a)!.streams",
      )[0].chunks,
    );
  });

  test("releasing versions frees exactly the chunks nobody else names", async () => {
    const m = memory();
    const base = prose(200_000);
    const a = m.capture("f", { type: "txt", body: base });
    const b = m.capture("f", { type: "txt", body: base + "tail" });
    await m.pack(a);
    await m.pack(b);
    const refs = m.refsTotal();
    await m.drop(a);
    expect(m.refsTotal()).toBe(
      refs -
        requiredFixture(
          flatParts(m.versions.get(b)?.streams),
          "Missing test fixture: flatParts(m.versions.get(b)?.streams)",
        ).length,
    );
    expect((await m.read(b)).body).toBe(base + "tail");
    await m.drop(b);
    expect(m.chunks.size).toBe(0);
  });

  test("one-time conversion: full-copy versions from before chunking read back unchanged", async () => {
    const m = memory();
    // Rows exactly as schema v4 stored them: a structured clone with the
    // payload inline and no `streams`.
    const legacy = [
      { type: "txt", body: prose(80_000, 1), name: "a.txt", modifiedAt: 1 },
      { type: "txt", body: prose(80_000, 1) + "!", name: "a.txt", modifiedAt: 2 },
      { type: "image", blob: new Blob([new Uint8Array(70_000).fill(9)], { type: "image/png" }) },
      { type: "note", body: "tiny" },
    ];
    const vids = legacy.map((s) => m.capture("f", s));
    for (const v of vids) {
      if (
        shouldPack(
          requireFixture(m.versions.get(v), "version-pack.test.ts:230: expected m.versions.get(v)")
            .snapshot,
        )
      )
        await m.pack(v);
    }
    expect(
      requireFixture(
        m.versions.get(vids[3]),
        "version-pack.test.ts:232: expected m.versions.get(vids[3])",
      ).streams,
    ).toBeUndefined(); // inline stays inline
    expect((await m.read(vids[0])).body).toBe(legacy[0].body);
    expect((await m.read(vids[1])).body).toBe(legacy[1].body);
    expect((await m.read(vids[1])).name).toBe("a.txt");
    const img = (await m.read(vids[2])).blob as Blob;
    expect(img.type).toBe("image/png");
    expect(img.size).toBe(70_000);
    expect((await m.read(vids[3])).body).toBe("tiny");
  });

  test("the byte budget counts unique stored bytes", async () => {
    const m = memory();
    const body = prose(400_000);
    const vids: number[] = [];
    for (let i = 0; i < 10; i++) vids.push(m.capture("f", { type: "txt", body: body + String(i) }));
    for (const v of vids) await m.pack(v);
    const rows = vids.map((v, i) => ({
      vid: v,
      ts: 1000 + i,
      size: body.length,
      parts: flatParts(
        requireFixture(m.versions.get(v), "version-pack.test.ts:252: expected m.versions.get(v)")
          .streams,
      ),
    }));
    const unique = uniqueBytes(
      rows.map((r) => requireFixture(r.parts, "version-pack.test.ts:254: expected r.parts")),
    );
    // Ten "400 KB" versions that share all but a tail chunk fit a budget
    // far below 10 × 400 KB.
    expect(pruneVersions(rows, 2000, { byteBudget: unique })).toEqual([]);
    // Tighten it: the oldest go first, and each frees only its own tail.
    const dropped = pruneVersions(rows, 2000, { byteBudget: unique - 1 });
    expect(dropped).toEqual([vids[0]]);
  });
});
