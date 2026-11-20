import {
  EngineLayoutBox,
  layoutBoxLiveCount,
  type LayoutMetrics,
} from "../../../../../sdk/platform/renderer/yoga-layout-core.ts";
import type { LayoutYogaEngine } from "../../../../../sdk/platform/renderer/yoga-engine.ts";
const metrics: LayoutMetrics = {
  viewportWidth: 800,
  viewportHeight: 600,
  containingWidth: 800,
  containingHeight: 600,
  fontSize: 16,
  characterWidth: 8,
  safeArea: { top: 4, right: 0, bottom: 8, left: 0 },
};
const px = (value: number) => ({ unit: "px", value }) as const;
export function runScenario(engine: LayoutYogaEngine): void {
  const start = layoutBoxLiveCount();
  const root = new EngineLayoutBox(engine),
    a = new EngineLayoutBox(engine),
    b = new EngineLayoutBox(engine),
    span = new EngineLayoutBox(engine);
  try {
    root.update({ mode: "grid", width: px(300), columns: 2, gap: 0 }, {}, metrics);
    a.update({ height: px(20) }, {}, metrics);
    b.update({ height: px(20) }, {}, metrics);
    span.update({ height: px(20), columnSpan: 2 }, {}, metrics);
    root.children([a, b, span]);
    root.calculate();
    console.log("grid", a.bounds().width, b.bounds().left, span.bounds().width);
    root.update({ mode: "grid", width: px(500), columns: 2, gap: 0 }, {}, metrics);
    root.calculate();
    console.log("grid-resize", a.bounds().width, b.bounds().left, span.bounds().width);
    root.children([span, b, a]);
    root.calculate();
    console.log("reorder", span.bounds().top, b.bounds().top, a.bounds().left);
  } finally {
    root.dispose();
  }
  const leaf = new EngineLayoutBox(engine);
  let size = 12;
  let calls = 0;
  const measure = (width: number | undefined) => {
    calls++;
    return { width: width ?? 90, height: size };
  };
  try {
    leaf.update({ width: px(100) }, {}, metrics);
    leaf.measure(measure);
    leaf.calculate();
    console.log("measure", leaf.bounds().width, leaf.bounds().height);
    size = 25;
    leaf.invalidateMeasurement();
    leaf.calculate();
    console.log("measure-dirty", leaf.bounds().height);
    const sentinel = new Error("measurement failed");
    let caught = false;
    leaf.measure(() => {
      throw sentinel;
    });
    leaf.invalidateMeasurement();
    try {
      leaf.calculate();
    } catch (error) {
      caught = error === sentinel;
    }
    if (!caught) throw new Error("measurement exception identity lost");
    leaf.measure(measure);
    leaf.invalidateMeasurement();
    leaf.calculate();
    console.log("measure-recovery", caught, leaf.bounds().height);
    if (calls < 3) throw new Error("measurement not performed");
  } finally {
    leaf.dispose();
  }
  const minimum = new EngineLayoutBox(engine),
    child = new EngineLayoutBox(engine);
  try {
    minimum.update({ mode: "row", width: px(80) }, {}, metrics);
    child.update({ minWidth: { unit: "min-content" } }, {}, metrics);
    child.measure(
      () => ({ width: 120, height: 20 }),
      () => 120,
    );
    minimum.children([child]);
    minimum.calculate();
    console.log("intrinsic", child.bounds().width, layoutBoxLiveCount() - start);
  } finally {
    minimum.dispose();
  }
  const mixed = new EngineLayoutBox(engine);
  const first = new EngineLayoutBox(engine),
    second = new EngineLayoutBox(engine),
    third = new EngineLayoutBox(engine);
  try {
    mixed.update(
      {
        mode: "grid",
        width: px(400),
        columnTracks: [
          px(80),
          { unit: "fraction", value: 1 },
          {
            unit: "calculation",
            operator: "add",
            left: { unit: "percent", value: 25 },
            right: px(10),
          },
        ],
      },
      {},
      metrics,
    );
    first.update({ height: px(10) }, {}, metrics);
    second.update({ height: px(10) }, {}, metrics);
    third.update({ height: px(10) }, {}, metrics);
    mixed.children([first, second, third]);
    mixed.calculate();
    console.log("mixed", first.bounds().width, second.bounds().width, third.bounds().width);
  } finally {
    mixed.dispose();
  }
  if (layoutBoxLiveCount() !== start) throw new Error("layout boxes leaked");
  console.log("disposed", layoutBoxLiveCount() - start);
}
