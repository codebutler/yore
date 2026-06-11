// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { diffSnapshots, snapshotTree } from "./fs-snapshot.js";

const b = (...n) => new Uint8Array(n);

// Reader over a plain { "rel/path": bytes } object, dirs implied.
function readerOf(files) {
  return {
    list(rel) {
      const seen = new Map();
      const prefix = rel ? rel + "/" : "";
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        const name = rest.split("/")[0];
        if (!name) continue;
        seen.set(name, rest.includes("/"));
      }
      return [...seen].map(([name, dir]) => ({ name, dir }));
    },
    read(rel) {
      return files[rel] ?? null;
    },
  };
}

describe("snapshotTree", () => {
  test("flattens nested dirs into rel-path map", () => {
    const snap = snapshotTree(readerOf({ "a.tic": b(1), "sub/b.tic": b(2, 3) }));
    expect([...snap.keys()].sort()).toEqual(["a.tic", "sub/b.tic"]);
    expect(snap.get("sub/b.tic")).toEqual(b(2, 3));
  });

  test("excludes top-level names but not nested ones", () => {
    const snap = snapshotTree(readerOf({ config: b(9), "saves/config": b(8), "x.tic": b(1) }), {
      exclude: new Set(["config"]),
    });
    expect([...snap.keys()].sort()).toEqual(["saves/config", "x.tic"]);
  });

  test("skips unreadable files", () => {
    const reader = readerOf({ "a.tic": b(1) });
    const read = reader.read;
    reader.read = (rel) => (rel === "a.tic" ? null : read(rel));
    expect(snapshotTree(reader).size).toBe(0);
  });
});

describe("diffSnapshots", () => {
  const snap = (obj) => new Map(Object.entries(obj));

  test("empty → empty yields no changes", () => {
    expect(diffSnapshots(snap({}), snap({}))).toEqual([]);
  });

  test("new file → write", () => {
    expect(diffSnapshots(snap({}), snap({ "a.tic": b(1) }))).toEqual([
      { kind: "write", path: "a.tic" },
    ]);
  });

  test("changed bytes → write; same bytes → nothing", () => {
    const prev = snap({ "a.tic": b(1), "b.tic": b(2) });
    const next = snap({ "a.tic": b(1), "b.tic": b(2, 2) });
    expect(diffSnapshots(prev, next)).toEqual([{ kind: "write", path: "b.tic" }]);
  });

  test("removed file → delete", () => {
    expect(diffSnapshots(snap({ "a.tic": b(1) }), snap({}))).toEqual([
      { kind: "delete", path: "a.tic" },
    ]);
  });

  test("rename surfaces as write + delete", () => {
    const changes = diffSnapshots(snap({ "old.tic": b(1) }), snap({ "new.tic": b(1) }));
    expect(changes).toContainEqual({ kind: "write", path: "new.tic" });
    expect(changes).toContainEqual({ kind: "delete", path: "old.tic" });
    expect(changes.length).toBe(2);
  });
});
