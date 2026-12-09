import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  canPreviewZoom,
  canReuse,
  createDrawQueue,
  mergeTriggers,
  planDraw,
  rebuildReason,
  type BuiltView,
} from "./draw-queue.ts";

const built: BuiltView = { scale: 10, cx: 0, cy: 0, W: 800, H: 600, signature: "s", margin: 0.5 };

describe("canReuse", () => {
  test("a pan at the same scale, size and signature is an offset", () => {
    expect(canReuse("pan", built, { scale: 10, cx: -5, cy: 2 }, 800, 600, "s")).toEqual([50, -20]);
  });
  test("anything but a pan rebuilds", () => {
    for (const t of ["zoom", "route", "other", "tile", "overlay", "resize"] as const)
      expect(canReuse(t, built, { scale: 10, cx: 0, cy: 0 }, 800, 600, "s")).toBeNull();
  });
  test("a changed scale, size or signature rebuilds", () => {
    expect(canReuse("pan", built, { scale: 11, cx: 0, cy: 0 }, 800, 600, "s")).toBeNull();
    expect(canReuse("pan", built, { scale: 10, cx: 0, cy: 0 }, 801, 600, "s")).toBeNull();
    expect(canReuse("pan", built, { scale: 10, cx: 0, cy: 0 }, 800, 600, "s pins:1")).toBeNull();
    expect(canReuse("pan", null, { scale: 10, cx: 0, cy: 0 }, 800, 600, "s")).toBeNull();
  });
  test("a pan past the margin rebuilds", () => {
    expect(canReuse("pan", built, { scale: 10, cx: -40, cy: 0 }, 800, 600, "s")).toBeNull();
    expect(
      canReuse("pan", { ...built, margin: 0 }, { scale: 10, cx: -1, cy: 0 }, 800, 600, "s"),
    ).toBeNull();
  });
});

describe("rebuildReason", () => {
  test("names why canReuse refused, and is null when it reuses", () => {
    const at = { scale: 10, cx: 0, cy: 0 };
    expect(rebuildReason("pan", built, { scale: 10, cx: -5, cy: 2 }, 800, 600, "s")).toBeNull();
    expect(rebuildReason("tile", built, at, 800, 600, "s")).toBe("trigger");
    expect(rebuildReason("pan", null, at, 800, 600, "s")).toBe("first");
    expect(rebuildReason("pan", built, { ...at, scale: 11 }, 800, 600, "s")).toBe("scale");
    expect(rebuildReason("pan", built, at, 801, 600, "s")).toBe("size");
    expect(rebuildReason("pan", built, at, 800, 600, "t")).toBe("content");
    expect(rebuildReason("pan", built, { ...at, cx: -40 }, 800, 600, "s")).toBe("margin");
  });
});

describe("mergeTriggers", () => {
  test("a non-pan wins over a pan, either order", () => {
    expect(mergeTriggers("pan", "route")).toBe("route");
    expect(mergeTriggers("other", "pan")).toBe("other");
    expect(mergeTriggers(null, "pan")).toBe("pan");
    expect(mergeTriggers("pan", "pan")).toBe("pan");
  });
});

describe("createDrawQueue", () => {
  test("lets `limit` frames through, then holds one folded draw", () => {
    const q = createDrawQueue(2);
    expect(q.ask("pan", 1)).toEqual({ trigger: "pan", askedAt: 1 });
    q.posted();
    expect(q.ask("pan", 2)).toEqual({ trigger: "pan", askedAt: 2 });
    q.posted();
    expect(q.ask("pan", 3)).toBeNull();
    expect(q.ask("pan", 4)).toBeNull();
    expect(q.painted(1)).toEqual({ trigger: "pan", askedAt: 3 });
  });

  // The coalescing bug: a route, a dropped pin or Clear asked behind a pan
  // must not drain as a pan (which would only move the old paths).
  for (const later of ["route", "other"] as const) {
    test(`a pan then ${later} while full drains as ${later}, and it cannot reuse`, () => {
      const q = createDrawQueue(2);
      q.posted();
      q.posted();
      expect(q.ask("pan", 10)).toBeNull();
      expect(q.ask(later, 11)).toBeNull();
      expect(q.ask("pan", 12)).toBeNull();
      const next = requiredFixtureValue(q.painted(2), "expected q.painted(2)");
      expect(next).toEqual({ trigger: later, askedAt: 10 });
      expect(canReuse(next.trigger, built, { scale: 10, cx: 0, cy: 0 }, 800, 600, "s")).toBeNull();
    });
  }

  test("an answer for a later frame covers the earlier ones", () => {
    const q = createDrawQueue(2);
    q.posted();
    q.posted();
    q.ask("zoom", 5);
    expect(q.painted(2)).toEqual({ trigger: "zoom", askedAt: 5 });
    expect(q.outstanding()).toBe(0);
  });

  test("a forgiven answer (stuck timer) never goes negative", () => {
    const q = createDrawQueue(1);
    q.posted();
    expect(q.painted(5)).toBeNull();
    expect(q.outstanding()).toBe(0);
    expect(q.ask("pan", 1)).toEqual({ trigger: "pan", askedAt: 1 });
  });
});

