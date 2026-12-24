import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../sdk/platform/font-assets.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { createSkiaDesktopEnvironment } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { desktopIconSurface } from "./surface.ts";
import { clampToMain, snapToCell } from "./section-layout.ts";

// Structural renderer coverage, not native GPU or presentation evidence.
test("actual shared desktop renders, selects and repositions through retained input", async () => {
  const kit = await init({
    locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const fonts = {
    faces: Object.fromEntries(
      await Promise.all(
        Object.values(CORE_FONT_FACES).map(
          async (asset): Promise<[string, ArrayBuffer]> => [
            asset.id,
            new Uint8Array(await readFile(new URL(`../../${asset.path}`, import.meta.url))).buffer,
          ],
        ),
      ),
    ),
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map((face) => face.id)]),
    ),
  };
  const base = recordingEnvironment(800);
  const canvas = requiredFixtureValue(
    kit.MakeSurface(800, 500),
    "actual shared desktop renders, selects and repositions through retained input requires kit.MakeSurface(800, 500)",
  );
  const text = new SkiaText(kit, fonts);
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: {
        ownership: "owned",
        value: canvas,
        dispose: () => {
          canvas.dispose();
        },
      },
      surfacePixels: { width: 800, height: 500 },
      geometry: { width: 800, height: 500, scale: 1 },
    },
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        text.dispose();
      },
    },
    services: {
      ownership: "supplied",
      value: {
        ...base.environment.services,
        fonts: {
          ready: (roles) => {
            return fixturePromise(() => {
              requireNativeFontRoles(fonts, roles);
            });
          },
        },
      },
    },
  });
  const positions: unknown[] = [];
  let opened = 0;
  const area = { left: 0, top: 0, right: 800, bottom: 500, width: 800, height: 500 };
  const desktop = desktopIconSurface(
    host.environment,
    {
      workingArea: () => area,
      clampPosition: clampToMain,
      snapPosition: snapToCell,
      slotSize: { width: 96, height: 80 },
    },
    () => "/Home/Desktop",
  );
  try {
    const computer = {
      id: "computer",
      name: "Yore Computer",
      glyph: "px-computer",
      isAlias: false,
      isBuiltin: true,
      position: { x: 40, y: 40 },
      onOpen: () => {
        opened++;
      },
      onContextMenu: () => {},
      onReposition: (p: unknown) => {
        positions.push(p);
      },
    };
    // A name wider than its icon goes on more lines, none cut at its sides.
    const long = { id: "long", name: "ios-disk-usage-before.png", position: { x: 40, y: 200 } };
    desktop.render([computer, { ...computer, ...long }]);
    desktop.root.flush();
    host.drawNow();
    const tree = host.renderer.tree(desktop.root.id);
    const pointer = (type: "down" | "move" | "up", x: number, y: number) =>
      host.renderer.pointer(tree, {
        type,
        x,
        y,
        pointerId: 1,
        pointerType: "mouse",
        primary: true,
        button: 0,
        buttons: type === "up" ? 0 : 1,
      });
    const tile = requiredFixtureValue(
      desktop.root.childNodes.find((node) => node.state.paint.recipe === "desktop-icon"),
      'actual shared desktop renders, selects and repositions through retained input requires desktop.root.childNodes.find( (node) => node.state.paint.recipe === "desktop-icon", )',
    );
    expect(tile.measure()).toMatchObject({ left: 672, top: 40, width: 88 });
    const [name, longName] = desktop.root.childNodes
      .filter((node) => node.state.paint.recipe === "desktop-icon")
      .map((node) => node.childNodes[1]?.measure());
    expect(longName?.height).toBeGreaterThan(name?.height ?? Infinity);
    expect(longName?.width).toBeLessThanOrEqual(80);
    pointer("down", 700, 60);
    pointer("up", 700, 60);
    expect(desktop.selectedId()).toBe("computer");
    expect(desktop.openSelected()).toBe(true);
    expect(opened).toBe(1);
    pointer("down", 700, 60);
    pointer("move", 420, 150);
    pointer("up", 420, 150);
    expect(positions).toEqual([{ x: 328, y: 120 }]);
    expect(desktop.root.childNodes[0].childNodes).toHaveLength(0);
    expect(tile.measure()).toMatchObject({ left: 384, top: 120, width: 88 });
    desktop.dispose();
    expect(host.rootCount).toBe(0);
  } finally {
    desktop.dispose();
    host.dispose();
    base.environment.dispose();
  }
});
