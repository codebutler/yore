import { required as requireFixture } from "../../std/testing/required.ts";
import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tokenize } from "../outline.ts";
import { cls, literal, nullable, record, union } from "../typing/model.ts";
import { argumentOptions, expectedAt, keysWritten, openString, stepIn } from "./arguments.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService } from "./service.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {});
});

/** The options at the `|` in `text` (the marker removed). */
function at(text: string) {
  const offset = text.indexOf("|");
  const source = text.slice(0, offset) + text.slice(offset + 1);
  const before = source.slice(0, offset).split("\n");
  const svc = createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "main", source }] },
  });
  return svc.argumentCompletions("main", {
    line: before.length,
    col: requireFixture(before.at(-1), "arguments.test.ts:26: expected before.at(-1)").length + 1,
  });
}
const labels = (text: string) => at(text)?.options.map((o) => o.label) ?? null;

const DIALOG = 'import "system/dialog" for Dialog\n';
const COLOR = 'import "std/color" for Color\n';

describe("argument completions in calls into bindings", () => {
  test("an enum parameter's literals, inside quotes and out", () => {
    expect(labels(`${COLOR}Color.accent.hexIn("|")`)).toEqual(["light", "dark"]);
    expect(labels(`${COLOR}Color.accent.hexIn("da|")`)).toEqual(["light", "dark"]);
    expect(labels(`${COLOR}Color.accent.hexIn(|)`)).toEqual(['"light"', '"dark"']);
    const found = requireFixture(
      at(`${COLOR}Color.accent.hexIn("da|")`),
      'arguments.test.ts:39: expected at(`${COLOR}Color.accent.hexIn("da|")`)',
    );
    // The word starts after the quote.
    expect(found).toMatchObject({ line: 2, col: 21, inString: true, exclusive: true });
  });

  test("a record parameter's keys, less those written", () => {
    expect(labels(`${DIALOG}Dialog.show("Hi", {|})`)).toEqual([
      '"title"',
      '"buttons"',
      '"destructive"',
      '"icon"',
      '"over"',
      '"modal"',
      '"agree"',
    ]);
    expect(labels(`${DIALOG}Dialog.show("Hi", {"title": "T", "|"})`)).toEqual([
      "buttons",
      "destructive",
      "icon",
      "over",
      "modal",
      "agree",
    ]);
    const key = requireFixture(
      at(`${DIALOG}Dialog.show("Hi", {|})`),
      'arguments.test.ts:56: expected at(`${DIALOG}Dialog.show("Hi", {|})`)',
    ).options[0];
    expect(key).toMatchObject({ apply: '"title": ', kind: "key", detail: "optional String" });
    expect(at(`${DIALOG}Dialog.show("Hi", {|})`)).toMatchObject({ exclusive: true });
    expect(at(`${DIALOG}Dialog.show("Hi", {"icon": |})`)).toMatchObject({ exclusive: false });
  });

  test("a record field's values", () => {
    expect(labels(`${DIALOG}Dialog.show("Hi", {"icon": "|"})`)).toEqual([
      "info",
      "warning",
      "error",
      "question",
    ]);
    expect(labels(`${DIALOG}Dialog.show("Hi", {"title": "x", "icon": |})`)).toEqual([
      '"info"',
      '"warning"',
      '"error"',
      '"question"',
    ]);
  });

  test("nothing where the type has no literals or keys", () => {
    expect(at(`${DIALOG}Dialog.show("|")`)).toBeNull(); // a String
    expect(at(`${DIALOG}Dialog.show("Hi", {"title": "|"})`)).toBeNull();
    expect(at(`${DIALOG}Dialog.show("Hi", {"buttons": ["|"]})`)).toBeNull();
    expect(at(`${DIALOG}Dialog.show("Hi", {"nope": "|"})`)).toBeNull();
    expect(at(`${COLOR}var x = "|"`)).toBeNull();
    expect(at(`${COLOR}Color.accent.hexIn("a b|")`)).toBeNull(); // not a word
    expect(at(`${COLOR}Color.accent.hexIn("dark"|)`)).toBeNull(); // after the string
    expect(at(`${COLOR}[1].each {|x| x.hexIn(|) }`)).toBeNull(); // untyped receiver
  });

  test("a map literal written across lines", () => {
    expect(labels(`${DIALOG}Dialog.show("Saved", {\n  "title": "Done",\n  "|"\n})`)).toEqual([
      "buttons",
      "destructive",
      "icon",
      "over",
      "modal",
      "agree",
    ]);
    // The caret at column 1 of a continuation line, and a brace on its own line.
    expect(labels(`${DIALOG}Dialog.show("Saved", {\n  "title": "Done",\n|\n})`)).toEqual([
      '"buttons"',
      '"destructive"',
      '"icon"',
      '"over"',
      '"modal"',
      '"agree"',
    ]);
    expect(labels(`${DIALOG}Dialog.show("Saved",\n{\n"icon": "|"})`)).toEqual([
      "info",
      "warning",
      "error",
      "question",
    ]);
  });

  test("a block is not a map literal", () => {
    expect(at(`${DIALOG}Dialog.show("Hi", Fn.new {|})`)).toBeNull();
  });

  test("signature help keeps standing down inside a brace", () => {
    const source = `${DIALOG}Dialog.show("Hi", {"icon": "info"})`;
    const svc = createWrenLanguageService({
      library: () => library,
      provider: { units: () => [{ id: "main", source }] },
    });
    expect(svc.signatureHelp("main", { line: 2, col: 18 })).not.toBeNull();
    expect(svc.signatureHelp("main", { line: 2, col: 21 })).toBeNull();
  });
});

