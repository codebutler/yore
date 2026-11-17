import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript-api";

const source = readFileSync(new URL("./shoot-windows.mjs", import.meta.url), "utf8");
const tree = ts.createSourceFile(
  "shoot-windows.mjs",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
/** @type {string|undefined} */
let definition;
/** @param {ts.Node} node */
function visit(node) {
  if (ts.isClassDeclaration(node) && node.name?.text === "VisualDate")
    definition = node.getText(tree);
  ts.forEachChild(node, visit);
}
visit(tree);
if (!definition) throw new Error("The visual capture's actual Date constructor was not found");
const epoch = new Date(2003, 8, 1, 9, 0, 0, 0).getTime();
const clock = { now: 150 };
// Execute the actual self-contained browser class, with its lexical host inputs.
const VisualDate = /** @type {unknown} */ (
  runInNewContext(`(${definition})`, {
    NativeDate: Date,
    visualEpoch: epoch,
    visualStarted: 100,
    performance: { now: () => clock.now },
  })
);
if (typeof VisualDate !== "function") throw new Error("Visual Date class was not constructed");
/** @param {unknown[]} args @param {typeof VisualDate} [newTarget] */
function construct(args, newTarget = VisualDate) {
  const value = /** @type {unknown} */ (Reflect.construct(VisualDate, args, newTarget));
  if (!(value instanceof Date)) throw new Error("Visual Date lost native Date slots");
  return value;
}

test("visual Date preserves fixed epoch, native overloads and single argument coercion", () => {
  expect(construct([]).getTime()).toBe(epoch);
  for (const args of [
    [0],
    ["2001-02-03T04:05:06Z"],
    [2004, 1, 3, 4, 5, 6, 7],
    [new Date(1234)],
    [undefined],
  ]) {
    const native = /** @type {unknown} */ (Reflect.construct(Date, args));
    if (!(native instanceof Date)) throw new Error("Native Date construction failed");
    expect(construct(args).getTime()).toBe(native.getTime());
  }
  let conversions = 0;
  expect(
    construct([
      {
        valueOf() {
          conversions++;
          return 1234;
        },
      },
    ]).getTime(),
  ).toBe(1234);
  expect(conversions).toBe(1);
});
test("visual Date preserves class, subclass new.target and advancing static clock", () => {
  const value = construct([]);
  expect(value instanceof VisualDate).toBe(true);
  expect(Object.getPrototypeOf(value)).toBe(Reflect.get(VisualDate, "prototype"));
  expect(Object.getPrototypeOf(VisualDate)).toBe(Date);
  class SpecializedDate extends Date {}
  const specialized = construct([4321], SpecializedDate);
  expect(specialized instanceof SpecializedDate).toBe(true);
  expect(Object.getPrototypeOf(specialized)).toBe(SpecializedDate.prototype);
  expect(specialized.getTime()).toBe(4321);
  const now = /** @type {unknown} */ (Reflect.get(VisualDate, "now"));
  if (typeof now !== "function") throw new Error("Visual Date has no static clock");
  expect(Reflect.apply(now, VisualDate, [])).toBe(epoch + 50);
  clock.now = 180;
  expect(Reflect.apply(now, VisualDate, [])).toBe(epoch + 80);
});
