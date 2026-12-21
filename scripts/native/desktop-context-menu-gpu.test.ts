import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

// #2909: a right click on the bare desktop opens the desktop's own menu
// (Toys ▸ / New ▸ / Appearance) on the native desktop too, through the real
// SDL pointer path, and its Toys ▸ submenu changes the wallpaper.
gpu(
  "a right click on the bare desktop opens its menu, and Toys ▸ sets a wallpaper",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/desktop-context-menu-gpu.test.ts:15"),
      "desktop-context-menu-gpu",
      { disableNetworkAutoConnect: true, preferences: { "yore-muted": "1" } },
    );
    const shown = (text: string) => j.find((content) => content.text === text);
    const center = (text: string) => {
      const found = required(shown(text), `${text} is shown`);
      return {
        x: found.rect.left + found.rect.width / 2,
        y: found.rect.top + found.rect.height / 2,
      };
    };
    const { currentVisualId } = await import("../../sdk/system/apps.ts");
    const { setWallpaper } = await import("../../shell/desktop/wallpaper.ts");
    try {
      j.focusWindow();
      // The upper left is bare desktop: icons sit at the right.
      j.mouse(0x400, 160, 160);
      j.mouse(0x401, 160, 160, 3);
      j.mouse(0x402, 160, 160, 3);
      await j.until("the desktop menu", () => !!shown("Toys") && !!shown("Appearance"));
      expect(shown("New")).not.toBeNull();
      const shots = process.env.YORE_NATIVE_CONTEXT_MENU_SCREENSHOTS;
      if (shots) {
        await Bun.sleep(400);
        await Bun.write(join(shots, "menu.png"), j.desktop.renderer.screenshot());
      }

      const toys = center("Toys");
      j.mouse(0x400, toys.x, toys.y);
      j.mouse(0x401, toys.x, toys.y);
      j.mouse(0x402, toys.x, toys.y);
      await j.until("the Toys submenu", () => !!shown("Matrix"));
      const matrix = center("Matrix");
      j.mouse(0x400, matrix.x, matrix.y);
      j.mouse(0x401, matrix.x, matrix.y);
      j.mouse(0x402, matrix.x, matrix.y);
      await j.until("the Matrix wallpaper", () => currentVisualId() === "matrix");
      await j.until("the menu to close", () => !shown("Toys"));
      if (shots) {
        await Bun.sleep(750);
        await Bun.write(join(shots, "wallpaper.png"), j.desktop.renderer.screenshot());
      }
      await setWallpaper(null);
    } finally {
      await j.dispose();
    }
  },
  60_000,
);
