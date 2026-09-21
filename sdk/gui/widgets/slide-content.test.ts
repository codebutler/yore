import { test, expect } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { SlideObjectView } from "./slide-object-view.ts";
import { SlidePaintLayer } from "./slide-paint-layer.ts";

test("SlideObjectView copies rich content and retains its own kind", () => {
  const object = {
    id: "a",
    kind: "text" as const,
    x: 1,
    y: 2,
    width: 30,
    height: 40,
    text: "Hello",
    runs: [{ text: "Hello", bold: true }],
  };
  const view = new SlideObjectView(object);
  object.runs[0].text = "changed";
  const renderer = new RecordingRenderer();
  const mounted = view.mount(renderer, "test");
  expect(renderer.mounts[0].root.kind).toBe("slide-object");
  expect(view.state.content.slideObject?.object).toMatchObject({
    runs: [{ text: "Hello", bold: true }],
  });
  mounted.dispose();
});

test("SlidePaintLayer exposes layer-free immutable changes", () => {
  const view = new SlidePaintLayer({
    width: 640,
    height: 400,
    active: true,
    tool: "eraser",
    color: "#000000",
    size: 4,
  });
  const seen: string[] = [];
  view.onPaintChange((change) => {
    expect(Object.isFrozen(change)).toBe(true);
    seen.push(change.paint);
  });
  const renderer = new RecordingRenderer();
  const mounted = view.mount(renderer, "test");
  renderer.emit({
    type: "slide-paint-layer-change",
    id: view.id,
    change: { paint: "data:image/png;base64,AA==" },
  });
  expect(seen).toEqual(["data:image/png;base64,AA=="]);
  expect(view.state.content.slidePaintLayer?.paint).toBeUndefined();
  mounted.dispose();
});
