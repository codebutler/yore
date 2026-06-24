import { test, expect } from "bun:test";
import { serialize, parse, migrate } from "./serialize.js";
import { newDoc, DOC_VERSION } from "./model.js";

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
