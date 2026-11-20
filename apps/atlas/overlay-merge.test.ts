import { describe, expect, test } from "bun:test";
import {
  discIdentityOf,
  mergeOverlays,
  pickOverlay,
  replaceOverlay,
  type MergeRecord,
} from "./overlay-merge.ts";

class Src {
  alive = true;
  constructor(readonly name: string) {}
}
interface Rec extends MergeRecord {
  readonly src: Src;
}
const rec = (id: string, disc: string, name = id): Rec => ({
  id,
  disc,
  src: new Src(name),
});
const iso = { id: "u7", pkgVersion: 1, size: 589_824, sha256: "7d66", modifiedAt: 1000 };

describe("disc identity and reuse", () => {
  const id = discIdentityOf("atlas-history", iso);

  test("the same disc reuses the shown source", () => {
    expect(pickOverlay(rec("atlas-history", id), id)).toBe("reuse");
  });

  test("a removed disc is skipped (nothing installed)", () => {
    expect(pickOverlay(rec("atlas-history", id), null)).toBe("skip");
    expect(pickOverlay(undefined, null)).toBe("skip");
  });

  test("an updated disc opens fresh: version, file, size or sha differ", () => {
    for (const changed of [
      { ...iso, pkgVersion: 2 },
      { ...iso, id: "u8" },
      { ...iso, size: 1 },
      { ...iso, sha256: "ffff" },
      { ...iso, modifiedAt: 2000 },
    ])
      expect(pickOverlay(rec("atlas-history", id), discIdentityOf("atlas-history", changed))).toBe(
        "open",
      );
    // Another package's disc is never this one.
    expect(discIdentityOf("atlas-terrain", iso)).not.toBe(id);
  });

  test("a dead source (stopped or disposed) opens fresh", () => {
    const r = rec("atlas-history", id);
    r.src.alive = false;
    expect(pickOverlay(r, id)).toBe("open");
  });

  test("terrain and hydro sources (no `alive`) follow the same identity rule", () => {
    const tiled: MergeRecord = { id: "atlas-terrain", disc: "t|1", src: {} };
    expect(pickOverlay(tiled, "t|1")).toBe("reuse");
    expect(pickOverlay(tiled, "t|2")).toBe("open");
    expect(pickOverlay(tiled, null)).toBe("skip");
  });
});

describe("mergeOverlays (adoptData)", () => {
  const on = () => true;

  test("an overlay turned off while the load ran is dropped and its source ended", () => {
    const loaded = [rec("atlas-terrain", "t"), rec("atlas-history", "h")];
    const m = mergeOverlays([], loaded, (id) => id !== "atlas-history");
    expect(m.shown.map((r) => r.id)).toEqual(["atlas-terrain"]);
    expect(m.discard).toEqual([loaded[1]?.src]);
  });

  test("a load that reused the shown source keeps it, ending nothing", () => {
    const shown = rec("atlas-history", "h");
    const m = mergeOverlays([shown], [shown], on);
    expect(m.shown).toEqual([shown]);
    expect(m.discard).toEqual([]);
  });

  test("a freshly opened source wins over the one shown (the owner ends the old)", () => {
    const old = rec("atlas-history", "h1", "old");
    const fresh = rec("atlas-history", "h2", "fresh");
    const m = mergeOverlays([old], [fresh], on);
    expect(m.shown).toEqual([fresh]);
    expect(m.discard).toEqual([]);
  });

  test("toggled off and on mid-load: the dead reused source gives way to the new shown one", () => {
    const reused = rec("atlas-history", "h", "reused");
    reused.src.alive = false; // toggled off: disposed
    const now = rec("atlas-history", "h", "toggled-on");
    const m = mergeOverlays([now], [reused], on);
    expect(m.shown).toEqual([now]);
    expect(m.discard).toEqual([reused.src]);
  });

  test("a dead loaded source with nothing shown for it is dropped", () => {
    const dead = rec("atlas-history", "h");
    dead.src.alive = false;
    expect(mergeOverlays([], [dead], on)).toEqual({ shown: [], discard: [dead.src] });
  });

  test("a shown overlay the load no longer has (its disc removed) is not shown", () => {
    const shown = rec("atlas-history", "h");
    expect(mergeOverlays([shown], [], on).shown).toEqual([]);
  });
});

describe("replaceOverlay (toggleOverlay on)", () => {
  const order = (id: string) => ["atlas-terrain", "atlas-hydro", "atlas-history"].indexOf(id);

  test("replaces a record of the same id and keeps catalog order", () => {
    const terrain = rec("atlas-terrain", "t");
    const oldH = rec("atlas-history", "h1");
    const newH = rec("atlas-history", "h2");
    const hydro = rec("atlas-hydro", "y");
    expect(replaceOverlay([oldH, terrain], newH, order)).toEqual([terrain, newH]);
    expect(replaceOverlay([newH, terrain], hydro, order)).toEqual([terrain, hydro, newH]);
  });
});
