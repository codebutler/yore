import { expect, test } from "bun:test";
import { quickOpenMatches, quickOpenMode, type QuickOpenItem } from "./quick-open.ts";

const row = (label: string): QuickOpenItem<string> => ({ id: label, label });
const symbols = [row("Form1"), row("Startup")];
const modes = [{ prefix: ">", items: [row("Start"), row("End")], empty: "No commands" }];
const labels = (query: string) =>
  quickOpenMatches(query, symbols, modes).map((match) => match.item.label);

test("a query searches the default list", () => {
  expect(quickOpenMode("sta", modes)).toBeNull();
  expect(labels("sta")).toEqual(["Startup"]);
  expect(labels("")).toEqual(["Form1", "Startup"]);
});

test("a `>` query searches the mode's list, the prefix and its space dropped", () => {
  expect(quickOpenMode("> sta", modes)?.empty).toBe("No commands");
  expect(labels(">sta")).toEqual(["Start"]);
  expect(labels("> en")).toEqual(["End"]);
  expect(labels(">")).toEqual(["Start", "End"]);
});

test("without modes a `>` is just a character", () => {
  expect(quickOpenMatches(">", symbols).map((m) => m.item.label)).toEqual([]);
});

test("keywords are searched after the label but never marked", () => {
  const items: QuickOpenItem[] = [
    { id: "a", label: "EoS - glowsticks 01", keywords: "Dancer/Glowsticks" },
    { id: "b", label: "ORB swirl tunnel", keywords: "Fractal/Nested Spiral" },
    { id: "c", label: "Fractical_dancer_v2d", keywords: "Fractal/Loops" },
  ];
  const found = quickOpenMatches("dancer", items);
  // A name match first, then the folder match.
  expect(found.map((m) => m.item.id)).toEqual(["c", "a"]);
  expect(found[0]!.marks).toEqual([10, 11, 12, 13, 14, 15]);
  expect(found[1]!.marks).toEqual([]);
  expect(quickOpenMatches("tunnel", items).map((m) => m.item.id)).toEqual(["b"]);
});
