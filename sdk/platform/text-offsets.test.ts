import { required as requireFixture } from "../std/testing/required.ts";
// Unit tests for the DOM↔offset mapping leaf (#627 Phase 5 stage 2, #862).
// Written against the structural node view with plain objects — no DOM, no
// consumer. The design doc calls this "the file where a regression would be
// subtle, so it gets real unit tests before it has a consumer".

import { describe, expect, it } from "bun:test";
import { BLOCK_TAGS, EMBED_CHAR, buildOffsetMap, type OffsetNode } from "./text-offsets.ts";

// ── tiny structural-node builders ────────────────────────────────────────
const t = (data: string): OffsetNode => ({ nodeType: 3, data });
const e = (tagName: string, ...childNodes: OffsetNode[]): OffsetNode => ({
  nodeType: 1,
  tagName,
  childNodes,
});
const root = (...kids: OffsetNode[]): OffsetNode => e("DIV", ...kids);

// PAGE_EMBEDS' shape, expressed structurally: an <svg class=fancytext> or an
// <img class=clipart>. The real recognizer runs `Element.matches(selector)`;
// here a tag test stands in for it.
const embedOpts = { isEmbed: (n: OffsetNode) => n.tagName === "SVG" || n.tagName === "IMG" };

describe("buildOffsetMap — the text space", () => {
  it("concatenates text nodes in document order", () => {
    const m = buildOffsetMap(root(t("Hello "), e("B", t("brave")), t(" world")));
    expect(m.text).toBe("Hello brave world");
    expect(m.length).toBe(17);
  });

  it("gives each block boundary exactly one newline", () => {
    const m = buildOffsetMap(root(e("P", t("one")), e("P", t("two"))));
    expect(m.text).toBe("one\ntwo\n");
  });

  it("does not double a newline for nested blocks", () => {
    const m = buildOffsetMap(root(e("UL", e("LI", t("a")), e("LI", t("b")))));
    expect(m.text).toBe("a\nb\n");
  });

  it("gives each <br> exactly one newline", () => {
    const m = buildOffsetMap(root(e("P", t("a"), e("BR"), t("b"))));
    expect(m.text).toBe("a\nb\n");
  });

  it("emits no leading newline for an empty first block", () => {
    const m = buildOffsetMap(root(e("P"), e("P", t("x"))));
    expect(m.text).toBe("x\n");
  });

  it("gives a recognized embed exactly one OBJECT REPLACEMENT CHARACTER", () => {
    const m = buildOffsetMap(root(t("a"), e("IMG"), t("b")), embedOpts);
    expect(m.text).toBe("a" + EMBED_CHAR + "b");
    expect(EMBED_CHAR.length).toBe(1);
  });

  it("does NOT descend into a recognized embed (a FancyText svg's own text)", () => {
    const svg = e("SVG", e("TEXT", t("Sunshine")));
    const m = buildOffsetMap(root(t("hi "), svg), embedOpts);
    expect(m.text).toBe("hi " + EMBED_CHAR);
    expect(m.embeds).toHaveLength(1);
    expect(m.embeds[0].node).toBe(svg);
    expect(m.embeds[0].start).toBe(3);
  });

  it("descends into the same element when nothing recognizes it (back-compat proof)", () => {
    // The whole point of Decision 2's "recognized, never re-marked": with the
    // recognizer absent, a saved FancyText svg is ordinary content — which is
    // exactly what a `data-embed-id` definition would have done to every
    // pre-port document.
    const m = buildOffsetMap(root(e("SVG", e("TEXT", t("Sunshine")))));
    expect(m.text).toBe("Sunshine");
    expect(m.embeds).toHaveLength(0);
  });

  it("skips comment nodes", () => {
    const m = buildOffsetMap(root(t("a"), { nodeType: 8 }, t("b")));
    expect(m.text).toBe("ab");
  });

  it("BLOCK_TAGS covers what the Page toolbar produces", () => {
    for (const tag of ["P", "H1", "H2", "H3", "BLOCKQUOTE", "PRE", "UL", "OL", "LI", "DIV"]) {
      expect(BLOCK_TAGS.has(tag)).toBe(true);
    }
    for (const tag of ["B", "I", "U", "A", "SPAN", "FONT"]) {
      expect(BLOCK_TAGS.has(tag)).toBe(false);
    }
  });
});

