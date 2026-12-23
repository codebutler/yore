import { expect, test } from "bun:test";
import { RetainedScene } from "../../../platform/renderer/retained-scene.ts";
import {
  SceneLayout,
  type SceneLayoutEnvironment,
} from "../../../platform/renderer/scene-layout.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { AddressField } from "./address-field.ts";
import { Box } from "./box.ts";
import type { Widget } from "./widget.ts";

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
  intrinsicText: (text) => ({ minWidth: text.length * 10, maxWidth: text.length * 10 }),
  measureText: (text) => ({ width: text.length * 10, height: 20 }),
};

const under = (widget: Widget): Widget[] => [
  widget,
  ...widget.childNodes.flatMap((child) => under(child)),
];

test("the empty space after the crumbs can be pressed when every crumb is pinned", () => {
  const field = new AddressField()
    .value("https://example.test/")
    .crumbs([{ label: "https://example.test", address: "https://example.test/", pinned: true }]);
  const root = new Box().flexRow().w(400).h(40);
  root.child(field.grow());
  const space = under(field).find((each) => widgetKernel(each).state.paint.cursor === "text");
  if (!space) throw new Error("there is no space to press");
  const layout = new SceneLayout();
  try {
    layout.flush(new RetainedScene(widgetKernel(root).snapshot()), environment);
    const { width, height } = layout.get(space.id).rect;
    expect(width).toBeGreaterThan(50);
    expect(height).toBeGreaterThanOrEqual(18);
  } finally {
    layout.dispose();
  }
});
