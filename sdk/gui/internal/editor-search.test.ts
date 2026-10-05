import { expect, test } from "bun:test";
import { EditorSearch } from "./editor-search.ts";

test("literal search is Unicode-aware, supports whole words, and wraps in both directions", () => {
  const search = new EditorSearch();
  search.update({ text: "café", wholeWord: true });
  const document = "CAFÉ cafés café";
  expect(search.state(document).matches.map(({ from, to }) => [from, to])).toEqual([
    [0, 4],
    [11, 15],
  ]);
  expect(search.find(document, { anchor: 0, focus: 4 }, false)?.from).toBe(11);
  expect(search.find(document, { anchor: 11, focus: 15 }, true)?.from).toBe(0);
  search.update({ text: "[a].*", wholeWord: false });
  expect(search.state("[a].* aaaa").matches).toHaveLength(1);
});

test("regex capture replacement and zero-width Unicode matches keep original offsets", () => {
  const search = new EditorSearch();
  search.update({
    text: "(?<name>[a-z]+):(\\d+)",
    regexp: true,
    replacement: "$<name>=$2 ($&) $$",
  });
  expect(search.state("x:12 y:3").matches).toEqual([
    { from: 0, to: 4, replacement: "x=12 (x:12) $" },
    { from: 5, to: 8, replacement: "y=3 (y:3) $" },
  ]);
  search.update({ text: "(?=.)", replacement: "!" });
  expect(search.state("😀x").matches.map((match) => match.from)).toEqual([0, 2]);
  search.update({ text: "(" });
  expect(search.state("unchanged").error).not.toBeNull();
  expect(search.state("unchanged").matches).toEqual([]);
});
