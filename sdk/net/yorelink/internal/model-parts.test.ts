import { expect, test } from "bun:test";
import { joinDocs } from "../testing.ts";
import {
  cloneJson,
  fieldsApart,
  fieldsTogether,
  NO_PARTS,
  sharedParts,
  snapshotParts,
  type ModelPart,
  type PartsSnapshot,
} from "./model-parts.ts";

const part = (path: string, fields: Record<string, unknown> = {}): ModelPart => ({
  path: path.split("/"),
  fields,
});
const paths = (parts: readonly ModelPart[]) => parts.map(({ path }) => path.join("/"));

/** Two sides that both hold `parts`. */
function both(parts: readonly ModelPart[]) {
  const net = joinDocs();
  const sides = net.docs.map((doc) => {
    const shared = sharedParts(doc);
    let sent: PartsSnapshot = NO_PARTS;
    return {
      shared,
      send(next: readonly ModelPart[]) {
        sent = shared.send(sent, next);
      },
      takeIn() {
        sent = snapshotParts(shared.read());
      },
    };
  });
  const [a, b] = sides;
  if (!a || !b) throw new Error("two sides expected");
  a.send(parts);
  net.deliver();
  b.takeIn();
  return { a, b, net };
}

test("two fields of one thing changed at once both stay", () => {
  const { a, b, net } = both([part("c1/o1", { place: 1, text: "one" })]);
  a.send([part("c1/o1", { place: 2, text: "one" })]);
  b.send([part("c1/o1", { place: 1, text: "two" })]);
  net.deliver();
  const merged = [part("c1/o1", { place: 2, text: "two" })];
  expect(a.shared.read()).toEqual(merged);
  expect(b.shared.read()).toEqual(merged);
});

test("things added at the same place at once are all there, in the same order", () => {
  const { a, b, net } = both([part("c1"), part("c2")]);
  a.send([part("c1"), part("a"), part("c2")]);
  b.send([part("c1"), part("b"), part("c2")]);
  net.deliver();
  const order = paths(a.shared.read());
  expect(order).toEqual(paths(b.shared.read()));
  expect([...order].sort()).toEqual(["a", "b", "c1", "c2"]);
  expect(order[0]).toBe("c1");
  expect(order[3]).toBe("c2");
});

test("deleted by one and changed by the other is deleted", () => {
  const { a, b, net } = both([part("c1", { size: 1 }), part("c2")]);
  a.send([part("c2")]);
  b.send([part("c1", { size: 2 }), part("c2")]);
  net.deliver();
  expect(paths(a.shared.read())).toEqual(["c2"]);
  expect(paths(b.shared.read())).toEqual(["c2"]);
});

test("a change that came in and is not taken in yet is not taken back", () => {
  const { a, b, net } = both([part("c1", { size: 1 })]);
  a.send([part("c1", { size: 1 }), part("new", { size: 5 })]);
  net.deliver();
  // This side knows nothing of "new", and sends what it has.
  b.send([part("c1", { size: 2 })]);
  net.deliver();
  expect(a.shared.read()).toEqual([part("c1", { size: 2 }), part("new", { size: 5 })]);
});

test("an order that one changes keeps what the other added", () => {
  const { a, b, net } = both([part("c1"), part("c2"), part("c3")]);
  a.send([part("c3"), part("c1"), part("c2")]);
  b.send([part("c1"), part("c2"), part("b"), part("c3")]);
  net.deliver();
  const order = paths(a.shared.read());
  expect(order).toEqual(paths(b.shared.read()));
  expect(order.filter((path) => path !== "b")).toEqual(["c3", "c1", "c2"]);
  expect(order).toContain("b");
});

test("a thing goes behind its neighbour, whatever stands between them", () => {
  const { a, b, net } = both([part("c1"), part("c1/o1")]);
  // Another card may come to stand before an object of the first one.
  a.send([part("c1"), part("c1/o1"), part("c1/o2")]);
  b.send([part("c1"), part("c1/o1"), part("c2")]);
  net.deliver();
  a.takeIn();
  a.send([part("c1"), part("c1/o1"), part("c1/o2"), part("c3"), part("c2")]);
  net.deliver();
  const order = paths(b.shared.read());
  expect(order.filter((path) => !path.includes("/"))).toEqual(["c1", "c3", "c2"]);
  expect(order.filter((path) => path.includes("/"))).toEqual(["c1/o1", "c1/o2"]);
});

test("ids and fields may hold any sign", () => {
  const { a, b } = both([{ path: ["cards", "a/b#c%2f"], fields: { "x#/%": 1 } }]);
  expect(b.shared.read()).toEqual([{ path: ["cards", "a/b#c%2f"], fields: { "x#/%": 1 } }]);
  expect(a.shared.read()).toEqual(b.shared.read());
});

test("no side holds the other's objects, and what JSON leaves out is not sent", () => {
  const place = { x: 1 };
  const { a, b } = both([part("o1", { place, gone: undefined })]);
  place.x = 2;
  expect(a.shared.read()).toEqual([part("o1", { place: { x: 1 } })]);
  const [read] = b.shared.read();
  (read?.fields.place as { x: number }).x = 3;
  expect(b.shared.read()).toEqual([part("o1", { place: { x: 1 } })]);
  const date = new Date("2026-01-01T00:00:00Z");
  expect(cloneJson({ date, omitted: undefined })).toEqual({ date: date.toJSON() });
});

test("only changes from the other side are heard of", () => {
  const { a, b, net } = both([part("c1")]);
  let heard = 0;
  b.shared.observe(() => {
    heard++;
  });
  b.send([part("c1", { size: 1 })]);
  expect(heard).toBe(0);
  a.send([part("c1"), part("c2")]);
  net.deliver();
  expect(heard).toBeGreaterThan(0);
  const before = heard;
  b.shared.unobserve();
  a.send([part("c1")]);
  net.deliver();
  expect(heard).toBe(before);
});

test("fields that belong together are one, and come apart again", () => {
  const fields = { kind: "text", x: 1, y: 2, place: "a field of that name" };
  const joined = fieldsTogether(fields, { place: ["x", "y"], text: ["content"] });
  expect(joined).toEqual({
    kind: "text",
    "@place": { x: 1, y: 2 },
    place: "a field of that name",
  });
  expect(fieldsApart(joined)).toEqual(fields);
});
