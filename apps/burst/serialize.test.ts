import { test, expect } from "bun:test";
import { serialize, parse, migrate } from "./serialize.ts";
import { newDoc, DOC_VERSION } from "./model.ts";

test("serialize → parse round-trips a document", () => {
  const doc = newDoc(300, 200);
  doc.layers[0].objects.push({ id: 5, kind: "rect", x: 1, y: 2, w: 3, h: 4 });
  const back = parse(serialize(doc));
  expect(back).toEqual(doc);
});

test("empty or blank body yields a fresh blank doc", () => {
  expect(parse("").layers).toHaveLength(1);
  expect(parse("   ").layers[0].objects).toHaveLength(0);
  expect(parse(undefined).version).toBe(DOC_VERSION);
});

test("garbage body falls back to a blank doc instead of throwing", () => {
  expect(() => parse("{not json")).not.toThrow();
  expect(parse("{not json").layers).toHaveLength(1);
  expect(parse('{"foo":1}').layers).toHaveLength(1); // missing layers[]
});

test("migrate stamps version and recovers nextId from existing ids", () => {
  const legacy = {
    width: 10,
    height: 10,
    bg: null,
    layers: [{ id: 1, name: "L", visible: true, locked: false, objects: [{ id: 7 }] }],
  };
  const m = migrate(legacy);
  expect(m.version).toBe(DOC_VERSION);
  expect(m.nextId).toBe(8);
  expect(m.styles).toEqual([]);
});

test("legacy sparse ids, falsy object lists and optional metadata retain migration behavior", () => {
  const metadata = {
    styles: [{ name: "Ink", extra: { preserved: [1, null] } }],
    slices: [{ id: "slice", opaque: true }],
    symbols: [{ id: "symbol", extra: ["retained"] }],
    custom: { preserved: true },
  };
  const doc = parse(
    JSON.stringify({
      version: "99",
      width: "legacy width",
      ...metadata,
      layers: [
        { id: 2 },
        { id: "layer", objects: [{ id: 7, extra: true }] },
        { id: 3, objects: false },
        { id: 4, objects: "" },
        { id: 5, objects: null },
        { id: 6, objects: 0 },
        { id: 8, objects: [] },
      ],
    }),
  );
  expect(doc.version).toBe("99");
  expect(doc.nextId).toBe(9);
  expect(doc).toMatchObject(metadata);
  expect(doc.width).toBe("legacy width");
  expect(doc.layers[1].objects).toEqual([{ id: 7, extra: true }]);
  expect(doc.layers[2].objects).toBe(false);
});

test("falsy and numeric-string versions recover without discarding optional metadata", () => {
  for (const version of [undefined, null, false, 0, "", "0"]) {
    const doc = parse(
      JSON.stringify({ version, layers: [{ id: 4 }], styles: "invalid", slices: null }),
    );
    expect(doc.version).toBe(DOC_VERSION);
    expect(doc.nextId).toBe(5);
    expect(doc.styles).toEqual([]);
    expect(doc.slices).toEqual([]);
    expect(doc.symbols).toEqual([]);
  }
});

test("malformed JSON layer and object shapes fall back to a fresh document", () => {
  for (const raw of [
    null,
    1,
    [],
    { layers: null },
    { layers: [null] },
    { layers: [1] },
    { layers: [{}] },
    { layers: [{ id: true }] },
    { layers: [{ id: 1, objects: {} }] },
    { layers: [{ id: 1, objects: "truthy" }] },
    { layers: [{ id: 1, objects: [null] }] },
    { layers: [{ id: 1, objects: [{ id: false }] }] },
  ]) {
    expect(parse(JSON.stringify(raw))).toEqual(newDoc());
  }
});
