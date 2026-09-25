import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Overlay } from "./overlay.ts";
import { Surface } from "./surface.ts";

class DeferredRenderer extends RecordingRenderer {
  readonly ready: Promise<void>;
  #resolveReady!: () => void;

  constructor() {
    super();
    this.ready = new Promise((resolve) => {
      this.#resolveReady = resolve;
    });
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  resolveReady(): void {
    this.#resolveReady();
  }
}

class RejectingRenderer extends RecordingRenderer {
  whenReady(): Promise<void> {
    return Promise.reject(new Error("surface styles failed"));
  }
}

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

test("Surface preserves finite context-menu marker and typed visibility state", () => {
  const menu = new Surface({ marker: "context-menu" }).visibility("hidden");

  expect(menu.snapshot()).toMatchObject({
    kind: "surface",
    state: {
      paint: { visibility: "hidden" },
      content: { surface: { marker: "context-menu" } },
    },
  });
});

test("Surface readiness is owned by the mounted renderer", async () => {
  const renderer = new DeferredRenderer();
  const surface = new Surface();
  surface.mount(renderer, "surface");

  let resolved = false;
  const ready = surface.whenReady().then(() => {
    resolved = true;
  });
  await Promise.resolve();
  expect(resolved).toBe(false);

  renderer.resolveReady();
  await ready;
  expect(resolved).toBe(true);
  surface.dispose();
});

test("Surface readiness propagates renderer rejection", async () => {
  const surface = new Surface();
  surface.mount(new RejectingRenderer(), "surface");

  await expect(surface.whenReady()).rejects.toThrow("surface styles failed");
  surface.dispose();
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
