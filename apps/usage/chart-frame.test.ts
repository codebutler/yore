import { describe, test, expect } from "bun:test";
import { chartFrame, isChartFrame } from "./chart-frame.ts";
import { layoutSunburst, type UsageNode } from "./usage-model.ts";

const node = (path: string, size: number, children: UsageNode[] = []): UsageNode => ({
  path,
  name: path.split("/").pop() ?? path,
  isFolder: children.length > 0,
  size,
  items: children.length,
  modifiedAt: null,
  children,
});

const tree = node("/Home", 1000, [
  node("/Home/Downloads", 800, [node("/Home/Downloads/big.iso", 800)]),
  node("/Home/readme.txt", 200),
]);

describe("chartFrame", () => {
  const arcs = layoutSunburst(tree, { minAngle: 0 });

  test("marks the arcs under the hovered and selected folders", () => {
    const frame = chartFrame(arcs, tree, "/Home/Downloads", "/Home/readme.txt", false, 5);
    const flags = Object.fromEntries(
      arcs.map((a, i) => [a.node.path, [frame.arcs[i][7], frame.arcs[i][8]]]),
    );
    expect(flags).toEqual({
      "/Home/Downloads": [true, false],
      "/Home/Downloads/big.iso": [true, false],
      "/Home/readme.txt": [false, true],
    });
    expect(frame.hovering).toBe(true);
    expect(frame.hub).toEqual({ name: "Home", size: "1000 B" });
  });

  test("selecting the focus itself outlines nothing; no focus draws nothing", () => {
    expect(chartFrame(arcs, tree, null, "/Home", false, 5).arcs.some((a) => a[8])).toBe(false);
    expect(chartFrame(arcs, null, null, null, true, 5)).toEqual({
      arcs: [],
      maxDepth: 5,
      hovering: false,
      dark: true,
      hub: null,
    });
  });

  test("a frame survives the trip as JSON", () => {
    const frame = chartFrame(arcs, tree, null, null, false, 5);
    const back: unknown = JSON.parse(JSON.stringify(frame));
    expect(isChartFrame(back)).toBe(true);
    expect(back).toEqual(frame);
    expect(isChartFrame([1, 2])).toBe(false);
    expect(isChartFrame(null)).toBe(false);
  });
});
