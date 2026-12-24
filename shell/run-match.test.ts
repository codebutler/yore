import { expect, test } from "bun:test";
import { manifest } from "./platforms/linux-programs/chooser/manifest.ts";
import { matchPrograms } from "./run-match.ts";

const programs = [
  { id: "page", label: "Page", keywords: ["text", "wireless"] },
  { id: "text", label: "Text" },
  { id: "hypertext", label: "Hypertext" },
  { id: "settings-network", label: "TCP/IP", keywords: ["network"] },
  { id: "chooser", label: manifest.label, keywords: manifest.keywords },
];
const found = (typed: string) => matchPrograms(typed, programs).map(({ id }) => id);

test("a program is found by its name first, then by what it says of itself", () => {
  expect(found("TEXT")).toEqual(["text", "hypertext", "page"]);
  expect(found("ext")).toEqual(["hypertext", "text"]);
  expect(found(" ")).toEqual([]);
  expect(found("ireless")).toEqual([]);
});

test("a program's whole name comes before those that only start with it", () => {
  const some = [
    { id: "executor.browser", label: "Browser" },
    { id: "executor", label: "Executor" },
  ];
  expect(matchPrograms("executor", some).map(({ id }) => id)).toEqual([
    "executor",
    "executor.browser",
  ]);
});

test("what the Chooser is for finds it", () => {
  for (const typed of ["Bluetooth", "blue", "Wi-Fi", "wifi", "headph", "Keyboard", "mouse"])
    expect(found(typed)).toEqual(["chooser"]);
  expect(found("network")).toEqual(["settings-network", "chooser"]);
});