describe("buildOffsetMap — offsetOf (DOM point → offset)", () => {
  it("maps a text-node point", () => {
    const brave = t("brave");
    const m = buildOffsetMap(root(t("Hello "), e("B", brave), t(" world")));
    expect(m.offsetOf(brave, 0)).toBe(6);
    expect(m.offsetOf(brave, 5)).toBe(11);
  });

  it("clamps an over-long text offset", () => {
    const a = t("abc");
    const m = buildOffsetMap(root(a));
    expect(m.offsetOf(a, 99)).toBe(3);
  });

  it("maps an element point by child index", () => {
    const p = e("P", t("aa"), t("bb"));
    const m = buildOffsetMap(root(p));
    expect(m.offsetOf(p, 0)).toBe(0);
    expect(m.offsetOf(p, 1)).toBe(2);
    // Past the last child → the block's END, which sits AFTER the boundary
    // newline the block itself contributed ("aabb\n" is 5 long).
    expect(m.offsetOf(p, 2)).toBe(5);
  });

  it("returns null for a node outside the mapped root", () => {
    const m = buildOffsetMap(root(t("x")));
    expect(m.offsetOf(t("stranger"), 0)).toBeNull();
  });
});

describe("buildOffsetMap — pointAt (offset → DOM point)", () => {
  it("round-trips every offset inside a mixed document", () => {
    const doc = root(e("P", t("Hello "), e("B", t("brave")), t(" world")), e("P", t("next")));
    const m = buildOffsetMap(doc);
    for (let i = 0; i <= m.length; i++) {
      const p = m.pointAt(i);
      const back = m.offsetOf(p.node, p.offset);
      expect(back).toBe(i);
    }
  });

  it("round-trips across an embed", () => {
    const doc = root(e("P", t("a"), e("IMG"), t("b")));
    const m = buildOffsetMap(doc, embedOpts);
    for (let i = 0; i <= m.length; i++) {
      const p = m.pointAt(i);
      expect(m.offsetOf(p.node, p.offset)).toBe(i);
    }
  });

  it("bias picks the following leaf for a range start, the preceding for an end", () => {
    const first = t("ab");
    const second = t("cd");
    const m = buildOffsetMap(root(e("B", first), e("I", second)));
    expect(m.text).toBe("abcd");
    expect(m.pointAt(2, "start").node).toBe(second);
    expect(m.pointAt(2, "start").offset).toBe(0);
    expect(m.pointAt(2, "end").node).toBe(first);
    expect(m.pointAt(2, "end").offset).toBe(2);
  });

  it("clamps out-of-range offsets instead of throwing", () => {
    const m = buildOffsetMap(root(t("abc")));
    expect(m.offsetOf(m.pointAt(-5).node, m.pointAt(-5).offset)).toBe(0);
    expect(m.offsetOf(m.pointAt(999).node, m.pointAt(999).offset)).toBe(3);
  });

  it("resolves an offset in an empty document to the root", () => {
    const r = root();
    const m = buildOffsetMap(r);
    expect(m.text).toBe("");
    expect(m.pointAt(0)).toEqual({ node: r, offset: 0 });
  });

  it("resolves an atomic embed's slot to a parent+child-index point", () => {
    // An embed has no text node to land in, so the point must be expressed in
    // its PARENT — that is what a DOM Range boundary around an <img> looks
    // like. With the embed first there is no earlier text leaf to absorb the
    // offset, so the atomic path is the one under test.
    const p = e("P", e("IMG"), t("b"));
    const m = buildOffsetMap(root(p), embedOpts);
    expect(m.text).toBe(EMBED_CHAR + "b\n");
    expect(m.pointAt(0, "start")).toEqual({ node: p, offset: 0 }); // before it
    expect(m.pointAt(1, "start").node).toBe(
      requireFixture(p.childNodes, "text-offsets.test.ts:173: expected p.childNodes")[1],
    ); // start of "b"
    expect(m.pointAt(1, "start").offset).toBe(0);
  });
});

describe("buildOffsetMap — spanOf", () => {
  it("reports the span an element occupies", () => {
    const b = e("B", t("brave"));
    const m = buildOffsetMap(root(t("Hello "), b, t(" world")));
    expect(m.spanOf(b)).toEqual({ start: 6, end: 11 });
  });

  it("reports the whole space for the root", () => {
    const r = root(t("abc"));
    expect(buildOffsetMap(r).spanOf(r)).toEqual({ start: 0, end: 3 });
  });
});