// The engine's held-answer handling (map-canvas.ts drawNow): a source that
// holds its newer answer while the shown one covers the screen.
describe("planDraw with a held answer", () => {
  /** A street source's signature and its held answer, as the engine sees them. */
  function source() {
    const s = { shown: 1, held: null as number | null, adopts: 0, reads: 0 };
    return {
      s,
      signature: () => {
        s.reads++;
        return `street:${String(s.shown)}`;
      },
      adoptHeld: () => {
        s.adopts++;
        if (s.held === null) return false;
        s.shown = s.held;
        s.held = null;
        return true;
      },
    };
  }
  const view = { scale: 10, cx: 0, cy: 0 };

  test("a pan the last build covers reuses it and leaves the held answer held", () => {
    const src = source();
    const first = planDraw("zoom", null, view, 800, 600, src.signature, src.adoptHeld);
    expect(first).toEqual({ kind: "rebuild", reason: "trigger", signature: "street:1" });
    const b: BuiltView = { ...view, W: 800, H: 600, signature: "street:1", margin: 0.5 };
    src.s.held = 2;
    const pan = planDraw(
      "pan",
      b,
      { scale: 10, cx: -5, cy: 0 },
      800,
      600,
      src.signature,
      src.adoptHeld,
    );
    expect(pan).toEqual({ kind: "reuse", offset: [50, 0] });
    expect(src.s.adopts).toBe(1);
    expect(src.s.held).toBe(2);
  });

  test("a rebuild adopts the held answer and records the signature it draws", () => {
    const src = source();
    const b: BuiltView = { ...view, W: 800, H: 600, signature: "street:1", margin: 0.5 };
    src.s.held = 2;
    // Past the margin: rebuilds anyway, so the held answer comes in.
    const far = planDraw(
      "pan",
      b,
      { scale: 10, cx: -100, cy: 0 },
      800,
      600,
      src.signature,
      src.adoptHeld,
    );
    expect(far).toEqual({ kind: "rebuild", reason: "margin", signature: "street:2" });
    expect(src.s).toMatchObject({ shown: 2, held: null, adopts: 1, reads: 2 });
    // A build recorded with that signature is reused by the next pan.
    const next: BuiltView = {
      scale: 10,
      cx: -100,
      cy: 0,
      W: 800,
      H: 600,
      signature: "street:2",
      margin: 0.5,
    };
    expect(
      planDraw("pan", next, { scale: 10, cx: -101, cy: 0 }, 800, 600, src.signature, src.adoptHeld),
    ).toEqual({ kind: "reuse", offset: [10, 0] });
  });

  test("a rebuild with nothing held reads the signature once; no source, no adopt", () => {
    const src = source();
    expect(planDraw("resize", null, view, 800, 600, src.signature, src.adoptHeld)).toEqual({
      kind: "rebuild",
      reason: "trigger",
      signature: "street:1",
    });
    expect(src.s.reads).toBe(1);
    expect(planDraw("zoom", null, view, 800, 600, () => "base")).toEqual({
      kind: "rebuild",
      reason: "trigger",
      signature: "base",
    });
  });

  test("canPreviewZoom covers zoom-in and buffered zoom-out within ratio bounds", () => {
    const centered: BuiltView = {
      scale: 100,
      cx: 10,
      cy: 20,
      W: 800,
      H: 600,
      signature: "sig",
      margin: 0.5,
    };
    // Zooming in inside range works with margin=0.5 or margin=0.
    expect(canPreviewZoom(centered, { scale: 180, cx: 10, cy: 20 }, 800, 600, "sig")).toBe(true);
    // Exceeding upper ratio bound (2.2) triggers crisp rebuild.
    expect(canPreviewZoom(centered, { scale: 230, cx: 10, cy: 20 }, 800, 600, "sig")).toBe(false);
    // Buffered margin (0.5 -> layer reach 200) covers small zoom-out around center (ratio >= 800/1160 = 0.69).
    expect(canPreviewZoom(centered, { scale: 80, cx: 10, cy: 20 }, 800, 600, "sig")).toBe(true);
    // Zooming out past layer coverage refuses preview.
    expect(canPreviewZoom(centered, { scale: 60, cx: 10, cy: 20 }, 800, 600, "sig")).toBe(false);
    // With zero margin, zoom-out refuses immediately while zoom-in at center still works.
    const unbuffered: BuiltView = { ...centered, margin: 0 };
    expect(canPreviewZoom(unbuffered, { scale: 90, cx: 10, cy: 20 }, 800, 600, "sig")).toBe(false);
    expect(canPreviewZoom(unbuffered, { scale: 140, cx: 10, cy: 20 }, 800, 600, "sig")).toBe(true);
    // Signature or viewport change refuses.
    expect(canPreviewZoom(centered, { scale: 120, cx: 10, cy: 20 }, 800, 600, "other")).toBe(false);
    expect(canPreviewZoom(centered, { scale: 120, cx: 10, cy: 20 }, 801, 600, "sig")).toBe(false);
  });
});
