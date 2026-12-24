import { objectContaining } from "../testing/matchers.test.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Overlay } from "./overlay.ts";
import { Surface } from "./surface.ts";
import { taskbarIsCovered } from "../../../platform/desktop-area.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { fullScreens } from "../full-screen.ts";
import { primaryScreen } from "../../../platform/screens.ts";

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
  expect(widgetKernel(isolated).snapshot()).toMatchObject({
    kind: "surface",
    state: {
      content: { surface: { shadow: true } },
    },
  });

  const open = new Surface({ shadow: false }).child(new Box());
  expect(widgetKernel(open).snapshot()).toMatchObject({
    kind: "surface",
    state: { content: { surface: { shadow: false } } },
    children: [{ kind: "box" }],
  });
});

test("Surface preserves finite context-menu marker and typed visibility state", () => {
  const menu = new Surface({ marker: "context-menu" }).visibility("hidden");

  expect(widgetKernel(menu).snapshot()).toMatchObject({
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
  widgetKernel(surface).mount(renderer, "surface");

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
  widgetKernel(surface).mount(new RejectingRenderer(), "surface");

  expect(surface.whenReady()).rejects.toThrow("surface styles failed");
  await Promise.resolve();
  surface.dispose();
});

test("Overlay reports backdrop presses without mistaking panel presses for backdrop", () => {
  const renderer = new RecordingRenderer();
  const overlay = new Overlay();
  const panel = new Box();
  const presses: number[] = [];
  overlay.child(panel).onBackdropPress((event) => presses.push(event.id));
  widgetKernel(overlay).mount(renderer, "overlay");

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
  press(panel.id);
  expect(presses).toEqual([overlay.id]);
});

test("a presentation surface sits in the presentation band, over windows, taskbar and vignette", async () => {
  const { Z_LAYERS } = await import("../../../platform/z-bands.ts");
  for (const surface of [
    new Surface({ layer: "presentation" }),
    new Overlay({ layer: "presentation", dismissOnEscape: true }),
  ]) {
    const snapshot = widgetKernel(surface).snapshot();
    expect(snapshot.state.layout.zIndex).toBe(Z_LAYERS.presentation);
    // Placement only: not the desktop layer, isolation unchanged.
    expect(snapshot.state.content.surface).toEqual(objectContaining({ shadow: true }));
    expect(snapshot.state.content.surface?.layer).toBeUndefined();
  }
  expect(Z_LAYERS.presentation).toBeGreaterThan(Z_LAYERS.vignette);
  expect(Z_LAYERS.vignette).toBeGreaterThan(Z_LAYERS.taskbar);
  expect(Z_LAYERS.taskbar).toBeGreaterThan(Z_LAYERS.alwaysOnTop);
  // An ordinary surface leaves its band to the caller.
  expect(widgetKernel(new Surface()).snapshot().state.layout.zIndex).toBeUndefined();
});

test("a presentation covers the taskbar while it is up", () => {
  // Only what a surface is put up with.
  const environment = { mount: () => ({ dispose() {} }) } as unknown as UiEnvironment;
  const plain = new Surface().open(environment);
  expect(taskbarIsCovered()).toBe(false);
  const film = new Surface({ layer: "presentation" }).open(environment);
  expect(taskbarIsCovered()).toBe(true);
  film.close();
  expect(taskbarIsCovered()).toBe(false);
  plain.close();
});

test("a presentation says which screen it fills, for as long as it is up", () => {
  const host = recordingEnvironment();
  const show = new Surface({ layer: "presentation" });
  expect(fullScreens.get()).toEqual([]);
  show.open(host.environment);
  expect(fullScreens.get()).toEqual([primaryScreen()]);
  show.close();
  expect(fullScreens.get()).toEqual([]);
  host.environment.dispose();
});
