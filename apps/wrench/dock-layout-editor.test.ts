import { expect, test } from "bun:test";
import { panelIdsOf } from "./dock-layout-editor.ts";

test("panelIdsOf reads one id per line, trimmed and unique", () => {
  expect(panelIdsOf("")).toEqual([]);
  expect(panelIdsOf("tools\n  output \n\ntools\nhistory")).toEqual(["tools", "output", "history"]);
});
