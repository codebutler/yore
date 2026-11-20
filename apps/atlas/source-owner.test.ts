import { describe, expect, test } from "bun:test";
import { createSourceOwner, createSourceSetOwner } from "./source-owner.ts";

// The paths map-canvas.ts routes a dataset's source through: adoptData →
// show, a superseded load (showChoice, showEdition, boot after quit) →
// discard, the engine's teardown on quit → end.
class Fake {
  disposed = 0;
  dispose(): void {
    this.disposed++;
  }
}

describe("createSourceOwner", () => {
  test("each Play beat ends the source shown before it, leaving one live", () => {
    const owner = createSourceOwner<Fake>();
    const all = Array.from({ length: 10 }, () => new Fake());
    for (const s of all) owner.show(s);
    expect(all.map((s) => s.disposed)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 0]);
  });

  test("re-showing the same source (a fallback that is already up) keeps it", () => {
    const owner = createSourceOwner<Fake>();
    const a = new Fake();
    owner.show(a);
    owner.show(a);
    expect(a.disposed).toBe(0);
  });

  test("a dataset without a streamed source (the base map, PMTiles) ends the one before", () => {
    const owner = createSourceOwner<Fake>();
    const a = new Fake();
    owner.show(a);
    owner.show(undefined);
    expect(a.disposed).toBe(1);
    owner.show(new Fake());
    expect(a.disposed).toBe(1);
  });

  test("a superseded load is discarded; the shown source never is", () => {
    const owner = createSourceOwner<Fake>();
    const shown = new Fake();
    const late = new Fake();
    owner.show(shown);
    owner.discard(late);
    owner.discard(shown);
    owner.discard(undefined);
    expect(late.disposed).toBe(1);
    expect(shown.disposed).toBe(0);
  });

  test("quit ends the shown source, and anything that loads after it", () => {
    const owner = createSourceOwner<Fake>();
    const shown = new Fake();
    owner.show(shown);
    owner.end();
    expect(shown.disposed).toBe(1);
    const boot = new Fake();
    owner.discard(boot);
    expect(boot.disposed).toBe(1);
    const shownLate = new Fake();
    owner.show(shownLate);
    expect(shownLate.disposed).toBe(1);
  });
});

describe("createSourceSetOwner", () => {
  test("an overlay kept from dataset to dataset lives; one dropped is ended", () => {
    const owner = createSourceSetOwner<Fake>();
    const history = new Fake();
    const terrain = new Fake();
    owner.show([terrain, history]);
    owner.show([history]);
    owner.show([history]);
    expect(terrain.disposed).toBe(1);
    expect(history.disposed).toBe(0);
    owner.show([]);
    expect(history.disposed).toBe(1);
  });

  test("a superseded load's overlays are discarded, except one the map shows", () => {
    const owner = createSourceSetOwner<Fake>();
    const shown = new Fake();
    const fresh = new Fake();
    owner.show([shown]);
    owner.discard([shown, fresh]);
    expect(shown.disposed).toBe(0);
    expect(fresh.disposed).toBe(1);
  });

  test("end ends what is shown and anything after", () => {
    const owner = createSourceSetOwner<Fake>();
    const a = new Fake();
    owner.show([a]);
    owner.end();
    expect(a.disposed).toBe(1);
    const late = new Fake();
    owner.discard([late]);
    expect(late.disposed).toBe(1);
    const shownLate = new Fake();
    owner.show([shownLate]);
    expect(shownLate.disposed).toBe(1);
  });
});
