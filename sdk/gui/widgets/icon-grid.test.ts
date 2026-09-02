import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { IconGrid } from "./icon-grid.ts";
import type { Widget } from "./widget.ts";

test("IconGrid configures and exposes stable semantic tile widgets", () => {
  let configured: Widget | undefined;
  const source = { paths: () => ["/Home/readme.txt"] };
  const grid = new IconGrid().tile(new Box(), {
    id: "/Home/readme.txt",
    configure: (tile) => {
      configured = tile.fileDragSource(source);
    },
  });

  expect(grid.tileWidget("/Home/readme.txt")).toBe(configured);
  expect(grid.tileWidget("/Home/missing.txt")).toBeUndefined();

  const renderer = new RecordingRenderer();
  grid.mount(renderer, "root");
  expect(renderer.mounts[0].root.children[0].state.interactions.fileDragSource).toBe(true);
});

test("IconGrid can keep a navigation-only tile visually enabled", () => {
  const grid = new IconGrid().tile(new Box(), {
    id: "/Home/Folder",
    selectable: false,
    dimmed: false,
  });

  expect(grid.tileWidget("/Home/Folder")?.state.paint.opacity).toBeUndefined();
  expect(grid.tileWidget("/Home/Folder")?.state.semantics.disabled).toBe(false);
});
