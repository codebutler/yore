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
