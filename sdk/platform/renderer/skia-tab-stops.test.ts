import { required as requireFixture } from "../../std/testing/required.ts";
// Tab reaches the same widgets on Skia as on the DOM (#1504). The kernel
// derives every stop from widget kinds and semantics, so a renderer with no
// native focus model of its own still walks a settings-panel-shaped window.

import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Checkbox } from "../../gui/internal/widgets/checkbox.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { Link } from "../../gui/internal/widgets/link.ts";
import { Select } from "../../gui/internal/widgets/select.ts";
import { Segmented } from "../../gui/internal/widgets/segmented.ts";
import { TextArea } from "../../gui/internal/widgets/text-area.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import type { WidgetId } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("Tab walks inputs, selects, links and tabs on Skia", async () => {
  const tabs = new Segmented(
    [
      { value: "general", label: "General" },
      { value: "advanced", label: "Advanced" },
    ],
    { variant: "strip" },
  );
  const first = new Button("Apply");
  const name = new Input();
  const enabled = new Checkbox("Enabled");
  const voice = new Select([
    { value: "sam", label: "SAM" },
    { value: "pico", label: "Pico" },
  ]);
  const link = new Link("https://yore.computer/", "Help");
  const notes = new TextArea();
  const disabled = new Input().enabled(false);
  const last = new Button("Close");
  const root = new Box()
    .flow("column")
    .w(300)
    .h(400)
    .children([tabs, first, new Text("Name"), name, enabled, voice, link, notes, disabled, last]);
  const surface = requireFixture(
    kit.MakeSurface(300, 400),
    "skia-tab-stops.test.ts:51: expected kit.MakeSurface(300, 400)",
  );
  const font = await Bun.file(
    fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
  ).arrayBuffer();
  const text = new SkiaText(kit, { ui: font });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 300,
        viewportHeight: 400,
        containingWidth: 300,
        containingHeight: 400,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    const selectedTab = tabs.childNodes.find(
      (child) => child.snapshot().state.semantics.selected === true,
    );
    expect(selectedTab).toBeDefined();
    const expected: WidgetId[] = [
      requireFixture(selectedTab, "skia-tab-stops.test.ts:83: expected selectedTab").id,
      first.id,
      name.id,
      enabled.id,
      voice.id,
      link.id,
      notes.id,
      last.id,
    ];
    requireFixture(selectedTab, "skia-tab-stops.test.ts:92: expected selectedTab").focus();
    const reached: (WidgetId | null)[] = [tree.focus];
    for (let step = 1; step < expected.length; step++) {
      renderer.key(tree, "Tab");
      reached.push(tree.focus);
    }
    expect(reached).toEqual(expected);
    // Shift+Tab walks the same stops back.
    const back: (WidgetId | null)[] = [tree.focus];
    for (let step = 1; step < expected.length; step++) {
      renderer.key(tree, "Tab", { shift: true });
      back.push(tree.focus);
    }
    expect(back).toEqual([...expected].reverse());
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
