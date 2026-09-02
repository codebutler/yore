import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { Overlay } from "./overlay.ts";
import { Surface } from "./surface.ts";

test("Surface is a body-mountable semantic root with optional isolation", () => {
  const isolated = new Surface();
  expect(isolated.snapshot()).toMatchObject({
    kind: "surface",
    state: {
      content: { surface: { shadow: true } },
    },
  });

  const open = new Surface({ shadow: false }).child(new Box());
  expect(open.snapshot()).toMatchObject({
    kind: "surface",
    state: { content: { surface: { shadow: false } } },
    children: [{ kind: "box" }],
  });
});

test("Overlay reports backdrop presses without mistaking panel presses for backdrop", () => {
  const renderer = new RecordingRenderer();
  const overlay = new Overlay();
  const panel = new Box();
  const presses: number[] = [];
  overlay.child(panel).onBackdropPress((event) => presses.push(event.id));
  overlay.mount(renderer, "overlay");

  const press = (id: typeof overlay.id) =>
    renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 10,
      clientY: 20,
      clickCount: 1,
      pointerType: "mouse",
      bounds: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

  press(overlay.id);
  press(panel.id as typeof overlay.id);
  expect(presses).toEqual([overlay.id]);
});