describe("the pure half", () => {
  const icon = union(literal("info"), literal("error"));
  const opts = nullable(
    record({
      title: { type: nullable(cls("String")), optional: true },
      icon: { type: nullable(icon), optional: true },
      rows: { type: cls("List", [record({ kind: { type: icon } })]) },
    }),
  );

  test("expectedAt walks records and lists", () => {
    expect(expectedAt(opts, [{ kind: "value", key: "icon" }])).toEqual(nullable(icon));
    expect(
      expectedAt(opts, [{ kind: "value", key: "rows" }, { kind: "element" }, { kind: "key" }]),
    ).toEqual(record({ kind: { type: icon } }));
    expect(expectedAt(opts, [{ kind: "element" }])).toBeNull();
    expect(expectedAt(opts, [{ kind: "value", key: "missing" }])).toBeNull();
  });

  test("argumentOptions: numbers only outside quotes", () => {
    const t = union(literal("a"), literal(2));
    expect(argumentOptions(t, [], { inString: true, written: [] }).map((o) => o.label)).toEqual([
      "a",
    ]);
    expect(argumentOptions(t, [], { inString: false, written: [] }).map((o) => o.label)).toEqual([
      '"a"',
      "2",
    ]);
  });

  test("stepIn and keysWritten read a map literal", () => {
    const tokens = tokenize('{"a": 1, "b": [2, {"c": 3}], "d": ');
    expect(stepIn(tokens, 0, tokens.length)).toEqual({ kind: "value", key: "d" });
    expect(stepIn(tokens, 0, 4)).toEqual({ kind: "value", key: "a" });
    expect(stepIn(tokens, 0, 5)).toEqual({ kind: "key" });
    expect(keysWritten(tokens, 0)).toEqual(["a", "b", "d"]);
  });

  test("openString: inside, or at the end of one not closed", () => {
    const [closed] = tokenize('"ab"');
    expect(openString(closed, 1)).toBe(true);
    expect(openString(closed, 4)).toBe(false);
    const [open] = tokenize('"ab');
    expect(openString(open, 3)).toBe(true);
  });
});
