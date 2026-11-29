import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

function mount(editingHost: object | undefined) {
  const root = new Box().w(10).h(10);
  const surface = required(kit.MakeSurface(10, 10), "expected clipboard test surface");
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const mounted = root.mount(new SkiaWidgetRenderer(), {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    colorScheme: "light",
    scale: 1,
    clock: { now: () => 0 },
    reducedMotion: true,
    ...(editingHost ? { editingHost } : {}),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 10,
        viewportHeight: 10,
        containingWidth: 10,
        containingHeight: 10,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  } as never);
  return {
    root,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Widget.writeClipboard reaches the Skia host clipboard", () => {
  const written: string[] = [];
  const m = mount({
    readClipboard: () => null,
    writeClipboard: (value: string) => (written.push(value), true),
  });
  try {
    m.root.writeClipboard("npub1example");
    expect(written).toEqual(["npub1example"]);
  } finally {
    m.dispose();
  }
});

test("Widget.writeClipboard names the missing binding on a host with no clipboard", () => {
  const m = mount(undefined);
  try {
    expect(() => m.root.writeClipboard("x")).toThrow(/editingHost/);
  } finally {
    m.dispose();
  }
});
