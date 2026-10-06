import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import type { EngineSurfaceController } from "../../sdk/gui/toolkit.ts";
import { createSurfTab } from "./tab-view.ts";

const loads = (renderer: RecordingRenderer) =>
  renderer.commands.filter(
    (command) => command.type === "engine-surface" && command.action.type === "load",
  );

function tab() {
  const opened: string[] = [];
  const view = createSurfTab({
    name: "t",
    engine: { gecko: {} } as unknown as EngineSurfaceController,
    openTab: (url) => opened.push(url),
    frames: () => Promise.resolve(),
  });
  const renderer = new RecordingRenderer();
  return { view, renderer, opened };
}

test("a page opened while its tab is hidden loads when the tab is first shown", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  await view.navigate("http://example.test/");
  expect(loads(renderer)).toHaveLength(0);
  expect(view.loading.get()).toBe(true);
  view.setShown(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(loads(renderer)).toHaveLength(1);
});

test("a shown tab whose pane is not mounted yet holds its load", async () => {
  const { view, renderer } = tab();
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads(renderer)).toHaveLength(0);
});

test("a shown, mounted tab loads straight away; hiding parks the engine", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads(renderer)).toHaveLength(1);
  const engine = view.pane.childNodes[1]!;
  expect(engine.state.content.engineSurface?.parked).toBe(false);
  view.setShown(false);
  expect(engine.state.content.engineSurface?.parked).toBe(true);
});

test("a blank tab reads New Tab, and its title follows the page", async () => {
  const { view } = tab();
  expect(view.title.get()).toBe("New Tab");
  expect(view.icon.get()).toBe("globe");
  await view.navigate("gopher://old.test/");
  expect(view.title.get()).toBe("Unsupported address");
});

test("disposing the pane disposes the tab", () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  view.pane.dispose();
  view.setShown(true);
  expect(view.pane.lifecycle).toBe("disposed");
});
