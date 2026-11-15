import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { type FileTile, makeFileTile } from "./file-tile.ts";
import { Icon } from "./icon.ts";
import { IconGridLabel } from "./icon-grid-label.ts";

function parts(tile: FileTile) {
  const [glyph, label] = tile.childNodes;
  expect(glyph).toBeInstanceOf(Icon);
  expect(label).toBeInstanceOf(IconGridLabel);
  return {
    glyph: widgetKernel(glyph as Icon).snapshot().state,
    label: widgetKernel(label as IconGridLabel).snapshot(),
  };
}

test("FileTile draws the icon-view glyph over the file's name", () => {
  const { glyph, label } = parts(
    makeFileTile("Projects", "px-folder", { isShared: true, isAlias: false }),
  );
  expect(glyph.content.glyph).toMatchObject({
    spec: "px-folder",
    metrics: { box: 28, icon: 24, overlay: 12, overlayOffset: -2, badge: 9 },
    isAlias: false,
    isShared: true,
    isSyncing: false,
  });
  expect(label.state.content.text).toBe("Projects");
});

test("FileTile's syncing badge names its direction and upgrades its glyph", () => {
  const tile = makeFileTile("a.txt", null, { syncing: "up" });
  expect(parts(tile).glyph.content).toMatchObject({
    glyph: { isSyncing: true },
    tooltip: "Uploading…",
  });
  tile.syncing(null).spec("px-file");
  expect(parts(tile).glyph.content.glyph).toMatchObject({ spec: "px-file", isSyncing: false });
  tile.syncing("down");
  expect(parts(tile).glyph.content.tooltip).toBe("Downloading…");
});
