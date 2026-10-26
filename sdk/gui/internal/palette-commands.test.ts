import { expect, test } from "bun:test";
import { runQuickOpenPick, type QuickOpenAction } from "./palette-commands.ts";

test("a pick runs the action its row's id names", () => {
  const log: string[] = [];
  const actions: QuickOpenAction[] = [
    { id: "a", label: "Start", run: () => void log.push("start") },
    { id: "b", label: "End", run: () => void log.push("end") },
  ];
  runQuickOpenPick(actions, "b");
  runQuickOpenPick(actions, "missing");
  expect(log).toEqual(["end"]);
});
