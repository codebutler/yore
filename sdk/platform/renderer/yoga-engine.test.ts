import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { inspectImportGraph } from "../../../scripts/renderer/import-graph.mjs";
import { EngineLayoutBox, layoutBoxLiveCount, type LayoutMetrics } from "./yoga-layout-core.ts";
import { wasmYogaEngine } from "./yoga-wasm-engine.ts";
import type { LayoutYogaEngine } from "./yoga-engine.ts";

const metrics: LayoutMetrics = {
  viewportWidth: 800,
  viewportHeight: 600,
  containingWidth: 200,
  containingHeight: 300,
  fontSize: 20,
  characterWidth: 10,
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
};

test("shared layout core has no runtime Yoga loader or host imports", () => {
  const graph = inspectImportGraph({
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    entries: ["sdk/platform/renderer/yoga-layout-core.ts"],
    traverseTypeOnly: false,
  });
  expect(graph.failures).toEqual([]);
  expect(graph.files).not.toContain("vendor/yoga/yoga.mjs");
  expect(graph.files.every((file) => file.startsWith("sdk/platform/renderer/"))).toBe(true);
});

test("intrinsic measurement clones use the supplied engine and release every configuration", () => {
  let created = 0;
  let disposed = 0;
  const engine: LayoutYogaEngine = {
    values: wasmYogaEngine.values,
    create() {
      const resource = wasmYogaEngine.create();
      created++;
      return {
        node: resource.node,
        config: {
          dispose() {
            resource.config.dispose();
            disposed++;
          },
        },
      };
    },
  };
  const before = layoutBoxLiveCount();
  const root = new EngineLayoutBox(engine);
  const child = new EngineLayoutBox(engine);
  try {
    root.update({ mode: "row", width: { unit: "px", value: 80 } }, {}, metrics);
    child.update({ minWidth: { unit: "min-content" } }, {}, metrics);
    child.measure(
      () => ({ width: 120, height: 20 }),
      () => 120,
    );
    root.children([child]);
    root.calculate();
    expect(child.bounds().width).toBe(120);
    expect(created).toBeGreaterThan(2);
    expect(created - disposed).toBe(2);
  } finally {
    root.dispose();
    root.dispose();
  }
  expect(disposed).toBe(created);
  expect(layoutBoxLiveCount()).toBe(before);
});

test("a foreign engine is rejected before the existing tree is detached", () => {
  const other: LayoutYogaEngine = {
    values: wasmYogaEngine.values,
    create: () => wasmYogaEngine.create(),
  };
  const root = new EngineLayoutBox(wasmYogaEngine);
  const own = new EngineLayoutBox(wasmYogaEngine);
  const foreign = new EngineLayoutBox(other);
  const before = layoutBoxLiveCount();
  try {
    root.update(
      { width: { unit: "px", value: 80 }, height: { unit: "px", value: 30 } },
      {},
      metrics,
    );
    own.update({ width: { unit: "fill" }, height: { unit: "fill" } }, {}, metrics);
    root.children([own]);
    root.calculate();
    expect(() => {
      root.children([foreign]);
    }).toThrow("Cannot mix layout engines");
    root.calculate();
    expect(own.bounds().width).toBe(80);
    root.dispose();
    expect(() => own.bounds()).toThrow("disposed");
    expect(() => foreign.bounds()).not.toThrow();
    expect(layoutBoxLiveCount()).toBe(before - 2);
  } finally {
    root.dispose();
    foreign.dispose();
  }
});

test("failed engine allocation does not claim a live layout box", () => {
  const before = layoutBoxLiveCount();
  const failure = new Error("engine unavailable");
  const engine: LayoutYogaEngine = {
    values: wasmYogaEngine.values,
    create() {
      throw failure;
    },
  };
  expect(() => new EngineLayoutBox(engine)).toThrow(failure);
  expect(layoutBoxLiveCount()).toBe(before);
});
