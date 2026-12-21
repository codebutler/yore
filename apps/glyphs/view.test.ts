import { expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { TileGrid } from "../../sdk/gui/tile-grid.ts";
import { Text } from "../../sdk/gui/text.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import type { Widget } from "../../sdk/gui/widget.ts";
import type { WidgetEvent, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { buildGlyphsView } from "./view.ts";

function pressEvent(id: WidgetId): Extract<WidgetEvent, { type: "press" }> {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 16,
    clientY: 16,
    clickCount: 1,
    pointerType: "mouse",
    bounds: { left: 0, top: 0, width: 32, height: 32 },
    modifiers: { alt: false, ctrl: false, meta: false, shift: false },
  };
}

function findTileGrid(node: Widget): TileGrid {
  if (node instanceof TileGrid) return node;
  for (const child of node.childNodes) {
    try {
      return findTileGrid(child);
    } catch {
      // continue searching siblings
    }
  }
  throw new Error("TileGrid not found in Glyphs view");
}

function tileOf(frame: Widget): Widget {
  const tile = frame.childNodes[0];
  if (!tile) throw new Error("Tile frame missing tile content");
  return tile;
}

function glyphOf(tile: Widget): Widget {
  const glyph = tile.childNodes[0];
  if (!glyph) throw new Error("Tile content missing glyph box");
  return glyph;
}

test("Glyphs recycles tiles across mono and color sets while keeping click selection and tooltips accurate", async () => {
  const host = recordingWindowEnvironment(640, 540);
  const monoFiles = Array.from({ length: 160 }, (_, i) => `mono-${String(i).padStart(3, "0")}.svg`);
  const emojiFiles = Array.from(
    { length: 160 },
    (_, i) => `emoji-${String(i).padStart(3, "0")}.svg`,
  );
  const files: Record<string, unknown> = {
    "img/icons/manifest.json": {
      pixelarticons: monoFiles,
      yoremoji: emojiFiles,
    },
    "img/icons/yore/yoremoji/emoji-map.json": {
      "😀": "emoji-000.svg",
      "🚀": "emoji-010.svg",
    },
    "img/icons/noun-project/attribution.json": {},
  };
  const encoder = new TextEncoder();
  (host.environment.services.assets as { read: (path: string) => Promise<Uint8Array> }).read = (
    path,
  ) => {
    const payload = files[path];
    if (!payload) return Promise.reject(new Error(`Missing test asset: ${path}`));
    return Promise.resolve(encoder.encode(JSON.stringify(payload)));
  };

  const win = new Window({ frame: { name: "glyphs-recycle", noTitlebar: true, noResize: true } });
  const mounted = host.environment.mount(win);
  windowSystem(win).reveal(false);
  const view = buildGlyphsView(win);
  try {
    await view.ready;
    const grid = findTileGrid(win);
    const spacer = grid.childNodes[0];
    // 2 columns × 180 px viewport (rows are 36 px apart, inset 8, overscan 200 -> ~6 rows each side).
    host.renderer.emit({ type: "resize", id: grid.id, width: 84, height: 180 });
    host.renderer.emit({ type: "resize", id: spacer.id, width: 84, height: 180 });
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 45));
    mounted.flush();

    expect(grid.columnCount()).toBe(2);
    const initialFrames = new Set(spacer.childNodes);
    expect(initialFrames.size).toBeGreaterThan(0);

    // Every initial tile is mono (mask set, no Image child).
    for (const frame of spacer.childNodes) {
      const tile = tileOf(frame);
      const glyph = glyphOf(tile);
      expect(glyph.getMask()).toContain("img/icons/pixelarticons/mono-");
      expect(glyph.childNodes).toHaveLength(0);
    }

    // Select the very first mono tile, then scroll deep into the color `yoremoji` set
    // (160 mono icons = 80 rows -> row 80 starts at y = 8 + 80 * 36 = 2888).
    const firstTile = tileOf(spacer.childNodes[0]);
    host.renderer.emit(pressEvent(firstTile.id));
    mounted.flush();
    expect(widgetKernel(firstTile).state.semantics.selected).toBe(true);

    host.renderer.emit({
      type: "scroll",
      id: grid.id,
      top: 2888,
      left: 0,
      width: 84,
      height: 5800,
    });
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 45));
    mounted.flush();

    // Tiles now show Yoremoji in place of the monochrome icons.
    // Recycling clears the mask and selection and adds a Text child rendered via Yoremoji.ttf.
    const visibleEmojiFrames = spacer.childNodes.filter((frame) => {
      const top = (widgetKernel(frame).state.layout.top as { value: number }).value;
      return top >= 2888 && top < 2888 + 180;
    });
    expect(visibleEmojiFrames.length).toBeGreaterThanOrEqual(8);
    expect(visibleEmojiFrames.some((frame) => initialFrames.has(frame))).toBe(true);
    let emojiZeroTile: Widget | null = null;
    for (const frame of visibleEmojiFrames) {
      const tile = tileOf(frame);
      const glyph = glyphOf(tile);
      expect(glyph.getMask()).toBeNull();
      expect(glyph.childNodes).toHaveLength(1);
      expect(glyph.childNodes[0]).toBeInstanceOf(Text);
      expect(widgetKernel(tile).state.semantics.selected).toBe(false);
      if (tile.getTooltip() === "😀") emojiZeroTile = tile;
    }
    expect(emojiZeroTile).not.toBeNull();

    // Clicking the recycled tile selects the new emoji.
    if (!emojiZeroTile) throw new Error("Expected 😀 tile");
    expect((glyphOf(emojiZeroTile).childNodes[0] as Text).getText()).toBe("😀");
    host.renderer.emit(pressEvent(emojiZeroTile.id));
    mounted.flush();
    expect(widgetKernel(emojiZeroTile).state.semantics.selected).toBe(true);

    // Capture the Text widget before scrolling back to mono to confirm it disposes on Emoji→Mono.
    const emojiText = glyphOf(emojiZeroTile).childNodes[0];
    expect(emojiText?.lifecycle).toBe("mounted");

    // Scroll all the way back to the top (mono icons): Emoji→Mono recycling clears Text and sets mask.
    host.renderer.emit({ type: "scroll", id: grid.id, top: 0, left: 0, width: 84, height: 5800 });
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 45));
    mounted.flush();
    expect(emojiText?.lifecycle).toBe("disposed");

    const topFrames = spacer.childNodes.filter((frame) => {
      const top = (widgetKernel(frame).state.layout.top as { value: number }).value;
      return top >= 8 && top < 180;
    });
    expect(topFrames.length).toBeGreaterThanOrEqual(8);
    for (const frame of topFrames) {
      const tile = tileOf(frame);
      const glyph = glyphOf(tile);
      expect(glyph.getMask()).toContain("img/icons/pixelarticons/mono-");
      expect(glyph.childNodes).toHaveLength(0);
      expect(widgetKernel(tile).state.semantics.selected).toBe(false);
    }

    // Park disposes all tiles; unpark restores the view cleanly.
    view.park();
    mounted.flush();
    expect(grid.childNodes[0]?.childNodes).toHaveLength(0);
    view.unpark();
    mounted.flush();
    expect(grid.childNodes[0]?.childNodes.length ?? 0).toBeGreaterThan(0);
  } finally {
    view.dispose();
    mounted.dispose();
    host.environment.dispose();
  }
});
