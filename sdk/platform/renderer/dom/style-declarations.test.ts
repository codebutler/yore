import { expect, test } from "bun:test";
import { layoutDeclarations } from "./style-declarations.ts";

const set = (declarations: ReturnType<typeof layoutDeclarations>) =>
  declarations.filter(([, value]) => value !== undefined);

test("every layout mode lowers to its display", () => {
  expect(set(layoutDeclarations({ mode: "row" }))).toEqual([
    ["display", "flex"],
    ["flex-direction", "row"],
  ]);
  expect(set(layoutDeclarations({ mode: "column", inline: true }))).toEqual([
    ["display", "inline-flex"],
    ["flex-direction", "column"],
  ]);
  expect(set(layoutDeclarations({ mode: "grid" }))).toEqual([["display", "grid"]]);
  expect(set(layoutDeclarations({ mode: "flow" }))).toEqual([["display", "flow-root"]]);
  expect(set(layoutDeclarations({ mode: "stack" }))).toEqual([
    ["display", "block"],
    ["position", "relative"],
  ]);
  expect(set(layoutDeclarations({ mode: "block", inline: true }))).toEqual([
    ["display", "inline-block"],
  ]);
  expect(set(layoutDeclarations({ gap: 4 }))).toEqual([["gap", "4px"]]);
});
