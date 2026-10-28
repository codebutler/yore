import { expect, test } from "bun:test";
import { applyFlowLayout } from "../../gui/internal/flow-layout.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { applyFlow } from "./flow-host.ts";
import { flowOf } from "./layout.ts";

test("the run window's flow host lays a Box out exactly as the designer's flow layer", () => {
  const props = { gridColumns: 3, gridRowSizes: "1", gap: 2, padding: 1, items: "center" };
  const flow = flowOf("grid", props);
  const designed = applyFlowLayout(new Box().relative(), flow).state.layout;
  const run = applyFlow(new Box().relative(), flow).state.layout;
  expect(run).toEqual(designed);
  // Turning back into a column drops the rows on both.
  const column = flowOf("column", props);
  expect(applyFlow(new Box(), column).state.layout.rowTracks).toBeUndefined();
});
