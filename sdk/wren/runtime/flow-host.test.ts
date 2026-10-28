import { expect, test } from "bun:test";
import { applyFlowLayout } from "../../gui/internal/flow-layout.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { makeDesignSurface, type DesignItem } from "../../gui/internal/widgets/design-surface.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { RetainedScene } from "../../platform/renderer/retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "../../platform/renderer/scene-layout.ts";
import { signal } from "../../std/signal.ts";
import { applyFlow, flowHost } from "./flow-host.ts";
import { flowOf, hostSizing, type ControlModes, type FlowProps } from "./layout.ts";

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

// ── Real geometry: a bordered Box in the designer and in the run window ────

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 800,
    viewportHeight: 600,
    containingWidth: 800,
    containingHeight: 600,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text, _style, width) => ({
    width: Math.min(width ?? Infinity, text.length * 10),
    height: 20,
  }),
};

/** Each widget's laid-out rectangle, relative to `origin`'s (Yoga, as Skia lays out). */
function rectsWithin(root: Widget, origin: Widget, widgets: readonly Widget[]) {
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const o = layout.get(origin.id).rect;
    return widgets.map((w) => {
      const r = layout.get(w.id).rect;
      return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
    });
  } finally {
    layout.dispose();
  }
}

type Child = { id: string; modes: ControlModes };
const children: Child[] = [
  { id: "a", modes: { width: "fill", height: "fixed" } },
  { id: "b", modes: { width: "fill", height: "fixed" } },
  { id: "c", modes: { width: "fill", height: "fill" } },
  { id: "d", modes: { width: "fixed", height: "fixed" } },
];
const SIZE = { width: 60, height: 30 };

/** The run window's shape: the bordered Box is the flow box (run-view.ts). */
function runRects(flow: FlowProps) {
  const box = applyFlow(new Box().bordered().absolute().left(10).top(10), flow);
  widgetKernel(box).sizing(hostSizing({ width: "fixed", height: "fixed" }, BOX));
  const hosts = children.map((c) => flowHost(new Box(), SIZE, c.modes));
  box.children(hosts);
  const root = new Box().relative().w(420).h(320).child(box);
  return rectsWithin(root, box, hosts);
}

const BOX = { width: 190, height: 150 };

/** The designer's shape: the same Box as a DesignSurface flow container. */
async function designRects(flow: FlowProps) {
  const items: DesignItem[] = [
    { id: "box", x: 10, y: 10, ...BOX, container: true, flow },
    ...children.map((c) => ({ id: c.id, x: 0, y: 0, ...SIZE, parent: "box", sizing: c.modes })),
  ];
  const surface = makeDesignSurface();
  const contents = new Map<string, Widget>();
  surface
    .bindSurfaceSize(signal({ width: 420, height: 320 }))
    .onItemNeeded((item) => {
      // Wrench's designer: the control's own widget fills the item.
      const widget =
        item.id === "box"
          ? applyFlow(new Box().bordered(), flow)
          : new Box().widthSizing("fill").heightSizing("fill");
      contents.set(item.id, widget.widthSizing("fill").heightSizing("fill"));
      surface.itemContent(item.id, widget);
    })
    .bindDesignItems(signal<readonly DesignItem[]>(items));
  const mounted = surface.mount(new RecordingRenderer(), "test");
  await Promise.resolve();
  const wrapperOf = (id: string) => contents.get(id)!.parent as Widget;
  try {
    return rectsWithin(
      surface,
      contents.get("box")!,
      children.map((c) => wrapperOf(c.id)),
    );
  } finally {
    mounted.dispose();
  }
}

for (const direction of ["grid", "column", "row"] as const) {
  test(`a bordered ${direction} Box lays its children out the same in the designer and the run window`, async () => {
    const flow = flowOf(direction, { gridColumns: 2, gap: 4, padding: 6, items: "stretch" });
    const run = runRects(flow);
    // Inside the 1px border and the padding.
    expect(run[0]).toMatchObject({ x: 7, y: 7 });
    expect(await designRects(flow)).toEqual(run);
  });
}
